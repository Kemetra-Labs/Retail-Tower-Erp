import { Money } from "@/i18n";
import { POLICY_CURRENCY } from "@/lib/cashPolicyLogic";
import type { WriteOffLimitValue } from "@/lib/write-off-queries";
import { choiceOf } from "@/stock-core/writeOffLimitLogic";
import type { WriteOffLimitCopy } from "./writeOffLimitCopy";

/** The rule in words: every write-off, above an amount, or no approval. */
export function LimitWords({
  c,
  value,
}: Readonly<{ c: WriteOffLimitCopy; value: WriteOffLimitValue }>) {
  const choice = choiceOf(value);
  if (choice === "none") return <span>{c.none}</span>;
  if (choice === "every") return <span>{c.every}</span>;
  return (
    <span>
      {c.above}: <Money value={value.limitAmount ?? ""} currency={POLICY_CURRENCY} />
    </span>
  );
}
