/**
 * RTV-92: goods that were on the way between two stores when the books started.
 * They were on neither shelf at the count, so the owner confirms, transfer by
 * transfer, that they are in the receiving store's opening stock. Without
 * `confirm` the list is read only (a tenant_admin).
 */
import { formatDateTime, useT } from "@/i18n";
import type { TransferOnTheWay } from "@/lib/books-cutover-queries";
import { useProductNames } from "@/lib/useProductNames";
import { goodsKey } from "./openingWait";

export type StoreNames = ReadonlyMap<string, string>;

export interface GoodsConfirm {
  /** `goodsKey` of each confirmed Transfer. */
  confirmed: ReadonlySet<string>;
  onChange: (goods: string, counted: boolean) => void;
}

function Goods({
  transfer,
  storeNames,
  nameOf,
}: Readonly<{
  transfer: TransferOnTheWay;
  storeNames: StoreNames;
  nameOf: (productId: string) => string | undefined;
}>) {
  const t = useT();
  const store = (id: string) => <bdi dir="auto">{storeNames.get(id) ?? id}</bdi>;
  return (
    <>
      <p>
        {t.rich("booksCutover.goods.route", {
          from: store(transfer.sourceStoreId),
          to: store(transfer.destinationStoreId),
          at: <bdi>{formatDateTime(transfer.dispatchedAt)}</bdi>,
        })}
      </p>
      <ul className="books-cutover__facts">
        {transfer.lines.map((l) => (
          <li key={`${l.productId}|${l.unit}`}>
            <bdi dir="auto">{nameOf(l.productId) ?? l.productId}</bdi>:{" "}
            <bdi dir="ltr">{l.quantity}</bdi> <bdi dir="auto">{l.unit}</bdi>
          </li>
        ))}
      </ul>
    </>
  );
}

export function GoodsOnTheWay({
  transfers,
  tenantId,
  storeNames,
  confirm,
}: Readonly<{
  transfers: readonly TransferOnTheWay[];
  tenantId: string;
  storeNames: StoreNames;
  confirm?: GoodsConfirm;
}>) {
  const t = useT();
  const products = [...new Set(transfers.flatMap((x) => x.lines.map((l) => l.productId)))];
  const { nameOf, unreadCount } = useProductNames(tenantId, products, {});
  if (transfers.length === 0) return null;
  return (
    <section
      className="books-cutover__goods"
      aria-labelledby="books-cutover-goods-title"
      data-testid="books-cutover-goods"
    >
      <h4 id="books-cutover-goods-title">{t("booksCutover.goods.title")}</h4>
      <p>{t("booksCutover.goods.body")}</p>
      {unreadCount > 0 ? <p>{t("booksCutover.goods.unnamed")}</p> : null}
      <ul className="books-cutover__transfers">
        {transfers.map((x) => {
          const id = `books-cutover-transfer-${x.transferId}`;
          return (
            <li key={x.transferId}>
              <div id={id}>
                <Goods transfer={x} storeNames={storeNames} nameOf={nameOf} />
              </div>
              {confirm ? (
                <label className="surface__impact-review">
                  <input
                    type="checkbox"
                    aria-describedby={id}
                    checked={confirm.confirmed.has(goodsKey(x))}
                    onChange={(e) => confirm.onChange(goodsKey(x), e.target.checked)}
                  />
                  <span>{t("booksCutover.goods.confirm")}</span>
                </label>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
