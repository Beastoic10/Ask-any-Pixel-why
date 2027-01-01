// RVFI view of the chip. Nothing in here computes a result: every value below is a pin or a
// net of the NAND netlist. Memory is unconstrained: in every cycle the instruction word and
// the data word are whatever the solver likes.
module rvfi_wrapper (
	input clock,
	input reset,
	`RVFI_OUTPUTS
);
	(* keep *) `rvformal_rand_reg [31:0] idata;
	(* keep *) `rvformal_rand_reg [31:0] rdata;

	(* keep *) wire [29:0] iaddr, next_pc;
	(* keep *) wire [31:0] daddr, wdata, rd_data, rs1, rs2;
	(* keep *) wire [3:0] wstrb;
	(* keep *) wire ren, trap, rd_we;
	wire [31:0] mul;
	wire [991:0] xregs;

	chip uut (
		.clock(clock), .reset(reset), .idata(idata), .rdata(rdata), .iaddr(iaddr), .daddr(daddr), .wdata(wdata), .wstrb(wstrb),
		.ren(ren), .trap(trap), .next_pc(next_pc), .rd_data(rd_data), .rd_we(rd_we), .rs1(rs1), .rs2(rs2), .mul(mul), .xregs(xregs)
	);

	// One instruction per clock until the first trap. After a trap the chip holds its program
	// counter and writes nothing (own check "freeze"), so it is treated as halted.
	reg halted = 0;
	reg [63:0] order = 0;
	always @(posedge clock) begin
		if (reset) begin
			halted <= 0;
			order <= 0;
		end else if (!halted) begin
			halted <= trap;
			order <= order + 1;
		end
	end

	wire [4:0] rd = rd_we ? idata[11:7] : 5'd0;
	assign rvfi_valid = !reset && !halted;
	assign rvfi_order = order;
	assign rvfi_insn = idata;
	assign rvfi_trap = trap;
	assign rvfi_halt = trap;
	assign rvfi_intr = 0;
	assign rvfi_mode = 3;
	assign rvfi_ixl = 1;
	assign rvfi_rs1_addr = idata[19:15];
	assign rvfi_rs2_addr = idata[24:20];
	assign rvfi_rs1_rdata = rs1;
	assign rvfi_rs2_rdata = rs2;
	assign rvfi_rd_addr = rd;
	assign rvfi_rd_wdata = rd != 0 ? rd_data : 32'd0;
	assign rvfi_pc_rdata = {iaddr, 2'b00};
	assign rvfi_pc_wdata = {next_pc, 2'b00};
	assign rvfi_mem_addr = {daddr[31:2], 2'b00};
	assign rvfi_mem_rmask = ren ? 4'b1111 : 4'b0000;
	assign rvfi_mem_wmask = wstrb;
	assign rvfi_mem_rdata = rdata;
	assign rvfi_mem_wdata = wdata;
endmodule
