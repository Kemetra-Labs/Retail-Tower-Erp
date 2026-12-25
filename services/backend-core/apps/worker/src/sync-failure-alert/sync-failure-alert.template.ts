/**
 * RT-1034 — the sync-failure alert email. Pure; no I/O.
 *
 * Content is allowlisted (research memo S11): the store name, the condition and the open count. RTV-93: the two
 * opening conditions name the business instead, and its books start date.
 * No sale, customer, payment or posting payload, no recipient identity. `tags` carry only a stable
 * template id and the condition key (never PII).
 */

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

export type StoreCondition = "posting_permanently_rejected" | "sale_failed_needs_repair";
type OpeningCondition = "opening_refused" | "opening_late";
export type SyncFailureCondition = StoreCondition | OpeningCondition;

export interface SyncFailureAlertContent {
  readonly to: string;
  /** The store's name, or the business's name for an opening condition. */
  readonly storeName: string;
  readonly condition: SyncFailureCondition;
  readonly failureCount: number;
  /** The books start date, for the opening conditions. */
  readonly startDate?: string;
}

const CONDITION_TEXT: Readonly<Record<StoreCondition, string>> = {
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

function wording(content: SyncFailureAlertContent): { subject: string; lead: string; next: string } {
  const { storeName: name, condition, failureCount, startDate } = content;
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
