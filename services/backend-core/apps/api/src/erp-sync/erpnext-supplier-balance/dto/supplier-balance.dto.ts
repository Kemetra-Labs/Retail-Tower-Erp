/**
 * Zod schema of `supplierBalanceSubmitReport` (`erpnext-connector/supplier-balance-feed.yaml` 1.3.0-draft, RTV-42, RTV-87, RTV-90, RTV-92).
 * `.strict()` everywhere: an unknown key or a body-supplied `tenant_id` is a 400. Amounts are exact-decimal strings.
 * The rules that need the pulled request (its currency and `maxRows`) live in the service; a document or a supplier
 * listed twice is refused here.
 */
import { z } from "zod";

const MAX_ROWS = 10_000;

const NonZeroAmount = z.string().regex(/^(?!-?0+(?:\.0+)?$)-?[0-9]{1,18}(\.[0-9]{1,9})?$/);
const CurrencyCode = z.string().regex(/^[A-Z]{3}$/);
/** An instant in UTC, so the database can hold it whatever offset it came with; year 0, past year 9999 and impossible offsets are refused. */
const END_OF_TIME = Date.UTC(10_000, 0, 1);
const Instant = z
  .string()
  .max(64)
  .datetime({ offset: true })
  .refine((v) => Date.parse(v) > 0 && Date.parse(v) < END_OF_TIME, "not a valid instant")
  .transform((v) => new Date(v).toISOString());
const text = (max: number) => z.string().min(1).max(max).refine((v) => !v.includes("\u0000"), "holds a NUL character");

const documentShape = {
  sourceSystem: text(100),
  externalId: z
    .string()
    .max(200)
    .regex(/^(supplier_invoice|supplier_return):[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/),
  documentName: text(140),
};

const unique = (values: readonly string[]): boolean => new Set(values).size === values.length;

/** RTV-87: judged for shape only. A year that ends before it starts covers no date, so it needs no refusal here. */
const CalendarDay = z.string().date();
const Books = z
  .object({
    history: z.enum(["none", "present"]),
    fiscalYears: z.array(z.object({ startDate: CalendarDay, endDate: CalendarDay }).strict()).max(100),
    /** RTV-92: an older Connector leaves both out. */
    immutableLedger: z.boolean().optional(),
    emptyBooksCheck: z.boolean().optional(),
  })
  .strict();

/** RTV-90: no document may be missing, so a longer list is never sent in part. */
const MAX_OPENING_DOCUMENTS = 5_000;
const OPENING_KEY = /^(opening_stock:UUID|opening_ledger:UUID#(receivable:UUID|payable:UUID|journal))$/.source.replaceAll(
  "UUID",
  "[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}",
);
const OpeningDocuments = z
  .array(
    z
      .object({
        externalId: z.string().max(200).regex(new RegExp(OPENING_KEY)),
        doctype: z.enum(["Stock Reconciliation", "Sales Invoice", "Purchase Invoice", "Journal Entry"]),
        name: text(140),
        state: z.enum(["submitted", "draft", "in_progress"]),
      })
      .strict(),
  )
  .max(MAX_OPENING_DOCUMENTS);

const CompletedReport = z
  .object({
    outcome: z.literal("completed"),
    currencyCode: CurrencyCode,
    readAt: Instant,
    openDocuments: z.array(z.object({ ...documentShape, outstandingAmount: NonZeroAmount }).strict()).max(MAX_ROWS),
    cancelledDocuments: z.array(z.object(documentShape).strict()).max(MAX_ROWS),
    suppliers: z.array(z.object({ supplierRef: z.string().uuid(), ledgerBalance: NonZeroAmount }).strict()).max(MAX_ROWS),
    books: Books.optional(),
    openingDocuments: OpeningDocuments.optional(),
  })
  .strict();

const FailedReport = z
  .object({
    outcome: z.literal("failed"),
    failureCode: z.enum(["result_too_large", "read_failed"]),
    observedAt: Instant,
    books: Books.optional(),
    openingDocuments: OpeningDocuments.optional(),
  })
  .strict();

export const SupplierBalanceReportSchema = z
  .discriminatedUnion("outcome", [CompletedReport, FailedReport])
  .superRefine((r, ctx) => {
    if (r.outcome !== "completed") return;
    if (!unique([...r.openDocuments, ...r.cancelledDocuments].map((d) => d.documentName))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "A document is listed twice." });
    }
    if (!unique(r.suppliers.map((s) => s.supplierRef.toLowerCase()))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "A supplier is listed twice." });
    }
  });

export type SupplierBalanceReport = z.infer<typeof SupplierBalanceReportSchema>;
export type CompletedSupplierBalanceReport = z.infer<typeof CompletedReport>;
