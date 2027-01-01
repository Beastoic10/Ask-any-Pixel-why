// The Game of Life. Any arrow key drops a handful of new cells in the middle.

enum { W = 64, H = 48 };
byte now[H][W], next[H][W], age[H][W];
int seed = 11, quiet, last;

int random() { seed = seed * 1103515245 + 12345; return seed >> 16 & 0x7fff; }

int around(int x, int y) {                        // how many of the eight neighbours live?
  int l = x - 1 & W - 1, r = x + 1 & W - 1, u = y == 0 ? H - 1 : y - 1, d = y == H - 1 ? 0 : y + 1;
  return now[u][l] + now[u][x] + now[u][r] + now[y][l] + now[y][r] + now[d][l] + now[d][x] + now[d][r];
}

void draw(int x, int y, int color) {              // a cell is two by two pixels
  byte *p = &screen[y * 2][x * 2];
  p[0] = color; p[1] = color; p[128] = color; p[129] = color;
}

void sprinkle() {                                 // drop a few new cells in the middle
  for (int i = 0; i < 24; i++) now[18 + random() % 12][26 + random() % 12] = 1;
}

void generation() {
  int changed = 0;
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      int n = around(x, y);
      if (now[y][x]) next[y][x] = n == 2 || n == 3;         // only two or three neighbours keep it alive
      else next[y][x] = n == 3;                             // only three neighbours make a new one
    }
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      if (next[y][x]) { if (now[y][x]) { if (age[y][x] < 9) age[y][x]++; } else age[y][x] = 0; }
      if (next[y][x] != now[y][x]) changed++;
      if (next[y][x] || now[y][x]) draw(x, y, next[y][x] ? 0x5d - age[y][x] : 0x02);        // older cells are darker
      now[y][x] = next[y][x];
    }
  if (changed == last) quiet++; else quiet = 0;             // the same number again and again?
  last = changed;
}

int main() {
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      now[y][x] = (random() & 7) < 2;             // one in four is alive at the start
      draw(x, y, now[y][x] ? 0x5d : 0x02);
    }
  for (;;) {
    generation();
    if (keys) sprinkle();                         // you dropped some cells
    if (quiet > 40) { sprinkle(); quiet = 0; }    // nothing new is happening, so stir it
    wait(); wait();
  }
}
