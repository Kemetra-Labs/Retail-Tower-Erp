/**
 * apps/api/test/inventory/contract/inventory.contract.spec.ts
 *
 * Slice 009-CONTRACT (T010 + T011) — OpenAPI conformance test for
 * `packages/contracts/openapi/inventory/inventory.yaml`.
 *
 * Mirrors `apps/api/test/catalog/sales/contract/sales.contract.spec.ts`:
 *
 *   * Loads the new contract via the production `loadOpenApiContracts` helper
 *     with an explicit `dir`, because the helper's directory scan is
 *     non-recursive (`apps/api/src/openapi/loader.ts` uses `readdirSync(dir)`
 *     with no recursive flag). The nested `inventory/` sub-directory is
 *     therefore NOT picked up by the umbrella `loadOpenApiContracts()` call, so
 *     it must be loaded explicitly here. T011 is consequently a no-op: there is
 *     no central YAML registry to extend (same verdict as 005 T504 / 008 T011).
 *
 *   * Asserts presence of the five 009 operationIds (plus RT-432's listStockLocations
 *     and RT-448's listTrackingIdentities) and their uniqueness against
 *     the existing top-level contracts (stop condition: "if any operationId
 *     collides with or renames a shipped 005/007/008 operationId").
 *
 *   * Asserts the AUTH SPLIT (plan §4.2): the five operator operations are
 *     secured with `cookieAuth` (NOT a `/api/pos/v1/` device-token surface —
 *     a 009 stop condition). The retired sale-linked backfill and its
 *     `platformAdmin` scheme are gone (RT-1099).
 *
 *   * Asserts the write operations declare the REQUIRED `Idempotency-Key`
 *     header (FR-030); the read does not.
 *
 *   * Verifies structural conventions: OpenAPI 3.1 of record, the `cookieAuth`
 *     `dp2_session` scheme (mirrors `auth.openapi.yaml` / `outbox.openapi.yaml`),
 *     the canonical `Error` envelope, the on-hand projection carrying the
 *     `negativeBalance` flag (FR-024), strict command schemas (no
 *     mass-assignment, FR-052), and the ABSENCE of any PII / money / payment /
 *     tender field name (§XIV).
 *
 * The spec is structural / load-only (no app boot, no HTTP requests). The
 * controller / service are authored in the 009-US1-ONHAND slice onward.
 */
import "reflect-metadata";

import { resolve } from "node:path";

import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

import {
  INVENTORY_REASON_CODES,
  INVENTORY_STATUSES,
  RETURN_LANDING_STATUSES,
  SAFETY_REASON_CODE_PATTERN,
  TRACKING_HOLD_KINDS,
} from "@data-pulse-2/db";

import { loadOpenApiContracts } from "../../../src/openapi/loader";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const NEW_CONTRACT_ID = "inventory";

const OPERATION_IDS = [
  "createStockMovement",
  "getOnHand",
  "listStockMovements",
  "recordStockCount",
  "listStockLocations",
  "listTrackingIdentities",
  // RT-435: status moves, relocations and the return landing policy.
  "createStatusMove",
  "createRelocation",
  "getReturnLandingPolicy",
  "setReturnLandingPolicy",
  // RT-449: tracking holds, recall and the identity expiry correction.
  "placeQualityHold",
  "getTrackingHold",
  "releaseTrackingHold",
  "createInventoryRecall",
  "getInventoryRecall",
  "correctTrackingIdentityExpiry",
  // RT-449 PR 2: the Safety TTL setting and the computed safety findings.
  "getSafetyTtlSetting",
  "setSafetyTtlSetting",
  "listInventorySafetyFindings",
  // RT-1081: the tracking Console reads.
  "listTrackingHolds",
  "listInventoryRecalls",
  "getTrackingIdentity",
  "getTrackingIdentityPositions",
  "listTrackingIdentityExpiryCorrections",
  // RT-451 Step 0: the Tracking Resolution queue and its bind (served since
  // RT-451 S5) and the sale-line findings (served since RT-451 S3).
  "listTrackingResolutionQueue",
  "bindTrackingResolution",
  "listSaleLineFindings",
  // RT-451 S2 (contract-only): the tenant's tracked-selling on/off setting.
  "getTrackedSellingSetting",
  "setTrackedSellingSetting",
  // RT-1419 (contract-only): the Count Session surface.
  "approveCountSession",
  "cancelCountSession",
  "createCountSession",
  "getCountSession",
  "listCountLateEventFindings",
  "getCountSelfApprovalSetting",
  "setCountSelfApprovalSetting",
  "getCountSessionsSetting",
  "setCountSessionsSetting",
  "listCountSessions",
  "listCountVarianceLines",
  "recordCountObservations",
  "requestCountRecount",
  "resolveCountLateEvent",
  "submitCountSession",
  "takeCountCut",
  // RT-1512 (contract-only): the Gate 5 shipment transfer surface.
  "approveShipmentTransfer",
  "cancelShipmentTransfer",
  "closeShipmentTransfer",
  "createShipmentTransfer",
  "dispatchShipmentTransfer",
  "getShipmentTransfer",
  "listShipmentTransferReceipts",
  "listShipmentTransfers",
  "recordShipmentTransferReceipt",
  // RT-1517: the tenant's shipment-Transfer activation switch.
  "getShipmentTransfersSetting",
  "setShipmentTransfersSetting",
  // RTV-28, RTV-46: write-off requests, asking to close a Transfer short, and the limit.
  "approveWriteOffRequest",
  "cancelWriteOffRequest",
  "createWriteOffRequest",
  "rejectWriteOffRequest",
  "requestTransferShortClose",
  "getWriteOffLimit",
  "getWriteOffRequest",
  "listWriteOffRequests",
  "listWriteOffBatches",
  "setWriteOffLimit",
] as const;

// Operator-surface ops use cookieAuth.
const OPERATOR_OPERATION_IDS = [
  "createStockMovement",
  "getOnHand",
  "listStockMovements",
  "recordStockCount",
  "listStockLocations",
  "listTrackingIdentities",
  "createStatusMove",
  "createRelocation",
  "getReturnLandingPolicy",
  "setReturnLandingPolicy",
  "placeQualityHold",
  "getTrackingHold",
  "releaseTrackingHold",
  "createInventoryRecall",
  "getInventoryRecall",
  "correctTrackingIdentityExpiry",
  "getSafetyTtlSetting",
  "setSafetyTtlSetting",
  "listInventorySafetyFindings",
  // RT-1081: the tracking Console reads.
  "listTrackingHolds",
  "listInventoryRecalls",
  "getTrackingIdentity",
  "getTrackingIdentityPositions",
  "listTrackingIdentityExpiryCorrections",
  "listTrackingResolutionQueue",
  "bindTrackingResolution",
  "listSaleLineFindings",
  "getTrackedSellingSetting",
  "setTrackedSellingSetting",
  // RT-1419: the Count Session surface.
  "approveCountSession",
  "cancelCountSession",
  "createCountSession",
  "getCountSession",
  "listCountLateEventFindings",
  "getCountSelfApprovalSetting",
  "setCountSelfApprovalSetting",
  "getCountSessionsSetting",
  "setCountSessionsSetting",
  "listCountSessions",
  "listCountVarianceLines",
  "recordCountObservations",
  "requestCountRecount",
  "resolveCountLateEvent",
  "submitCountSession",
  "takeCountCut",
  // RT-1512 (contract-only): the Gate 5 shipment transfer surface.
  "approveShipmentTransfer",
  "cancelShipmentTransfer",
  "closeShipmentTransfer",
  "createShipmentTransfer",
  "dispatchShipmentTransfer",
  "getShipmentTransfer",
  "listShipmentTransferReceipts",
  "listShipmentTransfers",
  "recordShipmentTransferReceipt",
  // RT-1517: the tenant's shipment-Transfer activation switch.
  "getShipmentTransfersSetting",
  "setShipmentTransfersSetting",
  // RTV-28, RTV-46: write-off requests, asking to close a Transfer short, and the limit.
  "approveWriteOffRequest",
  "cancelWriteOffRequest",
  "createWriteOffRequest",
  "rejectWriteOffRequest",
  "requestTransferShortClose",
  "getWriteOffLimit",
  "getWriteOffRequest",
  "listWriteOffRequests",
  "listWriteOffBatches",
  "setWriteOffLimit",
];

// Write ops that MUST carry a required Idempotency-Key.
const WRITE_OPERATION_IDS = [
  "createStockMovement",
  "recordStockCount",
  "createStatusMove",
  "createRelocation",
  "placeQualityHold",
  "createInventoryRecall",
  "correctTrackingIdentityExpiry",
  "bindTrackingResolution",
  // RT-1419: Count Session commands.
  "approveCountSession",
  "cancelCountSession",
  "createCountSession",
  "recordCountObservations",
  "requestCountRecount",
  "resolveCountLateEvent",
  "submitCountSession",
  "takeCountCut",
  // RT-1512: shipment transfer commands.
  "approveShipmentTransfer",
  "cancelShipmentTransfer",
  "closeShipmentTransfer",
  "createShipmentTransfer",
  "dispatchShipmentTransfer",
  "recordShipmentTransferReceipt",
  // RTV-28, RTV-46: write-off requests, asking to close a Transfer short, and the limit.
  "approveWriteOffRequest",
  "cancelWriteOffRequest",
  "createWriteOffRequest",
  "rejectWriteOffRequest",
  "requestTransferShortClose",
];
// releaseTrackingHold is naturally idempotent (a released hold is final; a
// second release writes nothing), so it carries no Idempotency-Key.
// setReturnLandingPolicy, setSafetyTtlSetting and setTrackedSellingSetting are
// PUTs of the whole value: repeating one is naturally idempotent, so it carries
// no Idempotency-Key (and is in neither list).
const READ_OPERATION_IDS = [
  "getOnHand",
  "listStockMovements",
  "listStockLocations",
  "listTrackingIdentities",
  "getReturnLandingPolicy",
  "getTrackingHold",
  "getInventoryRecall",
  "releaseTrackingHold",
  "getSafetyTtlSetting",
  "listInventorySafetyFindings",
  // RT-1081: the tracking Console reads.
  "listTrackingHolds",
  "listInventoryRecalls",
  "getTrackingIdentity",
  "getTrackingIdentityPositions",
  "listTrackingIdentityExpiryCorrections",
  "listTrackingResolutionQueue",
  "listSaleLineFindings",
  "getTrackedSellingSetting",
  // RTV-28, RTV-46: write-off requests, asking to close a Transfer short, and the limit.
  "getWriteOffLimit",
  "getWriteOffRequest",
  "listWriteOffRequests",
  "listWriteOffBatches",
];

// RT-1419: the Count Session reads (the commands are in WRITE_OPERATION_IDS).
const COUNT_SESSION_READ_IDS = [
  // RT-1512: the shipment transfer reads.
  "getShipmentTransfer",
  "listShipmentTransferReceipts",
  "listShipmentTransfers",
  "getCountSelfApprovalSetting",
  "listCountSessions",
  "getCountSession",
  "listCountVarianceLines",
  "listCountLateEventFindings",
];

const MOVEMENTS_PATH = "/api/inventory/v1/stores/{storeId}/movements";
const ON_HAND_PATH = "/api/inventory/v1/on-hand/{storeId}/{productId}";
const LEGACY_TRANSFERS_PATH = "/api/inventory/v1/transfers";
const COUNTS_PATH = "/api/inventory/v1/stores/{storeId}/counts";
const LOCATIONS_PATH = "/api/inventory/v1/stores/{storeId}/locations";
const TRACKING_IDENTITIES_PATH = "/api/inventory/v1/products/{productId}/tracking-identities";
const STATUS_MOVES_PATH = "/api/inventory/v1/stores/{storeId}/status-moves";
const RELOCATIONS_PATH = "/api/inventory/v1/stores/{storeId}/relocations";
const RETURN_LANDING_PATH = "/api/inventory/v1/settings/return-landing";
const HOLDS_PATH = "/api/inventory/v1/tracking-holds";
const HOLD_PATH = "/api/inventory/v1/tracking-holds/{holdId}";
const HOLD_RELEASE_PATH = "/api/inventory/v1/tracking-holds/{holdId}/release";
const RECALLS_PATH = "/api/inventory/v1/recalls";
const RECALL_PATH = "/api/inventory/v1/recalls/{recallId}";
const EXPIRY_CORRECTIONS_PATH = "/api/inventory/v1/tracking-identities/{identityId}/expiry-corrections";
const SAFETY_TTL_PATH = "/api/inventory/v1/settings/safety-ttl";
const SAFETY_FINDINGS_PATH = "/api/inventory/v1/safety/findings";
const IDENTITY_PATH = "/api/inventory/v1/tracking-identities/{identityId}";
const IDENTITY_POSITIONS_PATH = "/api/inventory/v1/tracking-identities/{identityId}/positions";
const SALE_LINE_FINDINGS_PATH = "/api/inventory/v1/safety/sale-line-findings";
const RESOLUTION_QUEUE_PATH = "/api/inventory/v1/tracking-resolutions";
const RESOLUTION_BIND_PATH = "/api/inventory/v1/tracking-resolutions/{saleId}/bind";
const TRACKED_SELLING_PATH = "/api/inventory/v1/settings/tracked-selling";

// Field-name substrings forbidden anywhere in the contract (§XIV — no PII /
// money / payment / tender on the inventory ledger in v1).
const FORBIDDEN_FIELD_SUBSTRINGS = [
  "currency",
  "money",
  "amount",
  "price",
  "tender",
  "payment",
  "card",
  "cash",
  "customer",
  "email",
  "phone",
  "address",
];

// ---------------------------------------------------------------------------
// Shared types — keep narrow; the loader returns `unknown` documents.
// ---------------------------------------------------------------------------

interface OperationObject {
  operationId?: string;
  security?: Array<Record<string, unknown>>;
  parameters?: Array<{
    $ref?: string;
    in?: string;
    name?: string;
    required?: boolean;
    schema?: Record<string, unknown>;
  }>;
  requestBody?: Record<string, unknown>;
  responses?: Record<string, unknown>;
}

type PathItem = Record<string, OperationObject>;

interface SchemaObject {
  type?: string | string[];
  pattern?: string;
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

let inventoryDoc: OpenApiDocument;
let topLevelOperationIds: Set<string>;

/**
 * Resolve the inventory contract directory from this spec file's location.
 *
 * Layout:
 *   apps/api/test/inventory/contract/inventory.contract.spec.ts
 *   →  ../../../../..  = <repo root>
 *   →  <repo root>/packages/contracts/openapi/inventory
 */
function inventoryContractsDir(): string {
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
    "inventory",
  );
}

beforeAll(() => {
  const inventoryContracts = loadOpenApiContracts({ dir: inventoryContractsDir() });
  const newContract = inventoryContracts.find((c) => c.id === NEW_CONTRACT_ID);
  if (!newContract) {
    const ids = inventoryContracts.map((c) => c.id).join(", ");
    throw new Error(
      `${NEW_CONTRACT_ID} contract not found under ${inventoryContractsDir()}; loaded ids: [${ids}]`,
    );
  }
  inventoryDoc = newContract.document as OpenApiDocument;

  // Build the set of operationIds across the *existing* top-level contracts so
  // the uniqueness check can reject any collision/rename. The default-dir
  // loader exercises the same surface production startup uses.
  const topLevelContracts = loadOpenApiContracts();
  topLevelOperationIds = new Set<string>();
  for (const contract of topLevelContracts) {
    const doc = contract.document as OpenApiDocument;
    if (!doc.paths) continue;
    for (const path of Object.values(doc.paths)) {
      for (const op of Object.values(path)) {
        if (op && typeof op.operationId === "string") {
          topLevelOperationIds.add(op.operationId);
        }
      }
    }
  }
});

function inventoryOperations(): Array<{
  path: string;
  method: string;
  op: OperationObject;
}> {
  const out: Array<{ path: string; method: string; op: OperationObject }> = [];
  const paths = inventoryDoc.paths ?? {};
  for (const [path, item] of Object.entries(paths)) {
    for (const [method, op] of Object.entries(item)) {
      out.push({ path, method, op });
    }
  }
  return out;
}

function findOp(operationId: string): OperationObject | undefined {
  return inventoryOperations().find((o) => o.op.operationId === operationId)?.op;
}

// ===========================================================================
// 1. Loadability + document-level conventions
// ===========================================================================
describe("inventory/inventory.yaml — loadability", () => {
  it("is parseable by the production OpenAPI loader", () => {
    expect(inventoryDoc).toBeDefined();
    expect(typeof inventoryDoc).toBe("object");
  });

  it("declares OpenAPI 3.1 of record (matches the other contracts in this repo)", () => {
    expect(inventoryDoc.openapi).toBe("3.1.0");
  });

  it("declares an info block with title and a *-draft version", () => {
    expect(inventoryDoc.info?.title).toEqual(expect.any(String));
    expect(inventoryDoc.info?.version).toEqual(expect.stringMatching(/-draft$/));
  });

  it("declares the cookieAuth dp2_session scheme (mirrors auth/outbox contracts)", () => {
    const schemes = inventoryDoc.components?.securitySchemes ?? {};
    const cookie = schemes["cookieAuth"] as
      | { type?: string; in?: string; name?: string }
      | undefined;
    expect(cookie?.type).toBe("apiKey");
    expect(cookie?.in).toBe("cookie");
    expect(cookie?.name).toBe("dp2_session");
  });

  it("declares no platformAdmin scheme: the retired backfill was its only user (RT-1099)", () => {
    const schemes = inventoryDoc.components?.securitySchemes ?? {};
    expect(Object.keys(schemes)).toEqual(["cookieAuth"]);
  });
});

// ===========================================================================
// 2. Operations present, uniquely named, correctly secured
// ===========================================================================
describe("inventory/inventory.yaml — operations", () => {
  it("declares exactly the six 009 operationIds, RT-432's listStockLocations, RT-448's listTrackingIdentities, RT-435's four, RT-449's nine, RT-451's five and RT-1081's five", () => {
    const ids = inventoryOperations()
      .map((o) => o.op.operationId)
      .filter((id): id is string => typeof id === "string")
      .sort();
    expect(ids).toEqual([...OPERATION_IDS].sort());
  });

  it("maps each operationId to its expected path + method", () => {
    expect(inventoryDoc.paths?.[MOVEMENTS_PATH]?.["post"]?.operationId).toBe(
      "createStockMovement",
    );
    expect(inventoryDoc.paths?.[MOVEMENTS_PATH]?.["get"]?.operationId).toBe(
      "listStockMovements",
    );
    expect(inventoryDoc.paths?.[ON_HAND_PATH]?.["get"]?.operationId).toBe("getOnHand");
    expect(inventoryDoc.paths?.[COUNTS_PATH]?.["post"]?.operationId).toBe(
      "recordStockCount",
    );
    expect(inventoryDoc.paths?.[LOCATIONS_PATH]?.["get"]?.operationId).toBe(
      "listStockLocations",
    );
    expect(inventoryDoc.paths?.[TRACKING_IDENTITIES_PATH]?.["get"]?.operationId).toBe(
      "listTrackingIdentities",
    );
    expect(inventoryDoc.paths?.[STATUS_MOVES_PATH]?.["post"]?.operationId).toBe("createStatusMove");
    expect(inventoryDoc.paths?.[RELOCATIONS_PATH]?.["post"]?.operationId).toBe("createRelocation");
    expect(inventoryDoc.paths?.[RETURN_LANDING_PATH]?.["get"]?.operationId).toBe(
      "getReturnLandingPolicy",
    );
    expect(inventoryDoc.paths?.[RETURN_LANDING_PATH]?.["put"]?.operationId).toBe(
      "setReturnLandingPolicy",
    );
  });

  it.each([
    [HOLDS_PATH, "post", "placeQualityHold"],
    [HOLD_PATH, "get", "getTrackingHold"],
    [HOLD_RELEASE_PATH, "post", "releaseTrackingHold"],
    [RECALLS_PATH, "post", "createInventoryRecall"],
    [RECALL_PATH, "get", "getInventoryRecall"],
    [EXPIRY_CORRECTIONS_PATH, "post", "correctTrackingIdentityExpiry"],
    [SAFETY_TTL_PATH, "get", "getSafetyTtlSetting"],
    [SAFETY_TTL_PATH, "put", "setSafetyTtlSetting"],
    [SAFETY_FINDINGS_PATH, "get", "listInventorySafetyFindings"],
    [HOLDS_PATH, "get", "listTrackingHolds"],
    [RECALLS_PATH, "get", "listInventoryRecalls"],
    [IDENTITY_PATH, "get", "getTrackingIdentity"],
    [IDENTITY_POSITIONS_PATH, "get", "getTrackingIdentityPositions"],
    [EXPIRY_CORRECTIONS_PATH, "get", "listTrackingIdentityExpiryCorrections"],
  ])("RT-449 / RT-1081: maps %s %s to %s", (path, method, operationId) => {
    expect(inventoryDoc.paths?.[path]?.[method]?.operationId).toBe(operationId);
  });

  it("does NOT collide with or rename any shipped top-level operationId", () => {
    for (const id of OPERATION_IDS) {
      expect(topLevelOperationIds.has(id)).toBe(false);
    }
  });

  it("secures every operator operation with cookieAuth", () => {
    for (const id of OPERATOR_OPERATION_IDS) {
      const op = findOp(id);
      expect(op).toBeDefined();
      expect(op?.security).toContainEqual({ cookieAuth: [] });
    }
  });


  it("models NO operation as a /api/pos/v1/ device-token route (009 is a cookieAuth surface)", () => {
    const paths = Object.keys(inventoryDoc.paths ?? {});
    for (const p of paths) {
      expect(p.startsWith("/api/pos/")).toBe(false);
      expect(p.startsWith("/api/inventory/v1/")).toBe(true);
    }
  });
});

// ===========================================================================
// 3. Idempotency — required Idempotency-Key on every write
// ===========================================================================
describe("inventory/inventory.yaml — idempotency", () => {
  it("requires the Idempotency-Key header on every write operation", () => {
    for (const id of WRITE_OPERATION_IDS) {
      const op = findOp(id);
      expect(op).toBeDefined();
      const params = op?.parameters ?? [];
      const hasIdempotencyRef = params.some(
        (p) => p.$ref === "#/components/parameters/IdempotencyKey",
      );
      expect(hasIdempotencyRef).toBe(true);
    }
    const idemParam = inventoryDoc.components?.parameters?.["IdempotencyKey"] as
      | { name?: string; in?: string; required?: boolean }
      | undefined;
    expect(idemParam?.name).toBe("Idempotency-Key");
    expect(idemParam?.in).toBe("header");
    expect(idemParam?.required).toBe(true);
  });

  it("does NOT require an Idempotency-Key on read operations", () => {
    for (const id of [...READ_OPERATION_IDS, ...COUNT_SESSION_READ_IDS]) {
      const params = findOp(id)?.parameters ?? [];
      const hasIdempotencyRef = params.some(
        (p) => p.$ref === "#/components/parameters/IdempotencyKey",
      );
      expect(hasIdempotencyRef).toBe(false);
    }
  });
});

// ===========================================================================
// 4. Projections + envelope conventions
// ===========================================================================
describe("inventory/inventory.yaml — projections + envelope", () => {
  it("declares the canonical Error envelope (error.code + error.message)", () => {
    const err = inventoryDoc.components?.schemas?.["Error"];
    expect(err).toBeDefined();
    expect(err?.required).toContain("error");
  });

  it("movement projection carries the acting principal createdBy (FR-004)", () => {
    const mv = inventoryDoc.components?.schemas?.["StockMovement"];
    expect(mv).toBeDefined();
    expect(mv?.required).toContain("createdBy");
    const props = (mv?.properties ?? {}) as Record<string, { format?: string }>;
    expect(props["createdBy"]).toBeDefined();
  });

  it("on-hand projection carries the negativeBalance flag (FR-024)", () => {
    const onHand = inventoryDoc.components?.schemas?.["OnHand"];
    expect(onHand).toBeDefined();
    expect(onHand?.required).toContain("negativeBalance");
    const props = (onHand?.properties ?? {}) as Record<
      string,
      { type?: string | string[] }
    >;
    expect(props["negativeBalance"]?.type).toBe("boolean");
  });

  it("bounds DecimalQuantity to the numeric(19,4) Zod shape", () => {
    // inventory.controller.ts DecimalQtySchema: ≤15 integer digits, ≤4 fraction digits.
    expect(inventoryDoc.components?.schemas?.["DecimalQuantity"]?.pattern).toBe(
      "^-?\\d{1,15}(\\.\\d{1,4})?$",
    );
  });

  it("command schemas are strict (additionalProperties: false — mass-assignment ban, FR-052)", () => {
    const commandSchemas = [
      "CreateStockMovementCommand",
      "RecordStockCountCommand",
      "CreateStatusMoveCommand",
      "CreateRelocationCommand",
      "SetReturnLandingPolicyCommand",
      "SetSafetyTtlSettingCommand",
      "SetTrackedSellingSettingCommand",
      "PlaceQualityHoldCommand",
      "ReleaseTrackingHoldCommand",
      "CreateInventoryRecallCommand",
      "CorrectTrackingIdentityExpiryCommand",
    ];
    for (const name of commandSchemas) {
      const schema = inventoryDoc.components?.schemas?.[name];
      expect(schema).toBeDefined();
      expect(schema?.additionalProperties).toBe(false);
    }
  });
});

// ===========================================================================
// 5. No PII / money / payment / tender field names anywhere (§XIV)
// ===========================================================================
describe("inventory/inventory.yaml — §XIV no PII/payment", () => {
  it("declares no field name matching a PII / money / payment / tender substring", () => {
    const offenders: string[] = [];
    const schemas = inventoryDoc.components?.schemas ?? {};
    // RTV-28: the write-off limit is an amount, so these show a selling price. No other schema may.
    // RTV-46: the approver of a supplier return also sees what the goods cost.
    const showsPrice = new Set(["WriteOffRequestSupplierReturn", "WriteOffLimitValue", "WriteOffLimitSetting", "WriteOffRequestLine", "SetWriteOffLimitCommand"]);
    for (const [schemaName, schema] of Object.entries(schemas)) {
      if (showsPrice.has(schemaName)) continue;
      const props = schema.properties ?? {};
      for (const fieldName of Object.keys(props)) {
        const lower = fieldName.toLowerCase();
        for (const bad of FORBIDDEN_FIELD_SUBSTRINGS) {
          if (lower.includes(bad)) {
            offenders.push(`${schemaName}.${fieldName} (matched "${bad}")`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

// ===========================================================================
// 6. RT-425 — Inventory Effects Journal read fields (additive, 1.1.0-draft)
// ===========================================================================
describe("inventory/inventory.yaml — RT-425 effect projection", () => {
  const props = (): Record<string, { type?: unknown; enum?: unknown[]; format?: string }> =>
    (inventoryDoc.components?.schemas?.["StockMovement"]?.properties ?? {}) as Record<
      string,
      { type?: unknown; enum?: unknown[]; format?: string }
    >;

  it("projects the effect origin as a required retail | erp_external enum (G2-2)", () => {
    expect(props()["origin"]?.enum).toEqual(["retail", "erp_external"]);
    expect(inventoryDoc.components?.schemas?.["StockMovement"]?.required).toContain("origin");
  });

  it("projects the nullable integration state with exactly the RT-289 G2-3 states plus RT-435's erp_neutral and RT-1424's erp_absorbed", () => {
    expect(props()["integrationState"]?.type).toEqual(["string", "null"]);
    expect(props()["integrationState"]?.enum).toEqual([
      "not_posted",
      "pending",
      "confirmed",
      "rejected",
      "reconciliation_required",
      "external",
      "erp_neutral",
      "erp_absorbed",
      null,
    ]);
  });

  it("projects erpConfirmedAt as a nullable date-time (G2-4)", () => {
    expect(props()["erpConfirmedAt"]?.type).toEqual(["string", "null"]);
    expect(props()["erpConfirmedAt"]?.format).toBe("date-time");
  });

  it("keeps the new read fields optional for older consumers (only origin is required)", () => {
    const required = inventoryDoc.components?.schemas?.["StockMovement"]?.required ?? [];
    expect(required).not.toContain("integrationState");
    expect(required).not.toContain("erpConfirmedAt");
  });

  it("no longer models the retired sale-linked backfill (RT-289 Q3, removed by RT-1099)", () => {
    expect(findOp("backfillSaleLinkedMovements")).toBeUndefined();
    expect(Object.keys(inventoryDoc.paths ?? {})).not.toContain(
      "/api/inventory/v1/admin/sale-linked-backfill",
    );
    const schemas = Object.keys(inventoryDoc.components?.schemas ?? {});
    for (const name of ["SaleLinkedBackfillCommand", "SaleLinkedBackfillItem", "SaleLinkedBackfillResult"]) {
      expect(schemas).not.toContain(name);
    }
    expect(Object.keys(inventoryDoc.components?.responses ?? {})).not.toContain("RateLimited");
    expect((inventoryDoc.tags ?? []).map((t) => t.name)).not.toContain("inventory-admin");
  });
});

// ===========================================================================
// 7. RT-432 — inventory position grain (additive, 1.2.0-draft)
// ===========================================================================
describe("inventory/inventory.yaml — RT-432 position grain", () => {
  type Prop = { type?: unknown; enum?: unknown[]; format?: string; $ref?: string; allOf?: Array<{ $ref?: string }> };
  const schema = (name: string): { properties?: Record<string, Prop>; required?: string[]; enum?: unknown[] } =>
    (inventoryDoc.components?.schemas?.[name] ?? {}) as {
      properties?: Record<string, Prop>;
      required?: string[];
      enum?: unknown[];
    };
  const STATUS_REF = "#/components/schemas/InventoryStatus";

  it("declares the closed InventoryStatus enum of RT-290 G4-2, matching the schema", () => {
    expect(schema("InventoryStatus").enum).toEqual([...INVENTORY_STATUSES]);
  });

  it("projects every movement's required stock location, status and positionInterpreted flag", () => {
    const mv = schema("StockMovement");
    expect(mv.properties?.["stockLocationId"]?.format).toBe("uuid");
    expect(mv.properties?.["inventoryStatus"]?.$ref).toBe(STATUS_REF);
    expect(mv.properties?.["positionInterpreted"]?.type).toBe("boolean");
    expect(mv.required).toEqual(
      expect.arrayContaining(["stockLocationId", "inventoryStatus", "positionInterpreted"]),
    );
  });

  it("lets a manual movement name an optional location and status, nothing else new", () => {
    const cmd = schema("CreateStockMovementCommand");
    expect(cmd.properties?.["stockLocationId"]?.format).toBe("uuid");
    expect(cmd.properties?.["inventoryStatus"]?.allOf?.[0]?.$ref).toBe(STATUS_REF);
    expect(cmd.required).toEqual(["movementType", "quantity", "stockingUnit"]);
  });

  it("keeps OnHand.quantity the physical total and adds the per-status breakdown", () => {
    const oh = schema("OnHand");
    expect(oh.required).toEqual(
      expect.arrayContaining(["quantity", "sellableQuantity", "statusQuantities"]),
    );
    expect(oh.properties?.["quantity"]?.$ref).toBe("#/components/schemas/DecimalQuantity");
  });

  it("lists a store's locations read-only, behind cookieAuth, with no Idempotency-Key", () => {
    const paths = inventoryDoc.paths?.[LOCATIONS_PATH] ?? {};
    expect(Object.keys(paths).filter((m) => m !== "parameters")).toEqual(["get"]);
    expect(schema("StockLocation").properties?.["kind"]?.enum).toEqual(["primary", "storage"]);
  });

  it("returns erp_neutral from 1.6.0-draft, when RT-435 assigns it (Q10)", () => {
    expect(schema("StockMovement").properties?.["integrationState"]?.enum).toContain(
      "erp_neutral",
    );
  });
});

// ===========================================================================
// 8. RT-448 — tracking foundation (additive, 1.3.0-draft)
// ===========================================================================
describe("inventory/inventory.yaml — RT-448 tracking foundation", () => {
  type Prop = { type?: unknown; enum?: unknown[]; format?: string; maxLength?: number };
  const schema = (
    name: string,
  ): {
    properties?: Record<string, Prop>;
    required?: string[];
    additionalProperties?: unknown;
  } =>
    (inventoryDoc.components?.schemas?.[name] ?? {}) as {
      properties?: Record<string, Prop>;
      required?: string[];
      additionalProperties?: unknown;
    };

  it("projects every movement's nullable trackingIdentityId", () => {
    const mv = schema("StockMovement");
    expect(mv.properties?.["trackingIdentityId"]?.type).toEqual(["string", "null"]);
    expect(mv.properties?.["trackingIdentityId"]?.format).toBe("uuid");
    expect(mv.required).toContain("trackingIdentityId");
  });

  it("lists a product's identities read-only, with no Idempotency-Key", () => {
    const paths = inventoryDoc.paths?.[TRACKING_IDENTITIES_PATH] ?? {};
    expect(Object.keys(paths).filter((m) => m !== "parameters")).toEqual(["get"]);
  });

  it("pages the identity list: bounded limit, opaque cursor, nextCursor", () => {
    const params = findOp("listTrackingIdentities")?.parameters ?? [];
    const limit = params.find((p) => p.name === "limit");
    expect(limit?.schema).toMatchObject({ maximum: 200 });
    expect(params.some((p) => p.name === "cursor")).toBe(true);
    const list = schema("TrackingIdentityList") as { required?: string[]; properties?: Record<string, { maxItems?: number }> };
    expect(list.required).toEqual(["items", "nextCursor"]);
    expect(list.properties?.["items"]?.maxItems).toBe(200);
  });

  it("projects a strict TrackingIdentity: typed kind, bounded code, ERP-born origin", () => {
    const ti = schema("TrackingIdentity");
    expect(ti.additionalProperties).toBe(false);
    expect(ti.required).toEqual(
      expect.arrayContaining(["id", "productId", "kind", "code", "expiryDate", "origin"]),
    );
    expect(ti.properties?.["kind"]?.enum).toEqual(["batch", "serial"]);
    expect(ti.properties?.["code"]?.maxLength).toBe(128);
    expect(ti.properties?.["expiryDate"]?.format).toBe("date");
    expect(ti.properties?.["origin"]?.enum).toEqual(["erp_external"]);
  });

  it("never projects an ERPNext document name (M-9)", () => {
    const names = Object.keys(schema("TrackingIdentity").properties ?? {}).map((n) =>
      n.toLowerCase(),
    );
    expect(names.some((n) => n.includes("erp"))).toBe(false);
  });
});

// ===========================================================================
// 9. RT-435 — status moves, relocations, return landing policy (1.6.0-draft)
// ===========================================================================
describe("inventory/inventory.yaml — RT-435 position events", () => {
  type Prop = { type?: unknown; enum?: unknown[]; format?: string; maxLength?: number; $ref?: string };
  const schema = (
    name: string,
  ): { properties?: Record<string, Prop>; required?: string[]; additionalProperties?: unknown } =>
    (inventoryDoc.components?.schemas?.[name] ?? {}) as {
      properties?: Record<string, Prop>;
      required?: string[];
      additionalProperties?: unknown;
    };

  it("declares the governed Reason Codes of D1, matching the schema", () => {
    expect(schema("InventoryReasonCode") as { enum?: unknown[] }).toMatchObject({
      enum: [...INVENTORY_REASON_CODES],
    });
  });

  it("status move: required statuses and reason code, optional location and note, no tracking field", () => {
    const cmd = schema("CreateStatusMoveCommand");
    expect(cmd.required).toEqual(
      expect.arrayContaining(["tenantProductRef", "quantity", "stockingUnit", "fromStatus", "toStatus", "reasonCode"]),
    );
    expect(cmd.required).not.toContain("stockLocationId");
    expect(cmd.properties?.["quantity"]?.$ref).toBe("#/components/schemas/PositiveDecimalQuantity");
    expect(cmd.properties?.["note"]?.maxLength).toBe(500);
    expect(cmd.properties?.["trackingIdentityId"]).toBeUndefined();
  });

  it("relocation: two required locations, optional status and reason code, no tracking field", () => {
    const cmd = schema("CreateRelocationCommand");
    expect(cmd.required).toEqual(
      expect.arrayContaining(["tenantProductRef", "quantity", "stockingUnit", "fromLocationId", "toLocationId"]),
    );
    expect(cmd.required).not.toContain("reasonCode");
    expect(cmd.properties?.["trackingIdentityId"]).toBeUndefined();
  });

  it("projects the event with both effects and a nullable tracking identity", () => {
    const ev = schema("InventoryPositionEvent");
    expect(ev.properties?.["kind"]?.enum).toEqual(["status_move", "relocation"]);
    expect(ev.required).toEqual(expect.arrayContaining(["fromEffect", "toEffect", "trackingIdentityId"]));
    expect(ev.properties?.["trackingIdentityId"]?.type).toEqual(["string", "null"]);
  });

  it("the return landing policy is sellable | return_inspection, strict on write", () => {
    expect(schema("ReturnLandingStatus") as { enum?: unknown[] }).toMatchObject({
      enum: [...RETURN_LANDING_STATUSES],
    });
    expect(schema("SetReturnLandingPolicyCommand").additionalProperties).toBe(false);
  });

  it("documents the 409 conflict codes of a position event", () => {
    const conflict = inventoryDoc.components?.responses?.["PositionEventConflict"] as
      | { description?: string }
      | undefined;
    for (const code of ["idempotency_key_conflict", "erp_transfer_intent_required", "tracking_identity_required"]) {
      expect(conflict?.description).toContain(code);
    }
    expect(findOp("createStatusMove")?.responses?.["409"]).toEqual({
      $ref: "#/components/responses/PositionEventConflict",
    });
  });
});

// ===========================================================================
// RT-449 — tracking holds, recall and the Inventory Safety Revision
// ===========================================================================
describe("inventory/inventory.yaml — RT-449 holds, recall and safety revision", () => {
  type Prop = { type?: unknown; enum?: unknown[]; format?: string; maxItems?: number; minItems?: number; uniqueItems?: boolean; $ref?: string };
  const schema = (name: string): { properties?: Record<string, Prop>; required?: string[]; pattern?: string } =>
    (inventoryDoc.components?.schemas?.[name] ?? {}) as {
      properties?: Record<string, Prop>;
      required?: string[];
      pattern?: string;
    };

  it("bounds reason codes to the 0072 machine-code shape, matching the db pattern", () => {
    expect(schema("SafetyReasonCode").pattern).toBe(SAFETY_REASON_CODE_PATTERN.source);
  });

  it("answers every command with the Safety Revision it produced", () => {
    for (const name of ["TrackingHoldResult", "InventoryRecallResult", "TrackingIdentityExpiryCorrectionResult"]) {
      expect(schema(name).required).toContain("safetyRevision");
      expect(schema(name).properties?.["safetyRevision"]?.$ref).toBe("#/components/schemas/SafetyRevision");
    }
  });

  it("projects a hold with its typed kind, recall and release", () => {
    const hold = schema("TrackingHold");
    expect(hold.properties?.["kind"]?.enum).toEqual([...TRACKING_HOLD_KINDS]);
    expect(hold.required).toEqual(expect.arrayContaining(["recallId", "releasedAt", "active"]));
  });

  it("bounds a recall to 1-100 distinct identities", () => {
    const ids = schema("CreateInventoryRecallCommand").properties?.["trackingIdentityIds"];
    expect(ids).toMatchObject({ minItems: 1, maxItems: 100, uniqueItems: true });
  });

  it("takes the expiry correction as a required, nullable date", () => {
    const cmd = schema("CorrectTrackingIdentityExpiryCommand");
    expect(cmd.required).toContain("expiryDate");
    expect(cmd.properties?.["expiryDate"]).toMatchObject({ type: ["string", "null"], format: "date" });
  });

  it("documents the 409 conflict codes of a safety command", () => {
    const conflict = inventoryDoc.components?.responses?.["SafetyConflict"] as { description?: string } | undefined;
    for (const code of ["hold_already_active", "expiry_unchanged", "expiry_later_than_erp", "idempotency_key_conflict"]) {
      expect(conflict?.description).toContain(code);
    }
    for (const id of ["placeQualityHold", "createInventoryRecall", "correctTrackingIdentityExpiry"]) {
      expect(findOp(id)?.responses?.["409"]).toEqual({ $ref: "#/components/responses/SafetyConflict" });
    }
  });
});

// ===========================================================================
// RT-449 PR 2 — the Safety TTL setting and the computed safety findings
// ===========================================================================
describe("inventory/inventory.yaml — RT-449 PR 2 Safety TTL and findings", () => {
  type Prop = { type?: unknown; enum?: unknown[]; const?: unknown; minimum?: number; maximum?: number; $ref?: string };
  type Schema = {
    properties?: Record<string, Prop>;
    required?: string[];
    additionalProperties?: unknown;
    oneOf?: Array<{ $ref?: string }>;
    discriminator?: { propertyName?: string; mapping?: Record<string, string> };
    description?: string;
  };
  const schema = (name: string): Schema => (inventoryDoc.components?.schemas?.[name] ?? {}) as Schema;
  const FINDINGS = [
    "ActiveTrackingHoldFinding",
    "ExpiredLotSellableFinding",
    "ExpiringLotFinding",
    "TrackingConsistencyFinding",
  ];

  it("was introduced at 1.8.0-draft (version moved on in RT-451 Step 0)", () => {
    expect(inventoryDoc.info?.description).toContain("**1.8.0-draft (RT-449 PR 2, additive;");
  });

  it("bounds the Safety TTL to 60-900 seconds, null meaning the default (H8)", () => {
    const cmd = schema("SetSafetyTtlSettingCommand").properties?.["safetyTtlSeconds"];
    expect(cmd).toMatchObject({ type: ["integer", "null"], minimum: 60, maximum: 900 });
    const setting = schema("SafetyTtlSetting");
    expect(setting.additionalProperties).toBe(false);
    expect(setting.required).toEqual(["safetyTtlSeconds", "effectiveSafetyTtlSeconds", "updatedAt"]);
    expect(setting.properties?.["effectiveSafetyTtlSeconds"]).toMatchObject({ type: "integer", minimum: 60, maximum: 900 });
  });

  it("answers a PUT of the Safety TTL with 400 on a refused value", () => {
    expect(findOp("setSafetyTtlSetting")?.responses?.["400"]).toEqual({
      $ref: "#/components/responses/ValidationFailure",
    });
  });

  it("lists findings as a closed, discriminated union of four strict kinds", () => {
    const finding = schema("InventorySafetyFinding");
    expect(finding.oneOf?.map((o) => o.$ref)).toEqual(FINDINGS.map((n) => `#/components/schemas/${n}`));
    expect(finding.discriminator?.propertyName).toBe("kind");
    expect(Object.keys(finding.discriminator?.mapping ?? {})).toEqual([
      "active_tracking_hold",
      "expired_lot_sellable",
      "expiring_lot",
      "tracking_consistency",
    ]);
    for (const name of FINDINGS) {
      expect(schema(name).additionalProperties).toBe(false);
      expect(schema(name).required).toEqual(expect.arrayContaining(["kind", "severity", "trackingIdentityId"]));
    }
  });

  it("rates an active hold and an expired sellable lot critical, an expiring lot a warning", () => {
    expect(schema("ActiveTrackingHoldFinding").properties?.["severity"]?.const).toBe("critical");
    expect(schema("ExpiredLotSellableFinding").properties?.["severity"]?.const).toBe("critical");
    expect(schema("ExpiringLotFinding").properties?.["severity"]?.const).toBe("warning");
    expect(schema("ActiveTrackingHoldFinding").properties?.["holdKind"]?.enum).toEqual([...TRACKING_HOLD_KINDS]);
  });

  it("documents that expiring_lot is emitted with a fixed 30-day window since 1.25.0 (RT-1842, RT-50 B1)", () => {
    expect(findOp("listInventorySafetyFindings")).toBeDefined();
    const op = inventoryDoc.paths?.[SAFETY_FINDINGS_PATH]?.["get"] as { description?: string } | undefined;
    const text = (op?.description ?? "").replace(/\s+/g, " ");
    expect(text).toContain("emitted since 1.25.0, RT-1842; RT-50 B1 decided 2026-12-15");
    expect(text).toContain("plus a fixed 30 days, both inclusive");
    expect(text).toContain("the expiry day is expiring, never expired");
    expect(text).not.toMatch(/never emitted in 1\.8\.0/);
    const schemaText = (schema("ExpiringLotFinding").description ?? "").replace(/\s+/g, " ");
    expect(schemaText).toContain("emitted since 1.25.0 (RT-1842");
    expect(schemaText).not.toMatch(/Never emitted/);
  });
});

// ===========================================================================
// RT-1081 — the tracking Console reads and TR-5 (1.10.0-draft)
// ===========================================================================
describe("inventory/inventory.yaml — RT-1081 tracking Console reads and TR-5", () => {
  type Prop = {
    type?: unknown;
    enum?: unknown[];
    const?: unknown;
    minimum?: number;
    maximum?: number;
    minItems?: number;
    maxItems?: number;
    $ref?: string;
  };
  type Schema = {
    properties?: Record<string, Prop>;
    required?: string[];
    additionalProperties?: unknown;
    enum?: unknown[];
  };
  type Op = {
    description?: string;
    responses?: Record<string, unknown>;
    parameters?: Array<{ name?: string; schema?: Record<string, unknown> }>;
  };
  const schema = (name: string): Schema => (inventoryDoc.components?.schemas?.[name] ?? {}) as Schema;
  const op = (id: string): Op => (findOp(id) ?? {}) as Op;
  const KEYSET_LISTS = ["listTrackingHolds", "listInventoryRecalls", "listTrackingIdentityExpiryCorrections"];

  it("records 1.10.0-draft in the version history (RT-1099 moved the version on to 1.11.0)", () => {
    expect(inventoryDoc.info?.description).toContain("**1.10.0-draft (RT-1081;");
  });

  it("ships its runtime with the contract: none of RT-1081's operations keeps an x-runtime-status marker", () => {
    const rt1081 = ["listTrackingHolds", "listInventoryRecalls", "getTrackingIdentity", "getTrackingIdentityPositions",
      "listTrackingIdentityExpiryCorrections"];
    for (const { op: o } of inventoryOperations()) {
      if (!rt1081.includes(o.operationId ?? "")) continue;
      expect((o as Record<string, unknown>)["x-runtime-status"]).toBeUndefined();
    }
  });

  it.each(KEYSET_LISTS)("%s pages by an opaque cursor with limit 1-200 (default 50)", (id) => {
    const params = op(id).parameters ?? [];
    expect(params.find((p) => p.name === "limit")?.schema).toMatchObject({ minimum: 1, maximum: 200, default: 50 });
    expect(params.find((p) => p.name === "cursor")?.schema).toMatchObject({ minLength: 1, maxLength: 1024 });
    expect(op(id).responses?.["400"]).toEqual({ $ref: "#/components/responses/ValidationFailure" });
  });

  it.each(["TrackingHoldList", "InventoryRecallSummaryList", "TrackingIdentityExpiryCorrectionList"])(
    "%s is strict with a required, nullable nextCursor",
    (name) => {
      expect(schema(name).additionalProperties).toBe(false);
      expect(schema(name).required).toEqual(["items", "nextCursor"]);
      expect(schema(name).properties?.["nextCursor"]?.type).toEqual(["string", "null"]);
    },
  );

  it("filters the hold list by status (default all), kind, identity and product", () => {
    const params = op("listTrackingHolds").parameters ?? [];
    expect(params.find((p) => p.name === "status")?.schema).toMatchObject({
      enum: ["active", "released", "all"],
      default: "all",
    });
    expect(params.find((p) => p.name === "kind")?.schema).toMatchObject({ enum: [...TRACKING_HOLD_KINDS] });
    expect(params.map((p) => p.name)).toEqual(expect.arrayContaining(["trackingIdentityId", "productId"]));
  });

  it("summarizes a recall with its hold counts, not its holds", () => {
    const summary = schema("InventoryRecallSummary");
    expect(summary.additionalProperties).toBe(false);
    expect(summary.properties?.["holds"]).toBeUndefined();
    expect(summary.properties?.["holdCount"]).toMatchObject({ minimum: 1, maximum: 100 });
    expect(summary.properties?.["activeHoldCount"]).toMatchObject({ minimum: 0, maximum: 100 });
  });

  it("answers the hold, recall and correction reads 403 for a role; the identity reads 404 (403 only for a support session)", () => {
    for (const id of KEYSET_LISTS) expect(op(id).responses?.["403"]).toBeDefined();
    for (const id of ["getTrackingIdentity", "getTrackingIdentityPositions"]) {
      expect(op(id).responses?.["403"]).toEqual({ $ref: "#/components/responses/SupportSessionRefused" });
      expect(op(id).responses?.["404"]).toEqual({ $ref: "#/components/responses/NotFoundOrCrossTenant" });
    }
    expect(op("listTrackingIdentityExpiryCorrections").responses?.["404"]).toBeDefined();
  });

  it("splits an identity's position per store into the six statuses, summed over locations (OD-6)", () => {
    const pos = schema("TrackingIdentityStorePosition");
    expect(pos.additionalProperties).toBe(false);
    expect(pos.required).toEqual(["storeId", "stockingUnit", "quantity", "sellableQuantity", "statusQuantities"]);
    expect(pos.properties?.["statusQuantities"]).toMatchObject({ minItems: 6, maxItems: 6 });
    expect(op("getTrackingIdentityPositions").description).toMatch(/summed over the\s+store's locations/);
  });

  it("reserves the critical tracking_consistency finding with its checks (OD-8)", () => {
    const finding = schema("TrackingConsistencyFinding");
    expect(finding.additionalProperties).toBe(false);
    expect(finding.properties?.["severity"]?.const).toBe("critical");
    expect(finding.properties?.["check"]?.enum).toEqual([
      "identity_without_edge_map",
      "untracked_effect_on_tracked_product",
      "serial_position_out_of_range",
      "profile_erp_flag_mismatch",
      "expiry_differs_from_erp",
    ]);
    // RT-453 (1.14.0): the four checks are emitted; earlier versions emitted none.
    expect(op("listInventorySafetyFindings").description).toMatch(/1\.10\.0 to 1\.13\.0 emitted\s+none/);
  });

  it("TR-5: the three commands take the fixed reason list; projections keep the pattern", () => {
    expect(schema("SafetyReasonCodeInput").enum).toEqual([
      "supplier_notice",
      "authority_notice",
      "label_misprint",
      "other",
    ]);
    for (const name of ["PlaceQualityHoldCommand", "CreateInventoryRecallCommand", "CorrectTrackingIdentityExpiryCommand"]) {
      expect(schema(name).properties?.["reasonCode"]?.$ref).toBe("#/components/schemas/SafetyReasonCodeInput");
    }
    for (const name of ["TrackingHold", "InventoryRecall", "InventoryRecallSummary", "TrackingIdentityExpiryCorrection"]) {
      expect(schema(name).properties?.["reasonCode"]?.$ref).toBe("#/components/schemas/SafetyReasonCode");
    }
  });
});

// ===========================================================================
// RT-451 Step 0 — Tracking Resolution queue, bind and sale-line findings
// (1.9.0-draft, contract-only; RT-455 OD-1, OD-2, OD-9)
// ===========================================================================
describe("inventory/inventory.yaml — RT-451 Step 0 Tracking Resolution", () => {
  type Prop = { type?: unknown; enum?: unknown[]; const?: unknown; minLength?: number; $ref?: string };
  type Schema = { properties?: Record<string, Prop>; required?: string[]; additionalProperties?: unknown };
  type Op = OperationObject & { "x-runtime-status"?: string; "x-runtime-note"?: string; description?: string };
  const schema = (name: string): Schema => (inventoryDoc.components?.schemas?.[name] ?? {}) as Schema;
  const op = (path: string, method: string): Op => (inventoryDoc.paths?.[path]?.[method] ?? {}) as Op;
  const STEP0: Array<[string, string, string]> = [
    [RESOLUTION_QUEUE_PATH, "get", "listTrackingResolutionQueue"],
    [RESOLUTION_BIND_PATH, "post", "bindTrackingResolution"],
  ];

  it("was introduced at 1.9.0-draft and its note cites the owner decisions (version moved on in RT-1081)", () => {
    expect(inventoryDoc.info?.description).toContain("**1.9.0-draft (RT-451 Step 0, additive, contract-only;");
    expect(inventoryDoc.info?.description).toContain("RT-455 comment 15233, OD-1, OD-2 and OD-9");
  });

  it.each(STEP0)("maps %s %s to %s, served by the RT-451 S5 runtime (no contract-only marker)", (path, method, operationId) => {
    const o = op(path, method);
    expect(o.operationId).toBe(operationId);
    expect(o["x-runtime-status"]).toBeUndefined();
    expect(o["x-runtime-note"]).toBeUndefined();
    expect(o.security).toEqual([{ cookieAuth: [] }]);
    expect(o.responses?.["429"]).toEqual({ $ref: "#/components/responses/TooManyRequests" });
  });

  it("serves listSaleLineFindings with the RT-451 S3 runtime (no contract-only marker)", () => {
    const o = op(SALE_LINE_FINDINGS_PATH, "get");
    expect(o.operationId).toBe("listSaleLineFindings");
    expect(o["x-runtime-status"]).toBeUndefined();
    expect(o["x-runtime-note"]).toBeUndefined();
    expect(o.security).toEqual([{ cookieAuth: [] }]);
    expect(o.responses?.["429"]).toEqual({ $ref: "#/components/responses/TooManyRequests" });
  });

  it("pages both reads with an RT-731 keyset cursor, limit 1-200 and a required nullable nextCursor", () => {
    for (const path of [RESOLUTION_QUEUE_PATH, SALE_LINE_FINDINGS_PATH]) {
      const params = (op(path, "get").parameters ?? []) as Array<{ name?: string; schema?: Record<string, unknown> }>;
      expect(params.find((p) => p.name === "cursor")?.schema).toMatchObject({ type: "string", maxLength: 1024 });
      expect(params.find((p) => p.name === "limit")?.schema).toMatchObject({ minimum: 1, maximum: 200, default: 50 });
    }
    for (const name of ["TrackingResolutionQueue", "SaleLineFindingList"]) {
      expect(schema(name).required).toEqual(expect.arrayContaining(["items", "nextCursor"]));
      expect(schema(name).properties?.["nextCursor"]?.type).toEqual(["string", "null"]);
    }
  });

  it("gives the queue a store_manager count (OD-9) and keeps every projection strict", () => {
    expect(schema("TrackingResolutionQueue").required).toContain("unresolvedCount");
    expect(op(RESOLUTION_QUEUE_PATH, "get").description).toContain("A store_manager gets only the count");
    for (const name of [
      "TrackingResolutionQueue",
      "TrackingResolutionQueueItem",
      "UnresolvedTrackedLine",
      "BindTrackingResolutionCommand",
      "TrackingResolutionLineBinding",
      "TrackingResolution",
      "SaleLineFinding",
      "SaleLineFindingList",
    ]) {
      expect(schema(name).additionalProperties).toBe(false);
    }
    expect(schema("UnresolvedTrackedLine").properties?.["reason"]?.enum).toEqual([
      "tracking_missing",
      "identity_unknown",
      "identity_other_product",
    ]);
  });

  it("makes the bind an idempotent, owner-only, whole-sale command with a required reason and note", () => {
    const bind = op(RESOLUTION_BIND_PATH, "post");
    expect(bind.description).toContain("Owner only");
    expect(bind.description).toContain("EVERY unresolved line of the sale");
    expect(bind.responses?.["404"]).toEqual({ $ref: "#/components/responses/NotFoundOrCrossTenant" });
    expect(bind.responses?.["409"]).toEqual({ $ref: "#/components/responses/TrackingResolutionConflict" });
    const cmd = schema("BindTrackingResolutionCommand");
    expect(cmd.required).toEqual(["reasonCode", "note", "lines"]);
    expect(cmd.properties?.["reasonCode"]?.$ref).toBe("#/components/schemas/SafetyReasonCode");
    expect(cmd.properties?.["note"]?.minLength).toBe(1);
    const conflict = inventoryDoc.components?.responses?.["TrackingResolutionConflict"] as { description?: string };
    for (const code of [
      "tracking_resolution_identity_mismatch",
      "tracking_resolution_identity_held",
      "tracking_resolution_identity_expired",
      "tracking_resolution_already_resolved",
    ]) {
      expect(conflict.description).toContain(code);
    }
  });

  it("filters sale-line findings by the three event kinds, all critical", () => {
    const params = (op(SALE_LINE_FINDINGS_PATH, "get").parameters ?? []) as Array<{ name?: string }>;
    expect(params.map((p) => p.name)).toEqual(["kind", "storeId", "cursor", "limit"]);
    expect((inventoryDoc.components?.schemas?.["SaleLineFindingKind"] as Prop).enum).toEqual([
      "unvalidated_tracked_line",
      "sold_under_hold",
      "erp_intent_held",
    ]);
    expect(schema("SaleLineFinding").properties?.["severity"]?.const).toBe("critical");
    expect(schema("SaleLineFinding").required).toEqual(expect.arrayContaining(["saleLineId", "kind", "cause"]));
    expect(op(SALE_LINE_FINDINGS_PATH, "get").description).toContain("one per line, kind and cause");
  });

  it("does not add the event kinds to the computed findings list (OD-2)", () => {
    const mapping = (inventoryDoc.components?.schemas?.["InventorySafetyFinding"] as unknown as {
      discriminator?: { mapping?: Record<string, string> };
    }).discriminator?.mapping;
    for (const kind of ["unvalidated_tracked_line", "sold_under_hold", "erp_intent_held", "tracking_unresolved_sale"]) {
      expect(Object.keys(mapping ?? {})).not.toContain(kind);
    }
  });
});

// ===========================================================================
// RT-1099 — the retired sale-linked backfill removed (1.11.0-draft)
// ===========================================================================
describe("inventory/inventory.yaml — RT-1099 sale-linked backfill removal", () => {
  it("records 1.11.0-draft in the version history (version moved on in RT-451 S2)", () => {
    expect(inventoryDoc.info?.description).toContain("**1.11.0-draft (RT-1099;");
  });
});

// ===========================================================================
// RT-451 S2 — the tenant's tracked-selling on/off setting (1.12.0-draft,
// contract-only; owner decisions OD-T1..OD-T5, RT-451 comments 16215, 16216)
// ===========================================================================
describe("inventory/inventory.yaml — RT-451 S2 tracked-selling setting", () => {
  type Prop = {
    type?: unknown;
    enum?: unknown[];
    format?: string;
    uniqueItems?: boolean;
    maxItems?: number;
    items?: { $ref?: string };
  };
  type Schema = { properties?: Record<string, Prop>; required?: string[]; additionalProperties?: unknown; enum?: unknown[] };
  type Op = OperationObject & { "x-runtime-status"?: string; "x-runtime-note"?: string; description?: string };
  const schema = (name: string): Schema => (inventoryDoc.components?.schemas?.[name] ?? {}) as Schema;
  const op = (method: string): Op => (inventoryDoc.paths?.[TRACKED_SELLING_PATH]?.[method] ?? {}) as Op;
  const S2: Array<[string, string]> = [
    ["get", "getTrackedSellingSetting"],
    ["put", "setTrackedSellingSetting"],
  ];

  it("was introduced at 1.12.0-draft, with a version note citing the owner decisions (version moved on in RT-451 S5)", () => {
    expect(inventoryDoc.info?.description).toContain("**1.12.0-draft (RT-451 S2, additive, contract-only;");
    expect(inventoryDoc.info?.description).toContain("RT-451 comments 16215 and 16216");
  });

  it.each(S2)("maps %s to %s, served by the RT-451 S2 runtime (no contract-only marker)", (method, operationId) => {
    const o = op(method);
    expect(o.operationId).toBe(operationId);
    expect(o["x-runtime-status"]).toBeUndefined();
    expect(o["x-runtime-note"]).toBeUndefined();
    expect(o.security).toEqual([{ cookieAuth: [] }]);
    expect(o.responses?.["403"]).toEqual({ $ref: "#/components/responses/ForbiddenOrOriginRejected" });
    expect(o.responses?.["404"]).toEqual({ $ref: "#/components/responses/NotFoundOrCrossTenant" });
    expect(o.responses?.["429"]).toEqual({ $ref: "#/components/responses/TooManyRequests" });
  });

  it("restricts both operations to the owner or tenant_admin and hides them behind the deployment gate", () => {
    for (const [method] of S2) {
      expect(op(method).description).toMatch(/owner or tenant_admin whose membership covers every\s+store/);
      expect(op(method).description).toContain("POS_TRACKED_SELLING_ENABLED");
    }
  });

  it("lets a store_manager read on/off only, with every other field null (OD-T6)", () => {
    expect(op("get").description).toMatch(/A store_manager \(OD-T6\)[^.]*read on\/off only/);
    expect(op("put").description).not.toContain("store_manager");
  });

  it("RTV-10: gives a store-limited owner or tenant_admin the on/off read and refuses them the write", () => {
    expect(op("get").description).toMatch(/owner or tenant_admin limited to specific stores[^.]*read on\/off only/);
    expect(op("put").description).toMatch(/owner or tenant_admin limited to\s+specific stores[^.]*are a 403/);
    for (const [method] of S2) expect(op(method).description).toMatch(/store access is\s+unresolved/);
  });

  it("keeps a switched-on tenant on when a precondition later fails, as a warning (OD-T7)", () => {
    expect(op("get").description).toMatch(/stays on/);
    expect(op("get").description).toMatch(/warning/);
    expect(op("get").description).toContain("never turns itself off");
  });

  it("points the POS to the safety feed's tracked_selling_enabled and cites the decisions", () => {
    expect(inventoryDoc.info?.description).toContain("`tracked_selling_enabled`");
    expect(inventoryDoc.info?.description).toContain("RT-451 comment 16217");
    expect(inventoryDoc.info?.description).not.toContain("open owner decision");
  });

  it("projects a strict setting: on/off, last change, and the Q13 preconditions as evaluated now", () => {
    const setting = schema("TrackedSellingSetting");
    expect(setting.additionalProperties).toBe(false);
    expect(setting.required).toEqual(["enabled", "changedAt", "changedBy", "preconditionsMet", "unmetPreconditions"]);
    expect(setting.properties?.["enabled"]?.type).toBe("boolean");
    expect(setting.properties?.["changedAt"]).toMatchObject({ type: ["string", "null"], format: "date-time" });
    expect(setting.properties?.["changedBy"]).toMatchObject({ type: ["string", "null"], format: "uuid" });
    // Null only for a store_manager, who reads on/off only (OD-T6).
    expect(setting.properties?.["preconditionsMet"]?.type).toEqual(["boolean", "null"]);
    expect(setting.properties?.["unmetPreconditions"]).toMatchObject({
      type: ["array", "null"],
      uniqueItems: true,
      maxItems: 6,
      items: { $ref: "#/components/schemas/TrackedSellingPrecondition" },
    });
  });

  it("names exactly the six RT-50 Q13 preconditions", () => {
    expect(schema("TrackedSellingPrecondition").enum).toEqual([
      "sale_effects_active",
      "status_moves_available",
      "erp_tracking_import",
      "erp_batch_posting_verified",
      "identity_anchor",
      "tracking_grain_reconciliation",
    ]);
  });

  it("takes only the on/off value on write", () => {
    const cmd = schema("SetTrackedSellingSettingCommand");
    expect(cmd.additionalProperties).toBe(false);
    expect(cmd.required).toEqual(["enabled"]);
    expect(Object.keys(cmd.properties ?? {})).toEqual(["enabled"]);
    expect(cmd.properties?.["enabled"]?.type).toBe("boolean");
  });

  it("refuses switching on with a fixed 409 code while a precondition is unmet; switching off is always accepted", () => {
    const put = op("put");
    expect(put.responses?.["400"]).toEqual({ $ref: "#/components/responses/ValidationFailure" });
    expect(put.responses?.["409"]).toEqual({ $ref: "#/components/responses/TrackedSellingConflict" });
    const conflict = inventoryDoc.components?.responses?.["TrackedSellingConflict"] as { description?: string };
    expect(conflict.description).toContain("tracked_selling_preconditions_unmet");
    expect(put.description).toContain("always accepted");
    expect(op("get").responses?.["409"]).toBeUndefined();
  });

  it("keeps the Tracking Resolution queue resolvable while switched off (OD-T4)", () => {
    expect(op("put").description).toMatch(/stay listed and can still be\s+resolved/);
  });

  it("re-checks the preconditions only on a change from off to on; a repeat is a no-op", () => {
    expect(op("put").description).toMatch(/checked\s+only on a change from off to on/);
  });

  it("checks authentication and role before the deployment gate, as S1 does", () => {
    for (const [method] of S2) {
      expect(op(method).description).toMatch(/Authentication\s+\(401\), role and store access \(403\) are checked\s+first/);
      expect(op(method).description).not.toContain("to every caller");
    }
  });

  it("states that captureSale G7-9 still governs until its later amendment", () => {
    expect(op("put").description).toMatch(/until it lands, `captureSale` G7-9 governs/);
  });
});

// ===========================================================================
// RT-451 S5 — the Tracking Resolution runtime (1.13.0-draft, wording only;
// owner approval RT-451 comment 16535)
// ===========================================================================
describe("inventory/inventory.yaml — RT-451 S5 Tracking Resolution runtime", () => {
  type Op = OperationObject & { description?: string };
  const op = (path: string, method: string): Op => (inventoryDoc.paths?.[path]?.[method] ?? {}) as Op;
  const schemaText = (name: string): string => JSON.stringify(inventoryDoc.components?.schemas?.[name] ?? {});

  it("keeps the 1.13.0 version note citing the owner approval", () => {
    expect(inventoryDoc.info?.description).toContain("**1.13.0-draft (RT-451 S5, wording only, no shape change;");
    expect(inventoryDoc.info?.description).toContain("RT-451 comment 16535");
  });

  it("fails closed on a missing required expiry and names the other 404 causes", () => {
    const bind = op(RESOLUTION_BIND_PATH, "post").description ?? "";
    expect(bind).toContain("the identity has no expiry and the line's product requires one (fail closed)");
    expect(bind).toContain("is not a batch identity");
    expect(bind).toContain("outside the caller's store scope");
    const conflict = inventoryDoc.components?.responses?.["TrackingResolutionConflict"] as { description?: string };
    expect(conflict.description).toContain("or it has none and the line's product requires one");
  });

  it("commits the pre-bind void and return restores and reversal intents once (RT-451 c16556 Q1)", () => {
    const bind = op(RESOLUTION_BIND_PATH, "post").description ?? "";
    expect(bind).toContain("voids and returns recorded before the bind");
    expect(bind).toContain("each one posted exactly once");
  });

  it("keeps the bind's reasonCode on the SafetyReasonCode pattern (no shape change)", () => {
    expect(schemaText("BindTrackingResolutionCommand")).toContain("#/components/schemas/SafetyReasonCode\"");
    expect(schemaText("SafetyReasonCode")).toContain("`bindTrackingResolution` takes this pattern with a required note");
  });
});

// ===========================================================================
// RT-453 — identity birth, the tracking-consistency findings and the Q13
// anchor checks (1.14.0-draft, wording only; RT-453 comment 16685)
// ===========================================================================
describe("inventory/inventory.yaml — RT-453 identity birth and tracking consistency", () => {
  type Op = OperationObject & { description?: string };
  const findings = (): string =>
    ((inventoryDoc.paths?.["/api/inventory/v1/safety/findings"]?.["get"] ?? {}) as Op).description ?? "";
  const schemaText = (name: string): string => JSON.stringify(inventoryDoc.components?.schemas?.[name] ?? {});

  it("keeps the 1.14.0 wording-only version note citing the authorization (version moved on in RT-1419)", () => {
    const description = inventoryDoc.info?.description ?? "";
    expect(description).toContain("**1.14.0-draft (RT-453, wording only, no shape change;");
    expect(description).toContain("RT-453 comment 16685");
  });

  it("emits all four tracking-consistency checks from 1.14.0", () => {
    expect(findings()).toContain("Since 1.14.0 (RT-453) all four checks are emitted");
    const finding = schemaText("TrackingConsistencyFinding");
    expect(finding).toContain("emitted from");
    expect(finding).toContain("profile_erp_flag_mismatch");
  });

  it("names the ERP-evidence expiry correction's reason and actor", () => {
    expect(schemaText("TrackingIdentityExpiryCorrection")).toContain("erp_evidence");
    expect(inventoryDoc.info?.description ?? "").toContain("`reasonCode` `erp_evidence`");
  });

  it("states how the two RT-453 Q13 preconditions are confirmed", () => {
    const precondition = schemaText("TrackedSellingPrecondition");
    expect(precondition).toContain("every live store has its");
    expect(precondition).toContain("completed after that anchor");
  });
});

// ===========================================================================
// RT-1419 — the Count Session contract (1.15.0-draft, additive, contract-only)
// ===========================================================================
describe("inventory/inventory.yaml — RT-1419 Count Session", () => {
  type Op = OperationObject & { "x-runtime-status"?: string; "x-runtime-note"?: string };
  const BASE = "/api/inventory/v1/stores/{storeId}/count-sessions";
  const OPS: ReadonlyArray<readonly [string, string, string]> = [
    [BASE, "post", "createCountSession"],
    [BASE, "get", "listCountSessions"],
    [`${BASE}/{sessionId}`, "get", "getCountSession"],
    [`${BASE}/{sessionId}/observations`, "post", "recordCountObservations"],
    [`${BASE}/{sessionId}/cut`, "post", "takeCountCut"],
    [`${BASE}/{sessionId}/submit`, "post", "submitCountSession"],
    [`${BASE}/{sessionId}/variance-lines`, "get", "listCountVarianceLines"],
    [`${BASE}/{sessionId}/recount`, "post", "requestCountRecount"],
    [`${BASE}/{sessionId}/approve`, "post", "approveCountSession"],
    [`${BASE}/{sessionId}/cancel`, "post", "cancelCountSession"],
    [`${BASE}/{sessionId}/late-event-findings`, "get", "listCountLateEventFindings"],
  ];
  const schemaText = (name: string): string => JSON.stringify(inventoryDoc.components?.schemas?.[name] ?? {});

  it("keeps the 1.15.0 version note citing the owner authorization (version moved on in RT-1420)", () => {
    const description = inventoryDoc.info?.description ?? "";
    expect(description).toContain("**1.15.0-draft (RT-1419, additive, contract-only;");
    expect(description).toContain("RT-292 comments");
  });

  it.each(OPS)("maps %s %s to %s as a cookieAuth operation served by the RT-1420 runtime (no contract-only marker)", (path, method, operationId) => {
    const o = (inventoryDoc.paths?.[path]?.[method] ?? {}) as Op;
    expect(o.operationId).toBe(operationId);
    expect(o["x-runtime-status"]).toBeUndefined();
    expect(o["x-runtime-note"]).toBeUndefined();
    expect(JSON.stringify(o.security)).toContain("cookieAuth");
    const refs = JSON.stringify(o.responses ?? {});
    for (const status of ["401", "403", "429", "5XX"]) expect(o.responses).toHaveProperty(status);
    expect(refs).toContain("TooManyRequests");
    expect(JSON.stringify(o.parameters ?? [])).toContain("StoreIdPath");
  });

  it("names the session states of the Gate 6 lifecycle exactly", () => {
    const states = (inventoryDoc.components?.schemas?.["CountSessionState"] as { enum?: string[] } | undefined)?.enum;
    expect(states).toEqual([
      "open",
      "cut_taken",
      "submitted",
      "approved",
      "posting",
      "confirmed",
      "needs_attention",
      "closed",
      "cancelled",
    ]);
  });

  it("names the variance flags, the approval policy and the late-event fields of Gate 6", () => {
    const flags = (inventoryDoc.components?.schemas?.["CountVarianceFlag"] as { enum?: string[] } | undefined)?.enum;
    expect(flags).toEqual(["divergence", "stale_snapshot", "pending", "unmapped", "uom_mismatch"]);
    expect(schemaText("CountApproval")).toContain("selfApproved");
    expect(schemaText("CountApproval")).toContain("small_merchant_exception");
    const finding = schemaText("CountLateEventFinding");
    for (const field of ["assessment", "understated", "overstated", "quantity", "linkedEvent", "oversellRisk"]) {
      expect(finding).toContain(field);
    }
  });

  it("documents each typed refusal in the existing error envelope", () => {
    const text = JSON.stringify(inventoryDoc.components?.responses?.["CountSessionConflict"] ?? {});
    for (const code of [
      "count_tracked_product_refused",
      "count_session_not_in_state",
      "count_approver_conflict",
      "count_flagged_line_not_acknowledged",
    ]) {
      expect(text).toContain(code);
    }
    expect(schemaText("CountLineRefusal")).toContain("count_up_without_valuation_history");
  });

  it("keeps recordStockCount's legacy route unchanged and says so", () => {
    const o = (inventoryDoc.paths?.[COUNTS_PATH]?.["post"] ?? {}) as Op & { description?: string };
    // RT-1423: unchanged while the tenant has not activated Count Sessions, then the typed 409.
    expect(o.description).toContain("unchanged while the tenant has NOT activated Count Sessions");
    expect(o.description).toContain("`count_sessions_active`");
    expect(o["x-runtime-status"]).toBeUndefined();
  });
});

describe("inventory/inventory.yaml — RT-1420 Count Session runtime", () => {
  it("keeps the 1.16.0 note (version moved on in RT-1423, RT-1424 and RT-1444), a wording-only note citing the owner delegation", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    const description = inventoryDoc.info?.description ?? "";
    expect(description).toContain("**1.16.0-draft (RT-1420, additive;");
    expect(description).toContain("`count_cut_barrier_not_met`");
  });

  it("carries the barrier blockers in the 409 error details", () => {
    const text = JSON.stringify([
      inventoryDoc.components?.schemas?.["CountCutBarrierDevice"],
      inventoryDoc.components?.schemas?.["CountCutBarrierWarehouse"],
    ]);
    for (const reason of ["no_heartbeat", "stale_heartbeat", "queue_unknown", "queue_pending", "import_not_past_cut"]) {
      expect(text).toContain(reason);
    }
    const submit = inventoryDoc.paths?.["/api/inventory/v1/stores/{storeId}/count-sessions/{sessionId}/submit"]?.["post"] as
      | { responses?: Record<string, unknown> }
      | undefined;
    expect(JSON.stringify(submit?.responses?.["409"])).toContain("CountCutConflict");
  });

  it("exposes the owner-only approval exception as a get and a put, with the typed 403", () => {
    const path = inventoryDoc.paths?.["/api/inventory/v1/settings/count-self-approval"];
    expect(path?.["get"]?.operationId).toBe("getCountSelfApprovalSetting");
    expect(path?.["put"]?.operationId).toBe("setCountSelfApprovalSetting");
    expect(JSON.stringify(path?.["put"])).toContain("CountSelfApprovalOwnerOnly");
    expect(JSON.stringify(inventoryDoc.components?.responses?.["CountSelfApprovalOwnerOnly"])).toContain(
      "count_self_approval_owner_only",
    );
  });
});

describe("inventory/inventory.yaml — RT-1423 Count Session activation (1.17.0-draft)", () => {
  const schema = (n: string) => (inventoryDoc.components?.schemas?.[n] ?? {}) as Record<string, any>;

  it("keeps the 1.17.0 note (version moved on in RT-1424 and RT-1444), the activation note citing the owner authorization", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    const description = inventoryDoc.info?.description ?? "";
    expect(description).toContain("**1.17.0-draft (RT-1423, additive;");
    expect(description).toContain("`count_sessions_readiness_unmet`");
    expect(description).toContain("`count_sessions_active`");
  });

  it("declares the read and the PUT of the switch on one path, cookie-authenticated, with the typed 409", () => {
    const path = inventoryDoc.paths?.["/api/inventory/v1/settings/count-sessions"] as Record<string, any> | undefined;
    expect(path?.["get"]?.operationId).toBe("getCountSessionsSetting");
    expect(path?.["put"]?.operationId).toBe("setCountSessionsSetting");
    expect(path?.["get"]?.security).toEqual([{ cookieAuth: [] }]);
    expect(path?.["put"]?.security).toEqual([{ cookieAuth: [] }]);
    expect(path?.["put"]?.responses?.["409"]?.$ref).toBe("#/components/responses/CountSessionsSettingConflict");
    expect(path?.["put"]?.responses?.["403"]).toBeDefined();
    expect(path?.["put"]?.parameters).toBeUndefined();
  });

  it("the setting body is strict, the command carries only enabled, and every readiness code is typed", () => {
    expect(schema("CountSessionsSetting").additionalProperties).toBe(false);
    expect(schema("CountSessionsSetting").required).toEqual(
      ["enabled", "changedAt", "changedBy", "readinessMet", "unmetReadiness"],
    );
    expect(schema("SetCountSessionsSettingCommand").additionalProperties).toBe(false);
    expect(Object.keys(schema("SetCountSessionsSettingCommand").properties)).toEqual(["enabled"]);
    expect(schema("CountSessionsReadinessBoundary").properties.code.enum).toEqual([
      "no_live_store",
      "store_warehouse_unmapped",
      "store_barrier_unprovable",
      "connector_not_seen",
      "connector_version_unlisted",
      "erp_back_dated_role_unverified",
      "erp_timezone_unreported",
      "erp_timezone_unrecognised",
      "store_timezone_mismatch",
    ]);
  });
});

describe("inventory/inventory.yaml — RT-1424 governed late-count compensation (1.18.0-draft)", () => {
  const schema = (n: string) => (inventoryDoc.components?.schemas?.[n] ?? {}) as Record<string, any>;
  const PATH =
    "/api/inventory/v1/stores/{storeId}/count-sessions/{sessionId}/late-event-findings/{findingId}/compensation";

  it("keeps the 1.18.0 note (version moved on in RT-1444); the note cites the owner delegation and the oasdiff acknowledgement", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    const description = inventoryDoc.info?.description ?? "";
    expect(description).toContain("**1.18.0-draft (RT-1424, additive;");
    expect(description).toContain("`erp_absorbed`");
    expect(description).toContain("`response-property-enum-value-added`");
  });

  it("declares one cookie-authenticated, idempotent POST with the typed 409 and no ERP field", () => {
    const post = (inventoryDoc.paths?.[PATH] as Record<string, any> | undefined)?.["post"];
    expect(post?.operationId).toBe("resolveCountLateEvent");
    expect(post?.security).toEqual([{ cookieAuth: [] }]);
    expect(post?.responses?.["409"]?.$ref).toBe("#/components/responses/CountSessionConflict");
    expect(post?.responses?.["403"]).toBeDefined();
    expect(JSON.stringify(post?.parameters)).toContain("IdempotencyKey");
    expect(post?.["x-runtime-status"]).toBeUndefined();
    expect(post?.description).toContain("No ERP intent, work item or document");
  });

  it("the command carries only the reason; the result is strict, signed and names the absorbing document", () => {
    expect(schema("ResolveCountLateEventCommand").additionalProperties).toBe(false);
    expect(Object.keys(schema("ResolveCountLateEventCommand").properties)).toEqual(["reason"]);
    expect(schema("CountLateEventCompensation").additionalProperties).toBe(false);
    expect(schema("CountLateEventCompensation").required).toEqual(
      expect.arrayContaining(["lateEffectId", "countEffectId", "compensationEffectId", "quantity", "absorbingDocument", "integrationState"]),
    );
    expect(schema("CountLateEventCompensation").properties.integrationState.enum).toEqual(["erp_absorbed"]);
    expect(Object.keys(schema("CountLateEventFinding").properties)).toContain("compensation");
  });

  it("keeps erp_neutral and adds erp_absorbed to the integration state enum", () => {
    expect(schema("StockMovement").properties?.["integrationState"]?.enum).toEqual(
      expect.arrayContaining(["erp_neutral", "erp_absorbed"]),
    );
  });
});

// ===========================================================================
// RT-1512 (Inventory Gate 5, RT-291) — shipment transfer contract (1.21.0-draft)
// ===========================================================================
describe("inventory/inventory.yaml — RT-1512 shipment transfer (1.21.0-draft; served by RT-1513)", () => {
  type Op = OperationObject & {
    "x-runtime-status"?: string;
    "x-runtime-note"?: string;
    deprecated?: boolean;
    description?: string;
  };
  const BASE = "/api/inventory/v1/shipment-transfers";
  const ONE = `${BASE}/{transferId}`;
  const OPS: ReadonlyArray<readonly [string, string, string]> = [
    [BASE, "post", "createShipmentTransfer"],
    [BASE, "get", "listShipmentTransfers"],
    [ONE, "get", "getShipmentTransfer"],
    [`${ONE}/approve`, "post", "approveShipmentTransfer"],
    [`${ONE}/cancel`, "post", "cancelShipmentTransfer"],
    [`${ONE}/dispatch`, "post", "dispatchShipmentTransfer"],
    [`${ONE}/receipts`, "post", "recordShipmentTransferReceipt"],
    [`${ONE}/receipts`, "get", "listShipmentTransferReceipts"],
    [`${ONE}/close`, "post", "closeShipmentTransfer"],
  ];
  const COMMANDS = new Set([
    "createShipmentTransfer",
    "approveShipmentTransfer",
    "cancelShipmentTransfer",
    "dispatchShipmentTransfer",
    "recordShipmentTransferReceipt",
    "closeShipmentTransfer",
  ]);
  const SHIPMENT_SCHEMAS = [
    "ShipmentTransferState",
    "ShipmentTransfer",
    "ShipmentTransferLine",
    "ShipmentTransferList",
    "ShipmentTransferReservation",
    "ShipmentTransferActorStamp",
    "ShipmentTransferShortClose",
    "ShipmentTransferCancellation",
    "ShipmentTransferReceipt",
    "ShipmentTransferReceiptLine",
    "ShipmentTransferReceiptList",
    "ShipmentReceiptDisposition",
    "CreateShipmentTransferCommand",
    "CreateShipmentTransferLine",
    "ApproveShipmentTransferCommand",
    "CancelShipmentTransferCommand",
    "DispatchShipmentTransferCommand",
    "RecordShipmentTransferReceiptCommand",
    "ShipmentTransferReceiptLineInput",
    "CloseShipmentTransferCommand",
    "ShipmentTransferReceiptResult",
    "ShipmentLegIntegrationState",
  ];
  const schemaText = (name: string): string => JSON.stringify(inventoryDoc.components?.schemas?.[name] ?? {});
  const op = (path: string, method: string): Op => (inventoryDoc.paths?.[path]?.[method] ?? {}) as Op;
  const validator = (name: string) => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ ...(inventoryDoc as object), $id: "inventory" });
    return ajv.compile({ $ref: `inventory#/components/schemas/${name}` });
  };
  const U = (n: number) => `0198b000-0000-7000-8000-${String(n).padStart(12, "0")}`;

  it("keeps the 1.21.0 note (version moved on in RT-1517), citing the planning record, the owner rulings and the runtime issue", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    const description = (inventoryDoc.info?.description ?? "").replace(/\s+/g, " ");
    expect(description).toContain("**1.21.0-draft (RT-1512, additive, contract-only;");
    expect(description).toContain("RT-291 comments 17800 and 17801");
    expect(description).toContain("RT-1513");
  });

  it.each(OPS)("maps %s %s to %s, cookieAuth, served by the RT-1513 runtime (no contract-only marker)", (path, method, operationId) => {
    const o = op(path, method);
    expect(o.operationId).toBe(operationId);
    // RT-1513 serves every operation: the marker is lifted with no wire change (the ratchet fails a routed contract-only op).
    expect(o["x-runtime-status"]).toBeUndefined();
    expect(o["x-runtime-note"]).toBeUndefined();
    expect(o.security).toContainEqual({ cookieAuth: [] });
    for (const status of ["401", "403", "404", "429", "5XX"]) expect(o.responses).toHaveProperty(status);
    expect(JSON.stringify(o.responses)).toContain("TooManyRequests");
    if (COMMANDS.has(operationId)) {
      expect(JSON.stringify(o.responses?.["409"] ?? {})).toContain("ShipmentTransferConflict");
    }
  });

  it("names the Gate 5 lifecycle states exactly (802; Dispatched and In Transit are one stored state)", () => {
    const states = (inventoryDoc.components?.schemas?.["ShipmentTransferState"] as { enum?: string[] } | undefined)?.enum;
    expect(states).toEqual(["draft", "approved", "in_transit", "partially_received", "received", "closed", "cancelled"]);
  });

  it("keeps In Transit a transfer-owned quantity on each line, never a Stock Location or status (G4-1, 736)", () => {
    const line = inventoryDoc.components?.schemas?.["ShipmentTransferLine"];
    for (const field of ["quantity", "dispatchedQuantity", "receivedQuantity", "shortClosedQuantity", "inTransitQuantity"]) {
      expect(line?.required).toContain(field);
    }
    const statuses = (inventoryDoc.components?.schemas?.["InventoryStatus"] as { enum?: string[] } | undefined)?.enum;
    expect(statuses).not.toContain("in_transit");
  });

  it("lets a receipt land only in sellable or damaged (811); a held identity lands in its hold status server-side", () => {
    const disposition = (inventoryDoc.components?.schemas?.["ShipmentReceiptDisposition"] as { enum?: string[] } | undefined)?.enum;
    expect(disposition).toEqual(["sellable", "damaged"]);
    expect(schemaText("ShipmentTransferReceiptLine")).toContain("InventoryStatus");
  });

  it("documents every typed refusal of the Gate 5 workflow in the existing error envelope", () => {
    const text = JSON.stringify(inventoryDoc.components?.responses?.["ShipmentTransferConflict"] ?? {});
    for (const code of [
      "shipment_transfer_not_in_state",
      "cross_legal_entity_transfer",
      "tracking_identity_required",
      "tracking_identity_held_or_expired",
      "serial_transfer_not_supported",
      "transfer_warehouse_unmapped",
      "over_receipt_requires_approval",
      "short_close_reason_required",
      "idempotency_key_conflict",
    ]) {
      expect(text).toContain(code);
    }
    expect(text).toContain("Error");
  });

  it("keeps every shipment schema strict and free of ERPNext document fields (873)", () => {
    for (const name of SHIPMENT_SCHEMAS) {
      const schema = inventoryDoc.components?.schemas?.[name] as (SchemaObject & { enum?: unknown }) | undefined;
      expect(schema).toBeDefined();
      if (schema?.type === "object") expect(schema.additionalProperties).toBe(false);
      expect(JSON.stringify(schema)).not.toMatch(/erpnext|warehouse|stockEntry|stock_entry|doctype/i);
    }
  });

  it("requires an explicit reservation expiry on approval (797) and reserves at approval (806)", () => {
    const approve = inventoryDoc.components?.schemas?.["ApproveShipmentTransferCommand"];
    expect(approve?.required).toEqual(["reservationExpiresAt"]);
    expect(op(`${ONE}/approve`, "post").description).toContain("reserves");
  });

  it("validates a draft command with an optional tracking identity per line and refuses junk", () => {
    const v = validator("CreateShipmentTransferCommand");
    const good = {
      sourceStoreId: U(1),
      destinationStoreId: U(2),
      lines: [{ tenantProductRef: U(3), quantity: "2.5", stockingUnit: "Box", trackingIdentityId: null }],
      reason: null,
    };
    expect(v(good)).toBe(true);
    expect(v({ ...good, lines: [] })).toBe(false);
    expect(v({ ...good, lines: [{ ...good.lines[0], quantity: "0" }] })).toBe(false);
    expect(v({ ...good, warehouse: "X" })).toBe(false);
  });

  it("validates a receipt command and refuses a disposition outside sellable or damaged", () => {
    const v = validator("RecordShipmentTransferReceiptCommand");
    const good = {
      lines: [{ transferLineId: U(4), quantity: "1", disposition: "damaged", stockLocationId: null }],
      note: null,
    };
    expect(v(good)).toBe(true);
    expect(v({ ...good, lines: [{ ...good.lines[0], disposition: "expired" }] })).toBe(false);
    expect(v({ ...good, lines: [{ ...good.lines[0], quantity: "-1" }] })).toBe(false);
    expect(v({ lines: [] , note: null })).toBe(false);
  });

  it("makes the close command carry a nullable short-close reason, required as a key", () => {
    const close = inventoryDoc.components?.schemas?.["CloseShipmentTransferCommand"];
    expect(close?.required).toEqual(["shortCloseReason"]);
    const v = validator("CloseShipmentTransferCommand");
    expect(v({ shortCloseReason: null })).toBe(true);
    expect(v({ shortCloseReason: "Box lost in transit" })).toBe(true);
    expect(v({})).toBe(false);
  });


  it("shows each ERP leg's posting state for the Console (owner decision 2026-11-19)", () => {
    const legStates = (inventoryDoc.components?.schemas?.["ShipmentLegIntegrationState"] as { enum?: string[] } | undefined)?.enum;
    expect(legStates).toEqual(["not_posted", "pending", "confirmed", "rejected", "reconciliation_required", "erp_neutral"]);
    expect(inventoryDoc.components?.schemas?.["ShipmentTransfer"]?.required).toContain("dispatchIntegrationState");
    expect(inventoryDoc.components?.schemas?.["ShipmentTransferReceipt"]?.required).toContain("integrationState");
    expect(schemaText("ShipmentTransfer")).toContain("ShipmentLegIntegrationState");
    expect(schemaText("ShipmentTransferReceipt")).toContain("ShipmentLegIntegrationState");
  });

  it("allows approval below Available to Sell (flagged, 743) and lets one manager run every step (audited)", () => {
    const approve = (op(`${ONE}/approve`, "post").description ?? "").replace(/\s+/g, " ");
    expect(approve).toContain("never refused for lack of stock");
    expect(approve).toContain("the same person may create, approve and dispatch");
  });

  it("caps a Transfer and a receipt at 100 lines, the row limit of one ERP Stock Entry", () => {
    const items = (name: string, field: string) =>
      ((inventoryDoc.components?.schemas?.[name]?.properties ?? {})[field] as { maxItems?: number } | undefined)?.maxItems;
    expect(items("CreateShipmentTransferCommand", "lines")).toBe(100);
    expect(items("RecordShipmentTransferReceiptCommand", "lines")).toBe(100);
    expect(items("ShipmentTransfer", "lines")).toBe(100);
    expect(items("ShipmentTransferReceipt", "lines")).toBe(100);
  });
});

// RT-1517 (Inventory Gate 5, RT-291) — the tenant's shipment-Transfer activation switch (1.22.0-draft)
describe("inventory/inventory.yaml — RT-1517 shipment-Transfer activation switch (1.22.0-draft)", () => {
  const schema = (n: string) => (inventoryDoc.components?.schemas?.[n] ?? {}) as Record<string, any>;
  const PATH = "/api/inventory/v1/settings/shipment-transfers";

  it("keeps the 1.22.0 note (version moved on in RT-1576), citing the owner decision and the legacy 409", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    const description = (inventoryDoc.info?.description ?? "").replace(/\s+/g, " ");
    expect(description).toContain("**1.22.0-draft (RT-1517, additive;");
    expect(description).toContain("`shipment_transfers_readiness_unmet`");
    expect(description).toContain("`transfer_workflow_required`");
  });

  it("declares the read and the PUT of the switch on one path, cookie-authenticated and served, with the typed 409", () => {
    const path = inventoryDoc.paths?.[PATH] as Record<string, any> | undefined;
    expect(path?.["get"]?.operationId).toBe("getShipmentTransfersSetting");
    expect(path?.["put"]?.operationId).toBe("setShipmentTransfersSetting");
    for (const m of ["get", "put"]) {
      expect(path?.[m]?.security).toEqual([{ cookieAuth: [] }]);
      expect(path?.[m]?.["x-runtime-status"]).toBeUndefined();
      expect(path?.[m]?.parameters).toBeUndefined();
      for (const status of ["200", "401", "403", "429", "5XX"]) expect(path?.[m]?.responses).toHaveProperty(status);
    }
    expect(path?.["put"]?.responses?.["400"]).toBeDefined();
    expect(path?.["put"]?.responses?.["409"]?.$ref).toBe("#/components/responses/ShipmentTransfersSettingConflict");
    expect(path?.["get"]?.responses?.["409"]).toBeUndefined();
  });

  it("the setting body is strict, the command carries only enabled, and every readiness code is typed", () => {
    expect(schema("ShipmentTransfersSetting").additionalProperties).toBe(false);
    expect(schema("ShipmentTransfersSetting").required).toEqual([
      "enabled",
      "changedAt",
      "changedBy",
      "delayedTransferThresholdDays",
      "readinessMet",
      "unmetReadiness",
    ]);
    expect(schema("SetShipmentTransfersSettingCommand").additionalProperties).toBe(false);
    expect(schema("SetShipmentTransfersSettingCommand").required).toEqual(["enabled"]);
    expect(Object.keys(schema("SetShipmentTransfersSettingCommand").properties)).toEqual(["enabled"]);
    expect(schema("ShipmentTransfersReadinessBoundary").additionalProperties).toBe(false);
    expect(schema("ShipmentTransfersReadinessBoundary").properties.code.enum).toEqual([
      "connector_not_seen",
      "connector_version_unlisted",
      "erp_back_dated_role_unverified",
      "transit_warehouse_unmapped",
    ]);
  });

  it("names both 409 codes on the conflict response", () => {
    const conflict = (inventoryDoc.components as Record<string, any>)?.["responses"]?.["ShipmentTransfersSettingConflict"];
    const text = String(conflict?.description ?? "").replace(/\s+/g, " ");
    expect(text).toContain("`shipment_transfers_readiness_unmet`");
    expect(text).toContain("`shipment_transfers_in_flight`");
  });
});

// RT-1576 (RT-1511 S1) — Available To Sell on OnHand (1.23.0-draft)
describe("inventory/inventory.yaml — RT-1576 OnHand.availability (1.23.0-draft)", () => {
  const schema = (n: string) => (inventoryDoc.components?.schemas?.[n] ?? {}) as Record<string, any>;

  it("keeps the 1.23.0 note (version moved on in RT-1550), citing RT-1511 and RT-1576", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    const description = (inventoryDoc.info?.description ?? "").replace(/\s+/g, " ");
    expect(description).toContain("**1.23.0-draft (RT-1576, additive;");
    expect(description).toContain("RT-1511");
  });

  it("adds a required availability object to OnHand without removing a field, and drops the 'not projected' wording", () => {
    const onHand = schema("OnHand");
    expect(onHand["required"]).toEqual(expect.arrayContaining(["quantity", "sellableQuantity", "statusQuantities", "availability"]));
    expect(onHand["properties"]["availability"]["$ref"]).toBe("#/components/schemas/Availability");
    expect(String(onHand["description"])).not.toContain("Available To Sell is not projected here");
  });

  it("declares the availability facts, closed, with a nullable onOrder", () => {
    const a = schema("Availability");
    expect(a["additionalProperties"]).toBe(false);
    const fields = [
      "primaryLocationId", "primarySellable", "expiredTrackedSellable", "activeReserved", "safetyProtection",
      "availableToSell", "inTransitInbound", "inTransitOutbound", "onOrder", "asOf",
    ];
    expect(a["required"]).toEqual(fields);
    expect(Object.keys(a["properties"])).toEqual(fields);
  });
});

// RT-1550 (Inventory Gate 5) — the legacy instant transfer is removed (1.24.0-draft)
describe("inventory/inventory.yaml — RT-1550 removes createStockTransfer (1.24.0-draft)", () => {
  it("keeps the 1.24.0-draft note citing RT-1550 and the one writable workflow (976); version moved on in RT-1842 and RTV-23", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    const description = (inventoryDoc.info?.description ?? "").replace(/\s+/g, " ");
    expect(description).toContain("**1.24.0-draft (RT-1550, breaking;");
    expect(description).toContain("(976)");
  });

  it("drops the route, its command, its response body and its 409, and keeps the shipment workflow", () => {
    expect(inventoryDoc.paths?.[LEGACY_TRANSFERS_PATH]).toBeUndefined();
    for (const name of ["CreateStockTransferCommand", "StockTransfer"]) {
      expect(inventoryDoc.components?.schemas?.[name]).toBeUndefined();
    }
    expect(inventoryDoc.components?.responses?.["StockTransferConflict"]).toBeUndefined();
    expect(inventoryDoc.paths?.["/api/inventory/v1/shipment-transfers"]?.["post"]?.operationId).toBe(
      "createShipmentTransfer",
    );
  });

  it("still reads the history: transfer_out and transfer_in stay movement types", () => {
    const types = JSON.stringify(inventoryDoc.components?.schemas ?? {});
    expect(types).toContain("transfer_out");
    expect(types).toContain("transfer_in");
  });
});

// RT-1842 — expiring_lot is emitted with a fixed 30-day window (1.25.0-draft)
describe("inventory/inventory.yaml — RT-1842 emits expiring_lot (1.25.0-draft)", () => {
  type Schema = { required?: string[]; properties?: Record<string, { const?: unknown }> };
  const schema = (name: string): Schema => (inventoryDoc.components?.schemas?.[name] ?? {}) as Schema;

  it("keeps the 1.25.0-draft note citing RT-1842, RT-50 B1 and the fixed 30-day window; version moved on in RTV-23", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    const description = (inventoryDoc.info?.description ?? "").replace(/\s+/g, " ");
    expect(description).toContain("**1.25.0-draft (RT-1842, additive;");
    expect(description).toContain("RT-50 B1 decided 2026-12-15");
    expect(description).toContain("fixed 30 days");
    expect(description).not.toMatch(/never emitted in 1\.8\.0/);
  });

  it("keeps the ExpiringLotFinding shape unchanged", () => {
    const s = schema("ExpiringLotFinding");
    expect(s.required).toEqual([
      "kind", "severity", "trackingIdentityId", "tenantProductRef", "identityKind", "identityCode",
      "expiryDate", "storeId", "storeBusinessDate", "sellableQuantity", "stockingUnit",
    ]);
    expect(s.properties?.["kind"]?.const).toBe("expiring_lot");
    expect(s.properties?.["severity"]?.const).toBe("warning");
  });
});

// RTV-23 — a manual outbound requires a reason (1.26.0-draft)
describe("inventory/inventory.yaml — RTV-23 requires a reason on a manual outbound (1.26.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");

  it("keeps the 1.26.0-draft note citing RTV-23; version moved on in RTV-29", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    expect(flat(inventoryDoc.info?.description)).toContain("**1.26.0-draft (RTV-23, behaviour change;");
  });

  it("states the rule on the operation and on the reason field, and keeps inbound optional", () => {
    const op = inventoryDoc.paths?.[MOVEMENTS_PATH]?.["post"] as { description?: string } | undefined;
    expect(flat(op?.description)).toContain("`outbound` and `adjustment` require a non-blank `reason`");
    const command = inventoryDoc.components?.schemas?.["CreateStockMovementCommand"] as {
      required?: string[];
      properties?: Record<string, { description?: string }>;
    };
    expect(flat(command.properties?.["reason"]?.description)).toContain(
      "Required and non-blank for `outbound` and `adjustment`",
    );
    expect(command.required).toEqual(["movementType", "quantity", "stockingUnit"]);
    const badRequest = inventoryDoc.components?.responses?.["ValidationFailure"] as { description?: string };
    expect(flat(badRequest.description)).toContain("blank `reason` on an `outbound` or `adjustment` movement");
  });
});

// RTV-29 — held stock leaves only for owner / tenant_admin (1.27.0-draft)
describe("inventory/inventory.yaml — RTV-29 limits taking stock out of a hold (1.27.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  const op = () =>
    inventoryDoc.paths?.[MOVEMENTS_PATH]?.["post"] as
      | { description?: string; responses?: Record<string, { $ref?: string }> }
      | undefined;

  it("keeps the 1.27.0-draft note citing RTV-29; version moved on in RTV-33", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    expect(flat(inventoryDoc.info?.description)).toContain("**1.27.0-draft (RTV-29, behaviour change;");
  });

  it("states the rule and its typed 403 on the operation, which already declares the 403", () => {
    expect(flat(op()?.description)).toContain(
      "Taking stock out of `quality_hold` or `recall_hold` (`outbound`, or a negative `adjustment`) is limited to owner and tenant_admin",
    );
    expect(flat(op()?.description)).toContain("`403 sensitive_move_forbidden`");
    expect(op()?.responses?.["403"]?.$ref).toBe("#/components/responses/ForbiddenOrOriginRejected");
  });
});

// RTV-33 — an open quarantined sale blocks the Count Cut (1.28.0-draft)
describe("inventory/inventory.yaml — RTV-33 blocks the Count Cut on an open quarantined sale (1.28.0-draft)", () => {
  const flat = (text: unknown): string => String(text).replace(/\s+/g, " ");

  it("keeps the 1.28.0-draft note citing RTV-33; version moved on in RTV-35", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    expect(flat(inventoryDoc.info?.description)).toContain("**1.28.0-draft (RTV-33, behaviour change;");
  });

  it("documents the case under the existing reason code, with no new code", () => {
    const schemas = (inventoryDoc.components?.schemas ?? {}) as Record<
      string,
      { properties?: Record<string, { enum?: string[]; description?: string }> }
    >;
    const reason = schemas["CountCutBarrierDevice"]?.properties?.["reason"];
    expect(reason?.enum).toEqual(["no_heartbeat", "stale_heartbeat", "queue_unknown", "queue_pending"]);
    expect(flat(reason?.description)).toContain("(RTV-33) Backend-Core holds an `open` quarantined sale");
  });
});

// RTV-35 — a tracked product names its batch (1.29.0-draft)
describe("inventory/inventory.yaml — RTV-35 tracked products on manual movements and the immediate count (1.29.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  type Operation = { description?: string; responses?: Record<string, { $ref?: string }> };
  const post = (path: string) => inventoryDoc.paths?.[path]?.["post"] as Operation | undefined;
  const response = (name: string) =>
    flat((inventoryDoc.components?.responses?.[name] as { description?: string } | undefined)?.description);

  it("keeps the 1.29.0-draft note citing RTV-35; version moved on in RTV-37", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    expect(flat(inventoryDoc.info?.description)).toContain("**1.29.0-draft (RTV-35, additive field and behaviour change;");
  });

  it("adds an optional nullable trackingIdentityId to the command", () => {
    const command = inventoryDoc.components?.schemas?.["CreateStockMovementCommand"] as {
      required?: string[];
      properties?: Record<string, unknown>;
    };
    expect(command.properties?.["trackingIdentityId"]).toMatchObject({ type: ["string", "null"], format: "uuid" });
    expect(command.required).toEqual(["movementType", "quantity", "stockingUnit"]);
  });

  it("names every typed 409 of both operations", () => {
    expect(post(MOVEMENTS_PATH)?.responses?.["409"]?.$ref).toBe("#/components/responses/StockMovementConflict");
    expect(response("StockMovementConflict")).toContain("`tracking_identity_required`");
    expect(response("StockMovementConflict")).toContain("`serial_movement_not_supported`");
    expect(response("StockMovementConflict")).toContain("`tracking_identity_held`");
    const count = post("/api/inventory/v1/stores/{storeId}/counts");
    expect(count?.responses?.["409"]?.$ref).toBe("#/components/responses/RecordStockCountConflict");
    expect(response("RecordStockCountConflict")).toContain("`count_sessions_active`");
    expect(response("RecordStockCountConflict")).toContain("`count_tracked_product_refused`");
  });
});

// RTV-37 — a count line whose stock moved during the count (1.30.0-draft)
describe("inventory/inventory.yaml — RTV-37 adds the refusal count_line_movement_unclear (1.30.0-draft)", () => {
  const flat = (text: unknown): string => String(text).replace(/\s+/g, " ");

  it("keeps the 1.30.0-draft note citing RTV-37", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    expect(flat(inventoryDoc.info?.description)).toContain("**1.30.0-draft (RTV-37, one new response value;");
  });

  it("lists the value beside the three existing ones and says what the person does", () => {
    const schemas = (inventoryDoc.components?.schemas ?? {}) as Record<
      string,
      { properties?: Record<string, { enum?: string[]; description?: string }> }
    >;
    const code = schemas["CountLineRefusal"]?.properties?.["code"];
    expect(code?.enum).toEqual([
      "count_up_without_valuation_history",
      "count_line_unmapped",
      "count_line_uom_mismatch",
      "count_line_movement_unclear",
    ]);
    expect(flat(code?.description)).toContain("nothing is written for it; count it again");
  });
});

// RTV-37 — counting while the shop sells (1.31.0-draft)
describe("inventory/inventory.yaml — RTV-37 moves the barrier from the cut to the submit (1.31.0-draft)", () => {
  const flat = (text: unknown): string => String(text).replace(/\s+/g, " ");
  const operation = (path: string) =>
    (inventoryDoc.paths as Record<string, { post?: { description?: string; responses?: Record<string, { $ref?: string }> } }>)[
      `/api/inventory/v1/stores/{storeId}/count-sessions/{sessionId}/${path}`
    ]?.post;

  it("keeps the 1.31.0-draft note citing RTV-37", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    expect(flat(inventoryDoc.info?.description)).toContain("**1.31.0-draft (RTV-37, behaviour change;");
  });

  it("documents the barrier on the submit, with the blockers in the 409, and not on the cut", () => {
    expect(flat(operation("submit")?.description)).toContain("`count_cut_barrier_not_met` until everything up to the last count is known");
    expect(operation("submit")?.responses?.["409"]?.$ref).toBe("#/components/responses/CountCutConflict");
    expect(flat(operation("cut")?.description)).not.toContain("count_cut_barrier_not_met");
    expect(flat(operation("observations")?.description)).toContain("must be `cut_taken` (RTV-37");
  });
});

// RTV-32 — a count repairs what ERPNext is known to miss (1.32.0-draft)
describe("inventory/inventory.yaml — RTV-32 lets a count repair ERPNext (1.32.0-draft)", () => {
  const flat = (text: unknown): string => String(text).replace(/\s+/g, " ");
  const text = (): string => flat(JSON.stringify(inventoryDoc).replace(/\\n/g, " "));

  it("keeps the 1.32.0-draft note citing RTV-32; version moved on in RTV-40", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    expect(flat(inventoryDoc.info?.description)).toContain("**1.32.0-draft (RTV-32, behaviour change;");
  });

  it("documents when an agreeing count is sent, when a product is free again, and the late event refusal", () => {
    expect(text()).toContain("A line with no variance is sent to ERPNext too when ERPNext is known to miss something");
    expect(text()).toContain("An answered product is free also while its session is in `needs_attention`");
    expect(text()).toContain("any finding once a later session that is not cancelled covers the product");
  });
});

// RTV-40 — a count settles the difference from before the switch (1.33.0-draft)
describe("inventory/inventory.yaml — RTV-40 lets a count settle the difference from the switch (1.33.0-draft)", () => {
  it("keeps the 1.33.0-draft note citing RTV-40", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    const description = String(inventoryDoc.info?.description).replace(/\s+/g, " ");
    expect(description).toContain("**1.33.0-draft (RTV-40, behaviour change;");
    expect(description).toContain("can no longer be submitted or approved (409 `count_session_not_in_state`)");
  });
});

// RTV-28: a write-off needs a second person above the tenant's limit (1.34.0-draft)
describe("inventory/inventory.yaml — RTV-28 write-off approval (1.34.0-draft)", () => {
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ");
  const response = (name: string) =>
    flat((inventoryDoc.components?.responses?.[name] as { description?: string } | undefined)?.description);

  it("keeps the 1.34.0-draft note citing RTV-28", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    expect(flat(inventoryDoc.info?.description)).toContain("**1.34.0-draft (RTV-28,");
  });

  it("names the refusal on both older routes", () => {
    for (const name of ["StockMovementConflict", "RecordStockCountConflict"]) {
      expect(response(name)).toContain("`adjustment_approval_required`");
    }
    expect(response("RecordStockCountConflict")).toContain("`count_position_ambiguous`");
    expect(response("StockMovementConflict")).toContain("`adjustment_superseded`");
  });

  it("names every typed 409 of a request", () => {
    for (const code of [
      "write_off_request_not_pending",
      "write_off_request_not_expired",
      "adjustment_superseded",
      "adjustment_overlap_unconfirmed",
      "counted_shortage_needs_count_session",
    ]) {
      expect(response("WriteOffRequestConflict")).toContain(`\`${code}\``);
    }
  });
});

describe("inventory/inventory.yaml — RTV-47 and RTV-60 stricter count rules (1.41.0-draft)", () => {
  const flat = (value: unknown): string => JSON.stringify(value).replace(/\\n|\s+/g, " ");
  const op = (path: string, method: string) => inventoryDoc.paths?.[path]?.[method] as { description?: string } | undefined;

  it("says who reads and who changes the approval exception", () => {
    expect(flat(inventoryDoc.info?.description)).toContain("**1.41.0-draft (RTV-47, RTV-60,");
    const path = "/api/inventory/v1/settings/count-self-approval";
    expect(flat(op(path, "get")?.description)).toContain("so does a platform admin");
    expect(flat(op(path, "put")?.description)).toContain("own active `owner` membership");
  });

  it("refuses every immediate count that cannot say which stock was counted", () => {
    expect(flat(op("/api/inventory/v1/stores/{storeId}/counts", "post")?.description)).toContain("whether it lowers, matches or raises stock");
  });
});

// RTV-43: a way out for a count that needs attention (1.40.0-draft)
describe("inventory/inventory.yaml — RTV-43 a way out for a stock count (1.40.0-draft)", () => {
  type Schema = { required?: string[]; properties?: Record<string, { description?: string; type?: unknown; oneOf?: unknown[] }> };
  const schema = (name: string): Schema => (inventoryDoc.components?.schemas as unknown as Record<string, Schema>)[name]!;

  it("keeps the 1.40.0-draft note citing RTV-43", () => {
    expect(inventoryDoc.info?.version).toBe("1.45.0-draft");
    expect(String(inventoryDoc.info?.description).replace(/\s+/g, " ")).toContain("**1.40.0-draft (RTV-43, additive;");
  });

  it("the two new fields are optional and nullable, so an older client still reads the answer", () => {
    expect(schema("CountVarianceLine").required).not.toContain("erpRefusal");
    expect(schema("CountVarianceLine").properties!["erpRefusal"]!.oneOf).toEqual([
      { $ref: "#/components/schemas/CountLineErpRefusal" },
      { type: "null" },
    ]);
    expect(schema("CountLineErpRefusal").required).toEqual(["code", "message"]);
    expect(schema("CountLateEventFinding").required).not.toContain("settledBySessionId");
    expect(schema("CountLateEventFinding").properties!["settledBySessionId"]!.type).toEqual(["string", "null"]);
  });

  it("says what a null effectId means", () => {
    const text = schema("CountLateEventLink").properties!["effectId"]!.description!.replace(/\s+/g, " ");
    expect(text).toContain("null for a late sale that was processed without one (RTV-43), which cannot be compensated");
  });
});

// RTV-41 — a review line says what approving it changes in ERPNext (1.35.0).
describe("inventory/inventory.yaml — RTV-41 shows the ERPNext change on a review line", () => {
  it("keeps the 1.35.0-draft note citing RTV-41; version moved on in RTV-44", () => {
    expect(inventoryDoc.info?.version).toBe("1.47.0-draft");
    expect(String(inventoryDoc.info?.description ?? "")).toContain("**1.35.0-draft (RTV-41; [GATED: contract])");
  });
});

// RTV-70: an approved count refused because the ERPNext site's zone changed says so (1.37.0-draft)
describe("inventory/inventory.yaml — RTV-70 names a time zone refusal on the session (1.37.0-draft)", () => {
  it("notes the change and declares an optional postingRefusal with an open code", () => {
    expect((inventoryDoc.info?.description ?? "").replace(/\s+/g, " ")).toContain("**1.37.0-draft (RTV-70, additive;");
    const session = inventoryDoc.components?.schemas?.["CountSession"] as {
      required: string[];
      properties: Record<string, { required?: string[]; properties?: Record<string, { type?: string; enum?: unknown }> }>;
    };
    expect(session.required).not.toContain("postingRefusal");
    const refusal = session.properties["postingRefusal"];
    expect(refusal?.required).toEqual(["code"]);
    expect(refusal?.properties?.["code"]?.type).toBe("string");
    expect(refusal?.properties?.["code"]?.enum).toBeUndefined();
  });
});

// RTV-44: a count needs the store and the ERPNext site on the same local time (1.36.0-draft)
describe("inventory/inventory.yaml — RTV-44 counts only with matching time zones (1.36.0-draft)", () => {
  type Schema = { required?: string[]; properties?: Record<string, Record<string, unknown>> };
  const schema = (name: string): Schema => (inventoryDoc.components?.schemas?.[name] ?? {}) as Schema;
  const conflictOf = (action: string): string | undefined =>
    (
      inventoryDoc.paths?.[`/api/inventory/v1/stores/{storeId}/count-sessions/{sessionId}/${action}`]?.["post"] as
        | { responses?: Record<string, { $ref?: string }> }
        | undefined
    )?.responses?.["409"]?.$ref;

  it("notes the change", () => {
    expect((inventoryDoc.info?.description ?? "").replace(/\s+/g, " ")).toContain("**1.36.0-draft (RTV-44, behaviour change;");
  });

  it("declares the refusal with its details on the cut and the approval", () => {
    expect(conflictOf("cut")).toBe("#/components/responses/CountTimezoneConflict");
    expect(conflictOf("approve")).toBe("#/components/responses/CountTimezoneConflict");
    expect(JSON.stringify(schema("CountTimezoneConflictError"))).toContain("#/components/schemas/CountTimezoneDetails");
    const details = schema("CountTimezoneDetails");
    expect(details.required).toEqual(["reason", "storeTimezone", "siteTimezone", "retryAt"]);
    expect(details.properties?.["reason"]?.["enum"]).toEqual([
      "site_zone_unreported", "site_zone_unrecognised", "zones_differ", "zone_changed", "clock_change_hour",
    ]);
  });

  it("adds the readiness codes and the zones, which stay optional", () => {
    const boundary = schema("CountSessionsReadinessBoundary");
    expect(boundary.properties?.["code"]?.["enum"]).toEqual(
      expect.arrayContaining(["erp_timezone_unreported", "erp_timezone_unrecognised", "store_timezone_mismatch"]),
    );
    expect(boundary.required).toEqual(["code", "storeId", "message"]);
    expect(schema("CountSessionsReadinessTimezones").required).toEqual(["store", "erpnextSite"]);
  });
});

// RTV-57: a till sale is never compensated (1.42.0-draft)
describe("inventory/inventory.yaml — RTV-57 a till sale is counted again, not compensated (1.42.0-draft)", () => {
  it("bumps to 1.42.0-draft, and the operation says so", () => {
    expect(inventoryDoc.info?.version).toBe("1.45.0-draft");
    expect(String(inventoryDoc.info?.description).replace(/\s+/g, " ")).toContain("**1.42.0-draft (RTV-57, behaviour change;");
    const resolve = Object.values(inventoryDoc.paths ?? {}).flatMap((p) => Object.values(p ?? {})).find((o) => (o as { operationId?: string }).operationId === "resolveCountLateEvent") as { description: string };
    expect(resolve.description.replace(/\s+/g, " ")).toContain("the finding of a till sale (RTV-57: its stamp is the till's own clock)");
  });
});

// RTV-71: the batches of one store that a write-off can name (1.39.0-draft)
describe("inventory/inventory.yaml — RTV-71 lists the batches a write-off can name (1.39.0-draft)", () => {
  const path = "/api/inventory/v1/stores/{storeId}/products/{productId}/write-off-batches";

  it("adds one cookieAuth read and cites RTV-71", () => {
    expect(inventoryDoc.info?.version).toBe("1.45.0-draft");
    expect((inventoryDoc.info?.description ?? "").replace(/\s+/g, " ")).toContain("**1.39.0-draft (RTV-71, additive;");
    expect(inventoryDoc.paths?.[path]?.["get"]?.operationId).toBe("listWriteOffBatches");
    expect(inventoryDoc.paths?.[path]?.["get"]?.security).toEqual([{ cookieAuth: [] }]);
  });

  it("carries the code, the expiry and the store's balances of a batch, and nothing else", () => {
    const schema = inventoryDoc.components?.schemas?.["WriteOffBatch"] as
      | { properties?: Record<string, unknown>; additionalProperties?: unknown }
      | undefined;
    expect(Object.keys(schema?.properties ?? {}).sort()).toEqual(["code", "expiryDate", "positions", "trackingIdentityId"]);
    expect(schema?.additionalProperties).toBe(false);
  });
});

// RTV-46: returns to a supplier and transfers closed short wait in the same list (1.43.0-draft)
describe("inventory/inventory.yaml — RTV-46 approval of returns and short closes (1.43.0-draft)", () => {
  type Schema = { required?: string[]; enum?: string[]; properties?: Record<string, Schema & { type?: unknown }> };
  const schema = (name: string): Schema => (inventoryDoc.components?.schemas?.[name] ?? {}) as Schema;

  it("notes the change", () => {
    expect((inventoryDoc.info?.description ?? "").replace(/\s+/g, " ")).toContain("**1.43.0-draft (RTV-46; [GATED: contract]).**");
  });

  it("answers the same request body for every kind", () => {
    expect(schema("WriteOffRequestKind").enum).toEqual(["write_off", "supplier_return", "transfer_short_close"]);
    expect(schema("WriteOffRequest").required).toEqual(
      expect.arrayContaining(["kind", "callerMayReject", "supplierReturn", "shortClose"]),
    );
    expect(schema("WriteOffApproverRefusal").enum).toContain("dispatched_transfer");
  });

  it("blocks a whole request without a line", () => {
    const block = schema("WriteOffBlock").properties;
    expect(block?.lineNo?.type).toEqual(["integer", "null"]);
    expect(block?.cause?.enum).toEqual(expect.arrayContaining(["transfer_changed", "return_no_longer_possible"]));
  });

  it("lets a recorder send only the two kinds of a write-off line", () => {
    expect(schema("WriteOffLineKind").enum).toEqual(["event", "counted_shortage"]);
  });

  it("names every new typed 409", () => {
    const conflict = inventoryDoc.components?.responses?.WriteOffRequestConflict as { description?: string } | undefined;
    for (const code of ["transfer_changed", "return_no_longer_possible", "short_close_already_requested"]) {
      expect(conflict?.description).toContain(`\`${code}\``);
    }
  });
});

// RTV-121: the expiry here and in ERPNext (1.45.0-draft)
describe("inventory/inventory.yaml — RTV-121 shows and limits an expiry that differs from ERPNext (1.45.0-draft)", () => {
  it("cites RTV-121", () => {
    expect(inventoryDoc.info?.version).toBe("1.45.0-draft");
    expect((inventoryDoc.info?.description ?? "").replace(/\s+/g, " ")).toContain(
      "**1.45.0-draft (RTV-121, additive and behaviour change;",
    );
  });

  it("carries the batch and both dates as optional fields, so the other checks keep their shape", () => {
    const finding = inventoryDoc.components?.schemas?.["TrackingConsistencyFinding"] as
      | { properties?: Record<string, unknown>; required?: string[] }
      | undefined;
    for (const field of ["identityCode", "expiryDate", "erpnextExpiryDate"]) {
      expect(finding?.properties).toHaveProperty(field);
      expect(finding?.required).not.toContain(field);
    }
  });
});
