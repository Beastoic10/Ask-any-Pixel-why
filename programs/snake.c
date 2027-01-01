// Snake. Steer with the arrow keys, or leave them alone and it steers itself.

enum { LEFT = 1, RIGHT = 2, UP = 4, DOWN = 8 };   // bits of keys
enum { W = 32, H = 22 };                          // the field, in squares
enum { FLOOR = 0x02, WALL = 0x06, FOOD = 0x1a, BODY = 0x68, HEAD = 0x6c, INK = 0x0d };

byte field[H][W];            // the colour of every square
byte px[1024], py[1024];     // the squares the snake is on, in a ring
int head, tail;              // its two ends in that ring
int x, y;                    // where the head is
int dx, dy;                  // which way it is going
int fx, fy;                  // where the food is
int want;                    // the arrow to follow at the next step
int grow, score, idle, seed = 7;

const int font[10] = { 0x7b6f, 0x2c97, 0x73e7, 0x73cf, 0x5bc9, 0x79cf, 0x79ef, 0x7249, 0x7bef, 0x7bcf };

void paint(int col, int row, int color) {         // colour one square
  field[row][col] = color;
  for (int j = 0; j < 4; j++)
    for (int i = 0; i < 4; i++)
      screen[8 + row * 4 + j][col * 4 + i] = color;
}

void digit(int n, int left) {                     // draw one digit of the score
  for (int j = 0; j < 5; j++)
    for (int i = 0; i < 3; i++)
      screen[1 + j][left + i] = font[n] >> (14 - j * 3 - i) & 1 ? INK : 0;
}

void show() {                                     // write the score
  digit(score / 10 % 10, 118);
  digit(score % 10, 122);
}

int open(int col, int row) {                      // may the snake go there?
  return field[row][col] == FLOOR || field[row][col] == FOOD;
}

int random() {
  seed = seed * 1103515245 + 12345;
  return seed >> 16 & 0x7fff;
}

void feed() {                                     // drop food on a free square
  do {
    fx = random() % W;
    fy = random() % H;
  } while (field[fy][fx] != FLOOR);
  paint(fx, fy, FOOD);
}

byte seen[H][W], stack[1400];
int room(int col, int row) {                      // how many squares can be reached from here?
  int n = 0, top = 0;
  for (int j = 0; j < H; j++) for (int i = 0; i < W; i++) seen[j][i] = !open(i, j);
  if (seen[row][col]) return 0;
  seen[row][col] = 1; stack[top++] = col; stack[top++] = row;
  while (top > 0 && n < head - tail + 8) {
    int r = stack[--top], c = stack[--top];
    n++;
    if (!seen[r][c - 1]) { seen[r][c - 1] = 1; stack[top++] = c - 1; stack[top++] = r; }
    if (!seen[r][c + 1]) { seen[r][c + 1] = 1; stack[top++] = c + 1; stack[top++] = r; }
    if (!seen[r - 1][c]) { seen[r - 1][c] = 1; stack[top++] = c; stack[top++] = r - 1; }
    if (!seen[r + 1][c]) { seen[r + 1][c] = 1; stack[top++] = c; stack[top++] = r + 1; }
  }
  return n;
}
int safe(int col, int row) { return room(col, row) > head - tail; }

int think() {                                     // nobody is steering, so look for the food
  if (fx < x && dx <= 0 && safe(x - 1, y)) return LEFT;    // the food is to the left
  if (fx > x && dx >= 0 && safe(x + 1, y)) return RIGHT;   // the food is to the right
  if (fy < y && dy <= 0 && safe(x, y - 1)) return UP;      // the food is higher up
  if (fy > y && dy >= 0 && safe(x, y + 1)) return DOWN;    // the food is lower down
  if (safe(x + dx, y + dy)) return 0;                      // the way ahead is clear
  if (safe(x + dy, y + dx)) return dy > 0 ? RIGHT : dy < 0 ? LEFT : dx > 0 ? DOWN : UP;
  if (safe(x - dy, y - dx)) return dy > 0 ? LEFT : dy < 0 ? RIGHT : dx > 0 ? UP : DOWN;
  if (open(x - 1, y)) return LEFT;                         // squeeze through any gap
  if (open(x + 1, y)) return RIGHT;
  if (open(x, y - 1)) return UP;
  return DOWN;
}

void steer() {
  if (want & LEFT && dx == 0) { dx = -1; dy = 0; }         // turn left
  else if (want & RIGHT && dx == 0) { dx = 1; dy = 0; }    // turn right
  else if (want & UP && dy == 0) { dx = 0; dy = -1; }      // turn up
  else if (want & DOWN && dy == 0) { dx = 0; dy = 1; }     // turn down
  want = 0;
}

void start() {                                    // a new game
  for (int j = 0; j < H; j++)
    for (int i = 0; i < W; i++)
      paint(i, j, i == 0 || j == 0 || i == W - 1 || j == H - 1 ? WALL : FLOOR);
  x = 8; y = 11; dx = 1; dy = 0;
  head = tail = score = want = 0; grow = 4;
  px[0] = x; py[0] = y;
  paint(x, y, HEAD);
  feed();
  show();
}

void step() {
  if (idle > 120) want = think();                 // two seconds without a key
  steer();
  if (!open(x + dx, y + dy)) {                    // it ran into something
    for (int i = 0; i < 90; i++) wait();
    start();
    return;
  }
  paint(x, y, BODY);                              // the neck, where the head was
  x += dx; y += dy;                               // the head moves one square
  if (x == fx && y == fy) { score++; grow += 3; show(); feed(); }   // it ate the food
  paint(x, y, HEAD);
  head++; px[head & 1023] = x; py[head & 1023] = y;
  if (grow > 0) grow--;                           // still growing, so the tail stays put
  else { paint(px[tail & 1023], py[tail & 1023], FLOOR); tail++; }  // the tail leaves this square
}

int main() {
  idle = 200;
  start();
  for (;;) {
    wait();                                       // the next video frame
    if (keys) { want = keys; idle = 0; } else idle++;
    if (ticks % 6 == 0) step();                   // ten steps a second
  }
}
