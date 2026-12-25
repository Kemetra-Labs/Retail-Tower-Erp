/**
 * RTV-81: whether a books start date may be recorded, and the port for what only ERPNext knows. Both are injected, so the
 * specs can run the finished rules; neither is an environment variable, so no deployment can switch recording on.
 */
import type { PoolClient } from "pg";

/**
 * Whether a start date may be recorded. `false` everywhere, the lab included, until the wait for the opening balances
 * (RTV-31 slices 2b), the purchases (2c) and a way out for a shop with open older documents exist.
 */
export const BOOKS_START_RECORDING = Symbol("BOOKS_START_RECORDING");
export const BOOKS_START_RECORDING_DEFAULT = false;

/** What only ERPNext knows. `unknown`: never reported, or a good answer that is no longer recent. */
export interface BooksStartErpFacts {
  /** Any live (not cancelled) stock or ledger entry of the Company. `present` holds at any age. */
  readonly history: "none" | "present" | "unknown";
  /** Whether ERPNext has a fiscal year for the date. `missing` holds at any age. */
  readonly fiscalYear: "exists" | "missing" | "unknown";
}

export interface BooksStartErpReader {
  /** `date` null: no date is asked about, and `fiscalYear` is not used. */
  read(client: PoolClient, tenantId: string, date: string | null): Promise<BooksStartErpFacts>;
}

export const BOOKS_START_ERP_READER = Symbol("BOOKS_START_ERP_READER");
