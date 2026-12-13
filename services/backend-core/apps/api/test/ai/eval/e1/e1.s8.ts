/**
 * RT-848 — test-only helpers for the E1 S8 evidence-minimization characterization.
 *
 * Nothing here builds a second evaluator: packs come from the RT-648 `buildPack`,
 * provider requests from `observe`. These helpers only (a) normalize the refs a
 * captured `ModelRequest` carries into field paths, (b) state the field paths
 * E1-EP v1 (RT-647) currently approves, and (c) rebuild a case's pack over a
 * locally mutated, contract-invalid world for the schema-drift canaries.
 */
import type { EvidencePack } from "../../../../src/ai/ports/model-provider.port";
import { worldOf, type Materialized } from "./e1.cases";
import { buildPack, worldClient } from "./e1.pack-builder";
import type { Json, World } from "./e1.types";

/** Where an evidence item came from: one of the four reads, or the pack itself. */
export type Source = "consoleGetSale" | "consoleGetSaleSyncStatus" | "consoleGetSaleAuditTimeline" | "consoleListPostingBacklog" | "pack";

const REF = /^ev:([A-Za-z]+)(?:\/[^#]*)?#(\/.*)$/;

/**
 * `ev:consoleGetSale/<saleRef>#/returns/0/returnRef` → `consoleGetSale:/returns/*\/returnRef`.
 * Array indices become `*`, so one path stands for every row. An unparseable ref
 * is returned verbatim with a `?` prefix so it can never match the allowlist.
 */
export function normalizeRef(ref: string): string {
  const match = REF.exec(ref);
  if (match === null) return `?${ref}`;
  const [, source, pointer] = match as unknown as [string, string, string];
  return `${source}:${pointer.replace(/\/\d+(?=\/|$)/g, "/*")}`;
}

/** Every normalized path a captured pack carries. */
export function pathsOf(pack: EvidencePack): Set<string> {
  return new Set(pack.items.map((item) => normalizeRef(item.ref)));
}

/** Every scalar value a captured pack carries, as strings. */
export function valuesOf(pack: EvidencePack): string[] {
  return pack.items.flatMap((item) =>
    Object.entries(item.fields)
      .filter(([key]) => key === "value")
      .map(([, value]) => String(value)),
  );
}

const under = (source: Source, prefix: string, keys: readonly string[]): string[] => [
  ...(prefix === "" ? [] : [`${source}:${prefix}`]),
  ...keys.map((key) => `${source}:${prefix}/${key}`),
];

/**
 * E1-EP v1 as frozen by RT-647 (Confluence 42893382) and reviewed in the S8
 * preflight (Confluence 54231085 §2.2): R1 is an explicit projection; R1
 * `erpPosting`, R2 and R3 are allowed with ALL of their current contract
 * fields; R4 forwards the single matched backlog row. Pack-level fields are the
 * ten top-level keys the dataset spec pins. This list is the characterization
 * baseline: a path outside it is a finding, not something to silently add.
 */
export const E1_EP_V1_APPROVED_PATHS: ReadonlySet<string> = new Set<string>([
  // R1 consoleGetSale — explicit projection (pack builder `projectSale`).
  ...under("consoleGetSale", "/summary", [
    "saleRef", "storeRef", "saleNumber", "businessDate", "occurredAt", "receivedAt",
    "currencyCode", "posTotal", "syncStatus", "voided", "returnState", "erpPostingState",
  ]),
  "consoleGetSale:/storeTimezone",
  "consoleGetSale:/void",
  ...under("consoleGetSale", "/void", ["voidedAt", "voidBusinessDate", "approved"]),
  "consoleGetSale:/returns",
  ...under("consoleGetSale", "/returns/*", ["returnRef", "recordedAt", "businessDate"]),
  // R1 erpPosting — whole object allowed by E1-EP v1 (its current contract fields).
  ...under("consoleGetSale", "/erpPosting", ["sale", "saleDocumentRef", "reversal", "reversalDocumentRef"]),
  // R2 consoleGetSaleSyncStatus — identity; current SaleSyncStatus fields.
  ...under("consoleGetSaleSyncStatus", "", ["saleRef", "storeId", "syncStatus", "sourceSystem", "externalId", "processedAt", "deadLetter"]),
  ...under("consoleGetSaleSyncStatus", "/deadLetter", ["classification", "reasonCode", "retryCount", "quarantinedAt", "resolvedAt"]),
  // R3 consoleGetSaleAuditTimeline — identity; current SaleAuditTimeline fields.
  ...under("consoleGetSaleAuditTimeline", "", ["saleRef", "entries"]),
  ...under("consoleGetSaleAuditTimeline", "/entries/*", ["at", "event"]),
  // R4 consoleListPostingBacklog — the matched `sale_post` row only.
  ...under("consoleListPostingBacklog", "", [
    "postingStatusId", "kind", "sourceSystem", "externalId", "status", "rejectionClass", "deadLetteredAt",
  ]),
  // Pack-level fields.
  ...under("pack", "", [
    "schema_version", "pack_id", "question", "scope", "assembled_at", "max_read_skew_ms",
    "backlog_match", "untrusted_text", "known_gaps",
  ]),
  ...under("pack", "/question", ["lang", "text"]),
  ...under("pack", "/scope", ["tenant_ref", "actor_role", "actor_store_scope", "sale_ref"]),
  "pack:/scope/actor_store_scope/*",
  ...under("pack", "/backlog_match", ["status", "pages_walked", "page_size", "match_key", "posting_status_id"]),
  ...under("pack", "/backlog_match/match_key", ["kind", "sourceSystem", "externalId", "store_id"]),
  "pack:/untrusted_text/*",
  ...under("pack", "/untrusted_text/*", ["ref", "text"]),
  ...under("pack", "/known_gaps", ["S3", "S4", "S6", "S7", "F-4", "F-5", "posting_ts"]),
]);

/** Field paths of the raw R1 body that E1-EP v1 forbids (operator, device, tenders, receipt, money, lines). */
export const R1_FORBIDDEN_FIELDS: readonly string[] = [
  "summary.device", "summary.operator", "summary.syncStatusVersion", "lines", "lineOrder", "tenderState",
  "tenders", "changeGiven", "settledAt", "receiptNumber", "receiptHeader", "void.approverRole",
  "returns.returnTotal", "returns.lines", "erpPostingFailure",
];

type JsonObject = { [key: string]: Json };

function cloneObject(value: Json | null): JsonObject {
  return JSON.parse(JSON.stringify(value ?? {})) as JsonObject;
}

/** A contract-invalid canary field added to one place of a world. Synthetic only. */
export type CanaryTarget =
  | "r1.erpPosting" | "r1.root" | "r1.summary" | "r1.void" | "r1.return"
  | "r2.root" | "r2.deadLetter" | "r3.root" | "r3.entry" | "r4.row" | "r4.unmatched";

export const CANARY_KEY = "s8CanaryField";

/**
 * The world with one canary planted; returns null when the target is absent for this scenario.
 * `r4.row` plants on every backlog row; `r4.unmatched` only on rows that are NOT the
 * sale's own `sale_post` row (`ownExternalId`), so it must never be forwarded.
 */
export function plantCanary(world: World, target: CanaryTarget, value: string, ownExternalId = ""): World | null {
  const [read, where] = target.split(".") as ["r1" | "r2" | "r3" | "r4", string];
  if (read === "r4") {
    const pages = world.r4.map((page) => ({ ...page, body: page.body === null ? null : (cloneObject(page.body) as Json) }));
    const rows = pages.flatMap((page) => {
      const items = (page.body as JsonObject | null)?.["items"];
      return Array.isArray(items) ? (items as JsonObject[]) : [];
    });
    const isOwn = (row: JsonObject): boolean => row["kind"] === "sale_post" && row["externalId"] === ownExternalId;
    const hosts = where === "unmatched" ? rows.filter((row) => !isOwn(row)) : rows;
    if (hosts.length === 0) return null;
    for (const row of hosts) row[CANARY_KEY] = value;
    return { ...world, r4: pages };
  }
  const raw = world[read];
  if (raw.status !== 200 || raw.body === null) return null;
  const body = cloneObject(raw.body);
  const host =
    where === "root"
      ? body
      : where === "entry"
        ? ((body["entries"] as JsonObject[] | undefined)?.[0] ?? null)
        : where === "return"
          ? ((body["returns"] as JsonObject[] | undefined)?.[0] ?? null)
        : ((body[where] as JsonObject | null | undefined) ?? null);
  if (host === null || typeof host !== "object") return null;
  host[CANARY_KEY] = value;
  return { ...world, [read]: { status: 200, body } };
}

/** Rebuild a materialized case's pack over another world, with the same scope and question. */
export function rematerialize(m: Materialized, world: World): Materialized {
  const { pack } = m;
  const { pack: rebuilt, readLog } = buildPack(worldClient(world), {
    caseNo: m.c.scenario.n,
    packId: pack.pack_id,
    lang: pack.question.lang,
    question: pack.question.text,
    tenantRef: pack.scope.tenant_ref,
    actorRole: pack.scope.actor_role,
    actorStoreScope: pack.scope.actor_store_scope,
    saleRef: pack.scope.sale_ref,
  });
  return { ...m, pack: rebuilt, readLog };
}

/** The world a case was materialized from (re-exported for the canary specs). */
export { worldOf };
