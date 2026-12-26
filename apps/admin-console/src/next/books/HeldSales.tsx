/**
 * RTV-118: sales ERPNext has not received because their batch was expired on the sale date, with
 * both dates and the next step. The owner releases one once the date is corrected in ERPNext and in
 * Retail Tower; the server decides and says why it may not. A batch that really was expired stays
 * here and is settled by hand in ERPNext. Nothing is shown while no sale is held.
 */
import { useLocale, useT } from "@/i18n";
import { type HeldSale, releaseHeldSale } from "@/lib/held-sales-queries";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { type ErpQuery, useHeldSales } from "@/lib/useErpStatus";
import { isUnknownResult } from "@/lib/write-outcome";
import { useRef, useState } from "react";
import { shortDate } from "../today/format";
import type { ScopeStoreRow } from "../types";
import { Button } from "../ui";
import { QueueBody } from "./Queue";
import { OutcomeLine, type Shown, WriteDialog } from "./Writes";
import type { BooksCopy } from "./copy";
import { BooksPanel, Mono, StoreName } from "./parts";

/** The refusals the server names, as the next step they ask for. */
function refusalText(c: BooksCopy, code: string | undefined): string {
  switch (code) {
    case "batch_expired_in_erpnext":
      return c.heldStep.correct_in_erpnext;
    case "batch_expired_in_retail_tower":
      return c.heldStep.correct_in_retail_tower;
    case "erpnext_batch_expiry_unknown":
      return c.heldStep.await_erpnext_date;
    case "expired_release_owner_only":
      return c.heldOwnerOnly;
    case "batch_not_linked_to_erpnext":
      return c.heldStep.await_batch_link;
    case "tracked_selling_off":
      return c.heldTrackingOff;
    default:
      return c.heldRefused;
  }
}

function Lines({ c, sale }: Readonly<{ c: BooksCopy; sale: HeldSale }>): React.JSX.Element {
  const locale = useLocale();
  const day = (value: string | null) => (value === null ? c.heldNoDate : shortDate(value, locale));
  return (
    <span className="d-books-stack">
      {sale.lines.map((line) => (
        <span key={line.saleLineRef}>
          <bdi>{line.productName}</bdi> · <Mono value={line.batchCode} />
          <br />
          <span className="d-muted">
            {c.heldSoldOn} {day(line.businessDate)} · {c.heldRetailExpiry} {day(line.expiryDate)} ·{" "}
            {c.heldErpnextExpiry}{" "}
            {line.erpnextExpiryKnown ? day(line.erpnextExpiryDate) : c.heldNotRead}
          </span>
        </span>
      ))}
    </span>
  );
}

export function HeldSales({
  c,
  query,
  stores,
  isOwner,
}: Readonly<{
  c: BooksCopy;
  query: ErpQuery;
  stores: readonly ScopeStoreRow[];
  isOwner: boolean;
}>): React.JSX.Element | null {
  const t = useT();
  const list = useHeldSales(query);
  const [chosen, setChosen] = useState<HeldSale>();
  const [sending, setSending] = useState(false);
  const [shown, setShown] = useState<Shown>();
  // One key per ask; kept while the answer is unknown, so confirming again cannot release twice.
  const key = useRef<{ ref: string; value: string }>(undefined);
  const again = shown?.text === c.unconfirmed;

  const ask = (sale: HeldSale) => {
    if (key.current?.ref !== sale.workItemRef) {
      key.current = { ref: sale.workItemRef, value: newIdempotencyKey() };
      setShown(undefined);
    }
    setChosen(sale);
  };

  const release = async (sale: HeldSale) => {
    if (sending || !key.current) return;
    setSending(true);
    const answer = await releaseHeldSale(sale.workItemRef, key.current.value).catch(() => ({
      status: 0,
      error: undefined,
    }));
    setSending(false);
    const released = answer.status === 201;
    if (
      !released &&
      (answer.status === 0 || answer.status === 429 || isUnknownResult(answer.status))
    ) {
      setShown({ tone: "warn", text: c.unconfirmed });
      return;
    }
    const code = (answer.error as { error?: { code?: string } } | undefined)?.error?.code;
    setShown(
      released
        ? { tone: "ok", text: c.heldReleased }
        : { tone: "warn", text: refusalText(c, code) },
    );
    key.current = undefined;
    setChosen(undefined);
    list.retry();
  };

  if (list.rows.length === 0 && !list.error && !shown) return null;
  return (
    <BooksPanel id="d-books-held-h" title={c.heldTitle} note={c.heldNote}>
      {shown && !chosen ? <OutcomeLine shown={shown} /> : null}
      <QueueBody
        c={c}
        list={list}
        caption={c.heldTitle}
        empty={null}
        head={[c.heldColSale, c.heldColLines, c.heldColNext]}
        row={(sale) => (
          <tr key={sale.workItemRef}>
            <td className="em">
              <Mono value={sale.externalId} />
              <br />
              <StoreName c={c} stores={stores} id={sale.storeId} />
            </td>
            <td>
              <Lines c={c} sale={sale} />
            </td>
            <td>
              <span className="d-books-stack">
                <span>{c.heldStep[sale.nextStep]}</span>
                {sale.nextStep !== "release" ? null : isOwner ? (
                  <Button aria-label={c.heldReleaseRef(sale.externalId)} onClick={() => ask(sale)}>
                    {c.heldRelease}
                  </Button>
                ) : (
                  <span className="d-muted">{c.heldOwnerOnly}</span>
                )}
              </span>
            </td>
          </tr>
        )}
      />
      {chosen ? (
        <WriteDialog
          c={c}
          words={{
            title: c.heldConfirmTitle,
            confirm: c.heldRelease,
            cancel: t("common.cancel"),
          }}
          pending={sending}
          shown={shown}
          again={again}
          finished={false}
          onConfirm={() => void release(chosen)}
          onClose={() => setChosen(undefined)}
        >
          <p>{c.heldConfirmBody(chosen.externalId)}</p>
        </WriteDialog>
      ) : null}
    </BooksPanel>
  );
}
