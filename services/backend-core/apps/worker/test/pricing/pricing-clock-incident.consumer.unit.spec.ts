/**
 * RTV-20 B5 / PR-12 — `PricingClockIncidentConsumer` unit tests and worker wiring check.
 */
const mockRunWithTenantContext = jest.fn();
const mockRevalidateDeviceEpisodes = jest.fn();

jest.mock("@data-pulse-2/db", () => {
  const actual = jest.requireActual<typeof import("@data-pulse-2/db")>("@data-pulse-2/db");
  return {
    ...actual,
    runWithTenantContext: (...args: unknown[]) => mockRunWithTenantContext(...args),
    revalidateDeviceEpisodesOnIncidents: (...args: unknown[]) => mockRevalidateDeviceEpisodes(...args),
  };
});

import { OUTBOX_EVENT_TYPES } from "@data-pulse-2/db";
import type { OutboxEventEnvelope } from "@data-pulse-2/shared";
import type { Pool } from "pg";

import { OutboxConsumerRegistry } from "../../src/outbox/registry";
import {
  PRICING_CLOCK_INCIDENT_CONSUMER_ID,
  PricingClockIncidentConsumer,
  type PricingClockIncidentPayload,
} from "../../src/pricing/pricing-clock-incident.consumer";
import { AuditDbPool, drainerProcessorProviderFactory } from "../../src/worker.module";

const TENANT_ID = "0a000000-0000-7000-8000-000000000001";
const STORE_ID = "0a000000-0000-7000-8000-000000000002";
const DEVICE_ID = "0a000000-0000-7000-8000-000000000003";

const makeEnvelope = (
  payload: unknown,
): OutboxEventEnvelope<PricingClockIncidentPayload> => ({
  event_id: "0a000000-0000-7000-8000-000000000099",
  tenant_id: TENANT_ID,
  store_id: STORE_ID,
  event_type: OUTBOX_EVENT_TYPES.PRICING_CLOCK_INCIDENT_RECORDED,
  payload: payload as PricingClockIncidentPayload,
  correlation_id: null,
  occurred_at: new Date("2026-12-10T10:00:00Z"),
  attempts: 1,
});

describe("PricingClockIncidentConsumer", () => {
  beforeEach(() => {
    mockRunWithTenantContext.mockReset();
    mockRevalidateDeviceEpisodes.mockReset();
  });

  it("dispatches retroactive revalidation using the envelope tenant_id", async () => {
    const fakeClient = { query: jest.fn() };
    mockRunWithTenantContext.mockImplementation(
      async (_pool: unknown, _ctx: unknown, fn: (c: unknown) => Promise<unknown>) => fn(fakeClient),
    );
    mockRevalidateDeviceEpisodes.mockResolvedValue(2);

    const pool = {} as Pool;
    const consumer = new PricingClockIncidentConsumer(pool);
    expect(consumer.consumerId).toBe(PRICING_CLOCK_INCIDENT_CONSUMER_ID);
    expect(consumer.eventType).toBe(OUTBOX_EVENT_TYPES.PRICING_CLOCK_INCIDENT_RECORDED);

    await consumer.handle(makeEnvelope({ store_id: STORE_ID, device_id: DEVICE_ID, episodes: [1, 3] }));

    expect(mockRunWithTenantContext).toHaveBeenCalledWith(
      pool,
      { tenantId: TENANT_ID, isPlatformAdmin: false },
      expect.any(Function),
    );
    expect(mockRevalidateDeviceEpisodes).toHaveBeenCalledWith(fakeClient, {
      tenantId: TENANT_ID,
      storeId: STORE_ID,
      deviceId: DEVICE_ID,
      episodes: [1, 3],
    });
  });

  it.each([
    ["empty episodes", { store_id: STORE_ID, device_id: DEVICE_ID, episodes: [] }],
    ["non-positive episode", { store_id: STORE_ID, device_id: DEVICE_ID, episodes: [0] }],
    ["invalid store_id", { store_id: "not-a-uuid", device_id: DEVICE_ID, episodes: [1] }],
    ["unexpected field", { store_id: STORE_ID, device_id: DEVICE_ID, episodes: [1], tenant_id: "x" }],
  ])("rejects malformed payload (%s) without invoking DB", async (_label, payload) => {
    const consumer = new PricingClockIncidentConsumer({} as Pool);
    await expect(consumer.handle(makeEnvelope(payload))).rejects.toThrow(/malformed payload/);
    expect(mockRunWithTenantContext).not.toHaveBeenCalled();
    expect(mockRevalidateDeviceEpisodes).not.toHaveBeenCalled();
  });

  it("propagates DB errors so the outbox drainer retries with backoff", async () => {
    mockRunWithTenantContext.mockRejectedValue(new Error("db unavailable"));
    const consumer = new PricingClockIncidentConsumer({} as Pool);
    await expect(
      consumer.handle(makeEnvelope({ store_id: STORE_ID, device_id: DEVICE_ID, episodes: [1] })),
    ).rejects.toThrow("db unavailable");
  });

  it("is registered by drainerProcessorProviderFactory", () => {
    const registry = new OutboxConsumerRegistry();
    drainerProcessorProviderFactory(new AuditDbPool({} as Pool), registry);
    expect(registry.resolve(OUTBOX_EVENT_TYPES.PRICING_CLOCK_INCIDENT_RECORDED)).toBeInstanceOf(
      PricingClockIncidentConsumer,
    );
  });
});
