// A cover point becomes an assertion that it never happens; the run must then find it happening.
(* techmap_celltype = "$cover" *)
module cover_to_assert (A, EN);
	input A, EN;
	\$assert _TECHMAP_REPLACE_ (.A(!A), .EN(EN));
endmodule
