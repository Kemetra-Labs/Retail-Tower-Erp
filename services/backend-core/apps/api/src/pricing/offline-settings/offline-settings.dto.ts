/**
 * RTV-20 — the publish bodies of `pricing/pricing-offline-settings.yaml`. Strict: the tenant and the
 * Store come from the path and the session, so an unknown key is a 400. Bounds are the contract's.
 */
import { z } from "zod";

import { hasNoNul, maxCodePoints, NO_NUL_MESSAGE, wellFormedText } from "../../common/text-validation";
import { OFFLINE_MODES } from "./offline-settings";

const MAX_AGE_SECONDS = 259_200; // 72 h
const seconds = (min: number, max: number) => z.number().int().min(min).max(max);

const ValueSchema = z
  .object({
    offlineMode: z.enum(OFFLINE_MODES),
    maxStalenessSeconds: seconds(1, MAX_AGE_SECONDS),
    warnAfterSeconds: seconds(1, MAX_AGE_SECONDS),
    onlineWindowSeconds: seconds(120, MAX_AGE_SECONDS),
    pollIntervalSeconds: seconds(60, 3600),
  })
  .strict()
  .refine((v) => v.warnAfterSeconds <= v.maxStalenessSeconds, {
    path: ["warnAfterSeconds"],
    message: "must not exceed maxStalenessSeconds",
  })
  .refine((v) => v.onlineWindowSeconds >= v.pollIntervalSeconds + 60, {
    path: ["onlineWindowSeconds"],
    message: "must be at least pollIntervalSeconds + 60",
  });

const common = {
  expectedRevisionId: z
    .string()
    .uuid()
    .transform((id) => id.toLowerCase())
    .nullable(),
  reason: z
    .string()
    .regex(/\S/, "must not be blank")
    .superRefine(maxCodePoints(200))
    .superRefine(wellFormedText)
    .refine(hasNoNul, NO_NUL_MESSAGE),
};

export const PublishTenantSettingsSchema = z.object({ ...common, value: ValueSchema }).strict();
export type PublishTenantSettings = z.infer<typeof PublishTenantSettingsSchema>;

export const PublishStoreOverrideSchema = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("set"), value: ValueSchema }).strict(),
  z.object({ ...common, kind: z.literal("clear") }).strict(),
]);
export type PublishStoreOverride = z.infer<typeof PublishStoreOverrideSchema>;

export const NoQuerySchema = z.object({}).strict();
