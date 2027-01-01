ENTRY(_start)
SECTIONS { . = 0; .text.init : { *(.text.init) } .text : { *(.text) } . = ALIGN(0x1000); .tohost : { *(.tohost) } .data : { *(.data) *(.sdata) } .bss : { *(.bss) *(.sbss) } _end = .; }
