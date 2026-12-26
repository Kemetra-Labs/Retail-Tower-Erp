/** Request shape of `owner-recovery.openapi.yaml` (RTV-58). */
import { z } from "zod";

import { boundedText, TICKET_REF_PATTERN } from "../platform-support-sessions";
import { boundedArray } from "../common/bounded-array";

const DOCUMENTS = ["commercial_register", "tax_card", "national_id", "lease", "other_official"] as const;

/** Owner decision 2026-12-23: a call back to the number on file and one document, or two documents. */
const ProofSchema = z
  .object({
    number_on_file: z.boolean(),
    called_back: z.boolean(),
    documents: boundedArray(5, z.array(z.enum(DOCUMENTS)).min(1).max(5)),
  })
  .strict()
  .refine((proof) => new Set(proof.documents).size === proof.documents.length, "name each document once")
  .refine((proof) => proof.called_back === proof.number_on_file, "call back the number on file; without one, called_back is false")
  .refine((proof) => proof.number_on_file || proof.documents.length >= 2, "without a number on file, two documents are needed");

export const StartOwnerRecoverySchema = z
  .object({
    lost_owner_user_id: z.string().uuid(),
    new_owner_email: z.string().trim().toLowerCase().max(254).email(),
    reason: boundedText(10, 500),
    ticket_ref: z.string().regex(TICKET_REF_PATTERN).optional(),
    proof: ProofSchema,
  })
  .strict();
export type StartOwnerRecoveryInput = z.infer<typeof StartOwnerRecoverySchema>;
