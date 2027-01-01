// The Mandelbrot set, drawn point by point, closer each time. 24 bits after the point.

enum { MOST = 48 };                               // give up after this many steps
enum { CX = -12476274, CY = 2211669 };            // where it zooms in, in 2^-24ths

const byte paint[16] = { 0x92, 0x93, 0x94, 0x95, 0x86, 0x87, 0x88, 0x79, 0x4a, 0x4b, 0x4c, 0x3b, 0x3a, 0x29, 0x28, 0x17 };

int mul(int a, int b) {                           // multiply two numbers with a fraction
  int ah = a >> 12, al = a & 4095, bh = b >> 12, bl = b & 4095;
  return ah * bh + (ah * bl + al * bh >> 12);
}

int steps(int cr, int ci) {                       // how long does this point stay close to zero?
  int zr = 0, zi = 0, n = 0;
  while (n < MOST) {
    int rr = mul(zr, zr), ii = mul(zi, zi);
    if (rr + ii > 4 << 24) return n;              // it flew away after n steps
    zi = mul(zr, zi) * 2 + ci;
    zr = rr - ii + cr;
    n++;
  }
  return MOST;                                    // it stayed, so it belongs to the set
}

int main() {
  int scale = 400000;                             // the size of a pixel
  for (;;) {
    for (int j = 0; j < 96; j++) {
      for (int i = 0; i < 128; i++) {
        int n = steps(CX + (i - 64) * scale, CY + (j - 48) * scale);
        screen[j][i] = n == MOST ? 0 : paint[n & 15];       // colour by the number of steps
      }
      if (keys) scale = 640000;                   // any key starts over
    }
    for (int i = 0; i < 90; i++) wait();
    scale = scale * 5 / 8;                        // closer
    if (scale < 300) scale = 400000;
  }
}
