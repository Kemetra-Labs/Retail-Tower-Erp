/**
 * RTV-20 B5 / PR-12 — `pricing.clock_incident.recorded` outbox consumer.
 *
 * Reads a `pricing.clock_incident.recorded` outbox event (emitted in-transaction
 * by `PosPricingService.reportIncidents` when new `ran_ahead` clock incidents
 * are inserted) and runs `revalidateDeviceEpisodesOnIncidents(...)` inside a
 * tenant-scoped transaction (`app.current_tenant` = envelope `event.tenant_id`).
 *
 * Idempotency (at-least-once): `pricing_sale_line_findings` deduplicates on
 * `(tenant_id, sale_line_id, kind, COALESCE(critical_revision, 0))` with
 * `ON CONFLICT DO NOTHING`, so redelivery is a safe no-op.
 *
 * Payload: `{ store_id, device_id, episodes }` — IDs and episode numbers only,
 * NO money / NO PII. Envelope `event.tenant_id` is authoritative.
 */
import {
  OUTBOX_EVENT_TYPES,
  revalidateDeviceEpisodesOnIncidents,
  runWithTenantContext,
} from "@data-pulse-2/db";
import type { OutboxConsumer, OutboxEventEnvelope } from "@data-pulse-2/shared";
import type { Pool } from "pg";
import { z } from "zod";

const PricingClockIncidentPayloadSchema = z
  .object({
    store_id: z.string().uuid(),
    device_id: z.string().uuid(),
    episodes: z.array(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)).min(1).max(100),
  })
  .strict();

export type PricingClockIncidentPayload = z.infer<typeof PricingClockIncidentPayloadSchema>;

export const PRICING_CLOCK_INCIDENT_CONSUMER_ID = "worker.pricing.clock_incident.recorded";

export class PricingClockIncidentConsumer implements OutboxConsumer<PricingClockIncidentPayload> {
  readonly consumerId = PRICING_CLOCK_INCIDENT_CONSUMER_ID;
  readonly eventType = OUTBOX_EVENT_TYPES.PRICING_CLOCK_INCIDENT_RECORDED;

  constructor(private readonly pool: Pool) {}

  async handle(event: OutboxEventEnvelope<PricingClockIncidentPayload>): Promise<void> {
    const parsed = PricingClockIncidentPayloadSchema.safeParse(event.payload);
    if (!parsed.success) {
      const reason = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ");
      throw new Error(`PricingClockIncidentConsumer: malformed payload — ${reason}`);
    }
    const { store_id, device_id, episodes } = parsed.data;
    await runWithTenantContext(
      this.pool,
      { tenantId: event.tenant_id, isPlatformAdmin: false },
      (client) =>
        revalidateDeviceEpisodesOnIncidents(client, {
          tenantId: event.tenant_id,
          storeId: store_id,
          deviceId: device_id,
          episodes,
        }),
    );
  }
}
