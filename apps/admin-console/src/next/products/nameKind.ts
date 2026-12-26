import type { NameNs, NameWriteOutcome } from "@/catalog-core/nameWrite";
import type { NameWords, ProductsCopy } from "./copy";
import type { PanelValues } from "./namesLogic";

/** What the shared name list needs to know about one of its two kinds, brands or categories. */

export interface NameRow {
  id: string;
  name: string;
  updatedAt: string;
}

export interface NameListRead {
  rows: readonly NameRow[];
  isLoading: boolean;
  failed: boolean;
  failure?: { kind: string; requestId?: string };
  retry: () => void;
}

interface NameWrites {
  pending: boolean;
  create: (name: string) => Promise<NameWriteOutcome>;
  rename: (input: {
    id: string;
    name: string;
    expectedUpdatedAt: string;
  }) => Promise<NameWriteOutcome>;
  /** Absent when the contract has no retire (brands). */
  retire?: (input: { id: string; expectedUpdatedAt: string }) => Promise<NameWriteOutcome>;
}

export interface NameKind {
  ns: NameNs;
  panels: PanelValues;
  /** The DOM id stem of the view's focus targets. */
  dom: string;
  title: (c: ProductsCopy) => string;
  words: (c: ProductsCopy) => NameWords;
  listKey: (tenantId: string) => readonly unknown[];
  /** Hooks: a view is mounted with one kind for its whole life. */
  useList: (tenantId: string | null) => NameListRead;
  useWrites: (tenantId: string) => NameWrites;
  useCanManage: (role: string | null) => boolean;
  productsPath: (id: string) => string;
}

export const rowById = (rows: readonly NameRow[], id: string | null): NameRow | undefined => {
  if (id === null) return undefined;
  const wanted = id.toLowerCase();
  return rows.find((r) => r.id.toLowerCase() === wanted);
};
