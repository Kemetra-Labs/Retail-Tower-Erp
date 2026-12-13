/**
 * RT-1817 — the Manager Sales evidence pack (`msx-pack/1`) against an explicit field-path allowlist,
 * with forbidden-field canaries planted on the upstream reads.
 *
 * The pack is built by the REAL `ManagerSalesEvidenceBuilder` over the fake reads (`msx-fixtures`,
 * the real pure assemblers), for every template × store selection × comparison the request schema
 * accepts. Each read's response gets a contract-invalid canary field under EVERY object it holds;
 * none may reach the pack, nor may the tenant id, the user id or the correlation id. The allowlist
 * is tight: every path in it is observed. Today the pack is rendered deterministically (Tier 0) and
 * never sent to a provider; this pins it before any model route could consume it.
 */
import { MSX_FEATURE_ID, MSX_TEMPLATE_IDS } from "../../../src/ai/manager-sales/msx.constants";
import { ManagerSalesEvidenceBuilder } from "../../../src/ai/manager-sales/msx.evidence";
import { parseRef } from "../../../src/ai/manager-sales/msx.figures";
import { salesRunParams } from "../../../src/ai/manager-sales/msx.params";
import { ManagerSalesExplainRequestSchema } from "../../../src/ai/manager-sales/msx.request";
import type { EvidencePack } from "../../../src/ai/ports/model-provider.port";
import { evidencePaths, leakedCanaries, unapprovedPaths, unobservedPaths, withCanaryEverywhere } from "../_support/evidence-allowlist";
import { fakeReads, ownerCtx, STORE_A1, STORE_A2, STORE_A3, TENANT_A, USER_ID, type FakeReads } from "./__support__/msx-fixtures";

const CANARY_KEY = "s8CanaryField";
const CANARY = "RT-1817-MSX-READ-CANARY";
const CORRELATION = "corr-canary-msx-7c2a";
const WEEK = { from: "2026-11-08", to: "2026-11-14" };

/** `ss:<uuid>:2026-11-09:receivedSales.total:EGP` → `ss:<store>:<date>:receivedSales.total:<cur>`. */
function normalizeSalesRef(ref: string): string {
  if (ref === "pack.meta" || ref.startsWith("src.")) return ref;
  const parsed = parseRef(ref);
  if (parsed === null) return `?${ref}`;
  const prefix = ref.split(":")[0]!;
  const subject = parsed.subject === "scope" ? "scope" : "<store>";
  const range = parsed.range === "range" ? "range" : "<date>";
  return [prefix, subject, range, parsed.metric, ...(parsed.currency === undefined ? [] : ["<cur>"])].join(":");
}

const META_FIELDS = [
  "packVersion", "featureId", "templateId", "templateVersion", "matchVersion", "scopeMode", "storeRefs", "periodFrom",
  "periodTo", "dayCount", "dates", "rankingCurrency", "currencies", "latestCurrentDate", "compare", "baselineFrom",
  "baselineTo", "baselineDayCount", "notices", "declined", "gaps", "sources", "moneyUnit", "ratioUnit", "countUnit",
];
const SRC_FIELDS = ["route", "operationId", "contractVersion", "asOf", "completeness", "scope", "from", "to", "storeCount"];
const FIGURE_FIELDS = ["value", "unit", "metric", "currency"];

const kpis = (prefix: string, names: readonly string[], kinds: readonly string[]): string[] =>
  names.flatMap((name) => kinds.map((kind) => `${prefix}:${name}.${kind}:<cur>`));
const ALL_KPIS = ["receivedSales", "voids", "returns", "legacyRefunds"];

/** The figure refs (normalized) the eleven templates state: each a named field of one read. */
const FIGURE_REFS: readonly string[] = [
  // ss — the sales summary over the selected range (scope or one store; whole range or one day).
  ...kpis("ss:scope:range", ALL_KPIS, ["total", "count"]),
  ...kpis("ss:<store>:range", ALL_KPIS, ["total", "count"]),
  ...kpis("ss:scope:<date>", ["receivedSales"], ["total", "count"]),
  ...kpis("ss:<store>:<date>", ["receivedSales"], ["total", "count"]),
  "ss:scope:<date>:businessDate",
  "ss:<store>:<date>:businessDate",
  "ss:<store>:range:currentBusinessDate",
  // ss.baseline — the summary of the previous period (T-06 scope, T-07).
  ...kpis("ss.baseline:scope:range", ["receivedSales", "voids", "returns"], ["total"]),
  ...kpis("ss.baseline:<store>:range", ["voids", "returns"], ["total"]),
  // sbs — the sales by store (ranking per store, and three scope facts).
  "sbs:<store>:range:storeName",
  "sbs:<store>:range:currentBusinessDate",
  "sbs:<store>:range:ranking.rank",
  "sbs:<store>:range:ranking.total:<cur>",
  "sbs:<store>:range:ranking.count:<cur>",
  "sbs:<store>:range:ranking.share",
  "sbs:<store>:range:ranking.averageSale:<cur>",
  "sbs:<store>:range:ranking.baselineTotal:<cur>",
  "sbs:<store>:range:ranking.deltaRatio",
  "sbs:<store>:range:ranking.bestDay.businessDate",
  "sbs:<store>:range:ranking.bestDay.total:<cur>",
  "sbs:scope:range:rankable",
  "sbs:scope:range:storesWithoutSales",
  "sbs:scope:range:receivedSales.total:<cur>",
];

const withFields = (ref: string, fields: readonly string[]): string[] => [ref, ...fields.map((f) => `${ref}.${f}`)];

const MSX_PACK_PATHS: ReadonlySet<string> = new Set([
  ...withFields("pack.meta", META_FIELDS),
  ...["src.ss", "src.sbs", "src.ss.baseline"].flatMap((ref) => withFields(ref, SRC_FIELDS)),
  ...FIGURE_REFS.flatMap((ref) => withFields(ref, FIGURE_FIELDS)),
]);

/** The fake reads, each response carrying the canary field under every object it holds. */
function cannedReads(): FakeReads {
  const reads = fakeReads();
  return {
    calls: reads.calls,
    summary: { summary: async (input) => withCanaryEverywhere(await reads.summary.summary(input), CANARY_KEY, CANARY) },
    byStore: { byStore: async (input) => withCanaryEverywhere(await reads.byStore.byStore(input), CANARY_KEY, CANARY) },
  };
}

interface Built {
  readonly label: string;
  readonly pack: EvidencePack;
  readonly planted: boolean;
}

async function buildAll(): Promise<Built[]> {
  const built: Built[] = [];
  const selections = [[], [STORE_A1], [STORE_A1, STORE_A2], [STORE_A1, STORE_A2, STORE_A3]];
  for (const templateId of MSX_TEMPLATE_IDS) {
    for (const storeIds of selections) {
      for (const compare of ["none", "previous_period"] as const) {
        const parsed = ManagerSalesExplainRequestSchema.safeParse({ templateId, storeIds, ...WEEK, currency: "EGP", compare, locale: "en" });
        if (!parsed.success) continue;
        const params = salesRunParams(parsed.data);
        if (params.intent.kind !== "template") continue;
        const reads = cannedReads();
        const builder = new ManagerSalesEvidenceBuilder(reads.summary as never, reads.byStore as never);
        const pack = await builder.build({ ctx: ownerCtx(), featureId: MSX_FEATURE_ID, storeIds, correlationId: CORRELATION, params });
        const served = [...reads.calls.summary, ...reads.calls.byStore].length > 0;
        built.push({ label: `${templateId}/${storeIds.length}/${compare}`, pack, planted: served });
      }
    }
  }
  return built;
}

let packs: Built[] = [];

beforeAll(async () => {
  packs = await buildAll();
});

const pathsOf = (pack: EvidencePack): Set<string> => evidencePaths(pack, { normalizeRef: normalizeSalesRef, withFields: true });

describe("RT-1817 Manager Sales evidence pack — field-path allowlist and read canaries", () => {
  it("builds a pack for every template, over reads that really carried the canary (not vacuous)", () => {
    expect(new Set(packs.map((p) => p.label.split("/")[0])).size).toBe(MSX_TEMPLATE_IDS.length);
    for (const p of packs) expect({ label: p.label, planted: p.planted, items: p.pack.items.length > 0 }).toEqual({ label: p.label, planted: true, items: true });
  });

  it("carries only allowlisted field paths", () => {
    for (const p of packs) expect({ label: p.label, extra: unapprovedPaths(pathsOf(p.pack), MSX_PACK_PATHS) }).toEqual({ label: p.label, extra: [] });
  });

  it("the allowlist is tight: every allowlisted path is observed", () => {
    expect(unobservedPaths(packs.flatMap((p) => [...pathsOf(p.pack)]), MSX_PACK_PATHS)).toEqual([]);
  });

  it("no read canary, tenant id, user id or correlation id reaches any pack", () => {
    for (const p of packs) {
      expect({ label: p.label, leaked: leakedCanaries(p.pack, [CANARY, CANARY_KEY, TENANT_A, USER_ID, CORRELATION]) }).toEqual({ label: p.label, leaked: [] });
    }
  });
});
