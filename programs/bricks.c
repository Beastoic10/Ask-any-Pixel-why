// Bricks. Move with the left and right arrow keys, or let it play by itself.

enum { LEFT = 1, RIGHT = 2 };                     // bits of keys
enum { COLS = 8, ROWS = 6, BW = 16, BH = 5, TOP = 14, FLOOR = 90, WIDE = 22 };
enum { BACK = 0x02, PADDLE = 0x8b, BALL = 0x0f, INK = 0x0d };

const byte paints[ROWS] = { 0x19, 0x2a, 0x4b, 0x6a, 0x9a, 0xca };
byte brick[ROWS][COLS];                           // 1 where a brick still stands
int left, paddle;                                 // bricks still standing, left end of the paddle
int x, y, vx, vy;                                 // the ball, in sixteenths of a pixel
int idle, aim, seed = 3;

void box(int x0, int y0, int w, int h, int color) {     // fill a rectangle
  for (int j = y0; j < y0 + h; j++)
    for (int i = x0; i < x0 + w; i++)
      if (i >= 0 && i < 128 && j >= 0 && j < 96) screen[j][i] = color;
}

int random() { seed = seed * 1103515245 + 12345; return seed >> 16 & 0x7fff; }

void serve() {                                    // put the ball back on the paddle
  x = (paddle + WIDE / 2) * 16; y = (FLOOR - 6) * 16;
  vx = (random() & 15) - 8; vy = -18;             // a new ball flies up
}

void start() {                                    // build the wall
  box(0, 0, 128, 96, BACK);
  for (int r = 0; r < ROWS; r++)
    for (int c = 0; c < COLS; c++) {
      brick[r][c] = 1;
      box(c * BW, TOP + r * BH, BW - 1, BH - 1, paints[r]);
    }
  left = ROWS * COLS; paddle = 53;
  serve();
}

int hit(int px, int py) {                         // is there a brick at this point? then break it
  int c = px / BW, r = (py - TOP) / BH;
  if (px < 0 || py < TOP || c >= COLS || r >= ROWS || !brick[r][c]) return 0;
  brick[r][c] = 0; left--;
  box(c * BW, TOP + r * BH, BW - 1, BH - 1, BACK);      // the ball broke this brick
  return 1;
}

void move() {                                     // move the paddle
  int to = paddle;
  if (idle > 120) {                               // nobody is playing, so follow the ball
    if (ticks % 40 == 0) aim = random() % 16 - 8;
    int want = x / 16 - WIDE / 2 + aim;
    if (want > to + 2) to += 2; else if (want < to - 2) to -= 2;
  }
  if (keys & LEFT) to -= 3;                       // you pushed the paddle left
  if (keys & RIGHT) to += 3;                      // you pushed the paddle right
  if (to < 0) to = 0;
  if (to > 128 - WIDE) to = 128 - WIDE;
  if (to != paddle) {
    box(paddle, FLOOR, WIDE, 2, BACK);            // where the paddle was
    paddle = to;
  }
  box(paddle, FLOOR, WIDE, 2, PADDLE);            // where the paddle is now
}

void fly() {                                      // move the ball
  box(x / 16, y / 16, 2, 2, BACK);                // where the ball was
  x += vx;
  if (x < 0) { x = 0; vx = -vx; }                 // off the left wall
  if (x > 126 * 16) { x = 126 * 16; vx = -vx; }   // off the right wall
  if (hit(x / 16 + (vx > 0), y / 16)) { vx = -vx; x += vx; }        // into the side of a brick
  y += vy;
  if (y < 0) { y = 0; vy = -vy; }                 // off the ceiling
  if (hit(x / 16, y / 16 + (vy > 0))) { vy = -vy; y += vy; }        // into the face of a brick
  if (vy > 0 && y / 16 >= FLOOR - 2 && y / 16 < FLOOR + 1 && x / 16 + 1 >= paddle && x / 16 <= paddle + WIDE) {
    vy = -vy;                                     // the paddle sends it back up
    vx = (x / 16 - paddle - WIDE / 2) * 2 + (random() & 3) - 1;     // the nearer the end, the flatter
  }
  if (y > 95 * 16) { for (int i = 0; i < 30; i++) wait(); serve(); }                  // missed
  box(x / 16, y / 16, 2, 2, BALL);                // where the ball is now
}

int main() {
  idle = 200;
  start();
  for (;;) {
    wait();                                       // the next video frame
    if (keys) idle = 0; else idle++;
    move();
    fly();
    if (left == 0) { for (int i = 0; i < 60; i++) wait(); start(); }        // all gone, build a new wall
  }
}
