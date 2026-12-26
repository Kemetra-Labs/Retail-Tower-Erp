/**
 * RTV-20 B3 — request rules of `pricing/pos-pricing.yaml`. Strict: an unknown field is `400`.
 *
 * A till resends whatever gets a `5xx`, so every value the database could not take must be `400`
 * here: integers are kept to JavaScript's safe range (inside BIGINT), and instants are parsed to a
 * `Date`, whose binding Postgres always accepts, rather than passed on as text.
 */
import { z } from "zod";

import { isRfc3339Instant } from "../pricing-query";
import { boundedArray } from "../../common/bounded-array";

const SafeInt = z.number().int().max(Number.MAX_SAFE_INTEGER);
const Revision = SafeInt.min(1);
const Epoch = SafeInt.min(0);
const Instant = z
  .string()
  .refine(isRfc3339Instant, "must be an RFC 3339 date-time with an offset")
  .transform((v) => new Date(v));
const QueryInt = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d{1,16}$/, "must be a whole number")
    .transform(Number)
    .pipe(z.number().min(min).max(max));

export const NoQuerySchema = z.object({}).strict();

export const DEFAULT_PAGE_ENTRIES = 500;

export const SnapshotQuerySchema = z
  .object({
    revision: QueryInt(1, Number.MAX_SAFE_INTEGER),
    epoch: QueryInt(0, Number.MAX_SAFE_INTEGER),
    page_token: z.string().min(1).max(512).optional(),
    limit: QueryInt(1, 1000).optional(),
  })
  .strict();
export type SnapshotQuery = z.infer<typeof SnapshotQuerySchema>;

const ackFields = { storeRevision: Revision, timeBasisEpoch: Epoch, clockState: z.enum(["anchored", "unverified", "suspect"]) };

export const PricingAckSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("received"), ...ackFields }).strict(),
  z.object({ status: z.literal("applied"), ...ackFields, deviceAppliedAt: Instant }).strict(),
  z
    .object({
      status: z.literal("failed"),
      ...ackFields,
      failureCode: z.enum(["transport", "page_inconsistent", "malformed", "invalid_segment", "hash_mismatch", "downgrade", "storage"]),
    })
    .strict(),
]);
export type PricingAck = z.infer<typeof PricingAckSchema>;

const ClockIncident = z
  .object({
    kind: z.enum(["ran_ahead", "rolled_back"]),
    untrustedEpisode: SafeInt.min(1),
    byMs: SafeInt.min(0),
    trustedFloor: Instant,
    from: Instant,
    anchoredAt: Instant,
  })
  .strict();

export const ClockIncidentReportSchema = z
  .object({
    incidents: boundedArray(100, z
      .array(ClockIncident)
      .min(1)
      .max(100))
      .refine((v) => new Set(v.map((i) => `${i.kind}|${i.untrustedEpisode}`)).size === v.length, "must not repeat a kind and untrustedEpisode"),
  })
  .strict();
export type ClockIncidentReport = z.infer<typeof ClockIncidentReportSchema>;
