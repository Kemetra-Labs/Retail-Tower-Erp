/**
 * RT-1696 — the template helpers that Manager Catalog (`mcx-templates/1`) and Manager Shift
 * (`msh-templates/1`) share: an index of the pack's facts that turns a ref into a cited cell, and the
 * block builders. A template SELECTS, ORDERS and FORMATS pack facts; nothing here computes. Pure.
 */
import type { EvidencePack } from "../ports/model-provider.port";
import type { Tier0Block } from "./answer";

/** The pack's facts by ref, as the feature's cells. A missing fact throws: nothing is ever invented. */
export class PackFacts<F, C extends { readonly ref: string }> {
  private readonly factAt: (ref: string) => F | undefined;

  constructor(
    private readonly pack: EvidencePack,
    indexOf: (pack: EvidencePack) => (ref: string) => F | undefined,
    private readonly cellOf: (ref: string, fact: F) => C,
  ) {
    this.factAt = indexOf(pack);
  }

  has(ref: string): boolean {
    return this.factAt(ref) !== undefined;
  }

  cell(ref: string): C {
    const fact = this.factAt(ref);
    if (fact === undefined) throw new Error(`pack has no fact ${ref}`);
    return this.cellOf(ref, fact);
  }

  /** The distinct captures of `pattern` (group 1) over the pack's refs, in pack order. */
  keys(pattern: RegExp): string[] {
    return [...new Set(this.pack.items.map((item) => pattern.exec(item.ref)?.[1]).filter((k): k is string => k !== undefined))];
  }
}

/** `text` as a literal inside a RegExp. */
export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const tableBlock = <C extends { readonly ref: string }>(columns: readonly string[], rows: readonly (readonly C[])[]): Tier0Block<C> => ({ type: "table", columns, rows });

/** A keyed statement whose slots cite the cells' refs. */
export const statementBlock = <C extends { readonly ref: string }>(key: string, slots: Readonly<Record<string, C>> = {}): Tier0Block<C> => ({
  type: "statement",
  key,
  slots: Object.fromEntries(Object.entries(slots).map(([name, c]) => [name, { ref: c.ref }])),
});

export const presentBlocks = <B>(blocks: readonly (B | null)[]): B[] => blocks.filter((b): b is B => b !== null);
