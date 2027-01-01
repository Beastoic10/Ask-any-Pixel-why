// The unbounded half of the proof. Step 0 starts in an ARBITRARY state (any program counter,
// any register contents) with arbitrary pins; the assertions pin down every output that matters
// and the complete next state. Induction over clock cycles does the rest, so nothing here is
// limited to a number of steps. The instruction semantics are riscv-formal's own models
// (rvfi_isa_rv32i), given the register values the specification would read.
module anystate (input clock);
	rand reg reset;
	rand reg [31:0] idata, rdata;
	rand const reg [4:0] r;                     // any register

	wire [29:0] iaddr, next_pc;
	wire [31:0] daddr, wdata, rd_data, rs1, rs2, mul;
	wire [3:0] wstrb;
	wire ren, trap, rd_we;
	wire [991:0] xregs;
	chip uut (
		.clock(clock), .reset(reset), .idata(idata), .rdata(rdata), .iaddr(iaddr), .daddr(daddr), .wdata(wdata), .wstrb(wstrb),
		.ren(ren), .trap(trap), .next_pc(next_pc), .rd_data(rd_data), .rd_we(rd_we), .rs1(rs1), .rs2(rs2), .mul(mul), .xregs(xregs)
	);

	// architectural state as the specification sees it
	wire [1023:0] x = {xregs, 32'd0};
	wire [31:0] pc = {iaddr, 2'b00};
	wire [31:0] x_rs1 = x[32*idata[19:15] +: 32], x_rs2 = x[32*idata[24:20] +: 32], x_r = x[32*r +: 32];

	wire ok, spec_trap;
	wire [4:0] spec_rs1_addr, spec_rs2_addr, spec_rd_addr;
	wire [31:0] spec_rd_wdata, spec_pc_wdata, spec_mem_addr, spec_mem_wdata;
	wire [3:0] spec_mem_rmask, spec_mem_wmask;
	rvfi_isa_rv32i spec (
		.rvfi_valid(1'b1), .rvfi_insn(idata), .rvfi_pc_rdata(pc), .rvfi_rs1_rdata(x_rs1), .rvfi_rs2_rdata(x_rs2), .rvfi_mem_rdata(rdata),
		.spec_valid(ok), .spec_trap(spec_trap), .spec_rs1_addr(spec_rs1_addr), .spec_rs2_addr(spec_rs2_addr), .spec_rd_addr(spec_rd_addr),
		.spec_rd_wdata(spec_rd_wdata), .spec_pc_wdata(spec_pc_wdata), .spec_mem_addr(spec_mem_addr), .spec_mem_rmask(spec_mem_rmask),
		.spec_mem_wmask(spec_mem_wmask), .spec_mem_wdata(spec_mem_wdata)
	);
	// the two things rvfi_isa_rv32i does not model
	wire is_fence = idata[6:0] == 7'b0001111 && idata[14:12] == 3'b000;
	wire is_mul = idata[6:0] == 7'b0110011 && idata[31:25] == 7'b0000001 && !idata[14];
	wire legal = (ok && !spec_trap) || is_fence || is_mul;
	wire [4:0] wa = rd_we ? idata[11:7] : 5'd0;

	// what was going on one clock earlier
	reg started = 0, q_reset, q_trap;
	reg [4:0] q_wa;
	reg [31:0] q_x, q_rd, q_pc;
	reg [29:0] q_next;
	always @(posedge clock) begin
		started <= 1; q_reset <= reset; q_trap <= trap; q_wa <= wa; q_x <= x_r; q_rd <= rd_data; q_pc <= pc; q_next <= next_pc;
	end

	always @* begin
		if (!started && !reset) begin
`ifdef PART_RESULT
			// every RV32I instruction does what its model says
			if (ok && !spec_trap) begin
				assert (wa == spec_rd_addr);
				if (spec_rd_addr != 0) assert (rd_data == spec_rd_wdata);
			end
`endif
`ifdef PART_PC
			if (ok && !spec_trap) assert ({next_pc, 2'b00} == spec_pc_wdata);
			if (is_fence || is_mul) assert ({next_pc, 2'b00} == pc + 4);
`endif
`ifdef PART_MEMORY
			if (ok && !spec_trap) begin
				assert (wstrb == spec_mem_wmask);
				assert (ren == |spec_mem_rmask);
				if (spec_mem_wmask || spec_mem_rmask) assert ({daddr[31:2], 2'b00} == spec_mem_addr);
				if (spec_mem_wmask[0]) assert (wdata[7:0] == spec_mem_wdata[7:0]);
				if (spec_mem_wmask[1]) assert (wdata[15:8] == spec_mem_wdata[15:8]);
				if (spec_mem_wmask[2]) assert (wdata[23:16] == spec_mem_wdata[23:16]);
				if (spec_mem_wmask[3]) assert (wdata[31:24] == spec_mem_wdata[31:24]);
			end else begin
				assert (wstrb == 0); assert (!ren);
			end
`endif
`ifdef PART_DECODE
			// all 2^32 encodings: whatever is not a legal instruction traps and writes nothing
			assert (trap == !legal);
			if (!legal || is_fence) assert (wa == 0);
			if (is_mul) assert (wa == idata[11:7]);
`endif
`ifdef PART_READ
			assert (rs1 == x_rs1);
			assert (rs2 == x_rs2);
`endif
`ifdef PART_MUL
			// the multiplier's output reaches the result bus (its value is proved by mul.py)
			if (is_mul) assert (rd_data == mul);
`endif
		end
`ifdef PART_DECODE
		if (!started && reset) begin assert (wstrb == 0); assert (!ren); assert (!trap); assert (!rd_we); assert (next_pc == 0); end
`endif
`ifdef PART_FREEZE
		// After a trap nothing moves. export.mjs checks that trap does not look at rdata, so the
		// same state and the same word trap again: wrapper.sv may call the chip halted.
		if (started && !$initstate && q_trap && !q_reset) begin
			assert (pc == q_pc);
			assert (x_r == q_x);
		end
`endif
`ifdef PART_COMMIT
		// the clock edge: the complete next state
		if (started && !$initstate) begin
			assert (x_r == (q_wa == r && r != 0 ? q_rd : q_x));
			assert (pc == (q_trap ? q_pc : {q_next, 2'b00}));
		end
`endif
	end
endmodule
