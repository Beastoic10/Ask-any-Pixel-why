// The official riscv-tests, run bare: this chip has no CSRs or privilege modes, so the only
// change from env/p is that the start-up code skips them. PASS and FAIL are untouched: each
// ends in ecall with the verdict in gp, and ecall freezes the chip, where the host reads gp.
#ifndef BECAUSE_RISCV_TEST_H
#define BECAUSE_RISCV_TEST_H
#include "../../third_party/riscv-tests/env/p/riscv_test.h"
#undef RVTEST_CODE_BEGIN
#define RVTEST_CODE_BEGIN                                                 \
        .section .text.init;                                              \
        .globl _start;                                                    \
_start: INIT_XREG;                                                        \
        init;
#endif
