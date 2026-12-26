/**
 * Zod schemas for `console-books-cutover.openapi.yaml` 1.5.0-draft (RT-1702). Strict: the tenant comes from the path
 * and the session, never the body (§XII), so an unknown key is a 400 `validation_error` before any read. The rules the
 * schema cannot express (duplicates, dates, the zero-cost confirmation) are `books-cutover.rules.ts`.
 */
import { z } from "zod";

import { codePointLength, hasNoNul, maxCodePoints, NO_NUL_MESSAGE, wellFormedText } from "../common/text-validation";
import { boundedArray } from "../common/bounded-array";

/** A UUID, compared in lower case (the database stores lower case). */
export const PathIdSchema = z.string().uuid().transform(lowerCase);

function lowerCase(id: string): string {
  return id.toLowerCase();
}

const Id = PathIdSchema;
const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    // Year 0000 parses in JavaScript but PostgreSQL's DATE has no year zero.
    (d) => !d.startsWith("0000-") && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d),
    "must be a calendar date",
  );
const PositiveDecimal = z.string().regex(/^(?!0+(?:\.0+)?$)[0-9]{1,15}(\.[0-9]{1,4})?$/);
const NonNegativeDecimal = z.string().regex(/^[0-9]{1,15}(\.[0-9]{1,4})?$/);
const Quantity = z.string().regex(/^(?!0+(?:\.0+)?$)[0-9]{1,13}(\.[0-9]{1,6})?$/);

/** 1 to `max` code points, no NUL, well formed (the shared RT-611 text rules). */
const Text = (max: number) =>
  z
    .string()
    .refine((text) => codePointLength(text) >= 1, "must not be empty")
    .superRefine(maxCodePoints(max))
    .refine(hasNoNul, NO_NUL_MESSAGE)
    .superRefine(wellFormedText);

const StockLine = z
  .object({ productId: Id, quantity: Quantity, unit: Text(32), unitCost: NonNegativeDecimal, zeroCostConfirmed: z.boolean() })
  .strict();

const StoreStock = z.object({ storeId: Id, lines: boundedArray(5000, z.array(StockLine).min(1).max(5000)) }).strict();

const Invoice = z
  .object({
    partyId: Id,
    legacyInvoiceNumber: Text(140),
    postingDate: IsoDate,
    dueDate: IsoDate,
    outstandingAmount: PositiveDecimal,
    /** RTV-127: payables only. The older Retail Tower invoice this debt is what is left of. */
    purchaseInvoiceId: Id.optional(),
  })
  .strict();

const JournalLine = z.object({ accountRef: Text(140), debit: NonNegativeDecimal, credit: NonNegativeDecimal }).strict();

const Accountant = z
  .object({ name: Text(140), signedOn: IsoDate, fileSha256: z.string().regex(/^[0-9a-f]{64}$/) })
  .strict();

export const SubmitBooksCutoverSchema = z
  .object({
    expectedBatchId: Id.nullable(),
    cutoverDate: IsoDate,
    currencyCode: z.string().regex(/^[A-Z]{3}$/),
    stock: boundedArray(200, z.array(StoreStock).max(200)),
    receivables: boundedArray(1000, z.array(Invoice).max(1000)),
    payables: boundedArray(1000, z.array(Invoice).max(1000)),
    journalLines: boundedArray(500, z.array(JournalLine).max(500)),
    accountant: Accountant,
    /** RTV-92: the Transfers on the way at the books start, counted in the receiving stores' stock. */
    countedTransfers: boundedArray(1000, z.array(Id).max(1000)).optional(),
    /** RTV-127: the value of the receipts from before the books start that are not billed yet. */
    receivedNotBilled: PositiveDecimal.optional(),
    /** RTV-127: no stock, debts or balances at all. Signed like any opening. */
    nothingToOpen: z.literal(true).optional(),
  })
  .strict();

export type SubmitBooksCutoverBody = z.infer<typeof SubmitBooksCutoverSchema>;

/** RTV-92: offer every refused part of the latest batch again. */
export const OfferPartsAgainSchema = z.object({ expectedBatchId: Id }).strict();

export type OfferPartsAgainBody = z.infer<typeof OfferPartsAgainSchema>;

/** RTV-81: record or move the books start date. */
export const SetBooksStartSchema = z.object({ expectedRecordId: Id.nullable(), startDate: IsoDate }).strict();

export type SetBooksStartBody = z.infer<typeof SetBooksStartSchema>;
