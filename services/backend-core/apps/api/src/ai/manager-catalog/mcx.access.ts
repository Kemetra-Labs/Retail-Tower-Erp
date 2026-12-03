/**
 * RT-1689 — who may read which catalog source (amendment §1, the roles of the source reads) and the
 * cleanup-candidate Console links (§6). Pure.
 *
 *   imports         owner, tenant_admin                 (the catalog-import read roles)
 *   unknown_items   owner, tenant_admin, store_manager  (store-scoped by RLS)
 *   reconciliation  owner, tenant_admin                 (the product-reconciliation read roles)
 *
 * A link is a Console route a human opens, never an API action, and it is offered only when the
 * caller's role can open that screen.
 */
import type { McxLinkScreen, McxRole, McxTemplateId, McxWriteSubject } from "./mcx.constants";
import type { PackLink } from "./mcx.pack";
import { linkRef } from "./mcx.refs";

export type McxSource = "imports" | "unknown_items" | "reconciliation";

const SOURCE_ROLES: Readonly<Record<McxSource, readonly McxRole[]>> = {
  imports: ["owner", "tenant_admin"],
  unknown_items: ["owner", "tenant_admin", "store_manager"],
  reconciliation: ["owner", "tenant_admin"],
};

export const canRead = (role: McxRole, source: McxSource): boolean => SOURCE_ROLES[source].includes(role);

/** The source of each data template; C-08 / C-09 take theirs from the request context. */
export const TEMPLATE_SOURCE: Readonly<Partial<Record<McxTemplateId, McxSource>>> = {
  "C-01": "imports",
  "C-02": "imports",
  "C-03": "unknown_items",
  "C-04": "unknown_items",
  "C-05": "unknown_items",
  "C-06": "reconciliation",
  "C-07": "reconciliation",
};

/** The context of C-08 (freshness) and C-09 (where to fix): a batch, a run, else the unknown-items queue. */
export function contextSources(context: { readonly batchId?: string | undefined; readonly runId?: string | undefined }): McxSource[] {
  const sources: McxSource[] = [];
  if (context.batchId !== undefined) sources.push("imports");
  if (context.runId !== undefined) sources.push("reconciliation");
  return sources.length > 0 ? sources : ["unknown_items"];
}

const SCREEN_SOURCE: Readonly<Record<McxLinkScreen, McxSource>> = {
  import_errors: "imports",
  import_review: "imports",
  unknown_items: "unknown_items",
  recon_backlog: "reconciliation",
  recon_run: "reconciliation",
};

/** The link of a screen, or null when the role cannot open it or the screen needs an id the context lacks. */
export function linkFor(role: McxRole, screen: McxLinkScreen, ids: { readonly batchId?: string | null; readonly runId?: string | null } = {}): PackLink | null {
  if (!canRead(role, SCREEN_SOURCE[screen])) return null;
  const at = (param: string, route: string): PackLink => ({ ref: linkRef(screen, param), screen, route, labelKey: `mcx.link.${screen}` });
  switch (screen) {
    case "import_errors":
      return ids.batchId ? at(ids.batchId, `/catalog/import/${ids.batchId}/validate?status=error`) : null;
    case "import_review":
      return ids.batchId ? at(ids.batchId, `/catalog/import/${ids.batchId}/review`) : null;
    case "unknown_items":
      return at("all", "/unknown-items");
    case "recon_backlog":
      return at("all", "/product-reconciliation");
    case "recon_run":
      return ids.runId ? at(ids.runId, `/product-reconciliation/runs/${ids.runId}`) : null;
  }
}

/** The screens where a human does what a write request asked for (no screen for a merge). */
const WRITE_SCREENS: Readonly<Record<McxWriteSubject, readonly McxLinkScreen[]>> = {
  link: ["unknown_items"],
  create_product: ["unknown_items"],
  dismiss: ["unknown_items"],
  reassign_identifier: ["unknown_items"],
  resolve_row: ["import_review"],
  publish_import: ["import_review"],
  merge: [],
  erpnext_item_change: ["recon_backlog"],
  repair_mapping: ["recon_backlog"],
  run_reconciliation: ["recon_backlog"],
};

/** The links of a `catalog_write_not_supported` refusal: the screens of the subject the role can open. */
export function writeLinks(role: McxRole, subject: McxWriteSubject, ids: { readonly batchId?: string | null }): PackLink[] {
  return WRITE_SCREENS[subject].map((screen) => linkFor(role, screen, ids)).filter((l): l is PackLink => l !== null);
}
