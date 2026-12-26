/**
 * apps/api/test/erpnext-connector/contract/posting-feed.contract.spec.ts
 *
 * Slice 012-CONTRACT — OpenAPI conformance test for
 * `packages/contracts/openapi/erpnext-connector/posting-feed.yaml`.
 *
 * Mirrors `apps/api/test/catalog/read-down/contract/read-down.contract.spec.ts`
 * and `.../catalog/sales/contract/sales.contract.spec.ts`:
 *
 *   * Loads the new contract via the production `loadOpenApiContracts` helper
 *     with an explicit `dir`, because the helper's directory scan is
 *     non-recursive (`apps/api/src/openapi/loader.ts` — `readdirSync(dir)` with
 *     no recursive flag). The nested `erpnext-connector/` sub-directory is NOT
 *     picked up by the umbrella `loadOpenApiContracts()` call, so it loads here
 *     explicitly (same pattern as catalog/ + pos-sales/).
 *
 *   * Asserts presence of the two 012 operationIds (`connectorPullPostings`,
 *     `connectorAckOutcome`) and their UNIQUENESS against every shipped
 *     operationId — the top-level contracts PLUS every nested sub-dir
 *     (catalog/, pos-sales/, inventory/, pos-payments/), because the umbrella
 *     `loadOpenApiContracts()` is non-recursive and misses ALL of them (the
 *     slice's stop condition is "if any operationId collides with or renames a
 *     shipped operationId").
 *
 *   * Verifies the 012-specific contract conventions: OpenAPI 3.1 of record; the
 *     `connectorBearer` MACHINE security scheme defined + referenced on both ops
 *     (NOT the POS `clerkJwt` — this is a service principal, 011 version-pin /
 *     connector-lifecycle §2); the pull/feed cursor + `next_page_token`; the
 *     bidirectional shape (GET pull + POST ack, NOT read-only); the mirrored 008
 *     decimal-money `DecimalAmount`/`CurrencyCode` (no float); the strict
 *     `additionalProperties: false` projections (§XII); the REQUIRED
 *     `Idempotency-Key` on the ack (O-3); and the closed error set incl.
 *     `snapshot_required` riding the canonical `Error` envelope.
 *
 * The spec is structural / load-only (no app boot, no HTTP requests, no Docker).
 * The DP2-side feed/ack endpoints are authored in a future slice (015 +
 * connector-feed); the connector itself lives in the Retail-Tower-ERP-Next-Connector
 * repo (ADR 0008).
 */
import "reflect-metadata";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

import { loadOpenApiContracts } from "../../../src/openapi/loader";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const NEW_CONTRACT_ID = "posting-feed";

const OPERATION_IDS = ["connectorPullPostings", "connectorAckOutcome"] as const;

const PULL_PATH = "/api/connector/v1/erpnext/postings";
const ACK_PATH = "/api/connector/v1/erpnext/postings/{workItemRef}/outcome";

/**
 * Resolve a `packages/contracts/openapi/<sub>` directory from this spec's
 * location:
 *   apps/api/test/erpnext-connector/contract/posting-feed.contract.spec.ts
 *   →  ../../../../..   = <repo root>
 *   (contract → erpnext-connector → test → api → apps → <root>)
 */
function openapiSubDir(sub: string): string {
  return resolve(
    __dirname,
    "..",
    "..",
    "..",
    "..",
    "..",
    "packages",
    "contracts",
    "openapi",
    sub,
  );
}

// ---------------------------------------------------------------------------
// Shared types — keep narrow; the loader returns `unknown` documents.
// ---------------------------------------------------------------------------

interface OperationObject {
  operationId?: string;
  security?: Array<Record<string, unknown>>;
  requestBody?: unknown;
  parameters?: Array<{
    $ref?: string;
    in?: string;
    name?: string;
    required?: boolean;
    schema?: Record<string, unknown>;
  }>;
  responses?: Record<string, unknown>;
}

type PathItem = Record<string, OperationObject>;

interface SchemaObject {
  type?: string | string[];
  additionalProperties?: boolean | Record<string, unknown>;
  required?: string[];
  properties?: Record<string, unknown>;
}

interface OpenApiDocument {
  openapi?: string;
  info?: { title?: string; version?: string; description?: string };
  paths?: Record<string, PathItem>;
  components?: {
    schemas?: Record<string, SchemaObject>;
    securitySchemes?: Record<string, Record<string, unknown>>;
    parameters?: Record<string, Record<string, unknown>>;
    responses?: Record<string, Record<string, unknown>>;
  };
  security?: Array<Record<string, unknown>>;
  tags?: Array<{ name?: string }>;
}

let feedDoc: OpenApiDocument;
let shippedOperationIds: Set<string>;

function collectOperationIds(docs: OpenApiDocument[], into: Set<string>): void {
  for (const doc of docs) {
    if (!doc.paths) continue;
    for (const path of Object.values(doc.paths)) {
      for (const op of Object.values(path)) {
        if (op && typeof op.operationId === "string") into.add(op.operationId);
      }
    }
  }
}

beforeAll(() => {
  const connectorContracts = loadOpenApiContracts({
    dir: openapiSubDir("erpnext-connector"),
  });
  const newContract = connectorContracts.find((c) => c.id === NEW_CONTRACT_ID);
  if (!newContract) {
    const ids = connectorContracts.map((c) => c.id).join(", ");
    throw new Error(
      `${NEW_CONTRACT_ID} contract not found under ${openapiSubDir("erpnext-connector")}; loaded ids: [${ids}]`,
    );
  }
  feedDoc = newContract.document as OpenApiDocument;

  // Build the set of SHIPPED operationIds the new ops must not collide with:
  // the top-level contracts PLUS the nested catalog/ + pos-sales/ siblings
  // (the umbrella loader is non-recursive). Exclude the new contract itself.
  shippedOperationIds = new Set<string>();
  collectOperationIds(
    loadOpenApiContracts().map((c) => c.document as OpenApiDocument),
    shippedOperationIds,
  );
  // Every nested contract dir — the non-recursive umbrella loader misses ALL of
  // them, so each must be loaded explicitly for a TRUE global-uniqueness guard.
  for (const sub of ["catalog", "pos-sales", "inventory", "pos-payments"]) {
    collectOperationIds(
      loadOpenApiContracts({ dir: openapiSubDir(sub) }).map(
        (c) => c.document as OpenApiDocument,
      ),
      shippedOperationIds,
    );
  }
});

function feedOperations(): Array<{
  path: string;
  method: string;
  op: OperationObject;
}> {
  const out: Array<{ path: string; method: string; op: OperationObject }> = [];
  for (const [path, item] of Object.entries(feedDoc.paths ?? {})) {
    for (const [method, op] of Object.entries(item)) {
      out.push({ path, method, op });
    }
  }
  return out;
}

function findOp(operationId: string): OperationObject | undefined {
  return feedOperations().find((o) => o.op.operationId === operationId)?.op;
}

// ===========================================================================
// 1. Loadability + document-level conventions
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — loadability", () => {
  it("is parseable by the production OpenAPI loader", () => {
    expect(feedDoc).toBeDefined();
    expect(typeof feedDoc).toBe("object");
  });

  it("declares OpenAPI 3.1 of record", () => {
    expect(feedDoc.openapi).toBe("3.1.0");
  });

  it("declares an info block with title and a *-draft version", () => {
    expect(feedDoc.info?.title).toEqual(expect.any(String));
    expect(feedDoc.info?.version).toEqual(expect.stringMatching(/-draft$/));
  });

  it("declares the connectorBearer MACHINE scheme — NOT the POS clerkJwt", () => {
    const schemes = feedDoc.components?.securitySchemes ?? {};
    expect(schemes["connectorBearer"]).toBeDefined();
    // The connector is a service principal, not a POS device — clerkJwt MUST NOT
    // appear on this surface (advisor design sign-off).
    expect(schemes["clerkJwt"]).toBeUndefined();
    const cb = schemes["connectorBearer"] as { type?: string; scheme?: string };
    expect(cb.type).toBe("http");
    expect(cb.scheme).toBe("bearer");
  });
});

// ===========================================================================
// 2. Operations present, uniquely named, machine-secured, bidirectional
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — operations", () => {
  it("declares exactly the two 012 operationIds", () => {
    const ids = feedOperations()
      .map((o) => o.op.operationId)
      .filter((id): id is string => typeof id === "string")
      .sort();
    expect(ids).toEqual([...OPERATION_IDS].sort());
  });

  it("maps the pull to GET and the ack to POST (bidirectional, NOT read-only)", () => {
    expect(feedDoc.paths?.[PULL_PATH]?.["get"]?.operationId).toBe(
      "connectorPullPostings",
    );
    expect(feedDoc.paths?.[ACK_PATH]?.["post"]?.operationId).toBe(
      "connectorAckOutcome",
    );
  });

  it("does NOT collide with or rename any shipped operationId (top-level + catalog/ + pos-sales/)", () => {
    for (const id of OPERATION_IDS) {
      expect(shippedOperationIds.has(id)).toBe(false);
    }
  });

  it("uses a connector (machine) path namespace, NOT the POS namespace", () => {
    for (const { path } of feedOperations()) {
      expect(path.startsWith("/api/connector/v1/erpnext/")).toBe(true);
      expect(path.startsWith("/api/pos/")).toBe(false);
    }
  });

  it("secures every operation with connectorBearer (machine principal)", () => {
    for (const { op } of feedOperations()) {
      expect(op.security).toContainEqual({ connectorBearer: [] });
      expect(op.security).not.toContainEqual({ clerkJwt: [] });
    }
  });
});

// ===========================================================================
// 3. Pull feed — cursor + pagination (mirrors 010 delta)
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — pull feed cursor", () => {
  it("the pull accepts an OPTIONAL opaque `since` cursor (omit = re-baseline)", () => {
    const params = findOp("connectorPullPostings")?.parameters ?? [];
    expect(params.some((p) => p.$ref === "#/components/parameters/Since")).toBe(
      true,
    );
    const since = feedDoc.components?.parameters?.["Since"] as
      | { name?: string; in?: string; required?: boolean }
      | undefined;
    expect(since?.name).toBe("since");
    expect(since?.in).toBe("query");
    // OPTIONAL — unlike 010's required `since`, omitting it pulls from the start.
    expect(since?.required).not.toBe(true);
  });

  it("the feed page carries `next_page_token` + advanced `cursor` (opaque)", () => {
    const page = feedDoc.components?.schemas?.["PostingFeedPage"];
    expect(page?.properties).toHaveProperty("next_page_token");
    expect(page?.required).toContain("next_page_token");
    expect(page?.properties).toHaveProperty("cursor");
    expect(page?.required).toContain("cursor");
  });

  it("the work-item carries the opaque per-item `itemCursor`", () => {
    const item = feedDoc.components?.schemas?.["PostingWorkItem"];
    expect(item?.properties).toHaveProperty("itemCursor");
    expect(item?.required).toContain("itemCursor");
  });
});

// ===========================================================================
// 4. Work-item payload — O-1 (mirrors 008 sale) + O-4 reversal
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — work-item payload (O-1/O-4)", () => {
  it("the work-item carries provenance + businessDate (O-1)", () => {
    const item = feedDoc.components?.schemas?.["PostingWorkItem"];
    expect(item?.additionalProperties).toBe(false);
    expect(item?.required).toEqual(
      expect.arrayContaining([
        "workItemRef",
        "kind",
        "sourceSystem",
        "externalId",
        "payloadHash",
        "businessDate",
      ]),
    );
    // RT-1422: `sale` is conditional (required for sale_post and reversal through the allOf), not required.
    expect(item?.required).not.toContain("sale");
  });

  it("kind enumerates sale_post | reversal (O-4 reversal as a work-item) | inventory_count (RT-1422) | transfer_dispatch | transfer_receive (RT-1514) | the purchase kinds (RT-1692) | the opening kinds (RT-1703)", () => {
    const kind = (feedDoc.components?.schemas?.["PostingWorkItem"]?.properties ??
      {})["kind"] as { enum?: string[] } | undefined;
    expect(kind?.enum?.sort()).toEqual(
      [
        "drawer_cash", // RTV-111 (1.24.0-draft)
        "inventory_count",
        "opening_ledger",
        "opening_stock",
        "purchase_invoice",
        "purchase_receipt",
        "purchase_return",
        "reversal",
        "sale_post",
        "stock_write_off", // RTV-32 (1.27.0-draft)
        "supplier_payment",
        "transfer_dispatch",
        "transfer_receive",
      ].sort(), // RT-1692 adds the four purchase kinds (1.19.0-draft), RT-1703 the two opening kinds (1.21.0-draft)
    );
  });

  it("mirrors the 008 Sale projection with decimal money (no float)", () => {
    const sale = feedDoc.components?.schemas?.["Sale"];
    expect(sale?.additionalProperties).toBe(false);
    expect(sale?.required).toEqual(
      expect.arrayContaining([
        "saleRef",
        "storeId",
        "currencyCode",
        "posTotal",
        "businessDate",
        "lines",
      ]),
    );
    const amount = feedDoc.components?.schemas?.["DecimalAmount"] as
      | { type?: string; pattern?: string }
      | undefined;
    expect(amount?.type).toBe("string");
    expect(amount?.pattern).toBeDefined();
  });

  // 012-EXT: DP2-resolved ERPNext Item identity per line (011 posting rider R2/R3/R4).
  it("requires a DP2-resolved erpnextItemRef on every offered SaleLine (R2)", () => {
    const line = feedDoc.components?.schemas?.["SaleLine"];
    expect(line?.additionalProperties).toBe(false);
    expect(line?.required).toEqual(expect.arrayContaining(["erpnextItemRef"]));
    const ref = (line?.properties ?? {})["erpnextItemRef"] as
      | { $ref?: string }
      | undefined;
    expect(ref?.$ref).toBe("#/components/schemas/ErpnextItemRef");
  });

  it("erpnextItemRef is generic {doctype:'Item', name} addressing (O-6), NOT a connector lookup", () => {
    const itemRef = feedDoc.components?.schemas?.["ErpnextItemRef"];
    expect(itemRef?.additionalProperties).toBe(false);
    expect(itemRef?.required?.sort()).toEqual(["doctype", "name"].sort());
    const props = itemRef?.properties ?? {};
    expect((props["doctype"] as { const?: string })?.const).toBe("Item");
    // name = the 013 erpnext_item_ref opaque string (maxLength 140).
    expect((props["name"] as { maxLength?: number })?.maxLength).toBe(140);
  });

  it("keeps tenantProductRef nullable lineage only — NO Misc fallback, NO lineType (R3/R4)", () => {
    const props = feedDoc.components?.schemas?.["SaleLine"]?.properties ?? {};
    // tenantProductRef stays nullable (008 FR-004 ad-hoc lineage), not required.
    const tpr = props["tenantProductRef"] as { anyOf?: Array<{ type?: string }> };
    expect(tpr?.anyOf).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "null" })]),
    );
    expect(feedDoc.components?.schemas?.["SaleLine"]?.required).not.toEqual(
      expect.arrayContaining(["tenantProductRef"]),
    );
    // An ad-hoc line DLQs before offer (R2); no substitute item (R3) -> no lineType discriminator.
    expect(props).not.toHaveProperty("lineType");
  });

  // RT-72: line-aware returns (RT-14 D1/D6/D7) + reversal event time (RT-63).
  it("reversalKind adds return; void + legacy refund stay readable", () => {
    const kind = (feedDoc.components?.schemas?.["ReversalRef"]?.properties ?? {})[
      "reversalKind"
    ] as { enum?: string[] } | undefined;
    expect(kind?.enum?.sort()).toEqual(["refund", "return", "void"]);
  });

  it("a reversal carries its own server event time + business date (RT-63 P1)", () => {
    const ref = feedDoc.components?.schemas?.["ReversalRef"];
    expect(ref?.additionalProperties).toBe(false);
    // RT-73 emits them: recordedAt for every kind; businessDate only where it
    // is persisted (void / return — a legacy refund has none, RT-63 P2).
    expect(ref?.required).toContain("recordedAt");
    expect(ref?.required).not.toContain("businessDate");
    const props = ref?.properties ?? {};
    expect((props["recordedAt"] as { format?: string })?.format).toBe("date-time");
    expect((props["businessDate"] as { format?: string })?.format).toBe("date");
  });

  it("a return reversal carries only the returned lines, as non-negative magnitudes (D1)", () => {
    const props = feedDoc.components?.schemas?.["ReversalRef"]?.properties ?? {};
    const lines = props["returnLines"] as { type?: string; items?: { $ref?: string } } | undefined;
    expect(lines?.type).toBe("array");
    expect(lines?.items?.$ref).toBe("#/components/schemas/ReturnLine");
    const line = feedDoc.components?.schemas?.["ReturnLine"];
    expect(line?.additionalProperties).toBe(false);
    expect(line?.required?.sort()).toEqual(["lineAmount", "lineRef", "quantity", "taxAmount"]);
    const amount = (line?.properties ?? {})["lineAmount"] as { $ref?: string } | undefined;
    expect(amount?.$ref).toBe("#/components/schemas/NonNegativeDecimalAmount");
  });

  it("returnLines is required for a return and forbidden on other kinds (schema-enforced)", () => {
    const ref = feedDoc.components?.schemas?.["ReversalRef"] as
      | { if?: unknown; then?: unknown; else?: unknown }
      | undefined;
    expect(ref?.if).toEqual({
      properties: { reversalKind: { const: "return" } },
      required: ["reversalKind"],
    });
    expect(ref?.then).toEqual({ required: ["returnLines"] });
    // RT-76: refundTenders (RT-10 D6) is also return-only.
    expect(ref?.else).toEqual({
      not: { anyOf: [{ required: ["returnLines"] }, { required: ["refundTenders"] }] },
    });
  });

  it("businessDate is required for void and return reversals (persisted, RT-63 P2)", () => {
    const ref = feedDoc.components?.schemas?.["ReversalRef"] as
      | { allOf?: Array<Record<string, unknown>> }
      | undefined;
    expect(ref?.allOf).toContainEqual({
      if: {
        properties: { reversalKind: { enum: ["void", "return"] } },
        required: ["reversalKind"],
      },
      then: { required: ["businessDate"] },
    });
  });

  it("every offered sale line carries its lineRef (D6 line mapping)", () => {
    const line = feedDoc.components?.schemas?.["SaleLine"];
    // Required: RT-73's projection emits it on every offered line.
    expect(line?.required).toContain("lineRef");
    expect(((line?.properties ?? {})["lineRef"] as { format?: string })?.format).toBe("uuid");
  });
});

// ===========================================================================
// 5. Outcome ack — O-2 (return path) + O-3 (idempotency)
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — outcome ack (O-2/O-3)", () => {
  it("the ack REQUIRES the Idempotency-Key header (O-3)", () => {
    const params = findOp("connectorAckOutcome")?.parameters ?? [];
    expect(
      params.some((p) => p.$ref === "#/components/parameters/IdempotencyKey"),
    ).toBe(true);
    const key = feedDoc.components?.parameters?.["IdempotencyKey"] as
      | { name?: string; in?: string; required?: boolean }
      | undefined;
    expect(key?.name).toBe("Idempotency-Key");
    expect(key?.in).toBe("header");
    expect(key?.required).toBe(true);
  });

  it("the ack carries a request body (write surface, unlike 010)", () => {
    expect(findOp("connectorAckOutcome")).toHaveProperty("requestBody");
    // The pull is read-only (no body).
    expect(findOp("connectorPullPostings")).not.toHaveProperty("requestBody");
  });

  it("the outcome enumerates posted | failed_transient | permanently_rejected | reconciliation_required (O-2, RT-332)", () => {
    const outcome = (feedDoc.components?.schemas?.["OutcomeAckRequest"]
      ?.properties ?? {})["outcome"] as { enum?: string[] } | undefined;
    expect(outcome?.enum?.sort()).toEqual(
      ["failed_transient", "permanently_rejected", "posted", "reconciliation_required", "verified_noop"].sort(),
    );
  });

  it("the ack request + recorded outcome are strict projections (§XII)", () => {
    const req = feedDoc.components?.schemas?.["OutcomeAckRequest"];
    const res = feedDoc.components?.schemas?.["RecordedOutcome"];
    expect(req?.additionalProperties).toBe(false);
    expect(res?.additionalProperties).toBe(false);
  });

  it("carries the ETA status passthrough (016, nullable until live) — O-2", () => {
    const props =
      feedDoc.components?.schemas?.["OutcomeAckRequest"]?.properties ?? {};
    expect(props).toHaveProperty("etaStatus");
  });

  it("speaks generic ERPNext doc addressing (doctype+name), NOT field internals (O-6)", () => {
    const ref = feedDoc.components?.schemas?.["ErpnextDocumentRef"];
    expect(ref?.required).toEqual(expect.arrayContaining(["doctype", "name"]));
  });
});

// ===========================================================================
// 6. Error envelope + closed error set
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — error vocabulary", () => {
  it("defines the canonical Error envelope { error: { code, message } } (no details)", () => {
    const errorSchema = feedDoc.components?.schemas?.["Error"] as
      | {
          required?: string[];
          properties?: { error?: { properties?: Record<string, unknown> } };
        }
      | undefined;
    expect(errorSchema?.required).toContain("error");
    const inner = errorSchema?.properties?.error?.properties ?? {};
    expect(Object.keys(inner).sort()).toEqual(
      ["code", "message", "request_id"].sort(),
    );
    expect(inner).not.toHaveProperty("details");
  });

  it("declares the closed error-response set incl. snapshot_required + conflict", () => {
    const responses = feedDoc.components?.responses ?? {};
    for (const name of [
      "ValidationFailure",
      "Unauthorized",
      "NotFound",
      "Conflict",
      "SnapshotRequired",
      "SystemFailure",
    ]) {
      expect(responses[name]).toBeDefined();
    }
  });

  it("maps pull to 200/400/401/404/409/500 and ack to 200/201/400/401/404/409/500", () => {
    const pull = feedDoc.paths?.[PULL_PATH]?.["get"]?.responses ?? {};
    expect(Object.keys(pull)).toEqual(
      expect.arrayContaining(["200", "400", "401", "404", "409", "500"]),
    );
    const ack = feedDoc.paths?.[ACK_PATH]?.["post"]?.responses ?? {};
    expect(Object.keys(ack)).toEqual(
      expect.arrayContaining(["200", "201", "400", "401", "404", "409", "500"]),
    );
  });

  it("the 409 on the pull is snapshot_required (stale cursor re-baseline)", () => {
    const pull = feedDoc.paths?.[PULL_PATH]?.["get"]?.responses ?? {};
    const conflict = pull["409"] as { $ref?: string } | undefined;
    expect(conflict?.$ref).toBe("#/components/responses/SnapshotRequired");
  });

  it("the 409 on the ack is the idempotency-key conflict", () => {
    const ack = feedDoc.paths?.[ACK_PATH]?.["post"]?.responses ?? {};
    const conflict = ack["409"] as { $ref?: string } | undefined;
    expect(conflict?.$ref).toBe("#/components/responses/Conflict");
  });
});

// ===========================================================================
// 7. Object-safety invariants (§XII / §IV)
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — object safety", () => {
  it("all payload schemas are strict (additionalProperties: false)", () => {
    const schemas = feedDoc.components?.schemas ?? {};
    for (const name of [
      "PostingWorkItem",
      "ReversalRef",
      "Sale",
      "SaleLine",
      "PostingFeedPage",
      "OutcomeAckRequest",
      "ErpnextDocumentRef",
      "EtaStatus",
      "RejectionReason",
      "RecordedOutcome",
      "ReturnLine",
      "SaleTender",
      "RefundTender",
    ]) {
      expect(schemas[name]?.additionalProperties).toBe(false);
    }
  });

  it("the sale projection leaks no raw DB column / credential / tenant_id (§IV)", () => {
    const props = feedDoc.components?.schemas?.["Sale"]?.properties ?? {};
    for (const leak of [
      "tenant_id",
      "tenantId",
      "payload_hash",
      "payloadHash",
      "created_by",
      "createdBy",
      "processed_at",
    ]) {
      expect(props).not.toHaveProperty(leak);
    }
  });
});

// ===========================================================================
// 8. RT-76 — settlement on the feed (RT-10 D3(b)/D4/D6/D8)
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — RT-76 settlement", () => {
  function schema(name: string): SchemaObject | undefined {
    return feedDoc.components?.schemas?.[name];
  }
  function prop<T>(name: string, field: string): T | undefined {
    return (schema(name)?.properties ?? {})[field] as T | undefined;
  }
  type ArrayProp = { type?: string; items?: { $ref?: string } };

  it("the feed sale carries its tenders, OPTIONAL — absent or empty means tender-unknown (D4/D8)", () => {
    expect(schema("Sale")?.required).not.toContain("tenders");
    const tenders = prop<ArrayProp>("Sale", "tenders");
    expect(tenders?.type).toBe("array");
    expect(tenders?.items?.$ref).toBe("#/components/schemas/SaleTender");
  });

  it("a feed tender mirrors the capture tender: cash | card_external, plus RT-1114 voucher (D2, decision 4A)", () => {
    expect(schema("SaleTender")?.required?.sort()).toEqual(["amount", "method"]);
    const method = prop<{ enum?: string[] }>("SaleTender", "method");
    expect(method?.enum?.slice().sort()).toEqual(["card_external", "cash", "instapay", "mobile_wallet", "voucher"]);
    expect(prop<{ $ref?: string }>("SaleTender", "amount")?.$ref).toBe(
      "#/components/schemas/NonNegativeDecimalAmount",
    );
    expect(prop<{ pattern?: string }>("SaleTender", "reference")?.pattern).toBe("^[A-Z0-9]{1,6}$");
  });

  it("a return carries its refund tenders, cash-only and optional until emitted (D6)", () => {
    const refunds = prop<ArrayProp>("ReversalRef", "refundTenders");
    expect(refunds?.type).toBe("array");
    expect(refunds?.items?.$ref).toBe("#/components/schemas/RefundTender");
    expect(schema("ReversalRef")?.required).not.toContain("refundTenders");
    expect(prop<{ enum?: string[] }>("RefundTender", "method")?.enum).toEqual(["cash"]);
  });

  it("the schema itself forbids a reference on a cash tender (card-only)", () => {
    const tender = schema("SaleTender") as
      | (SchemaObject & { if?: unknown; then?: unknown })
      | undefined;
    expect(tender?.if).toEqual({ properties: { method: { const: "cash" } }, required: ["method"] });
    expect(tender?.then).toEqual({ not: { required: ["reference"] } });
  });

  it("orders the rollout Connector-first: no tender fields on the feed before settlement ships (review #645)", () => {
    // A pre-settlement Connector would post an unpaid invoice and ack `posted`,
    // which is terminal — a later Connector upgrade never settles that sale.
    const description = feedDoc.info?.description ?? "";
    expect(description).toContain("MUST NOT emit `sale.tenders` or `reversalOf.refundTenders`");
    expect(description).not.toContain("may emit them before the Connector ships");
    // Review #645: gating only the fields still posts a tender-bearing sale
    // unpaid (terminal). The work item must never be offered without them.
    expect(description).toContain(
      "MUST NOT offer a work item for a tender-bearing sale (or its return) without its tenders",
    );
    expect(description).not.toContain("may capture and store tenders (RT-77) before");
  });

  it("a return always pays out its refundTenders; only a void of a tender-unknown sale stays outstanding (D6, review #645)", () => {
    const description = feedDoc.info?.description ?? "";
    expect(description).toContain("a `return` ALWAYS pays out its `reversalOf.refundTenders`");
    expect(description).toContain("a `void` of a tender-unknown sale");
    expect(description).not.toContain("a tender-unknown sale's reversal stays");
  });

  it("fails closed when the tenders do not equal the invoice total built from the lines (review #645)", () => {
    const description = feedDoc.info?.description ?? "";
    expect(description).toContain("tender total differs from the document total");
    expect(description).toContain("`permanently_rejected` / `validation`");
  });

  it("reversal payouts are magnitudes the Connector negates (review #645)", () => {
    const description = feedDoc.info?.description ?? "";
    expect(description).toContain("non-negative MAGNITUDES that the Connector negates");
  });

  it("holds every return until settlement ships, whatever the original sale's tenders (review #645)", () => {
    // A return always carries refundTenders (RT-14 D3), even against a
    // tender-unknown sale; offered early, it posts an outstanding credit note
    // (terminal) although cash was paid out.
    const description = feedDoc.info?.description ?? "";
    expect(description).toContain("no `return` work item may be offered until the Connector supports settlement");
    expect(description).not.toContain("Sales captured without tenders are unaffected");
    // Review #650: every returns-gate instruction names both prerequisites.
    expect(description).toContain("gate is on, which follows RT-16 and RT-78");
    const kind = (feedDoc.components?.schemas?.["ReversalRef"]?.properties ?? {})["reversalKind"] as
      | { description?: string }
      | undefined;
    expect(kind?.description).toMatch(/RT-78/);
  });

  it("the ack is unchanged — one documentRef per work item (D4)", () => {
    const kind = prop<{ enum?: string[] }>("PostingWorkItem", "kind");
    expect(kind?.enum?.slice().sort()).toEqual(
      [
        "drawer_cash", // RTV-111 (1.24.0-draft)
        "inventory_count",
        "opening_ledger",
        "opening_stock",
        "purchase_invoice",
        "purchase_receipt",
        "purchase_return",
        "reversal",
        "sale_post",
        "stock_write_off", // RTV-32 (1.27.0-draft)
        "supplier_payment",
        "transfer_dispatch",
        "transfer_receive",
      ], // RT-1692 (1.19.0-draft) adds the four purchase kinds, RT-1703 (1.21.0-draft) the two opening kinds
    );
    // RT-332 adds only the optional resolutionVersion echo; RT-1422 the optional count `lines`; still one documentRef.
    expect(Object.keys(schema("OutcomeAckRequest")?.properties ?? {}).sort()).toEqual(
      ["documentRef", "etaStatus", "lines", "outcome", "reason", "resolutionVersion"],
    );
  });

  it("retires the Payment Entry deferral and speaks no ERPNext field names (O-6)", () => {
    const description = feedDoc.info?.description ?? "";
    expect(description).not.toContain("CANNOT carry tender");
    for (const erpField of ["is_pos", "disable_rounded_total", "mode_of_payment"]) {
      expect(JSON.stringify(feedDoc)).not.toContain(erpField);
    }
  });
});

// ===========================================================================
// 9. RT-181 — Idempotency-Key declared as the IdempotencyInterceptor rule
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — RT-181 Idempotency-Key bounds", () => {
  // apps/api/src/idempotency/idempotency.interceptor.ts enforces
  // /^[\x21-\x7E]{16,128}$/ on every @Idempotent route. The contract MUST
  // declare the same rule; 1-255 accepted keys the interceptor rejects 400.
  const keySchema = (): { minLength?: number; maxLength?: number; pattern?: string } =>
    (feedDoc.components?.parameters?.["IdempotencyKey"]?.["schema"] ?? {}) as {
      minLength?: number;
      maxLength?: number;
      pattern?: string;
    };

  it("declares 16-128 printable ASCII, matching the interceptor", () => {
    const schema = keySchema();
    expect(schema.minLength).toBe(16);
    expect(schema.maxLength).toBe(128);
    expect(schema.pattern).toBe("^[\\x21-\\x7E]{16,128}$");
  });

  it("accepts the keys the connector sends and rejects keys the interceptor rejects", () => {
    const pattern = new RegExp(keySchema().pattern ?? "(?!)");
    const ref = "00000000-0000-7000-8000-00000000a001";
    expect(pattern.test(`${ref}:posted`)).toBe(true);
    expect(pattern.test(`${ref}:permanently_rejected`)).toBe(true);
    // RT-171: `<workItemRef>:failed_transient:<itemCursor>`. The cursor is the
    // bigint sequence, so the longest key is 36 + 18 + 19 = 73 characters.
    const longest = `${ref}:failed_transient:9223372036854775807`;
    expect(longest).toHaveLength(73);
    expect(pattern.test(longest)).toBe(true);
    expect(pattern.test("a".repeat(15))).toBe(false);
    expect(pattern.test("a".repeat(129))).toBe(false);
    expect(pattern.test(`${ref} posted`)).toBe(false);
  });

  it("the version note records RT-181 at 1.5.0-draft", () => {
    expect(feedDoc.info?.description ?? "").toContain("RT-181 (1.5.0-draft");
  });
});

describe("erpnext-connector/posting-feed.yaml — RT-332 frozen resolution (1.6.0-draft)", () => {
  function schema(name: string): SchemaObject | undefined {
    return feedDoc.components?.schemas?.[name];
  }
  function prop<T>(name: string, field: string): T | undefined {
    return (schema(name)?.properties ?? {})[field] as T | undefined;
  }

  it("its note records RT-332 at 1.6.0-draft with the Backend-Core-first rollout (version moved on in RT-359)", () => {
    const description = feedDoc.info?.description ?? "";
    expect(description).toContain("RT-332 (1.6.0-draft");
    expect(description).toContain("ROLLOUT ORDER (Backend-Core first)");
  });

  it("the work item and sale carry the frozen version and warehouse as OPTIONAL fields", () => {
    expect(prop<{ type?: string; minimum?: number }>("PostingWorkItem", "resolutionVersion")).toMatchObject({
      type: "integer",
      minimum: 1,
    });
    expect(schema("PostingWorkItem")?.required).not.toContain("resolutionVersion");
    expect(prop<{ $ref?: string }>("Sale", "warehouseRef")?.$ref).toBe(
      "#/components/schemas/ErpnextWarehouseRef",
    );
    expect(schema("Sale")?.required).not.toContain("warehouseRef");
  });

  it("ErpnextWarehouseRef is a strict {doctype: Warehouse, name}", () => {
    const ref = schema("ErpnextWarehouseRef");
    expect(ref?.additionalProperties).toBe(false);
    expect(ref?.required?.slice().sort()).toEqual(["doctype", "name"]);
    expect(prop<{ const?: string }>("ErpnextWarehouseRef", "doctype")?.const).toBe("Warehouse");
    // Same bound as the 014 warehouse-mapping DTO and DB CHECK (1..180).
    expect(prop<{ minLength?: number; maxLength?: number }>("ErpnextWarehouseRef", "name")).toMatchObject({
      minLength: 1,
      maxLength: 180,
    });
  });

  it("the ack carries an optional resolutionVersion echo", () => {
    expect(prop<{ type?: string; minimum?: number }>("OutcomeAckRequest", "resolutionVersion")).toMatchObject({
      type: "integer",
      minimum: 1,
    });
    expect(schema("OutcomeAckRequest")?.required ?? []).not.toContain("resolutionVersion");
  });
});

describe("erpnext-connector/posting-feed.yaml — RT-359 tender-line identity (1.7.0-draft)", () => {
  type FieldNode = { type?: string; format?: string; minimum?: number; description?: string };
  function tender(): SchemaObject | undefined {
    return feedDoc.components?.schemas?.["SaleTender"];
  }
  function field(name: string): FieldNode | undefined {
    return (tender()?.properties ?? {})[name] as FieldNode | undefined;
  }

  it("its note records RT-359 at 1.7.0-draft (version moved on in RT-417)", () => {
    expect(feedDoc.info?.description ?? "").toContain("RT-359 (1.7.0-draft");
  });

  it("the feed tender mirrors the capture tender's OPTIONAL tenderRef and sequence", () => {
    expect(tender()?.additionalProperties).toBe(false);
    expect(tender()?.required?.slice().sort()).toEqual(["amount", "method"]);
    expect(field("tenderRef")).toMatchObject({ type: "string", format: "uuid" });
    expect(field("sequence")).toMatchObject({ type: "integer", minimum: 1 });
  });

  it("the Connector orders payments by sequence and keeps tenderRef out of ERPNext (RT-264 D4)", () => {
    expect(field("sequence")?.description ?? "").toContain("one payment row per tender in `sequence` order");
    expect(field("tenderRef")?.description ?? "").toContain("not written to the ERPNext document");
  });

  it("holds same-method tenders off the feed until the Connector proves it settles them (RT-361)", () => {
    const description = feedDoc.info?.description ?? "";
    expect(description).toContain(
      "MUST NOT offer a work item whose `sale.tenders` has more than one entry with the same `method`",
    );
    expect(description).toContain("RT-361");
  });
});

// ===========================================================================
// RT-417 — payer responsibility lines on the feed (1.8.0-draft; [GATED]
// approval Jira RT-417 comment 11671; owner decision R-1)
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — RT-417 responsibility lines (1.8.0-draft)", () => {
  type FieldNode = {
    type?: string | string[];
    minimum?: number;
    minItems?: number;
    $ref?: string;
    items?: { $ref?: string };
    description?: string;
  };
  const schema = (name: string): SchemaObject | undefined => feedDoc.components?.schemas?.[name];
  const field = (schemaName: string, name: string): FieldNode | undefined =>
    (schema(schemaName)?.properties ?? {})[name] as FieldNode | undefined;
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  const info = (): string => flat(feedDoc.info?.description);
  const listText = (): string => flat(field("Sale", "responsibilities")?.description);

  it("its note records RT-417 at 1.8.0-draft with the [GATED] approval (version moved on in RT-490)", () => {
    expect(info()).toContain("RT-417 (1.8.0-draft; [GATED] approval Jira RT-417 comment 11671");
  });

  it("the feed sale carries an OPTIONAL responsibilities list of strict lines", () => {
    expect(schema("Sale")?.required).not.toContain("responsibilities");
    const list = field("Sale", "responsibilities");
    expect(list?.type).toBe("array");
    expect(list?.minItems).toBe(1);
    expect((list as { maxItems?: number } | undefined)?.maxItems).toBe(1);
    expect(info()).toContain("one Sales Invoice per work item, so one payer per sale in this version");
    expect(list?.items?.$ref).toBe("#/components/schemas/SaleResponsibility");
  });

  it("a line is {payerExternalRef (nullable), amount > 0, sequence >= 1}, with no tenant_id or credential", () => {
    const line = schema("SaleResponsibility");
    expect(line?.additionalProperties).toBe(false);
    expect(Object.keys(line?.properties ?? {}).sort()).toEqual(["amount", "payerExternalRef", "sequence"]);
    expect(line?.required?.slice().sort()).toEqual(["amount", "payerExternalRef", "sequence"]);
    expect(field("SaleResponsibility", "payerExternalRef")?.type).toEqual(["string", "null"]);
    expect(field("SaleResponsibility", "amount")?.$ref).toBe("#/components/schemas/PositiveDecimalAmount");
    expect(field("SaleResponsibility", "sequence")).toMatchObject({ type: "integer", minimum: 1 });
  });

  it("the Connector posts the payer's share against the payer's Customer and fails closed when unmapped", () => {
    const text = flat(field("SaleResponsibility", "payerExternalRef")?.description);
    expect(text).toContain("`permanently_rejected` / `validation`");
    expect(text).toContain("never falls back to the store's Customer");
    expect(text).toContain("Null, blank, or a link that resolves to no Customer");
    expect(info()).toContain("one SI per payer or a split is decided in RT-419");
  });

  it("Backend-Core guarantees the combined coverage; the Connector still checks the document total", () => {
    expect(info()).toContain("sum(tenders) + sum(responsibilities) = posTotal");
    expect(info()).toContain("acks `permanently_rejected` / `validation`");
  });

  it("qualifies the RT-76 tender-total check to work items without responsibilities (Codex #779 P1)", () => {
    expect(info()).toContain("For a work item WITHOUT `sale.responsibilities`, Backend-Core guarantees the tender amounts sum to `posTotal` exactly");
    expect(info()).toContain("With `sale.responsibilities`, the RT-417 coverage check below replaces this tender-total check");
  });

  it("payerExternalRef is frozen with the RT-332 resolution and stays out of payloadHash", () => {
    expect(listText()).toContain("frozen with the work item's resolution (RT-332)");
    expect(listText()).toContain("not part of `payloadHash`");
  });

  it("the curated-subset note names the payerRef → payerExternalRef substitution as deliberate", () => {
    expect(info()).toContain("carries `payerExternalRef` in place of 008's `payerRef`");
  });

  it("holds responsibility-bearing sales, and every reversal of one, until the Connector supports them (RT-419)", () => {
    expect(info()).toContain("MUST NOT offer a `sale_post` work item for a sale with `responsibilities`");
    expect(info()).toContain("MUST NOT offer any `reversal` work item of such a sale");
    expect(info()).toContain("RT-419");
  });

  it("leaves the ERPNext document shape to RT-419 (review #779)", () => {
    expect(info()).toContain(
      "posted against the payer's ERPNext Customer; the document shape (including how till tenders are recorded) is decided in RT-419",
    );
    expect(info()).not.toContain("settles the tenders as payments");
  });

  it("holds a sale_post while a reversal of the sale exists (review #779)", () => {
    expect(info()).toContain(
      "a `sale_post` of a responsibility-bearing sale is also held while a reversal of that sale exists",
    );
  });

  it("a feed line is a gross share; tax is not split per payer (035 OQ-2)", () => {
    expect(flat((schema("SaleResponsibility") as { description?: string } | undefined)?.description)).toContain("a gross share of `posTotal`; tax is not split per payer (035 OQ-2");
  });

  it("the feed PositiveDecimalAmount is verbatim the sales.yaml pattern", () => {
    const sales = loadOpenApiContracts({ dir: openapiSubDir("pos-sales") }).find((c) => c.id === "sales");
    const salesPattern = (sales?.document as OpenApiDocument | undefined)?.components?.schemas?.["PositiveDecimalAmount"] as
      | { pattern?: string }
      | undefined;
    const feedPattern = schema("PositiveDecimalAmount") as { pattern?: string } | undefined;
    expect(feedPattern?.pattern).toBeDefined();
    expect(feedPattern?.pattern).toBe(salesPattern?.pattern);
  });

  it("tells strict feed validators to re-pin first", () => {
    expect(info()).toContain("`Sale` is `additionalProperties: false`, so a Connector that validates the feed strictly must re-pin first; RT-417");
  });
});
// ===========================================================================
// RT-490 (RT-271 R-7) — settle before post for returns
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — RT-490 settle before post (1.9.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  const info = (): string => flat(feedDoc.info?.description);
  const schema = (name: string): SchemaObject | undefined => feedDoc.components?.schemas?.[name];
  const fieldText = (schemaName: string, name: string): string =>
    flat(((schema(schemaName)?.properties ?? {})[name] as { description?: string } | undefined)?.description);

  it("carries the 1.9.0-draft RT-490 note with the [GATED] owner authorization (version moved on in RT-450)", () => {
    expect(info()).toContain("RT-490 (1.9.0-draft; [GATED] owner authorization Jira RT-490 comment 13211, 2026-10-21; RT-271 R-7");
  });

  it("no longer says a return's refund tenders record cash that left the drawer at acceptance", () => {
    expect(info()).not.toContain("because they record cash that actually left the drawer");
    expect(info()).toContain("A return emitted at acceptance carries its refund allocations (how the refund is to be paid); a return emitted at settlement under the settle-before-post flag of RT-490 (below, rule (1)) carries its settled cash executions");
  });

  it("offers a return only once settled, projects refundTenders from settled cash executions, exactly once", () => {
    const text = info();
    expect(text).toContain("is offered only once its refund obligation is SETTLED");
    expect(text).toContain("`reversalOf.refundTenders` are projected from its settled cash executions");
    expect(text).toContain("that is never settled (accepted but not paid out) is never offered");
    expect(text).toContain("exactly once across flag flips");
    expect(text).toContain("a return waiting under (1) is still emitted at its settlement after the flag is turned off");
    expect(text).toContain("and only then is the flag turned on");
  });

  it("keeps the feed schema unchanged for the Connector (R-7: Connector unchanged for the pilot)", () => {
    const tender = schema("RefundTender");
    expect(Object.keys(tender?.properties ?? {}).sort()).toEqual(["amount", "method"]);
    expect(tender?.required?.slice().sort()).toEqual(["amount", "method"]);
    expect(tender?.additionalProperties).toBe(false);
    expect(info()).toContain("no schema, field, work-item kind or ack changes, and the Connector is unchanged for the pilot");
  });

  it("the reversal refund tenders and reversalKind describe the flag", () => {
    expect(fieldText("ReversalRef", "refundTenders")).toContain("its settled cash executions, one entry per execution (R-7");
  });

  it("ref-less, zero-total and credit returns keep posting at acceptance (review findings 1, 3, 4)", () => {
    const text = info();
    expect(text).toContain("(2) every other return is emitted at acceptance, as in 1.8.0-draft");
    expect(text).toContain("one sent without `allocationRef` (it cannot be settled through executions)");
    expect(text).toContain("a credit return (`recordCreditSaleReversal`), which is outside RT-490");
    expect(fieldText("ReversalRef", "reversalKind")).toContain("before the return's refund obligation is settled (R-7)");
  });
});

// ===========================================================================
// RT-1286 (Inventory Gate 8 P2) — reserved `inventory_disposition` kind
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — RT-1286 reserved inventory_disposition kind (1.11.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  const info = (): string => flat(feedDoc.info?.description);
  const schema = (name: string): SchemaObject | undefined => feedDoc.components?.schemas?.[name];
  const RESERVED = ["InventoryDispositionWorkItem", "InventoryDisposition", "InventoryDispositionLine"];

  it("bumps to 1.11.0-draft with the note, the owner decision and the Connector-first order (version moved on in 1.15.0-draft)", () => {
    expect(feedDoc.info?.version).toBe("1.30.0-draft");
    expect(info()).toContain("RT-1286 (1.11.0-draft; [GATED: OpenAPI] owner go-ahead 2026-11-11");
    expect(info()).toContain("the work-item kind `inventory_disposition` is RESERVED, with no wire change");
    expect(info()).toContain("Backend-Core MUST NOT emit `inventory_disposition`");
    expect(info()).toContain("the Connector constant `WORK_ITEM_KINDS` must equal this enum");
    expect(info()).toContain("ROLLOUT ORDER (Connector first, as for 1.10.0-draft)");
  });

  it("never offers the reserved kind: inventory_disposition is not in the PostingWorkItem kind enum", () => {
    const kind = (schema("PostingWorkItem")?.properties ?? {})["kind"] as { enum?: string[] } | undefined;
    expect(kind?.enum).not.toContain("inventory_disposition");
  });

  it("references the reserved schemas from no operation and no other schema", () => {
    const text = JSON.stringify({ paths: feedDoc.paths, schemas: feedDoc.components?.schemas });
    for (const name of RESERVED) {
      const refs = text.split(`"#/components/schemas/${name}"`).length - 1;
      const internal = name === "InventoryDispositionWorkItem" ? 0 : 1;
      expect(refs).toBe(internal);
    }
  });

  it("the reserved schemas are strict and carry the line facts the issue names", () => {
    for (const name of RESERVED) expect(schema(name)?.additionalProperties).toBe(false);
    expect(schema("InventoryDispositionLine")?.required?.slice().sort()).toEqual(
      ["erpnextBatchRef", "erpnextItemRef", "lineSeq", "quantity", "unit", "warehouseRef"],
    );
    const type = (schema("InventoryDisposition")?.properties ?? {})["dispositionType"] as { enum?: string[] } | undefined;
    expect(type?.enum).toEqual(["scrap", "vendor_return"]);
  });

  it("a scrap work item validates; a zero quantity or a missing Batch does not", () => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ ...(feedDoc as object), $id: "posting-feed" });
    const validate = ajv.compile({ $ref: "posting-feed#/components/schemas/InventoryDispositionWorkItem" });
    const line = {
      lineSeq: 1,
      erpnextItemRef: { doctype: "Item", name: "PANADOL-24" },
      erpnextBatchRef: { doctype: "Batch", name: "B-2026-11-A" },
      quantity: "3",
      unit: "Box",
      warehouseRef: { doctype: "Warehouse", name: "Stores - RT" },
    };
    const item = (l: Record<string, unknown>) => ({
      workItemRef: "00000000-0000-7000-8000-00000000d001",
      kind: "inventory_disposition",
      sourceSystem: "retail-tower",
      externalId: "disposition:00000000-0000-7000-8000-00000000d0e1",
      disposition: {
        dispositionRef: "00000000-0000-7000-8000-00000000d0e1",
        dispositionType: "scrap",
        storeId: "00000000-0000-7000-8000-00000000570e",
        recordedAt: "2026-11-11T08:00:00.000Z",
        businessDate: "2026-11-11",
        lines: [l],
      },
      itemCursor: "c1",
    });
    expect(validate(item(line))).toBe(true);
    expect(validate(item({ ...line, quantity: "0" }))).toBe(false);
    const { erpnextBatchRef: _batch, ...noBatch } = line;
    expect(validate(item(noBatch))).toBe(false);
  });
});

describe("erpnext-connector/posting-feed.yaml — RT-1114 voucher tender (1.12.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  const info = (): string => flat(feedDoc.info?.description);
  const tenderProp = (field: string) =>
    (feedDoc.components?.schemas?.["SaleTender"]?.properties ?? {})[field] as
      | { type?: string; format?: string; enum?: string[]; description?: string }
      | undefined;

  it("bumps to 1.12.0-draft with the note, the authorization and the Connector-first order (version moved on in 1.15.0-draft)", () => {
    expect(feedDoc.info?.version).toBe("1.30.0-draft");
    expect(info()).toContain("RT-1114 (1.12.0-draft; [GATED: contract] owner authorization Jira RT-1114 comment 16670");
    expect(info()).toContain("RT-1098 decision 4A");
    expect(info()).toContain("ROLLOUT ORDER (Connector first, RT-10 comments 10409 and 10413)");
    expect(info()).toContain("`POS_SALE_VOUCHER_TENDER_ENABLED`");
    expect(info()).toContain("a voucher-tendered sale is never offered without its tenders");
  });

  it("a feed tender may be a voucher carrying its redemptionId (uuid), mirroring the capture tender", () => {
    expect(tenderProp("method")?.enum).toEqual(["cash", "card_external", "voucher", "mobile_wallet", "instapay"]);
    expect(tenderProp("redemptionId")).toMatchObject({ type: "string", format: "uuid" });
    expect(flat(tenderProp("redemptionId")?.description)).toContain("present on a `voucher` tender and on no other method");
    expect(feedDoc.components?.schemas?.["SaleTender"]?.required?.slice().sort()).toEqual(["amount", "method"]);
  });
});

// ===========================================================================
// OD-11 (spec 048 §9) — the return clawback and give-back per line (1.13.0-draft)
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — OD-11 return clawback and give-back (1.13.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  const info = (): string => flat(feedDoc.info?.description);
  // `feedDoc` is loaded in a beforeAll, so the validator is compiled on first use.
  const validateLine = (value: unknown): boolean => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ ...(feedDoc as object), $id: "posting-feed" });
    return ajv.compile({ $ref: "posting-feed#/components/schemas/ReturnLine" })(value) as boolean;
  };
  const base = { lineRef: "00000000-0000-7000-8000-0000000000a1", quantity: "1", lineAmount: "300.0000", taxAmount: null };

  it("bumps to 1.13.0-draft with the note, the owner decision and the Connector-first order", () => {
    expect(feedDoc.info?.version).toBe("1.30.0-draft");
    expect(info()).toContain("OD-11 return clawback and give-back (1.13.0-draft; [GATED: contract]");
    expect(info()).toContain('owner decision 2026-11-12, "Hybrid"');
    expect(info()).toContain("`promotionClawbackAmount` and `promotionGiveBackAmount`");
    expect(info()).toContain("Σ `lineAmount` − Σ `promotionClawbackAmount` + Σ `promotionGiveBackAmount`");
    expect(info()).toContain("fail its tender check and reject the item permanently");
    expect(info()).toContain("then does Backend-Core stop refusing a return with a clawback");
  });

  it("ReturnLine gains the two optional non-negative amounts and stays closed", () => {
    const line = feedDoc.components?.schemas?.["ReturnLine"];
    expect(line?.additionalProperties).toBe(false);
    expect(line?.required?.slice().sort()).toEqual(["lineAmount", "lineRef", "quantity", "taxAmount"]);
    for (const field of ["promotionClawbackAmount", "promotionGiveBackAmount"]) {
      expect((line?.properties ?? {})[field]).toMatchObject({ $ref: "#/components/schemas/NonNegativeDecimalAmount" });
    }
  });

  it("a return line validates without the amounts (byte-identical for every existing return) and with them", () => {
    expect(validateLine(base)).toBe(true);
    expect(validateLine({ ...base, promotionClawbackAmount: "80.0000" })).toBe(true);
    expect(validateLine({ ...base, lineAmount: "120.0000", promotionGiveBackAmount: "80.0000" })).toBe(true);
  });

  it("refuses a negative or malformed amount and any other unknown field", () => {
    expect(validateLine({ ...base, promotionClawbackAmount: "-1.0000" })).toBe(false);
    expect(validateLine({ ...base, promotionGiveBackAmount: "1e3" })).toBe(false);
    expect(validateLine({ ...base, promotionClawback: "1.0000" })).toBe(false);
  });
});

// ===========================================================================
// RT-1421 (Inventory Gate 6) — reserved `inventory_count` kind (1.14.0-draft)
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — RT-1421 reserved inventory_count schemas (1.14.0-draft; adopted in 1.15.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  const info = (): string => flat(feedDoc.info?.description);
  const schema = (name: string): SchemaObject | undefined => feedDoc.components?.schemas?.[name];
  const RESERVED = [
    "CountWorkItem",
    "CountPosting",
    "CountPostingLine",
    "CountRefusal",
    "CountLineOutcome",
    "CountPostingOutcome",
  ];
  const examples = JSON.parse(
    readFileSync(
      resolve(openapiSubDir(".."), "fixtures", "count-posting-feed", "examples.json"),
      "utf8",
    ),
  ) as {
    workItem: { normal: Record<string, any> };
    outcome: Record<"posted" | "duplicate" | "rejected" | "verifiedNoop", Record<string, any>>;
  };

  const validator = (name: string) => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ ...(feedDoc as object), $id: "posting-feed" });
    return ajv.compile({ $ref: `posting-feed#/components/schemas/${name}` });
  };
  const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const normal = () => clone(examples.workItem.normal);
  const line = (n: number) => ({
    lineSeq: n,
    erpnextItemRef: { doctype: "Item", name: `ITEM-${n}` },
    warehouseRef: { doctype: "Warehouse", name: "Stores - RT" },
    countedQuantity: "1",
    unit: "Nos",
  });

  it("bumps to 1.14.0-draft with the note, the authorization, the feasibility result and the Connector-first order", () => {
    expect(feedDoc.info?.version).toBe("1.30.0-draft");
    expect(info()).toContain("RT-1421 (1.14.0-draft; [GATED: OpenAPI] owner authorization 2026-11-16");
    expect(info()).toContain("the work-item kind `inventory_count` is RESERVED, with no wire change");
    expect(info()).toContain("Backend-Core MUST NOT emit `inventory_count`");
    expect(info()).toContain("typed `oneOf` is NOT taken");
    expect(info()).toContain("ROLLOUT ORDER (Connector first, as for 1.10.0-draft and 1.11.0-draft)");
  });

  it("adds no operation, and no operation references a count schema directly", () => {
    expect(Object.keys(feedDoc.paths ?? {}).sort()).toEqual([PULL_PATH, ACK_PATH].sort());
    const pathsText = JSON.stringify(feedDoc.paths);
    for (const name of RESERVED) expect(pathsText).not.toContain(`"#/components/schemas/${name}"`);
  });

  it("keeps CountWorkItem and CountPostingOutcome as standalone shapes no other schema references", () => {
    const outside = JSON.stringify(feedDoc.components?.schemas);
    for (const name of ["CountWorkItem", "CountPostingOutcome"]) {
      expect(outside).not.toContain(`"#/components/schemas/${name}"`);
    }
  });

  it("the reserved schemas are strict and the line carries no valuation, batch or serial field", () => {
    for (const name of RESERVED) expect(schema(name)?.additionalProperties).toBe(false);
    expect(schema("CountPostingLine")?.required?.slice().sort()).toEqual(
      ["countedQuantity", "erpnextItemRef", "lineSeq", "unit", "warehouseRef"],
    );
    const props = Object.keys(schema("CountPostingLine")?.properties ?? {});
    expect(props.filter((p) => /valuation|rate|batch|serial/i.test(p))).toEqual([]);
  });

  it("the normal work item validates", () => {
    expect(validator("CountWorkItem")(normal())).toBe(true);
  });

  it("refuses a wrong kind or shape (sale kind, sale/reversalOf present, flat count fields on the item)", () => {
    const v = validator("CountWorkItem");
    expect(v({ ...normal(), kind: "sale_post" })).toBe(false);
    expect(v({ ...normal(), kind: "inventory_disposition" })).toBe(false);
    expect(v({ ...normal(), sale: {} })).toBe(false);
    expect(v({ ...normal(), reversalOf: null })).toBe(false);
    expect(v({ ...normal(), disposition: {} })).toBe(false);
    const { count: _c, ...noCount } = normal();
    expect(v(noCount)).toBe(false);
  });

  it("refuses missing required fields at every level", () => {
    const v = validator("CountWorkItem");
    for (const f of ["workItemRef", "kind", "sourceSystem", "externalId", "payloadHash", "businessDate", "count", "itemCursor"]) {
      const item = normal();
      delete item[f];
      expect(v(item)).toBe(false);
    }
    for (const f of ["countSessionRef", "chunk", "chunkCount", "storeId", "mappingBucketRef", "postingDatetime", "lines"]) {
      const item = normal();
      delete item.count[f];
      expect(v(item)).toBe(false);
    }
    for (const f of ["lineSeq", "erpnextItemRef", "warehouseRef", "countedQuantity", "unit"]) {
      const item = normal();
      delete item.count.lines[0][f];
      expect(v(item)).toBe(false);
    }
  });

  it("requires a frozen posting datetime in UTC with exactly six fractional digits, never a date or a missing value", () => {
    const v = validator("CountWorkItem");
    for (const bad of [
      "2026-11-16T09:30:00Z",
      "2026-11-16T09:30:00.000Z",
      "2026-11-16T09:30:00.0000010Z",
      "2026-11-16T11:30:00.000001+02:00",
      "2026-11-16",
      "",
    ]) {
      const item = normal();
      item.count.postingDatetime = bad;
      expect(v(item)).toBe(false);
    }
    const ok = normal();
    ok.count.postingDatetime = "2026-11-16T09:30:00.999999Z";
    expect(v(ok)).toBe(true);
  });

  it("caps a chunk at 100 rows and refuses an empty chunk", () => {
    const v = validator("CountWorkItem");
    const at100 = normal();
    at100.count.lines = Array.from({ length: 100 }, (_, i) => line(i + 1));
    expect(v(at100)).toBe(true);
    const over = normal();
    over.count.lines = Array.from({ length: 101 }, (_, i) => line(i + 1));
    expect(v(over)).toBe(false);
    const empty = normal();
    empty.count.lines = [];
    expect(v(empty)).toBe(false);
  });

  it("refuses invalid item, warehouse and unit references and malformed quantities", () => {
    const v = validator("CountWorkItem");
    const mutate = (fn: (l: Record<string, any>) => void) => {
      const item = normal();
      fn(item.count.lines[0]);
      return item;
    };
    expect(v(mutate((l) => (l.erpnextItemRef = { doctype: "Batch", name: "X" })))).toBe(false);
    expect(v(mutate((l) => (l.erpnextItemRef = { doctype: "Item", name: "" })))).toBe(false);
    expect(v(mutate((l) => (l.erpnextItemRef = "PANADOL-24")))).toBe(false);
    expect(v(mutate((l) => (l.warehouseRef = { doctype: "Item", name: "Stores - RT" })))).toBe(false);
    expect(v(mutate((l) => (l.warehouseRef = { doctype: "Warehouse", name: "" })))).toBe(false);
    expect(v(mutate((l) => (l.unit = "")))).toBe(false);
    for (const q of ["-1", "1e3", "1.1234567", "", "abc", 7]) {
      expect(v(mutate((l) => (l.countedQuantity = q)))).toBe(false);
    }
    expect(v(mutate((l) => (l.countedQuantity = "0")))).toBe(true);
    const badBucket = normal();
    badBucket.count.mappingBucketRef = "";
    expect(v(badBucket)).toBe(false);
  });

  it("carries no valuation rate: any valuation field, Batch or serial on a line or the chunk is refused", () => {
    const v = validator("CountWorkItem");
    for (const extra of [
      { valuationRate: "10.0000" },
      { valuation_rate: "10.0000" },
      { rate: "10" },
      { erpnextBatchRef: { doctype: "Batch", name: "B1" } },
      { serialNumbers: ["S1"] },
      { varianceQuantity: "-3" },
    ]) {
      const onLine = normal();
      Object.assign(onLine.count.lines[0], extra);
      expect(v(onLine)).toBe(false);
      const onChunk = normal();
      Object.assign(onChunk.count, extra);
      expect(v(onChunk)).toBe(false);
      expect(v({ ...normal(), ...extra })).toBe(false);
    }
  });

  it("the provenance key is count:<sessionId>[:<chunk>] and nothing else", () => {
    const v = validator("CountWorkItem");
    const withKey = (key: string) => ({ ...normal(), externalId: key });
    const sid = "00000000-0000-7000-8000-00000000c0e1";
    expect(v(withKey(`count:${sid}`))).toBe(true);
    expect(v(withKey(`count:${sid}:12`))).toBe(true);
    for (const bad of [sid, `count:${sid}:0`, `count:${sid}:`, `count:${sid}:1:2`, `disposition:${sid}`, "count:not-a-uuid"]) {
      expect(v(withKey(bad))).toBe(false);
    }
  });

  it("the examples for a posted, duplicate, rejected and verified no-op outcome validate", () => {
    const v = validator("CountPostingOutcome");
    for (const key of ["posted", "duplicate", "rejected", "verifiedNoop"] as const) {
      expect(v(examples.outcome[key])).toBe(true);
    }
    expect(examples.outcome.duplicate.documentRef).toEqual(examples.outcome.posted.documentRef);
    expect(examples.outcome.verifiedNoop.documentRef).toBeNull();
  });

  it("typed refusals ride the existing ack categories and never widen them", () => {
    const refusal = (schema("CountRefusal")?.properties ?? {}) as Record<string, { enum?: string[] }>;
    const ackCategories = (
      (schema("RejectionReason")?.properties ?? {}) as Record<string, { enum?: string[] }>
    )["category"]?.enum;
    expect(refusal["ackCategory"]?.enum).toEqual(ackCategories);
    expect(refusal["code"]?.enum).toEqual(
      expect.arrayContaining([
        "wrong_kind",
        "chunk_too_large",
        "frozen_datetime_mismatch",
        "unmapped_item",
        "uom_mismatch",
        "no_valuation_history",
        "closed_period",
        "back_dated_permission",
        "provenance_conflict",
      ]),
    );
    const v = validator("CountRefusal");
    const base = { code: "closed_period", ackCategory: "closed_period", message: "Stock frozen" };
    expect(v(base)).toBe(true);
    expect(v({ ...base, ackCategory: "frozen" })).toBe(false);
    expect(v({ ...base, code: "made_up" })).toBe(false);
  });

  it("a changed frozen datetime has its own typed refusal code and a bad line result is refused", () => {
    const v = validator("CountLineOutcome");
    expect(
      v({
        lineSeq: 1,
        result: "rejected",
        verifiedQtyAfter: null,
        refusal: {
          code: "frozen_datetime_mismatch",
          ackCategory: "validation",
          message: "postingDatetime differs from the frozen one for this provenance key",
        },
      }),
    ).toBe(true);
    expect(v({ lineSeq: 1, result: "unknown" })).toBe(false);
    expect(v({ lineSeq: 1, result: "adjusted", verifiedQtyAfter: "1e3" })).toBe(false);
  });

  it("refuses ambiguous outcome combinations (result/refusal, posted/documentRef, verified_noop/documentRef)", () => {
    const line = validator("CountLineOutcome");
    const refusal = { code: "uom_mismatch", ackCategory: "validation", message: "unit is not the base UOM" };
    expect(line({ lineSeq: 1, result: "rejected" })).toBe(false);
    expect(line({ lineSeq: 1, result: "rejected", verifiedQtyAfter: null, refusal: null })).toBe(false);
    expect(line({ lineSeq: 1, result: "rejected", verifiedQtyAfter: null, refusal })).toBe(true);
    expect(line({ lineSeq: 1, result: "adjusted", refusal: null })).toBe(false);
    expect(line({ lineSeq: 1, result: "adjusted", verifiedQtyAfter: null, refusal: null })).toBe(false);
    expect(line({ lineSeq: 1, result: "adjusted", verifiedQtyAfter: "3", refusal })).toBe(false);
    expect(line({ lineSeq: 1, result: "verified_noop", verifiedQtyAfter: "3", refusal: null })).toBe(true);
    expect(line({ lineSeq: 1, result: "verified_noop", refusal: null })).toBe(false);

    const out = validator("CountPostingOutcome");
    const doc = { doctype: "Stock Reconciliation", name: "MAT-RECO-2026-00017" };
    const lines = [{ lineSeq: 1, result: "adjusted", verifiedQtyAfter: "7", refusal: null }];
    expect(out({ workItemRef: "00000000-0000-7000-8000-00000000c001", outcome: "posted", documentRef: null, lines })).toBe(false);
    expect(out({ workItemRef: "00000000-0000-7000-8000-00000000c001", outcome: "posted", lines })).toBe(false);
    expect(out({ workItemRef: "00000000-0000-7000-8000-00000000c001", outcome: "duplicate", documentRef: null, lines })).toBe(false);
    expect(out({ workItemRef: "00000000-0000-7000-8000-00000000c001", outcome: "verified_noop", documentRef: doc, lines })).toBe(false);
    expect(out({ workItemRef: "00000000-0000-7000-8000-00000000c001", outcome: "rejected", documentRef: doc, lines })).toBe(false);
    expect(out({ workItemRef: "00000000-0000-7000-8000-00000000c001", outcome: "posted", documentRef: doc, lines })).toBe(true);
  });

  it("enforces the code to ackCategory mapping, rejects a rejected line with a read-back quantity, and ties line results to the outcome", () => {
    const refusal = validator("CountRefusal");
    const r = (code: string, ackCategory: string) => refusal({ code, ackCategory, message: "m" });
    expect(r("closed_period", "closed_period")).toBe(true);
    expect(r("closed_period", "validation")).toBe(false);
    expect(r("unmapped_item", "unmapped_item")).toBe(true);
    expect(r("unmapped_item", "validation")).toBe(false);
    expect(r("back_dated_permission", "other")).toBe(true);
    expect(r("back_dated_permission", "closed_period")).toBe(false);
    expect(r("provenance_conflict", "other")).toBe(true);
    expect(r("provenance_conflict", "validation")).toBe(false);
    for (const code of ["wrong_kind", "invalid_shape", "chunk_too_large", "frozen_datetime_mismatch", "unmapped_bucket", "uom_mismatch", "tracked_item_unsupported", "no_valuation_history", "valuation_rate_forbidden"]) {
      expect(r(code, "validation")).toBe(true);
      expect(r(code, "other")).toBe(false);
    }

    const ref = { code: "uom_mismatch", ackCategory: "validation", message: "m" };
    expect(validator("CountLineOutcome")({ lineSeq: 1, result: "rejected", verifiedQtyAfter: "7", refusal: ref })).toBe(false);

    const out = validator("CountPostingOutcome");
    const ok = { lineSeq: 1, result: "adjusted", verifiedQtyAfter: "7", refusal: null };
    const noop = { lineSeq: 1, result: "verified_noop", verifiedQtyAfter: "7", refusal: null };
    const rej = { lineSeq: 1, result: "rejected", verifiedQtyAfter: null, refusal: ref };
    const wi = "00000000-0000-7000-8000-00000000c001";
    expect(out({ workItemRef: wi, outcome: "rejected", documentRef: null, lines: [ok] })).toBe(false);
    expect(out({ workItemRef: wi, outcome: "rejected", documentRef: null, lines: [rej] })).toBe(true);
    expect(out({ workItemRef: wi, outcome: "verified_noop", documentRef: null, lines: [ok] })).toBe(false);
    expect(out({ workItemRef: wi, outcome: "verified_noop", documentRef: null, lines: [noop, rej] })).toBe(true);
  });
});

// ===========================================================================
// RT-1422 (Inventory Gate 6) — the Connector adopts `inventory_count` (1.15.0-draft)
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — RT-1422 adopts the inventory_count kind (1.15.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  const info = (): string => flat(feedDoc.info?.description);
  const schema = (name: string): SchemaObject | undefined => feedDoc.components?.schemas?.[name];
  const examples = JSON.parse(
    readFileSync(
      resolve(openapiSubDir(".."), "fixtures", "count-posting-feed", "examples.json"),
      "utf8",
    ),
  ) as { workItem: { normal: Record<string, any> }; outcome: Record<string, Record<string, any>> };
  const validator = (name: string) => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ ...(feedDoc as object), $id: "posting-feed" });
    return ajv.compile({ $ref: `posting-feed#/components/schemas/${name}` });
  };
  const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const countItem = () => clone(examples.workItem.normal);
  const saleItem = () => ({
    workItemRef: "00000000-0000-7000-8000-00000000a001",
    kind: "sale_post",
    sourceSystem: "retail-tower",
    externalId: "POS-1",
    payloadHash: "a".repeat(64),
    businessDate: "2026-11-16",
    itemCursor: "c1",
    sale: { __placeholder: true },
  });

  it("bumps to 1.15.0-draft with the note, the authorization, the deploy order and the no-fake-document rule", () => {
    expect(feedDoc.info?.version).toBe("1.30.0-draft");
    expect(info()).toContain("RT-1422 (1.15.0-draft; [GATED: contract pin] owner authorization 2026-11-16");
    expect(info()).toContain("`sale` is the ONLY field that becomes conditional");
    expect(info()).toContain("the ack never fakes a `documentRef`");
    expect(info()).toContain("DEPLOY ORDER");
  });

  it("widened the kind enum by inventory_count (RT-1422; RT-1514 adds the two transfer kinds) and makes sale conditional, never payloadHash or businessDate", () => {
    const kind = (schema("PostingWorkItem")?.properties ?? {})["kind"] as { enum?: string[] } | undefined;
    expect(kind?.enum).toEqual(expect.arrayContaining(["inventory_count", "reversal", "sale_post"]));
    const required = schema("PostingWorkItem")?.required ?? [];
    expect(required).not.toContain("sale");
    for (const f of ["workItemRef", "kind", "sourceSystem", "externalId", "payloadHash", "businessDate", "itemCursor"]) {
      expect(required).toContain(f);
    }
    expect(Object.keys(schema("PostingWorkItem")?.properties ?? {})).toContain("count");
  });

  it("the count example validates as a PostingWorkItem (the adopted shape) and as the standalone CountWorkItem", () => {
    expect(validator("PostingWorkItem")(countItem())).toBe(true);
    expect(validator("CountWorkItem")(countItem())).toBe(true);
  });

  it("an inventory_count item must carry count and may not carry sale or reversalOf", () => {
    const v = validator("PostingWorkItem");
    const { count: _c, ...noCount } = countItem();
    expect(v(noCount)).toBe(false);
    expect(v({ ...countItem(), sale: {} })).toBe(false);
    expect(v({ ...countItem(), reversalOf: null })).toBe(false);
    expect(v({ ...countItem(), kind: "inventory_disposition" })).toBe(false);
  });

  it("a sale_post or reversal item still requires sale and may not carry count", () => {
    const v = validator("PostingWorkItem");
    const { sale: _s, ...noSale } = saleItem();
    expect(v(noSale)).toBe(false);
    expect(v({ ...noSale, count: countItem().count })).toBe(false);
    expect(v({ ...noSale, kind: "reversal" })).toBe(false);
  });

  it("the ack gains verified_noop and lines, and a verified_noop carries lines and no document", () => {
    const outcome = ((schema("OutcomeAckRequest")?.properties ?? {})["outcome"] as { enum?: string[] }).enum;
    expect(outcome?.slice().sort()).toEqual(
      ["failed_transient", "permanently_rejected", "posted", "reconciliation_required", "verified_noop"],
    );
    const v = validator("OutcomeAckRequest");
    const line = { lineSeq: 1, result: "verified_noop", verifiedQtyAfter: "7", refusal: null };
    const doc = { doctype: "Stock Reconciliation", name: "MAT-RECO-2026-00017" };
    expect(v({ outcome: "verified_noop", lines: [line] })).toBe(true);
    expect(v({ outcome: "verified_noop" })).toBe(false);
    expect(v({ outcome: "verified_noop", documentRef: doc, lines: [line] })).toBe(false);
    expect(v({ outcome: "verified_noop", lines: [{ ...line, result: "adjusted" }] })).toBe(false);
    expect(
      v({
        outcome: "verified_noop",
        lines: [line, { lineSeq: 2, result: "rejected", verifiedQtyAfter: null, refusal: { code: "uom_mismatch", ackCategory: "validation", message: "m" } }],
      }),
    ).toBe(true);
    expect(v({ outcome: "posted", documentRef: doc, lines: [{ ...line, result: "adjusted" }] })).toBe(true);
    expect(v({ outcome: "posted", documentRef: doc })).toBe(true);
    expect(v({ outcome: "posted", documentRef: doc, lines: [] })).toBe(false);
    expect(v({ outcome: "posted", documentRef: doc, lines: [{ ...line, result: "bogus" }] })).toBe(false);
  });

  it("the recorded-outcome response can confirm a verified_noop, with no document", () => {
    const outcome = ((schema("RecordedOutcome")?.properties ?? {})["outcome"] as { enum?: string[] }).enum;
    expect(outcome).toContain("verified_noop");
    const v = validator("RecordedOutcome");
    const base = { workItemRef: "00000000-0000-7000-8000-00000000c001", recordedAt: "2026-11-16T09:31:00.000Z" };
    expect(v({ ...base, outcome: "verified_noop", documentRef: null })).toBe(true);
    expect(v({ ...base, outcome: "bogus" })).toBe(false);
  });

  it("a sale ack stays valid exactly as before (no lines, same outcomes)", () => {
    const v = validator("OutcomeAckRequest");
    const doc = { doctype: "Sales Invoice", name: "ACC-SINV-1" };
    expect(v({ outcome: "posted", documentRef: doc })).toBe(true);
    expect(v({ outcome: "failed_transient" })).toBe(true);
    expect(v({ outcome: "permanently_rejected", reason: { category: "validation", message: "m" } })).toBe(true);
  });
});

// ===========================================================================
// RT-1512 (Inventory Gate 5, RT-291) — reserved transfer_dispatch and
// transfer_receive kinds (1.16.0-draft)
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — RT-1512 transfer_dispatch / transfer_receive schemas (reserved in 1.16.0-draft, adopted in 1.17.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  const info = (): string => flat(feedDoc.info?.description);
  const schema = (name: string): SchemaObject | undefined => feedDoc.components?.schemas?.[name];
  const RESERVED = [
    "TransferDispatchWorkItem",
    "TransferDispatchPosting",
    "TransferDispatchLine",
    "TransferReceiveWorkItem",
    "TransferReceivePosting",
    "TransferReceiveLine",
    "ErpnextStockEntryRef",
  ];
  const examples = JSON.parse(
    readFileSync(resolve(openapiSubDir(".."), "fixtures", "transfer-posting-feed", "examples.json"), "utf8"),
  ) as { dispatch: Record<string, any>; receive: Record<string, any> };
  const validator = (name: string) => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ ...(feedDoc as object), $id: "posting-feed" });
    return ajv.compile({ $ref: `posting-feed#/components/schemas/${name}` });
  };
  const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const dispatch = () => clone(examples.dispatch);
  const receive = () => clone(examples.receive);

  it("keeps the 1.16.0 note (version moved on in 1.17.0-draft): the planning record, the owner rulings and the Connector-first order", () => {
    expect(feedDoc.info?.version).toBe("1.30.0-draft");
    expect(info()).toContain("RT-1512 (1.16.0-draft; [GATED: OpenAPI]");
    expect(info()).toContain("RT-291 comments 17800 and 17801");
    expect(info()).toContain("Backend-Core MUST NOT emit `transfer_dispatch` or `transfer_receive`");
    expect(info()).toContain("ROLLOUT ORDER (Connector first");
  });

  it("adds no operation, no operation references a transfer shape directly, and the standalone work-item shapes stay unreferenced", () => {
    expect(Object.keys(feedDoc.paths ?? {}).sort()).toEqual([PULL_PATH, ACK_PATH].sort());
    const pathsText = JSON.stringify(feedDoc.paths);
    for (const name of RESERVED) expect(pathsText).not.toContain(`"#/components/schemas/${name}"`);
    const outside = JSON.stringify(feedDoc.components?.schemas);
    for (const name of ["TransferDispatchWorkItem", "TransferReceiveWorkItem"]) {
      expect(outside).not.toContain(`"#/components/schemas/${name}"`);
    }
  });

  it("the reserved schemas are strict and carry no valuation or serial field", () => {
    for (const name of RESERVED) expect(schema(name)?.additionalProperties).toBe(false);
    for (const name of ["TransferDispatchLine", "TransferReceiveLine"]) {
      const props = Object.keys(schema(name)?.properties ?? {});
      expect(props.filter((p) => /valuation|rate|serial/i.test(p))).toEqual([]);
      expect(schema(name)?.required).toContain("erpnextBatchRef");
    }
  });

  it("the dispatch and receive examples validate", () => {
    const d = validator("TransferDispatchWorkItem");
    const r = validator("TransferReceiveWorkItem");
    expect(d(dispatch())).toBe(true);
    expect(r(receive())).toBe(true);
  });

  it("each kind is its own flat shape: wrong kind, a sale, or the other kind's body is refused", () => {
    const d = validator("TransferDispatchWorkItem");
    const r = validator("TransferReceiveWorkItem");
    expect(d({ ...dispatch(), kind: "transfer_receive" })).toBe(false);
    expect(d({ ...dispatch(), sale: {} })).toBe(false);
    expect(d({ ...dispatch(), receipt: receive().receipt })).toBe(false);
    expect(r({ ...receive(), kind: "transfer_dispatch" })).toBe(false);
    expect(r({ ...receive(), transfer: dispatch().transfer })).toBe(false);
  });

  it("the provenance key is leg-level (888, 889): transfer_dispatch:<transferId> and transfer_receipt:<receiptId>", () => {
    const d = validator("TransferDispatchWorkItem");
    const r = validator("TransferReceiveWorkItem");
    expect(d({ ...dispatch(), externalId: "transfer_receipt:00000000-0000-7000-8000-00000000d0e1" })).toBe(false);
    expect(d({ ...dispatch(), externalId: "transfer_dispatch:not-a-uuid" })).toBe(false);
    expect(r({ ...receive(), externalId: "transfer_dispatch:00000000-0000-7000-8000-00000000d2e1" })).toBe(false);
  });

  it("a receipt names its confirmed dispatch Stock Entry explicitly and links each line to a dispatch row (886)", () => {
    const r = validator("TransferReceiveWorkItem");
    const noRef = receive();
    delete noRef.receipt.dispatchDocumentRef;
    expect(r(noRef)).toBe(false);
    const wrongDoctype = receive();
    wrongDoctype.receipt.dispatchDocumentRef.doctype = "Sales Invoice";
    expect(r(wrongDoctype)).toBe(false);
    const noRow = receive();
    delete noRow.receipt.lines[0].dispatchLineSeq;
    expect(r(noRow)).toBe(false);
  });

  it("refuses missing warehouses, an empty or oversized chunk, and a zero or malformed quantity", () => {
    const d = validator("TransferDispatchWorkItem");
    for (const f of ["sourceWarehouseRef", "transitWarehouseRef", "postingDatetime", "lines"]) {
      const item = dispatch();
      delete item.transfer[f];
      expect(d(item)).toBe(false);
    }
    const empty = dispatch();
    empty.transfer.lines = [];
    expect(d(empty)).toBe(false);
    const big = dispatch();
    big.transfer.lines = Array.from({ length: 101 }, (_, i) => ({ ...big.transfer.lines[0], lineSeq: i + 1 }));
    expect(d(big)).toBe(false);
    for (const q of ["0", "-1", "1.1234567", "abc"]) {
      const item = dispatch();
      item.transfer.lines[0].quantity = q;
      expect(d(item)).toBe(false);
    }
  });
});

// ===========================================================================
// RT-1514 (Inventory Gate 5, RT-291) — the feed adopts transfer_dispatch and
// transfer_receive on PostingWorkItem (1.17.0-draft)
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — RT-1514 adopts the transfer kinds (1.17.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  const info = (): string => flat(feedDoc.info?.description);
  const schema = (name: string): SchemaObject | undefined => feedDoc.components?.schemas?.[name];
  const examples = JSON.parse(
    readFileSync(resolve(openapiSubDir(".."), "fixtures", "transfer-posting-feed", "examples.json"), "utf8"),
  ) as { dispatch: Record<string, any>; receive: Record<string, any> };
  const countExamples = JSON.parse(
    readFileSync(resolve(openapiSubDir(".."), "fixtures", "count-posting-feed", "examples.json"), "utf8"),
  ) as { workItem: { normal: Record<string, any> } };
  const validator = (name: string) => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ ...(feedDoc as object), $id: "posting-feed" });
    return ajv.compile({ $ref: `posting-feed#/components/schemas/${name}` });
  };
  const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const dispatch = () => clone(examples.dispatch);
  const receive = () => clone(examples.receive);

  it("bumps to 1.17.0-draft with a note citing the authorization, the Connector adoption and the heartbeat caveat", () => {
    expect(feedDoc.info?.version).toBe("1.30.0-draft");
    expect(info()).toContain("RT-1514 (1.17.0-draft; [GATED: contract]");
    expect(info()).toContain("the feed adopts `transfer_dispatch` and `transfer_receive`");
    expect(info()).toContain("Backend-Core MUST NOT emit");
    expect(info()).toContain("`acceptedWorkItemKinds`");
  });

  it("widens the kind enum by the two transfer kinds (RT-1692 later adds the purchase kinds, RT-1703 the opening kinds) and adds the optional transfer and receipt bodies", () => {
    const kind = (schema("PostingWorkItem")?.properties ?? {})["kind"] as { enum?: string[] } | undefined;
    expect(kind?.enum?.slice().sort()).toEqual(
      [
        "drawer_cash", // RTV-111 (1.24.0-draft)
        "inventory_count",
        "opening_ledger",
        "opening_stock",
        "purchase_invoice",
        "purchase_receipt",
        "purchase_return",
        "reversal",
        "sale_post",
        "stock_write_off", // RTV-32 (1.27.0-draft)
        "supplier_payment",
        "transfer_dispatch",
        "transfer_receive",
      ], // RT-1692 (1.19.0-draft) adds the four purchase kinds, RT-1703 (1.21.0-draft) the two opening kinds
    );
    const props = schema("PostingWorkItem")?.properties ?? {};
    expect(JSON.stringify(props["transfer"])).toContain("#/components/schemas/TransferDispatchPosting");
    expect(JSON.stringify(props["receipt"])).toContain("#/components/schemas/TransferReceivePosting");
    const required = schema("PostingWorkItem")?.required ?? [];
    expect(required).not.toContain("transfer");
    expect(required).not.toContain("receipt");
  });

  it("the dispatch and receive examples validate as a PostingWorkItem (the adopted shape)", () => {
    const v = validator("PostingWorkItem");
    expect(v(dispatch())).toBe(true);
    expect(v(receive())).toBe(true);
  });

  it("each transfer kind carries exactly its own body and no sale, reversalOf, count or the other body", () => {
    const v = validator("PostingWorkItem");
    const noTransfer = dispatch();
    delete noTransfer.transfer;
    expect(v(noTransfer)).toBe(false);
    expect(v({ ...dispatch(), receipt: receive().receipt })).toBe(false);
    expect(v({ ...dispatch(), sale: {} })).toBe(false);
    expect(v({ ...dispatch(), reversalOf: null })).toBe(false);
    expect(v({ ...dispatch(), count: countExamples.workItem.normal.count })).toBe(false);
    const noReceipt = receive();
    delete noReceipt.receipt;
    expect(v(noReceipt)).toBe(false);
    expect(v({ ...receive(), transfer: dispatch().transfer })).toBe(false);
  });

  it("a sale, reversal or count item may not carry a transfer or receipt body", () => {
    const v = validator("PostingWorkItem");
    const count = clone(countExamples.workItem.normal);
    expect(v(count)).toBe(true);
    expect(v({ ...count, transfer: dispatch().transfer })).toBe(false);
    expect(v({ ...count, receipt: receive().receipt })).toBe(false);
    // the sale body shape is validated elsewhere; here only the kind conditional matters
    const saleWithTransfer: Record<string, any> = {
      ...dispatch(),
      kind: "sale_post",
      sale: { __placeholder: true },
    };
    expect(saleWithTransfer["transfer"]).toBeDefined();
    expect(v(saleWithTransfer)).toBe(false);
  });

  it("the externalId of a transfer item is its leg-level provenance key (888, 889) for its own kind", () => {
    const v = validator("PostingWorkItem");
    expect(v({ ...dispatch(), externalId: "transfer_receipt:00000000-0000-7000-8000-00000000d0e1" })).toBe(false);
    expect(v({ ...dispatch(), externalId: "transfer_dispatch:not-a-uuid" })).toBe(false);
    expect(v({ ...receive(), externalId: "transfer_dispatch:00000000-0000-7000-8000-00000000d2e1" })).toBe(false);
  });

  it("an ack for a transfer leg is a plain posted outcome with a Stock Entry documentRef (no ack change)", () => {
    const v = validator("OutcomeAckRequest");
    expect(v({ outcome: "posted", documentRef: { doctype: "Stock Entry", name: "MAT-STE-2026-00042" } })).toBe(true);
    expect(Object.keys(schema("OutcomeAckRequest")?.properties ?? {}).sort()).toEqual(
      ["documentRef", "etaStatus", "lines", "outcome", "reason", "resolutionVersion"],
    );
  });
});

// ===========================================================================
// RT-1549 (Inventory Gate 5, RT-291) — description-only correction of the RT-1514
// heartbeat caveat once RT-1519 widened connector-health `acceptedWorkItemKinds`
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — RT-1549 corrects the RT-1514 heartbeat caveat (description only, 1.17.0-draft)", () => {
  const info = (): string => (feedDoc.info?.description ?? "").replace(/\s+/g, " ");

  it("keeps 1.17.0-draft: the note changes the description and nothing else", () => {
    expect(feedDoc.info?.version).toBe("1.30.0-draft");
    expect(info()).toContain("RT-1549 (1.17.0-draft, description only; [GATED: contract]");
    expect(info()).toContain("no schema, enum, example, path or `info.version`");
  });

  it("no longer says the Connector advertises only the first three kinds", () => {
    expect(info()).not.toContain("deliberately keeps advertising");
    expect(info()).not.toContain("advertising only");
    expect(info()).not.toContain("must not read their absence");
  });

  it("states that the heartbeat lists both transfer kinds (RT-1519, connector-health 1.3.0-draft)", () => {
    expect(info()).toContain("RT-1519 (connector-health 1.3.0-draft, merged as `f1033993`)");
    expect(info()).toContain("The heartbeat therefore lists both transfer kinds");
  });

  it("allows Backend-Core to emit the transfer kinds only for a tenant whose Connector reports both", () => {
    expect(info()).toContain(
      "only for a tenant whose Connector's recent heartbeat reports BOTH in `acceptedWorkItemKinds`",
    );
    expect(info()).toContain("only once RT-1513 has deployed its runtime and activated that tenant");
    expect(info()).toContain("must not emit transfer work items for that tenant");
  });

  it("keeps the RT-1514 deploy-order rule and points its heartbeat condition at RT-1519", () => {
    expect(info()).toContain("Backend-Core MUST NOT emit");
    expect(info()).toContain("(met by connector-health 1.3.0-draft, RT-1519; see the RT-1549 note below)");
  });
});

// ===========================================================================
// RTV-111 — the drawer cash kind (1.24.0-draft)
// ===========================================================================
describe("erpnext-connector/posting-feed.yaml — RTV-111 adds the drawer cash kind (1.24.0-draft)", () => {
  const info = (): string => (feedDoc.info?.description ?? "").replace(/\s+/g, " ");
  const schema = (name: string): SchemaObject | undefined => feedDoc.components?.schemas?.[name];
  const SHIFT = "0192f0aa-0000-7000-8000-000000000202";
  const MOVEMENT = "0192f0aa-0000-7000-8000-000000000203";
  const valid = (value: unknown): boolean => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ ...(feedDoc as object), $id: "posting-feed" });
    return ajv.compile({ $ref: "posting-feed#/components/schemas/PostingWorkItem" })(value) as boolean;
  };
  const common = {
    shiftRef: SHIFT,
    storeId: "0192f0aa-0000-7000-8000-000000000204",
    direction: "out",
    amount: "50.00",
    currencyCode: "EGP",
    occurredAt: "2026-12-24T22:30:00.000Z",
  };
  const item = (externalId: string, drawerCash: Record<string, unknown>): Record<string, unknown> => ({
    workItemRef: "0192f0aa-0000-7000-8000-000000000201",
    kind: "drawer_cash",
    sourceSystem: "retail-tower",
    externalId,
    payloadHash: "c".repeat(64),
    businessDate: "2026-12-25",
    itemCursor: "c-1",
    drawerCash,
  });
  const movement = (patch: Record<string, unknown> = {}) =>
    item(`drawer_cash:movement:${MOVEMENT}`, {
      ...common,
      fact: "movement",
      movementRef: MOVEMENT,
      reasonCode: "petty_expense",
      ...patch,
    });
  const variance = (patch: Record<string, unknown> = {}) =>
    item(`drawer_cash:variance:${SHIFT}`, { ...common, fact: "variance", ...patch });

  it("states what posts, what never posts, and that Backend-Core must not emit it yet", () => {
    expect(feedDoc.info?.version).toBe("1.30.0-draft");
    expect(info()).toContain("RTV-111 (1.24.0-draft; [GATED: contract]");
    expect(info()).toContain("Backend-Core MUST NOT emit `drawer_cash` until");
    expect(info()).toContain("One entry per fact is provisional until an accountant confirms it.");
  });

  it("accepts every reason in both directions, and a count that is over or short", () => {
    for (const direction of ["in", "out"]) {
      for (const reasonCode of ["bank_drop", "float_top_up", "petty_expense", "other"]) {
        expect(valid(movement({ direction, reasonCode }))).toBe(true);
      }
      expect(valid(variance({ direction }))).toBe(true);
    }
  });

  it("a movement needs its reference and reason; a variance may carry neither", () => {
    for (const field of ["movementRef", "reasonCode"]) {
      const broken = movement();
      delete (broken["drawerCash"] as Record<string, unknown>)[field];
      expect(valid(broken)).toBe(false);
    }
    expect(valid(variance({ movementRef: MOVEMENT }))).toBe(false);
    expect(valid(variance({ reasonCode: "other" }))).toBe(false);
  });

  it.each([
    ["an upper-case reference", { movementRef: MOVEMENT.toUpperCase() }],
    ["a zero amount", { amount: "0.00" }],
    ["a negative amount", { amount: "-5.00" }],
    ["a float", { amount: 5 }],
    ["an unknown reason", { reasonCode: "over_short" }],
    ["the note a cashier typed", { note: "taxi" }],
    ["an account name", { account: "Cash - RT" }],
    ["the approver", { approvedBy: SHIFT }],
  ])("refuses %s", (_label, patch) => {
    expect(valid(movement(patch))).toBe(false);
  });

  it("binds the key to the kind", () => {
    for (const externalId of [
      `drawer_cash:float:${SHIFT}`,
      `drawer_cash:movement:${MOVEMENT.toUpperCase()}`,
      "drawer_cash:movement:1",
      `opening_stock:${MOVEMENT}`,
    ]) {
      expect(valid({ ...movement(), externalId })).toBe(false);
    }
  });

  it("carries its own body only, and no other kind may carry it", () => {
    const conditionals = (schema("PostingWorkItem") as { allOf?: Array<Record<string, any>> }).allOf ?? [];
    const forbids = (c: Record<string, any>): string[] =>
      (c["then"]?.not?.anyOf ?? c["then"]?.allOf?.flatMap((x: any) => x.not?.anyOf ?? []) ?? []).flatMap(
        (x: { required: string[] }) => x.required,
      );
    const kindsOf = (c: Record<string, any>): string[] => {
      const k = c["if"]?.properties?.kind ?? {};
      return k.enum ?? [k.const];
    };
    const kinds = ((schema("PostingWorkItem")?.properties ?? {})["kind"] as { enum: string[] }).enum;
    for (const kind of kinds.filter((k) => k !== "drawer_cash")) {
      expect({ kind, forbids: conditionals.some((c) => kindsOf(c).includes(kind) && forbids(c).includes("drawerCash")) })
        .toEqual({ kind, forbids: true });
    }
    expect(valid({ ...movement(), drawerCash: undefined, sale: {} })).toBe(false);
    expect(valid({ ...movement(), reversalOf: null })).toBe(false);
    const none = movement();
    delete none["drawerCash"];
    expect(valid(none)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// RTV-32 — the hand write-off kind (1.29.0-draft)
// ---------------------------------------------------------------------------
describe("erpnext-connector/posting-feed.yaml — RTV-32 adds the write-off kind (1.29.0-draft)", () => {
  const info = (): string => String(feedDoc.info?.description ?? "");

  it("states the account rule and that Backend-Core must not emit it yet", () => {
    expect(feedDoc.info?.version).toBe("1.30.0-draft");
    expect(info()).toContain("RTV-32");
    expect(info()).toContain("stock_write_off");
  });
});
