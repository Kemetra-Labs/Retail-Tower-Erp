/**
 * RT-1034 — the sync-failure alert email. Pure; no I/O. RTV-153 adds the three waiting conditions, which name the
 * store and, for a till, the till.
 *
 * Content is allowlisted (research memo S11): the store name, the condition and the open count. RTV-93: the two
 * opening conditions name the business instead, and its books start date.
 * No sale, customer, payment or posting payload, no recipient identity. `tags` carry only a stable
 * template id and the condition key (never PII).
 */
import { WAITING_LIMITS } from "./waiting-limits";

/**
 * The message the alert hands to a sender. Structurally the worker's `EmailMessage`; declared here so
 * this module imports nothing from `email/` or `observability/` (the import-cycle ratchet, RT-1454).
 */
export interface AlertEmail {
  readonly to: string;
  readonly subject: string;
  readonly textBody: string;
  readonly htmlBody?: string;
  readonly tags?: Readonly<Record<string, string>>;
}

type FailureCondition = "posting_permanently_rejected" | "sale_failed_needs_repair";
export type StoreCondition = FailureCondition | "till_unsent_sales" | "till_silent" | "posting_waiting";
type OpeningCondition = "opening_refused" | "opening_late";
export type SyncFailureCondition = StoreCondition | OpeningCondition;

export interface SyncFailureAlertContent {
  readonly to: string;
  /** The store's name, or the business's name for an opening condition. */
  readonly storeName: string;
  readonly condition: SyncFailureCondition;
  readonly failureCount: number;
  /** The till's name, for the two till conditions. */
  readonly tillName?: string;
  /** The books start date, for the opening conditions. */
  readonly startDate?: string;
}

const CONDITION_TEXT: Readonly<Record<FailureCondition, string>> = {
  posting_permanently_rejected: "were permanently rejected by the ERP posting",
  sale_failed_needs_repair: "failed to sync and need repair",
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const ONCE = "You receive this once until the condition clears.";

const hours = (ms: number): number => ms / (60 * 60 * 1000);

/** RTV-153: the three waiting conditions. */
function waitingWording(
  content: SyncFailureAlertContent & { readonly condition: "till_unsent_sales" | "till_silent" | "posting_waiting" },
): { subject: string; lead: string; next: string } {
  const { storeName: name, condition, failureCount } = content;
  const till = `Till ${content.tillName ?? ""} at ${name}`;
  if (condition === "till_unsent_sales") {
    return {
      subject: `Retail Tower: unsent sales on a till at ${name}`,
      lead: `${till} holds ${failureCount} sale(s) it has not sent. At its last report the oldest had waited more than ${hours(WAITING_LIMITS.unsentOldestMs)} hours.`,
      next: `Check that the till is on and connected to the internet, and open its sync status to see why the sales are not going. ${ONCE}`,
    };
  }
  if (condition === "till_silent") {
    return {
      subject: `Retail Tower: a till at ${name} has gone silent`,
      lead: `${till} has not contacted Retail Tower for more than 2 days.`,
      next: `Check that the till is switched on and connected to the internet. If it is no longer used, retire it in the Retail Tower Console. ${ONCE}`,
    };
  }
  return {
    subject: `Retail Tower: records are waiting for ERPNext at ${name}`,
    lead: `${failureCount} record(s) at ${name} have waited more than ${hours(WAITING_LIMITS.postingWaitMs)} hours to reach ERPNext.`,
    next: `Open the Retail Tower Console sync pages and check that ERPNext is running and connected. ${ONCE}`,
  };
}

function wording(content: SyncFailureAlertContent): { subject: string; lead: string; next: string } {
  const { storeName: name, condition, failureCount, startDate } = content;
  if (condition === "till_unsent_sales" || condition === "till_silent" || condition === "posting_waiting") {
    return waitingWording({ ...content, condition });
  }
  if (condition === "opening_refused") {
    return {
      subject: `Retail Tower: opening balances refused at ${name}`,
      lead: `ERPNext refused ${failureCount} part(s) of the opening balances of ${name}.`,
      next: `Open the Retail Tower Console to review them. ${ONCE}`,
    };
  }
  if (condition === "opening_late") {
    return {
      subject: `Retail Tower: opening balances are late at ${name}`,
      lead: `The opening balances of ${name} are not in ERPNext yet, more than 3 days after its books start date ${startDate}. Sales and other documents wait for them.`,
      next: `Open the Retail Tower Console to send or check the opening balances. ${ONCE}`,
    };
  }
  return {
    subject: `Retail Tower: sync failure at ${name}`,
    lead: `${failureCount} sale record(s) at ${name} ${CONDITION_TEXT[condition]}.`,
    next: `Open the Retail Tower Console sync pages to review them. ${ONCE}`,
  };
}

export function renderSyncFailureAlertEmail(content: SyncFailureAlertContent): AlertEmail {
  const { subject, lead, next } = wording(content);
  return {
    to: content.to,
    subject,
    textBody: `${lead}\n\n${next}`,
    htmlBody: `<p>${escapeHtml(lead)}</p><p>${escapeHtml(next)}</p>`,
    tags: { template_id: "alerts.sync-failure", condition: content.condition },
  };
}
