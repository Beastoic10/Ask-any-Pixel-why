// A maze in 3D. Walk with the arrow keys, or stand still and it walks by itself.
// Numbers with a fraction are stored in 256ths: 256 means 1.

enum { LEFT = 1, RIGHT = 2, UP = 4, DOWN = 8 };   // bits of keys
enum { N = 16, RAYS = 64, FAR = 1 << 20 };
enum { SKY = 0x01, GROUND = 0x03 };

const unsigned short plan[N] = {                  // the walls, one bit for each square
  0xffff, 0x8011, 0xbd5d, 0xa141, 0xaf7d, 0x8805, 0xebd5, 0x8251,
  0xbe5f, 0x8241, 0xeb7d, 0x8a05, 0xbad5, 0xa051, 0x8f41, 0xffff };

int wave[320];                                    // sine; cosine is a quarter turn further on
int inv[320];                                     // one over it
int x = 1 * 256 + 128, y = 1 * 256 + 128, turn;   // where you stand and which way you look
int idle = 200, aim, chosen, moved = 1;

int wall(int col, int row) { return plan[row & 15] >> (col & 15) & 1; }

void tables() {
  int s = 0, c = 65536;                           // turn a pointer by 1/256 of a circle each time
  for (int i = 0; i < 320; i++) {
    wave[i] = s + 128 >> 8;
    int a = wave[i], size = a < 0 ? -a : a;
    inv[i] = size < 2 ? FAR : 65536 / size;
    int t = s + (c * 201 >> 13);
    c -= t * 201 >> 13; s = t;
  }
}

void column(int ray) {                            // follow one ray until it meets a wall
  int a = turn + ray - RAYS / 2 & 255, dx = wave[a + 64], dy = wave[a];
  int stepx = inv[a + 64], stepy = inv[a];        // how far the ray goes to cross one square
  int col = x >> 8, row = y >> 8, sx = dx < 0 ? -1 : 1, sy = dy < 0 ? -1 : 1;
  int nx = (dx < 0 ? x & 255 : 256 - (x & 255)) * stepx >> 8;
  int ny = (dy < 0 ? y & 255 : 256 - (y & 255)) * stepy >> 8;
  int side = 0, far = 0;
  while (!wall(col, row)) {                       // one square further
    if (nx < ny) { far = nx; nx += stepx; col += sx; side = 0; }
    else { far = ny; ny += stepy; row += sy; side = 1; }
  }
  far = far * wave[(ray - RAYS / 2 & 255) + 64] >> 8;       // straighten the picture
  if (far < 24) far = 24;
  int tall = 80 * 256 / far; if (tall > 96) tall = 96;      // the farther, the smaller
  int light = 11 - (far >> 7) - side * 2; if (light < 3) light = 3;         // far walls are darker
  int hue = (col * 3 + row * 5) % 5 + 8, paint = hue << 4 | light;          // each square has its own colour
  int top = 48 - tall / 2, end = top + tall;
  byte *p = &screen[0][ray * 2];
  for (int j = 0; j < top; j++) { p[0] = SKY; p[1] = SKY; p += 128; }       // sky above the wall
  for (int j = top; j < end; j++) { p[0] = paint; p[1] = paint; p += 128; } // the wall this ray met
  for (int j = end; j < 96; j++) { p[0] = GROUND; p[1] = GROUND; p += 128; }        // ground in front of it
}

void walk(int speed) {                            // step forward, unless a wall is in the way
  int mx = wave[turn + 64] * speed >> 8, my = wave[turn] * speed >> 8;
  int gx = mx < 0 ? -60 : 60, gy = my < 0 ? -60 : 60;
  if (!wall(x + mx + gx >> 8, y >> 8)) x += mx;   // move east or west
  if (!wall(x >> 8, y + my + gy >> 8)) y += my;   // move south or north
  moved = 1;
}

void wander() {                                   // nobody is walking, so explore
  int off = aim - turn & 255;
  if (off) { turn = turn + (off < 128 ? off < 4 ? off : 4 : off > 252 ? off : -4) & 255; moved = 1; return; }    // keep turning
  int col = x >> 8, row = y >> 8, cx = wave[turn + 64] >> 8, cy = wave[turn] >> 8;
  int middle = (x & 255) > 118 && (x & 255) < 138 && (y & 255) > 118 && (y & 255) < 138;
  if (!middle) chosen = 0;
  if (middle && !chosen) {                        // one choice in the middle of every square
    chosen = 1;
    if (!wall(col - cy, row + cx)) aim = turn + 64 & 255;           // there is a way to the right
    else if (wall(col + cx, row + cy)) { aim = turn - 64 & 255; chosen = wall(col + cy, row - cx) ? 0 : 1; }        // blocked, so turn left
    if (aim != turn) { x = col * 256 + 128; y = row * 256 + 128; return; }
  }
  walk(12);                                       // go straight on
}

int main() {
  tables();
  for (;;) {
    if (moved) { moved = 0; for (int i = 0; i < RAYS; i++) column(i); }     // draw what you see
    wait();                                       // the next video frame
    if (keys) idle = 0; else idle++;
    if (idle > 180) wander();
    if (keys & LEFT) { turn = turn - 4 & 255; aim = turn; moved = 1; }      // you turned left
    if (keys & RIGHT) { turn = turn + 4 & 255; aim = turn; moved = 1; }     // you turned right
    if (keys & UP) walk(14);                      // you walked forward
    if (keys & DOWN) walk(-14);                   // you stepped back
    if (idle == 180) aim = turn + 32 & 192;       // face along a corridor again
  }
}
