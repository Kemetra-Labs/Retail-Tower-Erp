/**
 * RT-1463 — every cross-module use of a SQL fragment, frozen (shrink-only, like the module-boundaries baseline).
 *
 * A fragment is SQL text one module exports so another module's statement can name its tables and still stay ONE
 * statement (owner decisions, RT-1463 comments 18321 and 18345). The module-boundaries scanner reads only string
 * literals, so it cannot see a table named inside an interpolated fragment: without this list such a read would be
 * invisible. This spec scans `apps/api/src` and `apps/worker/src` for every reference to a listed fragment outside
 * its owner and requires the set of `file :: fragment` pairs to equal `INVENTORY` exactly:
 *
 * - a new use fails until it is added here, reviewed and recorded on RT-1463;
 * - a removed use fails until its line is removed here (the list may only shrink, unless the owner approves);
 * - a moved file renames its line in the same PR.
 *
 * Docker-free: it reads source files only.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const PACKAGE_ROOT = join(__dirname, "..", "..", "..", "..", "..");
const TREES = ["apps/api/src", "apps/worker/src"];

/**
 * Each fragment and its owner: a directory or file under a source tree (uses inside it are not cross-module) or a
 * package (every use is listed). The tables each one names are in the comment.
 */
const FRAGMENTS: Readonly<Record<string, { readonly owner: string; readonly names: string }>> = {
  // RT-1463, sales (`sales/posting-sql.ts`)
  salesRelationSql: { owner: "sales", names: "sales" },
  saleLinesRelationSql: { owner: "sales", names: "sale_lines" },
  saleResponsibilityHoldSql: {
    owner: "sales",
    names:
      "sales, sale_responsibilities, sale_voids, sale_refunds, sale_returns, sale_credit_reversals; " +
      "payer_account (settlement)",
  },
  firstResponsibilityPayerRefSql: { owner: "sales", names: "sale_responsibilities; payer_account (settlement)" },
  // RT-1463, catalog (`catalog/product-sql.ts`; owner decision 18345). The owner is the whole `catalog` module since
  // the ERP sync code left it (PR 3b), so `catalog/index.ts` re-exporting it is not a cross-module use.
  tenantProductsRelationSql: { owner: "catalog", names: "tenant_products" },
  // RTV-147: what the item setup feed offers about a product.
  productIdentifiersJsonSql: { owner: "catalog", names: "product_aliases" },
  stockedUnitsJsonSql: { owner: "inventory", names: "stock_movements" },
  // Pre-existing (RT-451 S6), shared by the api and the worker through `@data-pulse-2/db`: listed so the posting
  // side's hidden reads are visible. Names tenant_products (catalog), tracking_identities, tracking_resolution_lines,
  // sale_line_findings (inventory) and erpnext_tracking_map.
  resolutionTrackingJoin: { owner: "packages/db", names: "see above" },
  resolutionTrackingSelect: { owner: "packages/db", names: "the select list of resolutionTrackingJoin" },
  // RT-1551, the worker's relation fragments (`apps/worker/src/<owner>/`; the worker cannot import `apps/api`, so
  // `salesRelationSql`, `saleLinesRelationSql` and `tenantProductsRelationSql` above also name its own copies).
  saleResponsibilitiesRelationSql: { owner: "sales", names: "sale_responsibilities" },
  saleVoidsRelationSql: { owner: "sales", names: "sale_voids" },
  saleRefundsRelationSql: { owner: "sales", names: "sale_refunds" },
  saleReturnsRelationSql: { owner: "sales", names: "sale_returns" },
  payerAccountRelationSql: { owner: "settlement", names: "payer_account" },
  stockMovementsRelationSql: { owner: "inventory", names: "stock_movements" },
  trackingIdentitiesRelationSql: { owner: "inventory", names: "tracking_identities" },
  tenantsRelationSql: { owner: "tenants", names: "tenants" },
  storesRelationSql: { owner: "stores", names: "stores" },
  outboxEventsRelationSql: { owner: "outbox", names: "outbox_events" },
};

/** The frozen inventory: `<file> :: <fragment>`, sorted. */
const INVENTORY = [
  "apps/api/src/erp-sync/books-cutover/books-cutover.store.ts :: salesRelationSql",
  "apps/api/src/erp-sync/erpnext-item-setup/item-setup.store.ts :: productIdentifiersJsonSql",
  "apps/api/src/erp-sync/erpnext-item-setup/item-setup.store.ts :: stockedUnitsJsonSql",
  "apps/api/src/erp-sync/erpnext-item-setup/item-setup.store.ts :: tenantProductsRelationSql",
  "apps/api/src/erp-sync/erpnext-posting/erpnext-posting.service.ts :: saleLinesRelationSql",
  "apps/api/src/erp-sync/erpnext-posting/erpnext-posting.service.ts :: saleResponsibilityHoldSql",
  "apps/api/src/erp-sync/erpnext-posting/erpnext-posting.service.ts :: salesRelationSql",
  "apps/api/src/erp-sync/erpnext-posting/waiting-sales.ts :: saleResponsibilityHoldSql",
  "apps/api/src/erp-sync/erpnext-posting/waiting-sales.ts :: salesRelationSql",
  "apps/api/src/erp-sync/erpnext-product-reconciliation/erpnext-product-reconciliation.service.ts :: tenantProductsRelationSql",
  "apps/api/src/erp-sync/erpnext-reconciliation/erpnext-reconciliation.service.ts :: tenantProductsRelationSql",
  "apps/api/src/erp-sync/erpnext-reconciliation/posting-resolution.writer.ts :: firstResponsibilityPayerRefSql",
  "apps/api/src/erp-sync/erpnext-reconciliation/posting-resolution.writer.ts :: resolutionTrackingJoin",
  "apps/api/src/erp-sync/erpnext-reconciliation/posting-resolution.writer.ts :: resolutionTrackingSelect",
  "apps/api/src/erp-sync/erpnext-reconciliation/posting-resolution.writer.ts :: saleLinesRelationSql",
  "apps/api/src/erp-sync/erpnext-stock-import/stock-import.ingest.ts :: tenantProductsRelationSql",
  "apps/worker/src/erp-sync/erpnext-posting/posting-intent-redrive.repository.ts :: outboxEventsRelationSql",
  "apps/worker/src/erp-sync/erpnext-posting/posting-intent-redrive.repository.ts :: saleRefundsRelationSql",
  "apps/worker/src/erp-sync/erpnext-posting/posting-intent-redrive.repository.ts :: saleReturnsRelationSql",
  "apps/worker/src/erp-sync/erpnext-posting/posting-intent-redrive.repository.ts :: saleVoidsRelationSql",
  "apps/worker/src/erp-sync/erpnext-posting/posting-intent-redrive.repository.ts :: salesRelationSql",
  "apps/worker/src/erp-sync/erpnext-posting/posting-requested.consumer.ts :: payerAccountRelationSql",
  "apps/worker/src/erp-sync/erpnext-posting/posting-requested.consumer.ts :: resolutionTrackingJoin",
  "apps/worker/src/erp-sync/erpnext-posting/posting-requested.consumer.ts :: resolutionTrackingSelect",
  "apps/worker/src/erp-sync/erpnext-posting/posting-requested.consumer.ts :: saleLinesRelationSql",
  "apps/worker/src/erp-sync/erpnext-posting/posting-requested.consumer.ts :: saleResponsibilitiesRelationSql",
  "apps/worker/src/erp-sync/erpnext-posting/posting-requested.consumer.ts :: salesRelationSql",
  "apps/worker/src/erp-sync/erpnext-product-reconciliation/product-reconciliation-run.processor.ts :: tenantProductsRelationSql",
  "apps/worker/src/erp-sync/erpnext-reconciliation/reconciliation-run.processor.ts :: stockMovementsRelationSql",
  "apps/worker/src/erp-sync/erpnext-reconciliation/stock-run-sweep.repository.ts :: storesRelationSql",
  "apps/worker/src/erp-sync/erpnext-reconciliation/stock-run-sweep.repository.ts :: tenantsRelationSql",
  "apps/worker/src/erp-sync/erpnext-reconciliation/tracking-grain-run.ts :: tenantProductsRelationSql",
  "apps/worker/src/erp-sync/erpnext-reconciliation/tracking-grain-run.ts :: trackingIdentitiesRelationSql",
  "apps/worker/src/erp-sync/posting-waiting-observation.ts :: salesRelationSql",
];

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return tsFiles(p);
    return e.isFile() && e.name.endsWith(".ts") ? [p] : [];
  });
}

function currentUses(): string[] {
  const uses: string[] = [];
  for (const tree of TREES) {
    for (const abs of tsFiles(join(PACKAGE_ROOT, tree))) {
      const rel = relative(PACKAGE_ROOT, abs).split("\\").join("/");
      const inTree = rel.slice(tree.length + 1);
      // An import or re-export counts as a use too, so an aliased import is still listed.
      const code = readFileSync(abs, "utf8");
      for (const [name, { owner }] of Object.entries(FRAGMENTS)) {
        if (inTree === owner || inTree.startsWith(`${owner}/`)) continue;
        if (new RegExp(`\\b${name}\\b`).test(code)) uses.push(`${rel} :: ${name}`);
      }
    }
  }
  return uses.sort();
}

describe("RT-1463 SQL fragment inventory", () => {
  it("lists every cross-module use of a SQL fragment, and nothing else", () => {
    expect(currentUses()).toEqual(INVENTORY);
  });

  it("the inventory is sorted and names only listed fragments", () => {
    expect([...INVENTORY].sort()).toEqual(INVENTORY);
    for (const line of INVENTORY) expect(Object.keys(FRAGMENTS)).toContain(line.split(" :: ")[1]);
  });
});
