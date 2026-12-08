/**
 * Cashier AI session DTOs (RT-1700). Source of truth: `pos-cashier-ai-sessions.openapi.yaml`.
 *
 * The mint request is strict (`additionalProperties: false`): any scope field (`tenant_id`, `store_id`,
 * `device_id`, …) or secret is a 400. Scope comes only from the authenticated device row.
 */
import { z } from "zod";

export const MintRequestSchema = z
  .object({
    // Lowercased after validation: the service compares ids with the database's canonical (lowercase) form.
    admission_id: z.string().uuid().transform((v) => v.toLowerCase()),
    user_id: z.string().uuid().transform((v) => v.toLowerCase()),
    idempotency_key: z.string().regex(/^[\x21-\x7E]{16,128}$/),
  })
  .strict();

export type MintRequestInput = z.output<typeof MintRequestSchema>;

export const AiSessionIdSchema = z.string().uuid();
