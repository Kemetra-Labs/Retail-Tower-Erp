/**
 * RT-1849: the ref helpers every Tier-0 Ask/Explain answer shares (Manager Sales RT-1541, Manager
 * Shift RT-1849). Pure, no React, no arithmetic: a figure is only selected by its ref, never
 * computed. Untrusted text is only stripped of bidirectional control characters (X-5).
 */

/** The shape every answer cell and citation shares: a server evidence ref. */
export interface Reffed {
  ref: string;
}

/** A statement or a table of an answer, generic over its cell type. */
export type GenericBlock<C extends Reffed> =
  | { type: "statement"; key: string; slots: Record<string, Reffed> }
  | { type: "table"; columns: string[]; rows: C[][] };

const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Untrusted text shown as text: only the bidirectional control characters are removed (X-5). */
export function plainName(value: string): string {
  return value.replace(BIDI_CONTROLS, "");
}

/** 1-based citation number by ref, in the server's order. */
export function citationNumbers(citations: readonly Reffed[]): Map<string, number> {
  const numbers = new Map<string, number>();
  citations.forEach((c, i) => {
    if (!numbers.has(c.ref)) numbers.set(c.ref, i + 1);
  });
  return numbers;
}

/** The cell a ref names, from the answer's tables: how a statement slot finds its figure. */
export function figuresByRef<C extends Reffed>(blocks: readonly GenericBlock<C>[]): Map<string, C> {
  const figures = new Map<string, C>();
  for (const block of blocks) {
    if (block.type !== "table") continue;
    for (const row of block.rows) for (const cell of row) figures.set(cell.ref, cell);
  }
  return figures;
}
