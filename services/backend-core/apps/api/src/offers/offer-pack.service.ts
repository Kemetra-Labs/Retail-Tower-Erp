/**
 * OfferPackService — `posGetOfferPack` (`offers.openapi.yaml`; spec 048 §7,
 * OD-6, OD-8; Jira RT-1337): the paired terminal's current Offer Pack.
 *
 * The Pack of the device's own tenant and store is read from the
 * MATERIALISED rows (`offer_pack_eligible_products`, open rows only): every
 * offer version that is scheduled or active for the store and not paused for
 * it, with its parameters, its schedule resolved to absolute instants in the
 * store's zone, its offline policy and its eligible product ids. An offer
 * with no eligible product left in the store has no rows and is omitted. By
 * the 0101 EXCLUDE constraint a product id is in at most one offer's set.
 *
 * `packRevision` is the store's applied revision (the latest tenant revision
 * that changed this store's Pack; 0 before any). The ETag is the SHA-256 of
 * the canonical JSON of the body without `issuedAt`, so it changes only when
 * the Pack changes, never because time passed.
 *
 * Pricing bundle B (spec 044 §6.1): the Pack's currency follows the tenant's
 * pricing authority — under `pricing` it is the retail Book's currency (no
 * Book → no offers, fail closed), never the legacy columns the till no
 * longer sells from; under legacy it is the one resolved legacy currency as
 * before. The authority is read through Offers' inverted pricing-currency
 * port (Pricing implements it), in this transaction; a missing authority row
 * fails the read closed (500).
 */
import { createHash } from "node:crypto";

import { Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { canonicalJson } from "../common/hashing/canonical-json";
import { PG_POOL } from "../database";
import {
  OFFER_PACK_PRICING_CURRENCY_PORT,
  type OfferPackPricingCurrencyPort,
} from "./offer-pack-pricing-currency.port";
import { resolveWindow } from "./offer-schedule";
import type { OfferDefinition } from "./offers.dto";
import { dbNow, loadVersions } from "./offers.repository";

/** The tenant's Pack freshness window (OD-8): a tenant setting does not exist yet, so the default. */
const DEFAULT_FRESHNESS_WINDOW_HOURS = 24;
/**
 * ISO 4217 "no currency": the Pack's `currencyCode` when the store's resolved prices do not use exactly one
 * currency. The offers list is then empty, so the till applies nothing (no silent guess, RT-1337 validation).
 */
const NO_CURRENCY = "XXX";
const log = new Logger("OfferPack");

interface PackOfferBody {
  readonly offerId: string;
  readonly offerVersion: number;
  readonly nameAr: string;
  readonly nameEn: string | null;
  readonly type: "buy_x_get_y_percent";
  readonly parameters: OfferDefinition["parameters"];
  readonly startsAt: string;
  readonly endsAt: string | null;
  readonly offlinePolicy: "allow_cached" | "online_only";
  readonly eligibleProductIds: ReadonlyArray<string>;
}

export interface OfferPackBody {
  readonly packRevision: number;
  readonly issuedAt: string;
  readonly freshnessWindowHours: number;
  readonly storeTimezone: string;
  readonly currencyCode: string;
  readonly offers: ReadonlyArray<PackOfferBody>;
}

/** The strong ETag of a Pack: the quoted lowercase hex SHA-256 of the canonical body without `issuedAt`. */
export function packEtag(body: OfferPackBody): string {
  const { issuedAt: _issuedAt, ...rest } = body;
  return `"${createHash("sha256").update(canonicalJson(rest)).digest("hex")}"`;
}

@Injectable()
export class OfferPackService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(OFFER_PACK_PRICING_CURRENCY_PORT) private readonly pricingCurrency: OfferPackPricingCurrencyPort,
  ) {}

  read(scope: { readonly tenantId: string; readonly storeId: string }): Promise<OfferPackBody> {
    return runWithTenantContext(this.pool, { tenantId: scope.tenantId, isPlatformAdmin: false }, (client) =>
      readPack(client, scope, this.pricingCurrency),
    );
  }
}

async function readPack(
  client: PoolClient,
  scope: { readonly tenantId: string; readonly storeId: string },
  pricingCurrency: OfferPackPricingCurrencyPort,
): Promise<OfferPackBody> {
  const { tenantId, storeId } = scope;
  const issuedAt = await dbNow(client);
  // One statement, so one snapshot: the applied revision and the rows it labels cannot come from two revisions
  // (a rebuild committing between two READ COMMITTED statements would otherwise pair N with N+1's content).
  const snapshot = await client.query<{ timezone: string; applied: string | null; sets: ReadonlyArray<{ offer_id: string; offer_version: number; product_ids: string[] }> }>(
    `SELECT s.timezone,
            (SELECT r.applied_revision::text FROM offer_pack_store_revisions r
              WHERE r.tenant_id = s.tenant_id AND r.store_id = s.id) AS applied,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('offer_id', g.offer_id, 'offer_version', g.offer_version, 'product_ids', g.product_ids) ORDER BY g.offer_id)
                        FROM (SELECT offer_id::text AS offer_id, offer_version, array_agg(product_id::text ORDER BY product_id) AS product_ids
                                FROM offer_pack_eligible_products
                               WHERE tenant_id = s.tenant_id AND store_id = s.id AND to_revision IS NULL
                               GROUP BY offer_id, offer_version) g), '[]'::jsonb) AS sets
       FROM stores s WHERE s.tenant_id = $1::uuid AND s.id = $2::uuid AND s.deleted_at IS NULL`,
    [tenantId, storeId],
  );
  const row = snapshot.rows[0];
  // A deleted or foreign store is the non-disclosing 404 every device read uses, never a 500.
  if (row === undefined) throw new NotFoundException("not_found");
  const sets = { rows: row.sets };

  const currency = await storeCurrency(client, tenantId, storeId, pricingCurrency);
  if (currency === null) log.warn(`store ${storeId} of tenant ${tenantId} prices in no single currency: the Pack carries no offers`);
  const records = await loadVersions(client, tenantId, sets.rows.map((r) => r.offer_id), { currentOnly: false });
  const byKey = new Map(records.map((r) => [`${r.offerId}:${r.version}`, r]));
  const offers: PackOfferBody[] = (currency === null ? [] : sets.rows).flatMap((s) => {
    const record = byKey.get(`${s.offer_id}:${s.offer_version}`);
    if (record === undefined || s.product_ids.length === 0) return [];
    const d = record.definition;
    const window = resolveWindow(d.schedule, row.timezone);
    return [
      {
        offerId: s.offer_id,
        offerVersion: s.offer_version,
        nameAr: d.nameAr,
        nameEn: d.nameEn,
        type: d.type,
        parameters: { ...d.parameters },
        startsAt: window.startsAt.toISOString(),
        endsAt: window.endsAt === null ? null : window.endsAt.toISOString(),
        offlinePolicy: d.offlinePolicy,
        eligibleProductIds: s.product_ids,
      },
    ];
  });
  return {
    packRevision: row.applied === null ? 0 : Number(row.applied),
    issuedAt: issuedAt.toISOString(),
    freshnessWindowHours: DEFAULT_FRESHNESS_WINDOW_HOURS,
    storeTimezone: row.timezone,
    currencyCode: currency ?? NO_CURRENCY,
    offers,
  };
}

/**
 * The currency the store prices in. Under Pricing authority (bundle B) it is the retail Book's
 * currency — the currency every resolved Pricing price carries — or null when the tenant has no
 * Book. Under legacy it is the one currency of all its resolved legacy prices (the store
 * override's, else the product default's). Null when they use none or more than one: the Pack
 * then carries no offers, because an offer priced in a guessed currency would be applied to
 * prices it was not made for.
 */
async function storeCurrency(
  client: PoolClient,
  tenantId: string,
  storeId: string,
  pricingCurrency: OfferPackPricingCurrencyPort,
): Promise<string | null> {
  const pricing = await pricingCurrency.pricingCurrency(client, tenantId);
  if (pricing !== undefined) return pricing;
  // Legacy: `store_product_overrides` is RLS'd by tenant AND `app.current_store` (0008/0009/0011),
  // so pin the store GUC (transaction-local, the read-down's `pinOverrideStore` rule) or the
  // override rows are RLS-hidden and only product defaults vote on the currency. The store
  // context is the device principal's own store, already resolved by the caller.
  await client.query("SELECT set_config('app.current_store', $1, true)", [storeId]);
  const r = await client.query<{ currency: string }>(
    `SELECT DISTINCT COALESCE(o.currency_code, tp.default_currency_code) AS currency
       FROM tenant_products tp
       LEFT JOIN store_product_overrides o
         ON o.tenant_id = tp.tenant_id AND o.product_id = tp.id AND o.store_id = $2::uuid AND o.retired_at IS NULL
      WHERE tp.tenant_id = $1::uuid AND tp.retired_at IS NULL
        AND COALESCE(o.currency_code, tp.default_currency_code) IS NOT NULL
      LIMIT 2`,
    [tenantId, storeId],
  );
  return r.rows.length === 1 ? r.rows[0]!.currency : null;
}
