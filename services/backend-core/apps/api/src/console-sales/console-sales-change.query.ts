/**
 * RTV-145 — request schema and the two periods of `consoleGetSalesChange`
 * (`console-sales-change.openapi.yaml`). `.strict()`: an unknown or repeated
 * key is a 400 `validation_error`, raised after the guards and before any read.
 */
import { z } from "zod";

export const ConsoleSalesChangeQuerySchema = z
  .object({
    store_id: z.string().uuid("store_id must be a uuid"),
    period_days: z.enum(["7", "28"]).default("7"),
  })
  .strict();

export type ConsoleSalesChangeQuery = z.infer<typeof ConsoleSalesChangeQuerySchema>;

export type PeriodDays = 7 | 28;

export interface DateRange {
  readonly from: string;
  readonly to: string;
}

const DAY_MS = 86_400_000;

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The `days` full days before `today` (the store's local date), and the `days` before those. */
export function periodsOf(today: string, days: PeriodDays): { period: DateRange; previous: DateRange } {
  return {
    period: { from: addDays(today, -days), to: addDays(today, -1) },
    previous: { from: addDays(today, -2 * days), to: addDays(today, -days - 1) },
  };
}
