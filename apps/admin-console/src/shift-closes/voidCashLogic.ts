/**
 * RTV-101 pure helpers for a close's void cash: the cash handed back for voided
 * sales, as the till stated it, and what the server finds about each line. No
 * React, no fetch. Helpers return catalog keys, never copy; a code this build
 * does not know keeps a localized fallback, never the raw code.
 */
import type { MessageKey } from "@/i18n";
import type { ShiftVoidCashLine } from "@/lib/shift-close-queries";

type Kind = ShiftVoidCashLine["kind"];
type Reason = NonNullable<ShiftVoidCashLine["reason"]>;
type Finding = ShiftVoidCashLine["findings"][number];

function keyFrom<C extends string>(
  keys: Record<C, MessageKey>,
  fallback: MessageKey,
): (code: string) => MessageKey {
  return (code) => (Object.hasOwn(keys, code) ? keys[code as C] : fallback);
}

export const voidKindKey = keyFrom<Kind>(
  {
    payout: "shift.voidCash.kind.payout",
    exception: "shift.voidCash.kind.exception",
  },
  "shift.voidCash.kind.unknown",
);

export const voidReasonKey = keyFrom<Reason>(
  {
    void_refused: "shift.voidCash.reason.void_refused",
    void_unconfirmed: "shift.voidCash.reason.void_unconfirmed",
    payout_window_closed: "shift.voidCash.reason.payout_window_closed",
    none: "shift.voidCash.reason.none",
  },
  "shift.voidCash.reason.unknown",
);

const findingKey = keyFrom<Finding>(
  {
    sale_unknown: "shift.voidCash.finding.sale_unknown",
    void_missing: "shift.voidCash.finding.void_missing",
    void_already_paid: "shift.voidCash.finding.void_already_paid",
    other_terminal: "shift.voidCash.finding.other_terminal",
    currency_differs: "shift.voidCash.finding.currency_differs",
    amount_differs: "shift.voidCash.finding.amount_differs",
    tenders_unknown: "shift.voidCash.finding.tenders_unknown",
    approver_unverified: "shift.voidCash.finding.approver_unverified",
    approval_reused: "shift.voidCash.finding.approval_reused",
  },
  "shift.voidCash.finding.unknown",
);

/**
 * What a line says in the "server found" column. A payout that did not hold when
 * the close was recorded says so even if nothing is wrong with it now, and a line
 * with nothing to report is worded, so an empty cell is never read as "checked".
 */
export function voidFindingKeys(
  line: Pick<ShiftVoidCashLine, "outcome" | "findings">,
): MessageKey[] {
  const keys = line.findings.map(findingKey);
  if (keys.length > 0) return keys;
  return [
    line.outcome === "unresolved"
      ? "shift.voidCash.finding.unresolved"
      : "shift.voidCash.finding.none",
  ];
}

/** `unknown`: the till was too old to report void cash. That is never "none". */
export type VoidCashState = "unknown" | "none" | "lines";

export function voidCashState(close: {
  voidCashReported?: boolean;
  voidCashLines?: readonly unknown[];
}): VoidCashState {
  if (close.voidCashReported !== true) return "unknown";
  return (close.voidCashLines ?? []).length > 0 ? "lines" : "none";
}
