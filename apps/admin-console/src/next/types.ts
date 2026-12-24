import type { ReactNode } from "react";

/**
 * RT-1717: what the composition layer (src/shell/NextArea.tsx) hands the VNext shell. `src/next`
 * imports only foundation folders (import-boundary rule), so everything that lives in a feature or
 * in the legacy shell (scope change with the unsaved-work guard, the store list, sign-out, the
 * support-session bar, the destinations a role may open) arrives through this one object. The shell
 * decides nothing about access: it renders what it is given.
 */
export interface ScopeStoreRow {
  readonly id: string;
  readonly name?: string;
  /** The store's IANA time zone, when the served store row carries one (RT-1806 S-B2). */
  readonly timezone?: string | null;
}

export interface ScopeStores {
  readonly rows: readonly ScopeStoreRow[];
  readonly state: "loading" | "ready" | "error";
  readonly retry: () => void;
}

export interface ScopeInfo {
  readonly storeId: string | null;
  readonly storeName: string | null;
  /** `tenant`: no active store, all-store access. `mine`: no active store, store-limited. `store`: a store is active. */
  readonly kind: "tenant" | "mine" | "store";
  /** The person's grant is `specific`; decides what "no active store" is called, even while a store is active. */
  readonly limited: boolean;
  /** The size of the server grant for a store-limited member; null otherwise (never guessed). */
  readonly accessCount: number | null;
}

export interface VNextAdapter {
  readonly userId: string | undefined;
  readonly userName: string;
  readonly userInitial: string;
  readonly roleLabel: string;
  readonly tenantName: string;
  /**
   * The scope (server truth from the active context). Null store = no active store: that reads as
   * "All stores" for a person with all-store access and as "My stores" for a store-limited member
   * (RT-1726 C5), whose every read is narrowed to their grant.
   */
  readonly scope: ScopeInfo;
  /**
   * Console destinations (paths) the role may open today, from the existing nav model. Workspaces
   * are offered from this set; nothing here widens access.
   */
  readonly allowedPaths: ReadonlySet<string>;
  /**
   * Every console destination the role can open (labels already translated), for the search
   * palette: it finds a screen that no VNext workspace has absorbed yet, so nothing becomes unreachable.
   */
  readonly destinations: ReadonlyArray<{ readonly label: string; readonly to: string }>;
  /** Called only while the scope popover is open, so the list loads on demand like the console. */
  readonly useStores: () => ScopeStores;
  /**
   * Confirms unsaved work first, then switches on the server (no optimistic update). Resolves true
   * when the scope changed, false when nothing did (same scope, or the person chose Stay).
   */
  readonly changeScope: (storeId: string | null) => Promise<boolean>;
  readonly signOut: () => Promise<void>;
  /** The legacy support-session bar, when a support session is open. */
  readonly supportBar: ReactNode;
  /** Rate limit / limited-access banners, rendered above the surface. */
  readonly banners: ReactNode;
  /**
   * RT-1729 (RT-1723 D3): the Manager Ask/Explain panel for the Sales workspace, built by composition
   * so `src/next` never imports `@/ai-manager-sales`. The workspace shows it on By day and By store
   * only, inside a card that hides when the mount renders nothing (not entitled, role refused).
   */
  readonly salesAsk: ReactNode;
  /**
   * RT-1850: the sync-doctor Ask panel for the Books Sync view, built by composition with the
   * page's store filter (`storeId` "" = every store of the caller; `valid` false for a malformed
   * filter), so `src/next` never imports `@/sale-sync`. Shown inside a card that hides when the
   * mount renders nothing. Optional: without it the view shows no card.
   */
  readonly booksAsk?: (filter: { storeId: string; valid: boolean }) => ReactNode;
  /**
   * RTV-56: the catalog quality Ask panel for the Products workspace (Catalog and Unmatched
   * barcodes), built by composition. Shown inside a slot that hides when the mount renders nothing.
   */
  readonly catalogAsk?: ReactNode;
  /**
   * RTV-56: the Shift & Cash Ask panel for the Sales workspace (By day), built by composition so
   * `src/next` never imports `@/shift-closes`. It shares the Sales Ask card.
   */
  readonly shiftAsk?: ReactNode;
  /**
   * RTV-64: the stock Ask panel for the Stock workspace (Low stock, Reorder and On hand), built by
   * composition with the store and the product the page shows (null where it shows neither). Shown
   * inside a slot that hides when the mount renders nothing.
   */
  readonly stockAsk?: (page: { storeId: string | null; productId: string | null }) => ReactNode;
  /**
   * RTV-67: the morning summary for Today, built by composition from the five Ask panels' own
   * questions. Shown inside a slot that hides when it renders nothing.
   */
  readonly briefing?: ReactNode;
  /**
   * RTV-78: the body of the Ask sheet, for the workspace that is open, built by composition from the
   * Ask panels this member has. Absent when there is none: then the top bar shows no Ask button.
   */
  readonly askAnywhere?: (workspace: string) => ReactNode;
  /** Wraps the routed surface (support-session expiry replaces the body). */
  readonly renderSurface: (surface: ReactNode) => ReactNode;
}
