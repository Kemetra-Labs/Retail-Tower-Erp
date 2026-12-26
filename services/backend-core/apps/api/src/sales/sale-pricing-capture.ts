/**
 * sale-pricing-capture.ts — RTV-20 B5 (spec 043 §9.1; contract `pos-sales/sales.yaml` 1.33.0-draft
 * `pricingCapture` / `pricingContext`; migration 0197).
 *
 * What the till recorded about how it priced a sale. It is evidence about the sale, not a sale fact: it is
 * split out of the body before `payload_hash` (so it can never turn a replay into a 409), stored as sent in
 * the FIRST capture's transaction, and never recomputed or checked here.
 */
import type { PoolClient } from "pg";

import type { CaptureSaleLineDto, CaptureSaleRequestDto } from "./dto/capture-sale-request.dto";

type LineCapture = NonNullable<CaptureSaleLineDto["pricingCapture"]>;

export interface SalePricingEvidence {
  /** One entry per line, in body order. */
  readonly lines: ReadonlyArray<LineCapture | null>;
  readonly context: NonNullable<CaptureSaleRequestDto["pricingContext"]> | null;
}

/** Split the evidence out of the body. Returns new objects; `body` is not changed. */
export function splitSalePricingEvidence<B extends Pick<CaptureSaleRequestDto, "lines" | "pricingContext">>(
  body: B,
): { readonly body: B; readonly pricing: SalePricingEvidence } {
  const captures: Array<LineCapture | null> = [];
  // The capture pipe guarantees an array; a unit test driving the controller with marker values does not.
  const lines = Array.isArray(body.lines)
    ? body.lines.map(({ pricingCapture, ...line }) => {
        captures.push(pricingCapture ?? null);
        return line;
      })
    : body.lines;
  const { pricingContext, ...rest } = body;
  return { body: { ...rest, lines } as unknown as B, pricing: { lines: captures, context: pricingContext ?? null } };
}

/** Writes the evidence of a first capture; a sale that carries none writes nothing. */
export async function writeSalePricingEvidence(
  client: PoolClient,
  sale: { readonly saleId: string; readonly tenantId: string; readonly storeId: string },
  lineIds: ReadonlyArray<string>,
  evidence: SalePricingEvidence,
): Promise<void> {
  const carried = evidence.lines.flatMap((capture, index) => (capture === null ? [] : [{ index, capture }]));
  if (carried.length > 0) {
    await client.query(
      `INSERT INTO sale_line_pricing_capture
         (sale_line_id, sale_id, tenant_id, store_id, priced_at, priced_at_upper, time_basis_epoch, stale,
          clock_state, untrusted_episode)
       SELECT f.line_id, $2::uuid, $3::uuid, $4::uuid, f.priced_at, f.priced_at_upper, f.epoch, f.stale,
              f.clock_state, f.episode
         FROM unnest($1::uuid[], $5::timestamptz[], $6::timestamptz[], $7::bigint[], $8::boolean[], $9::text[],
                     $10::bigint[]) AS f(line_id, priced_at, priced_at_upper, epoch, stale, clock_state, episode)`,
      [
        carried.map((c) => lineIds[c.index]!),
        sale.saleId,
        sale.tenantId,
        sale.storeId,
        carried.map((c) => c.capture.pricedAt),
        carried.map((c) => c.capture.pricedAtUpper),
        carried.map((c) => c.capture.timeBasisEpoch),
        carried.map((c) => c.capture.stale),
        carried.map((c) => c.capture.clockState),
        carried.map((c) => c.capture.untrustedEpisode),
      ],
    );
  }
  const context = evidence.context;
  if (context === null) return;
  await client.query(
    `INSERT INTO sale_pricing_context
       (sale_id, tenant_id, store_id, applied_revision, stale, clock_state, offline_mode, last_pricing_check_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8::timestamptz)`,
    [
      sale.saleId,
      sale.tenantId,
      sale.storeId,
      context.appliedRevision,
      context.stale,
      context.clockState,
      context.offlineMode,
      context.lastPricingCheckAt,
    ],
  );
}
