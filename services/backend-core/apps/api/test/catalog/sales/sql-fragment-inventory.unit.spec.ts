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
 * Each fragment and its owner: a directory under a source tree (uses inside it are not cross-module) or a package
 * (every use is listed). The tables each one names are in the comment.
 */
const FRAGMENTS: Readonly<Record<string, { readonly owner: string; readonly names: string }>> = {
  // RT-1463, sales (`catalog/sales/posting-sql.ts`)
  salesRelationSql: { owner: "catalog/sales", names: "sales" },
  saleLinesRelationSql: { owner: "catalog/sales", names: "sale_lines" },
  saleResponsibilityHoldSql: {
    owner: "catalog/sales",
    names: "sales, sale_responsibilities, sale_voids, sale_refunds, sale_returns; payer_account (settlement)",
  },
  firstResponsibilityPayerRefSql: { owner: "catalog/sales", names: "sale_responsibilities; payer_account (settlement)" },
  // Pre-existing (RT-451 S6), shared by the api and the worker through `@data-pulse-2/db`: listed so the posting
  // side's hidden reads are visible. Names tenant_products (catalog), tracking_identities, tracking_resolution_lines,
  // sale_line_findings (inventory) and erpnext_tracking_map.
  resolutionTrackingJoin: { owner: "packages/db", names: "see above" },
  resolutionTrackingSelect: { owner: "packages/db", names: "the select list of resolutionTrackingJoin" },
};

/** The frozen inventory: `<file> :: <fragment>`, sorted. */
const INVENTORY = [
  "apps/api/src/catalog/erpnext-posting/erpnext-posting.service.ts :: saleLinesRelationSql",
  "apps/api/src/catalog/erpnext-posting/erpnext-posting.service.ts :: saleResponsibilityHoldSql",
  "apps/api/src/catalog/erpnext-posting/erpnext-posting.service.ts :: salesRelationSql",
  "apps/api/src/catalog/erpnext-reconciliation/posting-resolution.writer.ts :: firstResponsibilityPayerRefSql",
  "apps/api/src/catalog/erpnext-reconciliation/posting-resolution.writer.ts :: resolutionTrackingJoin",
  "apps/api/src/catalog/erpnext-reconciliation/posting-resolution.writer.ts :: resolutionTrackingSelect",
  "apps/api/src/catalog/erpnext-reconciliation/posting-resolution.writer.ts :: saleLinesRelationSql",
  "apps/worker/src/erpnext-posting/posting-requested.consumer.ts :: resolutionTrackingJoin",
  "apps/worker/src/erpnext-posting/posting-requested.consumer.ts :: resolutionTrackingSelect",
];

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return tsFiles(p);
    return e.isFile() && e.name.endsWith(".ts") ? [p] : [];
  });
}

/** The source without its import and re-export statements: a reference there is not a use. */
const withoutImports = (source: string): string =>
  source.replace(/^\s*(import|export)\s[^;]*?\sfrom\s+["'][^"']+["'];?/gms, "");

function currentUses(): string[] {
  const uses: string[] = [];
  for (const tree of TREES) {
    for (const abs of tsFiles(join(PACKAGE_ROOT, tree))) {
      const rel = relative(PACKAGE_ROOT, abs).split("\\").join("/");
      const inTree = rel.slice(tree.length + 1);
      const code = withoutImports(readFileSync(abs, "utf8"));
      for (const [name, { owner }] of Object.entries(FRAGMENTS)) {
        if (inTree.startsWith(`${owner}/`)) continue;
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
