import type { ReactNode } from "react";

/**
 * RT-1729 D3: the Manager Ask panel arrives through `VNextAdapter.salesAsk` (composition builds it in
 * `src/shell/NextArea.tsx`); `src/next` never imports `@/ai-manager-sales`. The card is a skin only
 * (`.d-sales-ask`). When the slot is empty, or the mount inside it renders nothing (not entitled, a
 * role without the panel, a platform admin, the kill switch), the card is hidden by `:empty` and the
 * layout is one column, so an unentitled tenant sees nothing and nothing was asked.
 */
export function AskSlot({
  slot,
  label,
}: Readonly<{ slot: ReactNode; label: string }>): React.JSX.Element | null {
  if (slot === null || slot === undefined || slot === false) return null;
  return (
    <section className="d-sales-ask" aria-label={label}>
      {slot}
    </section>
  );
}
