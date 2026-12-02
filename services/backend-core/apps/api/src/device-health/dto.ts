/**
 * Zod schemas of the RT-327 POS device health surface
 * (`pos-device-health.openapi.yaml`). Mirrors the contract:
 *
 *   - the heartbeat body is closed (`.strict()` = `additionalProperties:
 *     false`): an unknown key, and any identity or server-owned key
 *     (`device_id`, `tenant_id`, `store_id`, `last_seen_at`), is a 400 and
 *     nothing is stored. Every field is bounded and enumerated or patterned,
 *     with no free text; `null` means the same as omitting it;
 *   - the policy change is a full replacement with a required
 *     `expectedRevision` (`null` for the channel's first policy).
 *
 * Tenant, store, device and actor are never read from a body (§XII).
 */
import { z } from "zod";

import { APP_VERSION_MAX_LENGTH, APP_VERSION_MIN_LENGTH, APP_VERSION_PATTERN } from "./semver";

/** RT-1312 F1: one sale queue count, 0..1000000 (contract `SaleQueueCount`, the 0090 DB CHECK). */
const SaleQueueCountSchema = z.number().int().min(0).max(1_000_000);

export const UPDATE_CHANNELS = ["lab", "canary", "stable"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

export const UPDATE_STATES = [
  "idle",
  "checking",
  "downloading",
  "downloaded",
  "verify_failed",
  "verify_unavailable",
  "compat_blocked",
  "update_pending",
  "installing",
  "error",
] as const;
export type UpdateState = (typeof UPDATE_STATES)[number];

export const SCHEMA_HEAD_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const AppVersionSchema = z
  .string()
  .min(APP_VERSION_MIN_LENGTH)
  .max(APP_VERSION_MAX_LENGTH)
  .regex(APP_VERSION_PATTERN, "must be a semantic version without build metadata");

/**
 * An RFC 3339 instant (`Z` or `±HH:MM`) PostgreSQL can represent: no year 0000
 * and an offset within ±15:59. Anything else would fail the `::timestamptz`
 * cast (a 500 on the policy change, a swallowed store on the heartbeat), so it
 * is a 400 here.
 */
const RFC3339_RE = /^(\d{4})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/;
const InstantSchema = z
  .string()
  .datetime({ offset: true })
  .refine((value) => {
    const m = RFC3339_RE.exec(value);
    if (m === null || Number(m[1]) === 0) return false;
    if (m[2] === undefined) return true;
    const minutes = Number(m[3]);
    return minutes <= 59 && Number(m[2]) * 60 + minutes <= 15 * 60 + 59;
  }, "must be an RFC 3339 date-time with an offset between -15:59 and +15:59");

/** RT-1635 `UnsettledQueueReport`: one void or return queue, both counts or none. */
const UnsettledQueueSchema = z
  .object({
    pending: SaleQueueCountSchema,
    held_previous_pairing: SaleQueueCountSchema,
  })
  .strict();

/** RT-1636: a per-device event sequence number, bounded to the JSON safe-integer range (DB CHECK). */
export const DeviceSeqSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/**
 * RT-1636 `DeviceSeqReport`: the till's counter when this pairing began (`pairing_floor`) and the
 * highest seq it has issued (`last_issued`), so every event of this pairing carries a seq in
 * (pairing_floor, last_issued]. Both or none.
 */
const DeviceSeqReportSchema = z
  .object({
    pairing_floor: DeviceSeqSchema,
    last_issued: DeviceSeqSchema,
  })
  .strict()
  .refine((r) => r.last_issued >= r.pairing_floor, {
    message: "last_issued must be at least pairing_floor",
    path: ["last_issued"],
  });

export const HeartbeatReportSchema = z
  .object({
    app_version: AppVersionSchema.nullish(),
    update_channel: z.enum(UPDATE_CHANNELS).nullish(),
    update_state: z.enum(UPDATE_STATES).nullish(),
    pending_version: AppVersionSchema.nullish(),
    schema_head: z.string().min(1).max(64).regex(SCHEMA_HEAD_PATTERN).nullish(),
    source_clock_at: InstantSchema.nullish(),
    // RT-1312 F1 (`SaleQueueReport`): the till's unsent sale counts at beat
    // time. Counts and one instant only: no sale id, number or amount (§XIV).
    sale_queue: z
      .object({
        pending: SaleQueueCountSchema,
        dead_letter: SaleQueueCountSchema,
        held_previous_pairing: SaleQueueCountSchema,
        oldest_pending_at: InstantSchema.nullable(),
      })
      .strict()
      .nullish(),
    // RT-1635 (`UnsettledQueueReport`): the till's voids and returns journaled
    // and not yet settled by Backend-Core. Counts only (§XIV).
    void_queue: UnsettledQueueSchema.nullish(),
    return_queue: UnsettledQueueSchema.nullish(),
    // RT-1636 (`DeviceSeqReport`): the till's per-device event sequence. Numbers only.
    device_seq: DeviceSeqReportSchema.nullish(),
  })
  .strict();

export type HeartbeatReport = z.infer<typeof HeartbeatReportSchema>;

export const ChannelParamSchema = z.enum(UPDATE_CHANNELS);

export const PosVersionPolicyChangeSchema = z
  .object({
    latestVersion: AppVersionSchema,
    recommendedVersion: AppVersionSchema,
    minSupportedVersion: AppVersionSchema,
    minSupportedGraceUntil: InstantSchema,
    expectedRevision: z.number().int().min(1).nullable(),
  })
  .strict();

export type PosVersionPolicyChange = z.infer<typeof PosVersionPolicyChangeSchema>;
