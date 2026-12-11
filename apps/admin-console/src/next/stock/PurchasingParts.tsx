import { type MessageKey, useT } from "@/i18n";
import { formatMoney } from "@/i18n/format";
import { POSTING_KEY } from "@/lib/purchasingLogic";
import type { PagedList } from "@/lib/usePurchasing";
import { useState } from "react";
import { fmtQty } from "../quantity";
import { ScrollRegion } from "../table";
import { Button, Pill } from "../ui";
import type { StockCopy } from "./copy";
import { LoadMore, Loading } from "./parts";
import { postingPill } from "./purchasingPaths";

/**
 * RT-1759 (W6a) the parts both Purchasing sections share: a server amount as the server sent it, the
 * posting pill, a document's items, the read states of a paged list, and the create confirm.
 */

/** An amount exactly as the server returned it, with its currency (never recomputed). */
export function MoneyText({
  amount,
  currency,
}: Readonly<{ amount: string; currency?: string }>): React.JSX.Element {
  return (
    <bdi className="d-num" dir="ltr">
      {currency ? formatMoney(amount, currency) : amount}
    </bdi>
  );
}

export function PostingPill({ status }: Readonly<{ status: string }>): React.JSX.Element {
  const t = useT();
  const key = Object.hasOwn(POSTING_KEY, status)
    ? POSTING_KEY[status as keyof typeof POSTING_KEY]
    : undefined;
  return <Pill kind={postingPill(status)}>{key ? t(key) : status}</Pill>;
}

interface DocLine {
  lineRef: string;
  productName: string;
  quantity: string;
  stockingUnit: string;
  unitCost: string;
  lineCost: string;
}

/** A recorded document's items, with the costs the server recorded. */
export function DocLines({
  lines,
  currency,
}: Readonly<{ lines: readonly DocLine[]; currency: string }>): React.JSX.Element {
  const t = useT();
  return (
    <table className="d-table d-purchase-lines">
      <caption className="d-sr">{t("purchasing.v.linesCaption")}</caption>
      <thead>
        <tr>
          <th>{t("purchasing.col.product")}</th>
          <th className="r">{t("purchasing.col.quantity")}</th>
          <th className="r">{t("purchasing.col.unitCost")}</th>
          <th className="r">{t("purchasing.col.lineCost")}</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.lineRef}>
            <th scope="row">
              <bdi dir="auto">{l.productName}</bdi>
            </th>
            <td className="r">
              <bdi className="d-num" dir="ltr">{`${fmtQty(l.quantity)} ${l.stockingUnit}`}</bdi>
            </td>
            <td className="r">
              <MoneyText amount={l.unitCost} currency={currency} />
            </td>
            <td className="r">
              <MoneyText amount={l.lineCost} currency={currency} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A table row whose items open under it (a button with aria-expanded, not a link or a sheet). */
export function useOpenRows(): [ReadonlySet<string>, (id: string) => void] {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  return [
    open,
    (id) =>
      setOpen((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
  ];
}

export function LinesToggle({
  id,
  open,
  label,
  onToggle,
}: Readonly<{ id: string; open: boolean; label: string; onToggle: () => void }>) {
  const t = useT();
  return (
    <Button
      size="sm"
      variant="text"
      aria-expanded={open}
      aria-controls={open ? id : undefined}
      aria-label={label}
      onClick={onToggle}
    >
      {t("purchasing.lines.title")}
    </Button>
  );
}

const READ_KEYS: Record<"session" | "notAvailable" | "generic", MessageKey> = {
  session: "purchasing.errors.session",
  notAvailable: "purchasing.list.notAvailable",
  generic: "purchasing.list.loadFailed",
};

/** Loading, a refused or failed first read, or the empty line; null once there are rows. */
export function ListState({
  s,
  list,
  empty,
}: Readonly<{ s: StockCopy; list: PagedList<unknown>; empty: MessageKey }>) {
  const t = useT();
  const failed = list.error !== undefined && list.rows.length === 0;
  if (!failed && list.isLoading) return <Loading c={s} height={160} />;
  if (list.error && failed) {
    return (
      <div className="d-empty" data-testid="purchasing-read-error">
        <h3>{t(READ_KEYS[list.error.kind])}</h3>
        {list.error.kind === "generic" ? <Button onClick={list.retry}>{s.retry}</Button> : null}
      </div>
    );
  }
  if (list.rows.length === 0) return <p className="d-muted d-stock-pad">{t(empty)}</p>;
  return null;
}

/** Under the rows: a failed later page (the rows stay) and Load more. */
export function ListFoot({ s, list }: Readonly<{ s: StockCopy; list: PagedList<unknown> }>) {
  const t = useT();
  return (
    <>
      {list.error ? (
        <div className="d-today-readerr d-stock-pad" role="alert">
          <span>{t(READ_KEYS[list.error.kind])}</span>
          <Button size="sm" onClick={list.retry}>
            {s.retry}
          </Button>
        </div>
      ) : null}
      <LoadMore c={s} list={list} label={t("purchasing.list.more")} />
    </>
  );
}

export function DocTable({
  caption,
  head,
  children,
}: Readonly<{ caption: string; head: React.ReactNode; children: React.ReactNode }>) {
  return (
    <ScrollRegion caption={caption}>
      <table className="d-table">
        <caption className="d-sr">{caption}</caption>
        <thead>
          <tr>{head}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </ScrollRegion>
  );
}
