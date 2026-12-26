/**
 * RTV-81: what must hold before a books start date is recorded or moved (`console-books-cutover.openapi.yaml`
 * 1.5.0-draft, `BooksStartUnmetCode`). The evidence is gathered here on the caller's client; the verdict is pure.
 *
 * A move is allowed while the Connector is down: it is blocked only by what makes ANY date wrong (`blocksMove`), because
 * the opening submit checks again.
 */
import type { PoolClient } from "pg";

import { countRecentConnectorRegistrations } from "../connector";
import { latestConnectorEvidence } from "../connector-health";
import { latestCutoverBatch, mayHaveErpDocument, purchaseStoreWarehouseRef } from "../erp-sync";
import { stockEffectSwitches, zonesMatchErpSite } from "../inventory";
import { unmetPurchaseConnectorReadiness, unpostedPurchasesFrom } from "../purchasing";
import { salesDocumentsFrom } from "../sales";
import { stockHoldingStoreProfiles } from "../stores";
import type { BooksStartErpFacts, BooksStartErpReader } from "./books-start.settings";

/** How old the Connector evidence behind a first date may be: heartbeat, role, time zone, balances and books alike. */
const EVIDENCE_MAX_AGE_SECONDS = 15 * 60;

const OPENING_KINDS = ["opening_stock", "opening_ledger"] as const;

/** Every condition in the order it is reported, and whether it also blocks a move. */
const BLOCKS_MOVE = {
  opening_batch_exists: true,
  erp_document_exists: true,
  erp_history_exists: true,
  erp_history_unknown: false,
  erp_immutable_ledger_on: false,
  sale_effects_on: true,
  tracked_selling_on: true,
  no_stores: false,
  store_unmapped: false,
  store_time_zone_differs: false,
  opening_kinds_not_accepted: false,
  connector_update_needed: false,
  connector_not_single: false,
  connector_not_seen: false,
  connector_version_unlisted: false,
  erp_back_dated_role_unverified: false,
  supplier_balance_not_read: false,
  documents_dated_from_start: true,
  fiscal_year_missing: true,
  fiscal_year_unknown: false,
} as const;

export type BooksStartUnmetCode = keyof typeof BLOCKS_MOVE;

/** In the order they are reported (contract enum `BooksStartUnmetCode`). */
export const BOOKS_START_UNMET_CODES = Object.keys(BLOCKS_MOVE) as BooksStartUnmetCode[];

export interface BooksStartUnmet {
  readonly code: BooksStartUnmetCode;
  readonly blocksMove: boolean;
}

/** The date being asked for, and the earliest day no document may be dated on or after; null for a plain read. */
export interface BooksStartCandidate {
  readonly date: string;
  readonly noDocumentFrom: string;
}

interface Verdict {
  readonly unmet: BooksStartUnmet[];
  /** Sales documents dated on or after `noDocumentFrom`; 0 for a plain read. */
  readonly documentsFromStart: number;
}

function erpUnmet(erp: BooksStartErpFacts, dated: boolean): BooksStartUnmetCode[] {
  const out: BooksStartUnmetCode[] = [];
  if (erp.history === "present") out.push("erp_history_exists");
  if (erp.history === "unknown") out.push("erp_history_unknown");
  if (erp.immutableLedger === true) out.push("erp_immutable_ledger_on");
  if (erp.emptyBooksCheck === false || (erp.emptyBooksCheck === true && erp.immutableLedger === null)) out.push("connector_update_needed");
  if (dated && erp.fiscalYear === "missing") out.push("fiscal_year_missing");
  if (dated && erp.fiscalYear === "unknown") out.push("fiscal_year_unknown");
  return out;
}

/** A store without a warehouse, or in another zone than ERPNext. `no_stores` when no store holds stock. */
export async function storesUnmet(
  client: PoolClient,
  tenantId: string,
): Promise<Array<"no_stores" | "store_unmapped" | "store_time_zone_differs">> {
  const stores = await stockHoldingStoreProfiles(client, tenantId, null);
  if (stores.length === 0) return ["no_stores"];
  const out: Array<"store_unmapped" | "store_time_zone_differs"> = [];
  for (const store of stores) {
    // sequential: one PoolClient runs one query at a time.
    if ((await purchaseStoreWarehouseRef(client, store.id)) === null) {
      out.push("store_unmapped");
      break;
    }
  }
  if (!(await zonesMatchErpSite(client, tenantId, stores.map((s) => s.timezone)))) out.push("store_time_zone_differs");
  return out;
}

/** The one Connector must take openings. */
export async function openingConnectorUnmet(
  client: PoolClient,
  tenantId: string,
): Promise<Array<"opening_kinds_not_accepted" | "connector_not_single">> {
  const kinds = (await latestConnectorEvidence(client, tenantId)).acceptedKinds ?? [];
  const single = (await countRecentConnectorRegistrations(client, tenantId, EVIDENCE_MAX_AGE_SECONDS)) <= 1;
  return [
    ...(OPENING_KINDS.every((k) => kinds.includes(k)) ? [] : (["opening_kinds_not_accepted"] as const)),
    ...(single ? [] : (["connector_not_single"] as const)),
  ];
}

/** The database clock now, not when the transaction began: read it after the locks. */
export async function databaseNow(client: PoolClient): Promise<Date> {
  const r = await client.query<{ now: Date }>(`SELECT clock_timestamp() AS now`);
  return r.rows[0]!.now;
}

/** Every unmet condition at `now` (the database clock). The date's own conditions are judged only for a candidate. */
export async function booksStartConditions(
  client: PoolClient,
  tenantId: string,
  now: Date,
  erpReader: BooksStartErpReader,
  candidate: BooksStartCandidate | null,
): Promise<Verdict> {
  const found = new Set<BooksStartUnmetCode>();
  if ((await latestCutoverBatch(client, tenantId)) !== null) found.add("opening_batch_exists");
  if (await mayHaveErpDocument(client, tenantId)) found.add("erp_document_exists");
  const erp = await erpReader.read(client, tenantId, candidate === null ? [] : [candidate.date]);
  for (const code of erpUnmet(erp, candidate !== null)) found.add(code);
  const switches = await stockEffectSwitches(client, tenantId);
  if (switches.saleEffects) found.add("sale_effects_on");
  if (switches.trackedSelling) found.add("tracked_selling_on");
  for (const code of await storesUnmet(client, tenantId)) found.add(code);
  for (const code of await openingConnectorUnmet(client, tenantId)) found.add(code);
  for (const code of await unmetPurchaseConnectorReadiness(client, tenantId, now)) {
    if (code !== "documents_recorded_unposted") found.add(code);
  }
  // RTV-127: a purchase dated from the new start without an intent counts too, or it would reach neither.
  const documentsFromStart =
    candidate === null
      ? 0
      : (await salesDocumentsFrom(client, tenantId, candidate.noDocumentFrom)) + (await unpostedPurchasesFrom(client, candidate.date));
  if (documentsFromStart > 0) found.add("documents_dated_from_start");
  const codes = BOOKS_START_UNMET_CODES.filter((code) => found.has(code));
  return { unmet: codes.map((code) => ({ code, blocksMove: BLOCKS_MOVE[code] })), documentsFromStart };
}
