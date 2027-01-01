// pnr.cpp: place and route for the NAND chip.
//
//   1. simulated annealing places the irregular logic inside the regions chosen by
//      floorplan.mjs (the register file and multiplier arrays are already fixed), and
//      decides which pad carries which signal;
//   2. a PathFinder router (McMurchie & Ebeling) connects every net on four metal layers:
//      M2 and M4 vertical, M3 and M5 horizontal, one wire per track. Nets may overlap at
//      first; each overlap gets more expensive every round until none is left.
//
// usage: pnr place_in.txt out.txt [threads] [moves per cell]
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <queue>
#include <random>
#include <thread>
#include <vector>
using namespace std;
typedef vector<int> VI;
static int W, H, MARGIN, CW, RH, ROWS, SITES, PAD, NET, NG, NR, NIO, NS;
struct Region { int s0, s1, r0, r1; };
struct Gate { int id, a, b, region, site, row; };
struct IO { int net, dir, slot; };
struct Slot { int x, y, side; };
static vector<Region> R; static vector<Gate> G; static vector<IO> P; static vector<Slot> S;
static VI gateOf;                                     // net -> gate index, or -1
static double now() { return chrono::duration<double>(chrono::steady_clock::now().time_since_epoch()).count(); }

// ---- pins ------------------------------------------------------------------------------
// every pin is one grid point on M2, right above the metal-1 landing pad inside the cell
struct Pt { int x, y, l; };
static inline Pt pinPos(const Gate &g, int pin) {     // 0 = A, 1 = B, 2 = Y
  static const int px[3] = {1, 2, 3}, py[3] = {3, 3, 4};
  int y = g.row & 1 ? RH - 1 - py[pin] : py[pin];
  return {MARGIN + g.site * CW + px[pin], MARGIN + g.row * RH + y, 0};
}
static inline Pt padPos(const Slot &s) {
  switch (s.side) { case 0: return {s.x, PAD + 4, 2}; case 1: return {s.x, H - 1 - PAD - 4, 2}; case 2: return {PAD + 4, s.y, 3}; default: return {W - 1 - PAD - 4, s.y, 3}; }
}
struct PinRef { int kind, idx; };                     // kind 0..2 gate pin, 3 pad
static vector<vector<PinRef>> pins;                   // per net, driver first when there is one
static inline Pt posOf(const PinRef &p) { return p.kind == 3 ? padPos(S[P[p.idx].slot]) : pinPos(G[p.idx], p.kind); }

static void buildNets() {
  pins.assign(NET, {});
  for (int i = 0; i < NG; i++) pins[G[i].id].push_back({2, i});
  for (int i = 0; i < NIO; i++) if (P[i].dir == 0) pins[P[i].net].push_back({3, i});
  for (int i = 0; i < NG; i++) { if (G[i].a > 1) pins[G[i].a].push_back({0, i}); if (G[i].b > 1 && G[i].b != G[i].a) pins[G[i].b].push_back({1, i}); }   // an inverter ties A to B in metal 1
  for (int i = 0; i < NIO; i++) if (P[i].dir == 1) pins[P[i].net].push_back({3, i});
}
static int hpwl(int n) {
  const auto &v = pins[n]; if (v.size() < 2) return 0;
  int x0 = 1 << 30, x1 = -1, y0 = 1 << 30, y1 = -1;
  for (const auto &p : v) { Pt q = posOf(p); x0 = min(x0, q.x); x1 = max(x1, q.x); y0 = min(y0, q.y); y1 = max(y1, q.y); }
  return x1 - x0 + y1 - y0;
}

// ---- annealing -------------------------------------------------------------------------
static void anneal(int movesPerCell) {
  mt19937 rng(12345); auto U = [&](int n) { return (int)(rng() % (unsigned)n); }; uniform_real_distribution<double> F(0, 1);
  VI site(SITES * ROWS, -1), mov; vector<VI> padAt; VI slotUse(NS, -1);
  for (int i = 0; i < NG; i++) { site[G[i].row * SITES + G[i].site] = i; if (G[i].region >= 0) mov.push_back(i); }
  for (int i = 0; i < NIO; i++) slotUse[P[i].slot] = i;
  VI len(NET, 0); double cost = 0; for (int n = 0; n < NET; n++) { len[n] = hpwl(n); cost += len[n]; }
  printf("anneal: %zu movable cells, wire length %.0f", mov.size(), cost); fflush(stdout);
  VI touched; vector<char> mark(NET, 0);
  auto touch = [&](int n) { if (n > 1 && !mark[n]) { mark[n] = 1; touched.push_back(n); } };
  auto eval = [&]() { int d = 0; for (int n : touched) d += hpwl(n) - len[n]; return d; };
  auto finish = [&](bool ok) { for (int n : touched) { if (ok) len[n] = hpwl(n); mark[n] = 0; } touched.clear(); };
  double T = 60, range = 1; long long total = (long long)mov.size() * movesPerCell; int steps = 160; long long per = total / steps; double t0 = now();
  for (int st = 0; st <= steps; st++) {
    long long acc = 0; if (st == steps) T = 1e-9;
    for (long long k = 0; k < per; k++) {
      if (U(24) == 0) {                                // swap two pads
        int a = U(NS), b = U(NS); if (range < 0.5) { int w = max(2, (int)(NS * range)); b = (a + U(2 * w + 1) - w + NS) % NS; } int p = slotUse[a], q = slotUse[b]; if (a == b || (p < 0 && q < 0)) continue;
        if (p >= 0) { touch(P[p].net); P[p].slot = b; } if (q >= 0) { touch(P[q].net); P[q].slot = a; }
        int d = eval(); if (d <= 0 || F(rng) < exp(-d / T)) { cost += d; slotUse[a] = q; slotUse[b] = p; finish(true); acc++; } else { if (p >= 0) P[p].slot = a; if (q >= 0) P[q].slot = b; finish(false); }
        continue;
      }
      int i = mov[U((int)mov.size())]; Gate &g = G[i]; const Region &r = R[g.region];
      int rs = max(3, (int)((r.s1 - r.s0) * range)), rr = max(1, (int)((r.r1 - r.r0) * range));
      int s = g.site + U(2 * rs + 1) - rs, w = g.row + U(2 * rr + 1) - rr; if (s < r.s0 || s >= r.s1 || w < r.r0 || w >= r.r1) continue;
      int j = site[w * SITES + s]; if (j == i || (j >= 0 && G[j].region != g.region)) continue;
      touch(g.id); touch(g.a); touch(g.b); int os = g.site, ow = g.row; g.site = s; g.row = w;
      if (j >= 0) { Gate &h = G[j]; touch(h.id); touch(h.a); touch(h.b); h.site = os; h.row = ow; }
      int d = eval(); if (d <= 0 || F(rng) < exp(-d / T)) { cost += d; site[w * SITES + s] = i; site[ow * SITES + os] = j; finish(true); acc++; }
      else { g.site = os; g.row = ow; if (j >= 0) { G[j].site = s; G[j].row = w; } finish(false); }
    }
    double a = (double)acc / per; range = min(1.0, max(0.015, range * (1 - 0.44 + a))); T *= a > 0.96 ? 0.5 : a > 0.8 ? 0.9 : a > 0.15 ? 0.955 : 0.88;
  }
  printf(" -> %.0f  (%.1f s)\n", cost, now() - t0);
}

// ---- routing ---------------------------------------------------------------------------
static const float VIA = 2.5f;
static vector<atomic<uint16_t>> occ; static vector<float> hist_; static VI owner; static vector<VI> route; static vector<vector<pair<int, int>>> tree;
static float PF;
static inline int idx(int x, int y, int l) { return (l * H + y) * W + x; }
struct Worker {
  vector<float> g; vector<uint32_t> stamp; vector<int8_t> from; uint32_t cur = 0;
  struct Q { float f; int n; bool operator<(const Q &o) const { return f > o.f; } };
  vector<Q> heap; long long popped = 0;
  Worker() : g((size_t)W * H * 4), stamp((size_t)W * H * 4, 0), from((size_t)W * H * 4) {}
  // route one net from scratch; returns false if a pin could not be reached inside the window
  bool run(int net, int slack) {
    for (int n : route[net]) occ[n].fetch_sub(1, memory_order_relaxed);
    route[net].clear(); tree[net].clear();
    const auto &pv = pins[net]; if (pv.size() < 2) return true;
    vector<Pt> q; for (auto &p : pv) q.push_back(posOf(p));
    int bx0 = W, bx1 = 0, by0 = H, by1 = 0; for (auto &p : q) { bx0 = min(bx0, p.x); bx1 = max(bx1, p.x); by0 = min(by0, p.y); by1 = max(by1, p.y); }
    bx0 = max(1, bx0 - slack); by0 = max(1, by0 - slack); bx1 = min(W - 2, bx1 + slack); by1 = min(H - 2, by1 + slack);
    VI nodes{idx(q[0].x, q[0].y, q[0].l)}; vector<char> done(q.size(), 0); done[0] = 1;
    vector<int> best(q.size(), 1 << 30); int last = 0; bool ok = true;
    for (size_t i = 1; i < q.size(); i++) best[i] = abs(q[i].x - q[0].x) + abs(q[i].y - q[0].y);
    for (size_t step = 1; step < q.size(); step++) {
      int t = -1; for (size_t i = 1; i < q.size(); i++) if (!done[i] && (t < 0 || best[i] < best[t])) t = (int)i;
      done[t] = 1; const int tx = q[t].x, ty = q[t].y, tl = q[t].l, target = idx(tx, ty, tl);
      auto h = [&](int x, int y, int l) { int dx = abs(x - tx), dy = abs(y - ty); float v = tl == 0 ? (dx && l == 0 ? 2 : l) : abs(l - tl); return 1.02f * (dx + dy + VIA * v); };
      cur++; heap.clear();
      for (int n : nodes) { int l = n / (W * H), r = n - l * W * H; g[n] = 0; stamp[n] = cur; from[n] = -1; heap.push_back({h(r % W, r / W, l), n}); }
      make_heap(heap.begin(), heap.end()); bool found = false;
      while (!heap.empty()) {
        pop_heap(heap.begin(), heap.end()); Q c = heap.back(); heap.pop_back(); int n = c.n, l = n / (W * H), r = n - l * W * H, x = r % W, y = r / W;
        if (c.f > g[n] + h(x, y, l) + 1e-3f) continue; if (n == target) { found = true; break; } popped++;
        auto go = [&](int nx, int ny, int nl, float step, int8_t d) {
          if (nx < bx0 || nx > bx1 || ny < by0 || ny > by1) return; int m = idx(nx, ny, nl), o = owner[m]; if (o && o != net) return;
          float ng = g[n] + step * (1 + hist_[m]) * (1 + PF * occ[m].load(memory_order_relaxed));
          if (stamp[m] != cur || ng < g[m] - 1e-4f) { stamp[m] = cur; g[m] = ng; from[m] = d; heap.push_back({ng + h(nx, ny, nl), m}); push_heap(heap.begin(), heap.end()); }
        };
        if (l & 1) { go(x - 1, y, l, 1, 0); go(x + 1, y, l, 1, 1); } else { go(x, y - 1, l, 1, 2); go(x, y + 1, l, 1, 3); }
        if (l > 0) go(x, y, l - 1, VIA, 4); if (l < 3) go(x, y, l + 1, VIA, 5);
      }
      if (!found) { ok = false; continue; }
      static const int bx[6] = {1, -1, 0, 0, 0, 0}, by[6] = {0, 0, 1, -1, 0, 0}, bl[6] = {0, 0, 0, 0, 1, -1};
      for (int n = target; from[n] >= 0;) { int l = n / (W * H), r = n - l * W * H, x = r % W, y = r / W, d = from[n], p = idx(x + bx[d], y + by[d], l + bl[d]); nodes.push_back(n); tree[net].push_back({p, n});
        for (size_t i = 1; i < q.size(); i++) if (!done[i]) best[i] = min(best[i], abs(q[i].x - x) + abs(q[i].y - y)); n = p; }
      (void)last;
    }
    sort(nodes.begin(), nodes.end()); nodes.erase(unique(nodes.begin(), nodes.end()), nodes.end());
    for (int n : nodes) occ[n].fetch_add(1, memory_order_relaxed); route[net] = nodes; return ok;
  }
};
static int overused(VI *list) { int k = 0; for (size_t i = 0; i < occ.size(); i++) if (occ[i].load(memory_order_relaxed) > 1) { k++; if (list) list->push_back((int)i); } return k; }

static void block(int x0, int y0, int x1, int y1, int l) { for (int y = y0; y < y1; y++) for (int x = x0; x < x1; x++) owner[idx(x, y, l)] = -1; }

int main(int argc, char **argv) {
  FILE *f = fopen(argv[1], "r"); int T = argc > 3 ? atoi(argv[3]) : 4, moves = argc > 4 ? atoi(argv[4]) : 2000;
  if (!f || fscanf(f, "%d%d%d%d%d%d%d%d%d%d%d%d%d", &W, &H, &MARGIN, &CW, &RH, &ROWS, &SITES, &PAD, &NET, &NG, &NR, &NIO, &NS) != 13) return 1;
  int straps; if (fscanf(f, "%d", &straps) != 1) return 1; vector<Region> B(straps); for (auto &b : B) if (fscanf(f, "%d%d%d%d", &b.s0, &b.r0, &b.s1, &b.r1) != 4) return 1;   // blocked rectangles: x0 y0 x1 y1, with layer parity below
  VI BL(straps); for (int &l : BL) if (fscanf(f, "%d", &l) != 1) return 1;
  R.resize(NR); for (auto &r : R) if (fscanf(f, "%d%d%d%d", &r.s0, &r.s1, &r.r0, &r.r1) != 4) return 1;
  G.resize(NG); gateOf.assign(NET, -1); for (int i = 0; i < NG; i++) { Gate &g = G[i]; if (fscanf(f, "%d%d%d%d%d%d", &g.id, &g.a, &g.b, &g.region, &g.site, &g.row) != 6) return 1; gateOf[g.id] = i; }
  P.resize(NIO); for (int i = 0; i < NIO; i++) { if (fscanf(f, "%d%d", &P[i].net, &P[i].dir) != 2) return 1; P[i].slot = i; }
  S.resize(NS); for (auto &s : S) if (fscanf(f, "%d%d%d", &s.x, &s.y, &s.side) != 3) return 1;
  fclose(f); buildNets(); anneal(moves);

  size_t N = (size_t)W * H * 4; occ = vector<atomic<uint16_t>>(N); for (auto &o : occ) o = 0; hist_.assign(N, 0); owner.assign(N, 0); route.resize(NET); tree.resize(NET);
  for (int i = 0; i < straps; i++) for (int l = 0; l < 4; l++) if ((l & 1) == BL[i]) block(B[i].s0, B[i].r0, B[i].s1, B[i].r1, l);
  VI todo; double wl = 0; for (int n = 2; n < NET; n++) { for (auto &p : pins[n]) { Pt q = posOf(p); owner[idx(q.x, q.y, q.l)] = n; } if (pins[n].size() > 1) { todo.push_back(n); wl += hpwl(n); } }
  sort(todo.begin(), todo.end(), [](int a, int b) { int x = hpwl(a), y = hpwl(b); return x != y ? x < y : a < b; });
  vector<Worker *> ws; for (int i = 0; i < T; i++) ws.push_back(new Worker());
  double t0 = now(); PF = 0.4f; int bad = 0; VI over; printf("route: %zu nets, half-perimeter %.0f, %d threads\n", todo.size(), wl, T); fflush(stdout);
  for (int it = 1; it <= 120; it++) {
    int k = it > 2 && todo.size() < 400 ? 1 : T; atomic<size_t> next(0); atomic<int> fail(0); int slack = it < 6 ? 24 : it < 20 ? 60 : 140;
    auto work = [&](int w) { for (size_t i; (i = next++) < todo.size();) if (!ws[w]->run(todo[i], slack)) fail++; };
    vector<thread> th; for (int w = 1; w < k; w++) th.emplace_back(work, w); work(0); for (auto &t : th) t.join();
    over.clear(); bad = overused(&over); for (int n : over) hist_[n] += 0.6f * (occ[n] - 1); PF = min(PF * 1.35f, 60.0f);
    printf("  round %3d: %6zu nets rerouted, %7d overlaps, %d unreachable, %.0f s\n", it, todo.size(), bad, (int)fail, now() - t0); fflush(stdout);
    if (!bad && !fail) break;
    vector<char> hot(N, 0); for (int n : over) hot[n] = 1; todo.clear();
    for (int n = 2; n < NET; n++) { bool h = pins[n].size() > 1 && route[n].empty(); for (int m : route[n]) if (hot[m]) { h = true; break; } if (h) todo.push_back(n); }
    shuffle(todo.begin(), todo.end(), mt19937(it));
  }
  // ---- output ----
  f = fopen(argv[2], "w"); long long len = 0, vias = 0, segs = 0; fprintf(f, "%d %d\n", bad, NG);
  for (auto &g : G) fprintf(f, "%d %d %d\n", g.id, g.site, g.row); for (auto &p : P) fprintf(f, "%d\n", p.slot);
  for (int n = 2; n < NET; n++) { if (route[n].empty()) continue;
    vector<array<int, 5>> sg; VI v = route[n]; auto key = [](int m) { int l = m / (W * H), r = m - l * W * H, x = r % W, y = r / W; return l & 1 ? ((long long)l << 40) | ((long long)y << 20) | x : ((long long)l << 40) | ((long long)x << 20) | y; };
    sort(v.begin(), v.end(), [&](int a, int b) { return key(a) < key(b); });
    for (size_t i = 0; i < v.size();) { size_t j = i; while (j + 1 < v.size() && key(v[j + 1]) == key(v[j]) + 1) j++; int l = v[i] / (W * H), a = v[i] - l * W * H, b = v[j] - l * W * H; sg.push_back({l, a % W, a / W, b % W, b / W}); len += j - i; i = j + 1; }
    VI vv; for (auto &e : tree[n]) { int a = e.first, b = e.second; if (abs(a - b) == W * H) vv.push_back(min(a, b)); } sort(vv.begin(), vv.end()); vv.erase(unique(vv.begin(), vv.end()), vv.end());
    fprintf(f, "%d %zu %zu\n", n, sg.size(), vv.size()); for (auto &s : sg) fprintf(f, "%d %d %d %d %d\n", s[0], s[1], s[2], s[3], s[4]); for (int m : vv) { int l = m / (W * H), r = m - l * W * H; fprintf(f, "%d %d %d\n", l, r % W, r / W); } segs += sg.size(); vias += vv.size(); }
  fprintf(f, "-1 0 0\n"); fclose(f); long long pop = 0; for (auto w : ws) pop += w->popped;
  printf("done: wire %lld tracks, %lld segments, %lld vias, %d overlaps left, %lld nodes searched, %.0f s\n", len, segs, vias, bad, pop, now() - t0); return bad ? 2 : 0;
}
