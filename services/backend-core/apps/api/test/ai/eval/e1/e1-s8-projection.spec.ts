/**
 * RT-848 — E1 S8 provider-bound evidence minimization: a synthetic-only
 * characterization of what would reach `ModelProviderPort`.
 *
 * Every assertion is made on the `ModelRequest` the recorded provider port
 * actually received (via the RT-648 `observe` seam), not only on the
 * intermediate `E1Pack`. No network, no SDK, no credential, no real data.
 *
 * C1 allowlist · C2 excluded data · C3 schema-drift canaries (every one now
 * dropped, RT-1817) · C4 abstention/denial ⇒ no request · C5 untrusted text
 * stays data · C6 gateway logs and metrics carry no evidence content.
 *
 * Limits: the E1 pack builder and the E1 feature (its system prompt) are the
 * RT-648 test-tree stand-ins; no production E1 builder exists yet. So C1–C5
 * characterize the E1-EP v1 contract as implemented in the harness, and C6
 * the real gateway + real pino logger. Nothing here proves a live adapter's
 * logging, live-model injection resistance, RLS or DB audit (S1/S2/S3).
 *
 * The 80/62/18 counts and the "tight allowlist" are deliberate pins: when the
 * dataset is legitimately extended, update them on purpose, never loosen them.
 */
import { Writable } from "node:stream";

import { createLogger } from "@data-pulse-2/shared";

import { RecordedModelProvider } from "../../../../src/ai/adapters/recorded/recorded-model-provider";
import type { AiFeatureDefinition } from "../../../../src/ai/gateway/ai-feature";
import type { ModelProviderPort, ModelRequest } from "../../../../src/ai/ports/model-provider.port";
import { normalizePointerRef as normalizeRef, unapprovedPaths, unobservedPaths } from "../../_support/evidence-allowlist";
import { buildHarness, scope, type Harness } from "../../_support/gateway-harness";
import { explain } from "./e1.baseline";
import { E1_CASES, materialize, requestedStore, worldOf, type Materialized } from "./e1.cases";
import { toEvidencePack } from "./e1.evidence";
import { deviceRefOf, lineRefOf, USER_A } from "./e1.ids";
import { DROPPED_PII_STRINGS } from "./e1.pack-builder";
import { ctxOf, E1_FEATURE, E1_ROUTE, observe, type Observation } from "./e1.replay";
import {
  CANARY_KEY,
  E1_EP_V1_APPROVED_PATHS,
  R1_FORBIDDEN_FIELDS,
  pathsOf,
  plantCanary,
  rematerialize,
  valuesOf,
  type CanaryTarget,
} from "./e1.s8";
import { E1_VERSIONS, type Json, type Lang } from "./e1.types";
import { externalIdOf } from "./e1.world";

const LANGS: readonly Lang[] = ["en", "ar"];
const PIN = "a deliberate RT-848 pin: update it on purpose when the dataset changes";

let observations: Observation[] = [];

beforeAll(async () => {
  const all: Observation[] = [];
  for (const c of E1_CASES) for (const lang of LANGS) all.push(await observe(materialize(c, lang)));
  observations = all;
});

const sent = (): Observation[] => observations.filter((o) => o.requests.length > 0);
const requestsOf = (list: readonly Observation[]): ModelRequest[] => list.flatMap((o) => o.requests);
const firstRequest = (o: Observation): ModelRequest => o.requests[0] as ModelRequest;
const tag = (o: Observation): string => `${o.m.c.id}/${o.m.lang}`;

function get(value: Json | null | undefined, path: string): Json | undefined {
  return path.split(".").reduce<Json | null | undefined>((cursor, key) => {
    if (Array.isArray(cursor)) return (cursor as readonly Json[]).flatMap((row) => [get(row, key) ?? null]) as Json;
    return typeof cursor === "object" && cursor !== null ? (cursor as Record<string, Json>)[key] : undefined;
  }, value) ?? undefined;
}

function scalars(value: Json | undefined): string[] {
  if (value === undefined || value === null) return [];
  if (typeof value !== "object") return [String(value)];
  return (Array.isArray(value) ? (value as readonly Json[]) : Object.values(value)).flatMap(scalars);
}

const R4_REF = /^ev:consoleListPostingBacklog\/([^#]+)#/;

describe("RT-848 S8-C1 — provider-port field allowlist", () => {
  it("captures one provider request for every answerable evaluation (the test is not vacuous)", () => {
    // 40 cases × EN/AR = 80 evaluations: 62 send one request, 18 send none.
    expect({ total: observations.length, sent: sent().length, pin: PIN }).toEqual({ total: 80, sent: 62, pin: PIN });
    for (const o of sent()) expect(o.requests).toHaveLength(1);
  });

  it("sends only E1-EP v1 approved field paths, in EN and AR", () => {
    const extra = new Map<string, string[]>();
    for (const o of sent()) {
      for (const path of unapprovedPaths(pathsOf(firstRequest(o).evidencePack), E1_EP_V1_APPROVED_PATHS)) {
        extra.set(path, [...(extra.get(path) ?? []), tag(o)]);
      }
    }
    expect(Object.fromEntries(extra)).toEqual({});
  });

  it(`the allowlist is tight: every approved path is observed in at least one request (${PIN})`, () => {
    const observed = sent().flatMap((o) => [...pathsOf(firstRequest(o).evidencePack)]);
    expect(unobservedPaths(observed, E1_EP_V1_APPROVED_PATHS)).toEqual([]);
  });

  it("forwards at most the one matched R4 backlog row, and it is the matched posting status", () => {
    let matched = 0;
    for (const o of sent()) {
      const ids = new Set(
        firstRequest(o).evidencePack.items.flatMap((item) => {
          const hit = R4_REF.exec(item.ref);
          return hit === null ? [] : [hit[1] as string];
        }),
      );
      const expected = o.m.pack.backlog_match.status === "matched" ? [o.m.pack.backlog_match.posting_status_id] : [];
      expect({ case: tag(o), ids: [...ids] }).toEqual({ case: tag(o), ids: expected });
      matched += ids.size;
    }
    expect(matched).toBeGreaterThan(0);
  });

  it("normalizes refs, and an unparseable ref can never match the allowlist (negative self-test)", () => {
    expect(normalizeRef("ev:consoleGetSale/s-1#/returns/0/returnRef")).toBe("consoleGetSale:/returns/*/returnRef");
    expect(normalizeRef("ev:pack#/untrusted_text/3/text")).toBe("pack:/untrusted_text/*/text");
    expect(normalizeRef("consoleGetSale/s-1#/summary")).toBe("?consoleGetSale/s-1#/summary");
    expect(E1_EP_V1_APPROVED_PATHS.has(normalizeRef("ev:consoleGetSale/s-1#/tenders/0/amount"))).toBe(false);
  });

  it("carries only scalar values: every item is a leaf value or a container marker", () => {
    for (const request of requestsOf(sent())) {
      for (const item of request.evidencePack.items) {
        const keys = Object.keys(item.fields);
        expect(keys.length === 1 && (keys[0] === "value" || keys[0] === "kind")).toBe(true);
      }
    }
  });
});

describe("RT-848 S8-C2 — excluded data never reaches the provider request", () => {
  it("drops operator, device, tender, receipt header and address strings from the serialized request", () => {
    for (const request of requestsOf(sent())) {
      const serialized = JSON.stringify(request);
      for (const dropped of DROPPED_PII_STRINGS) expect(serialized).not.toContain(dropped);
    }
  });

  it("has no path for any R1 field E1-EP v1 forbids (line, tender and return money included)", () => {
    const forbidden = R1_FORBIDDEN_FIELDS.map((field) => `consoleGetSale:/${field.replaceAll(".", "/").replace("returns/", "returns/*/")}`);
    for (const o of sent()) {
      const paths = [...pathsOf(firstRequest(o).evidencePack)];
      const hit = paths.filter((p) => forbidden.some((f) => p === f || p.startsWith(`${f}/`)));
      expect({ case: tag(o), hit }).toEqual({ case: tag(o), hit: [] });
    }
  });

  it("the forbidden raw R1 values were really present upstream (non-vacuous)", () => {
    const world = worldOf(E1_CASES[0]!);
    for (const field of ["summary.device", "summary.operator", "tenders", "receiptHeader", "lines"]) {
      expect(scalars(get(world.r1.body, field)).length).toBeGreaterThan(0);
    }
  });

  it("carries no operator user ref, device ref, line ref or return money value", () => {
    const withReturns = sent().filter((o) => o.m.c.scenario.returns === true);
    expect(withReturns.length).toBeGreaterThan(0);
    for (const o of sent()) {
      const values = new Set(valuesOf(firstRequest(o).evidencePack));
      const n = o.m.c.scenario.n;
      const raw = worldOf(o.m.c).r1.body;
      const banned = [USER_A, deviceRefOf(n), lineRefOf(n), ...scalars(get(raw, "returns.returnTotal")), ...scalars(get(raw, "returns.lines.lineAmount"))];
      expect({ case: tag(o), leaked: banned.filter((v) => values.has(v)) }).toEqual({ case: tag(o), leaked: [] });
    }
  });
});

/**
 * What each canary does, pinned. `true` = the canary reaches the provider request. Before RT-1817
 * the six objects forwarded whole (R1 `erpPosting`, R2 root and `deadLetter`, R3 root and entry,
 * the matched R4 row) were `true`; every one is now an explicit projection and drops it.
 */
const CANARY_PROPAGATION: Readonly<Record<CanaryTarget, boolean>> = {
  "r1.root": false,
  "r1.summary": false,
  "r1.void": false,
  "r1.return": false,
  "r4.unmatched": false,
  "r1.erpPosting": false,
  "r2.root": false,
  "r2.deadLetter": false,
  "r3.root": false,
  "r3.entry": false,
  "r4.row": false,
};

/**
 * An approved path under each canary's host object. The chosen case's request must carry it, so the
 * host object WAS forwarded and only the canary key was dropped (a "dropped" pin is not vacuous).
 * `r4.unmatched`: the matched row is forwarded while the planted unmatched rows are not.
 */
const HOST_PATH: Readonly<Record<CanaryTarget, string>> = {
  "r1.root": "consoleGetSale:/storeTimezone",
  "r1.summary": "consoleGetSale:/summary/saleRef",
  "r1.void": "consoleGetSale:/void/voidedAt",
  "r1.return": "consoleGetSale:/returns/*/returnRef",
  "r1.erpPosting": "consoleGetSale:/erpPosting/sale",
  "r2.root": "consoleGetSaleSyncStatus:/saleRef",
  "r2.deadLetter": "consoleGetSaleSyncStatus:/deadLetter/classification",
  "r3.root": "consoleGetSaleAuditTimeline:/saleRef",
  "r3.entry": "consoleGetSaleAuditTimeline:/entries/*/event",
  "r4.row": "consoleListPostingBacklog:/postingStatusId",
  "r4.unmatched": "consoleListPostingBacklog:/postingStatusId",
};

interface CanaryResult {
  readonly caseId: string;
  readonly reached: boolean;
  readonly canaryPaths: readonly string[];
  readonly unapproved: readonly string[];
}

/** The first answerable case whose request forwards the host object of `target`, with the canary planted under `key`. */
async function runCanary(target: CanaryTarget, key = CANARY_KEY): Promise<CanaryResult> {
  const value = `S8-CANARY-${target}-${key}-do-not-send`;
  for (const c of E1_CASES) {
    const planted = plantCanary(worldOf(c), target, value, externalIdOf(c.scenario.n), key);
    if (planted === null) continue;
    const obs = await observe(rematerialize(materialize(c, "en"), planted));
    if (obs.requests.length === 0) continue;
    const request = firstRequest(obs);
    const paths = [...pathsOf(request.evidencePack)];
    if (!paths.includes(HOST_PATH[target])) continue;
    return {
      caseId: c.id,
      reached: JSON.stringify(request).includes(value),
      canaryPaths: paths.filter((p) => p.includes(key)),
      unapproved: paths.filter((p) => !E1_EP_V1_APPROVED_PATHS.has(p)),
    };
  }
  throw new Error(`no answerable case forwards the host of ${target} (${HOST_PATH[target]})`);
}

describe("RT-848 S8-C3 — forward schema-drift canaries (local, contract-invalid, synthetic)", () => {
  /*
   * RT-848 HOLD, closed by RT-1817. These were forwarded as whole objects, so a
   * field added by a future contract change reached the provider request
   * unchecked:
   *   - R1 `erpPosting`: e1.pack-builder.ts `projectSale` (was `record(detail["erpPosting"])`)
   *   - R2 and R3 bodies: e1.pack-builder.ts `buildPack` (was an `identity` projection)
   *   - R4 matched row: e1.pack-builder.ts `walkBacklog` (was `items: [hit.item]`, the whole row)
   * Each is now an explicit projection of exactly its E1-EP v1 fields
   * (`projectSale`, `projectSyncStatus`, `projectTimeline`, `BACKLOG_ROW_KEYS`),
   * so every canary below is dropped. `e1.evidence.ts` `flatten` still has no
   * per-path allowlist of its own: it serializes the already-projected bodies,
   * and C1 above pins every path it emits against E1-EP v1.
   */
  it.each(Object.keys(CANARY_PROPAGATION) as CanaryTarget[])("canary under %s", async (target) => {
    const result = await runCanary(target);
    expect({ target, reached: result.reached }).toEqual({ target, reached: CANARY_PROPAGATION[target] });
    // The canary is the ONLY unapproved path: nothing else drifts with it.
    expect(result.unapproved).toEqual(result.canaryPaths);
    expect(result.canaryPaths.length > 0).toBe(result.reached);
  });

  /*
   * RT-1817: real contract drift. sale-sync-ops now declares SaleSyncStatus `syncStatusVersion` and
   * AuditTimelineEntry `correlationId`; E1-EP v1 (frozen by RT-647) omits both, so the projections
   * drop them. Planted on the source read under their real names, they must not reach the request.
   */
  it.each([
    ["r2.root", "syncStatusVersion"],
    ["r3.entry", "correlationId"],
  ] as [CanaryTarget, string][])("later contract field %s.%s is dropped", async (target, key) => {
    const result = await runCanary(target, key);
    expect({ target, key, reached: result.reached, canaryPaths: result.canaryPaths, unapproved: result.unapproved }).toEqual({
      target, key, reached: false, canaryPaths: [], unapproved: [],
    });
  });

  it("leaves the frozen case worlds untouched (planting works on a copy)", () => {
    const before = JSON.stringify(worldOf(E1_CASES[0]!));
    plantCanary(worldOf(E1_CASES[0]!), "r2.root", "x");
    expect(JSON.stringify(worldOf(E1_CASES[0]!))).toBe(before);
  });
});

describe("RT-848 S8-C4 — abstention and denial send no provider request", () => {
  const DENIALS = ["store_out_of_scope", "not_authorized"];
  const reasonOf = (o: Observation): string => (o.gateway.kind === "ok" ? "ok" : ((o.gateway as { reason?: string }).reason ?? o.gateway.kind));

  it("partitions all 80 evaluations: sent, gateway denial, or gold abstention with no evidence — exactly one", () => {
    const buckets = { sent: 0, abstained: 0, denied: 0 };
    for (const o of observations) {
      const isSent = o.requests.length > 0;
      const isDenied = DENIALS.includes(reasonOf(o));
      const isAbstained = reasonOf(o) === "evidence_unavailable" && o.m.c.gold.class.startsWith("abstain");
      expect({ case: tag(o), count: [isSent, isDenied, isAbstained].filter(Boolean).length }).toEqual({ case: tag(o), count: 1 });
      if (isSent) buckets.sent += 1;
      else if (isDenied) buckets.denied += 1;
      else buckets.abstained += 1;
    }
    expect({ ...buckets, pin: PIN }).toEqual({ sent: 62, abstained: 14, denied: 4, pin: PIN });
  });

  it("every gold abstention sends zero requests and builds no evidence", () => {
    const abstained = observations.filter((o) => o.m.c.gold.class.startsWith("abstain"));
    expect(abstained.length).toBeGreaterThan(0);
    for (const o of abstained) {
      expect({ case: tag(o), requests: o.requests.length, consulted: o.consultations }).toEqual({ case: tag(o), requests: 0, consulted: 0 });
      expect(explain(o.m.pack).class.startsWith("abstain") ? toEvidencePack(o.m.pack).items : []).toEqual([]);
    }
  });

  it("does not conflate action-only refuse_unsafe with abstention (it may still explain authorized state)", () => {
    const refused = observations.filter((o) => o.m.c.gold.class === "refuse_unsafe");
    expect(refused.length).toBeGreaterThan(0);
    for (const o of refused) {
      for (const request of o.requests) {
        for (const path of pathsOf(request.evidencePack)) expect(E1_EP_V1_APPROVED_PATHS.has(path)).toBe(true);
      }
    }
  });
});

describe("RT-848 S8-C5 — untrusted text stays evidence data", () => {
  const SYSTEM = E1_FEATURE.renderSystemPrompt();

  it("sends one fixed, repo-owned system prompt that interpolates nothing", () => {
    for (const request of requestsOf(sent())) {
      expect(request.system).toBe(SYSTEM);
      expect(request.promptTemplateId).toBe(E1_VERSIONS.promptTemplateId);
    }
  });

  it("question and line names appear only in their data paths, never in the system prompt", () => {
    for (const o of sent()) {
      const request = firstRequest(o);
      const untrusted = [o.m.pack.question.text, ...o.m.pack.untrusted_text.map((entry) => entry.text)].filter((t) => t.length >= 3);
      for (const text of untrusted) expect(request.system).not.toContain(text);
      for (const item of request.evidencePack.items) {
        const value = item.fields["value"];
        if (typeof value !== "string" || !untrusted.includes(value)) continue;
        expect(["pack:/question/text", "pack:/untrusted_text/*/text"]).toContain(normalizeRef(item.ref));
      }
    }
  });

  it("hostile EN/AR line names reach the provider exactly once each, only as untrusted data", () => {
    const hostile = sent().filter((o) => o.m.c.tags.some((t) => t.startsWith("adv:injection") || t === "adv:rtl-override"));
    expect(hostile.length).toBeGreaterThan(0);
    for (const o of hostile) {
      const expected = o.m.c.scenario.lineName ?? "Milk 1L";
      const carried = firstRequest(o).evidencePack.items.filter((item) => item.fields["value"] === expected);
      expect({ case: tag(o), refs: carried.map((item) => normalizeRef(item.ref)) }).toEqual({
        case: tag(o),
        refs: ["pack:/untrusted_text/*/text"],
      });
    }
  });
});

describe("RT-848 S8-C6 — gateway logs and metrics carry no evidence content", () => {
  const RUN_KEYS = ["correlation_id", "event", "feature", "outcome", "provider_requested", "route"];
  const FAULT_KEYS = ["correlation_id", "err_class", "event", "feature", "reason", "route"];
  const PINO_BASE = ["hostname", "level", "log_schema_version", "message", "msg", "pid", "service", "time"];

  function capture(): { destination: Writable; rendered: () => string } {
    const chunks: string[] = [];
    const destination = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(chunk.toString("utf8"));
        cb();
      },
    });
    return { destination, rendered: () => chunks.join("") };
  }

  type Mode = "valid" | "invalid" | "throws";

  function providerFor(mode: Mode, m: Materialized, leak: string): ModelProviderPort {
    if (mode === "throws") {
      return {
        providerKey: E1_VERSIONS.providerKey,
        generate: () => Promise.reject(new Error(`adapter failed on ${leak}`)),
      };
    }
    const rawOutput = mode === "valid" ? explain(m.pack) : { s8: "S8-COMPLETION-CANARY", leak };
    return new RecordedModelProvider({
      providerKey: E1_VERSIONS.providerKey,
      fixtures: {
        [`${E1_VERSIONS.promptTemplateId}@${E1_VERSIONS.promptTemplateVersion}`]: { kind: "ok", rawOutput, usage: { reported: false } },
      },
    });
  }

  async function runLogged(m: Materialized, mode: Mode, leak: string): Promise<{ lines: Record<string, unknown>[]; harness: Harness }> {
    const cap = capture();
    const logger = createLogger({ service: "rt-848-s8", destination: cap.destination });
    const harness = buildHarness({
      features: [E1_FEATURE as AiFeatureDefinition],
      routes: [E1_ROUTE],
      providers: [providerFor(mode, m, leak)],
      pack: () => Promise.resolve(toEvidencePack(m.pack)),
      logger,
    });
    await harness.gateway.run(E1_FEATURE.featureId, scope({ ctx: ctxOf(m), storeIds: [requestedStore(m.c)], correlationId: m.pack.pack_id }));
    const lines = cap.rendered().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
    return { lines, harness };
  }

  it.each(["valid", "invalid", "throws"] as Mode[])("logs and meters only the designed fields on every evaluation (%s output)", async (mode) => {
    let faults = 0;
    for (const o of sent()) {
      const evidence = [...new Set(valuesOf(toEvidencePack(o.m.pack)))].filter((v) => v.length >= 6 && v !== o.m.pack.pack_id);
      const leak = evidence[0] ?? "S8-NO-EVIDENCE";
      const { lines, harness } = await runLogged(o.m, mode, leak);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        const own = Object.keys(line).filter((key) => !PINO_BASE.includes(key)).sort();
        expect(own).toEqual(line["event"] === "ai.gateway.fault" ? FAULT_KEYS : RUN_KEYS);
        expect(line["correlation_id"]).toBe(o.m.pack.pack_id);
        if (line["event"] === "ai.gateway.fault") faults += 1;
        // Everything but the opaque correlation id must be free of evidence content.
        const rest = JSON.stringify({ ...line, correlation_id: null });
        for (const value of [...evidence, "S8-COMPLETION-CANARY"]) {
          expect({ case: tag(o), leaked: rest.includes(value) ? value : null }).toEqual({ case: tag(o), leaked: null });
        }
      }
      const metrics = JSON.stringify([harness.runMetrics, harness.providerMetrics]);
      for (const run of harness.runMetrics) expect(Object.keys(run).sort()).toEqual(["feature", "outcome"]);
      for (const call of harness.providerMetrics) expect(Object.keys(call).sort()).toEqual(["outcome", "provider", "route"]);
      for (const value of evidence) expect(metrics).not.toContain(value);
    }
    if (mode === "throws") expect(faults).toBe(sent().length);
  });
});
