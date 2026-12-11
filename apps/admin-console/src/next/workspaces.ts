import type { Copy } from "./copy";
import type { IconName } from "./icons";

/**
 * RT-1717: the eight VNext workspaces (owner decision 2026-12-05, Concept D v2). A workspace is
 * offered to a person only when at least one of the console destinations it replaces is one that
 * person can already open today. The set of openable destinations comes from the existing nav
 * model (`tenantNav` / `navigatorNav`), computed by the composition layer, so VNext adds no
 * permission logic of its own: it renders what the current console already allows.
 */
export type WorkspaceId =
  | "today"
  | "sales"
  | "products"
  | "stock"
  | "books"
  | "network"
  | "insights"
  | "org";

/** The copy keys that hold a plain label (not a counted phrase). */
type LabelKey = { [K in keyof Copy]: Copy[K] extends string ? K : never }[keyof Copy];

export interface Workspace {
  readonly id: WorkspaceId;
  readonly icon: IconName;
  readonly label: LabelKey;
  /** 0 ungrouped top, 1 Operate, 2 Oversee, 3 footer (Organization). */
  readonly group: 0 | 1 | 2 | 3;
  /** Console destinations this workspace replaces; empty means always offered. */
  readonly replaces: readonly string[];
}

export const WORKSPACES: readonly Workspace[] = [
  { id: "today", icon: "today", label: "today", group: 0, replaces: [] },
  {
    id: "sales",
    icon: "receipt",
    label: "sales",
    group: 1,
    replaces: ["/sales", "/shift-closes", "/vouchers", "/offers", "/payer-accounts"],
  },
  {
    id: "products",
    icon: "tag",
    label: "products",
    group: 1,
    replaces: ["/catalog/products", "/catalog/brands", "/catalog/import", "/unknown-items"],
  },
  {
    id: "stock",
    icon: "box",
    label: "stock",
    group: 1,
    replaces: [
      "/inventory",
      "/inventory/redistribution",
      "/purchasing",
      "/stock-discrepancies",
      "/tracking",
    ],
  },
  {
    id: "books",
    icon: "scale",
    label: "books",
    group: 2,
    replaces: [
      "/books-cutover",
      "/erp-connection",
      "/product-reconciliation",
      "/sales-needing-repair",
      "/quarantined-sales",
    ],
  },
  {
    id: "network",
    icon: "store",
    label: "stores",
    group: 2,
    replaces: ["/stores", "/operators", "/devices"],
  },
  { id: "insights", icon: "chart", label: "insights", group: 2, replaces: ["/reports"] },
  { id: "org", icon: "gear", label: "organization", group: 3, replaces: ["/settings", "/audit"] },
];

export function workspaceById(id: string | undefined): Workspace | undefined {
  return WORKSPACES.find((w) => w.id === id);
}

/** Today is for everyone signed in; every other workspace needs one console destination it replaces. */
export function workspaceVisible(w: Workspace, allowedPaths: ReadonlySet<string>): boolean {
  return w.replaces.length === 0 || w.replaces.some((p) => allowedPaths.has(p));
}

export function visibleWorkspaces(allowedPaths: ReadonlySet<string>): Workspace[] {
  return WORKSPACES.filter((w) => workspaceVisible(w, allowedPaths));
}

/** The four workspaces the phone bottom bar pins; the rest live behind More. */
export const BOTTOM_IDS: readonly WorkspaceId[] = ["today", "sales", "products", "stock"];

export const NEXT_BASE = "/next";
export const workspacePath = (id: WorkspaceId): string =>
  id === "today" ? NEXT_BASE : `${NEXT_BASE}/${id}`;
