import { useT } from "@/i18n";
import type {
  PurchaseOrder,
  PurchaseOrderLine,
  ReceiptOverOrderLine,
} from "@/lib/purchase-order-queries";
import {
  hasAcceptedExtra,
  linesFromOrder,
  overOrderLines,
  replayOrNew,
  withAcceptedExtra,
} from "@/lib/purchaseOrderLogic";
import type { CreateGoodsReceiptRequest, GoodsReceipt } from "@/lib/purchasing-queries";
import { type GoodsLineDraft, isPositive } from "@/lib/purchasingLogic";
import type { WriteState } from "@/lib/usePurchasing";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { fmtQty } from "../quantity";
import { ConfirmDialog, Note } from "../ui";
import type { ReceiptSheetDraft } from "./ReceiptSheet";

/**
 * RTV-59 what the receipt sheet does differently when it receives against a purchase order: it is
 * filled from the order, a refusal for bringing more than is left asks the person to accept the extra
 * before it is sent again, and a receipt still without a clear answer is opened and sent again as it
 * was (same body, same key), so one delivery is never recorded twice.
 */

/** What was typed for a sent body, so a sheet opened again on an unclear receipt shows it. */
const typedFor = new WeakMap<object, ReceiptSheetDraft>();

const EXCEEDS = "purchaseOrders.errors.exceeds";

const isOrderRead = (key: readonly unknown[]): boolean =>
  key[0] === "purchasing" && (key[2] === "order" || key[2] === "orders");

const lineOf = (order: PurchaseOrder, productId: string): PurchaseOrderLine | undefined =>
  order.lines.find((l) => l.tenantProductRef === productId);

/** A product added by hand that is on the order belongs to its line (the server requires it). */
export function orderedLine(
  order: PurchaseOrder | undefined,
  line: GoodsLineDraft,
): GoodsLineDraft {
  const found = order ? lineOf(order, line.productId) : undefined;
  if (!found) return line;
  return {
    ...line,
    orderLineRef: found.lineRef,
    unit: found.stockingUnit,
    unitCost: fmtQty(found.unitCost),
  };
}

function Qty({ value, unit }: Readonly<{ value: string; unit: string }>) {
  return <bdi className="d-num" dir="ltr">{`${fmtQty(value)} ${unit}`}</bdi>;
}

/** Under a receipt line: what is left of its order line, and what is extra once the server says. */
export function OrderedNote({
  order,
  line,
  over,
}: Readonly<{
  order: PurchaseOrder;
  line: GoodsLineDraft;
  over: readonly ReceiptOverOrderLine[];
}>) {
  const t = useT();
  const ordered = order.lines.find((l) => l.lineRef === line.orderLineRef);
  if (!ordered) return <p className="d-muted">{t("purchaseOrders.receive.notOrdered")}</p>;
  const extra = over.find((o) => o.orderLineRef === ordered.lineRef);
  const unit = ordered.stockingUnit;
  if (extra) {
    return (
      <p className="d-count-err" role="alert">
        {t.rich("purchaseOrders.receive.over", {
          left: <Qty value={extra.leftQuantity} unit={unit} />,
          extra: <Qty value={extra.extraQuantity} unit={unit} />,
        })}
      </p>
    );
  }
  if (!isPositive(ordered.onTheWayQuantity)) {
    return <p className="d-muted">{t("purchaseOrders.receive.nothingLeft")}</p>;
  }
  return (
    <p className="d-muted">
      {t.rich("purchaseOrders.receive.left", {
        left: <Qty value={ordered.onTheWayQuantity} unit={unit} />,
      })}
    </p>
  );
}

export function useOrderReceipt(
  order: PurchaseOrder | undefined,
  held: WriteState<GoodsReceipt>,
  plainBlank: () => ReceiptSheetDraft,
  plainDirty: (v: ReceiptSheetDraft) => boolean,
) {
  const t = useT();
  const qc = useQueryClient();
  const [opened] = useState(() => {
    const unclear = order ? (held.unclear as CreateGoodsReceiptRequest | undefined) : undefined;
    const sent = unclear ? typedFor.get(unclear) : undefined;
    let start: ReceiptSheetDraft | undefined;
    if (order) {
      start = sent ?? {
        ...plainBlank(),
        supplierId: order.supplierId,
        lines: linesFromOrder(order, (v) => fmtQty(v)),
      };
    }
    return { start, resumed: Boolean(sent), last: unclear ? { body: unclear, typed: sent } : null };
  });
  const values = useRef<ReceiptSheetDraft | undefined>(undefined);
  // The last body sent, with the quantities as they were typed then.
  const [last, setLast] = useState<{
    body: CreateGoodsReceiptRequest;
    typed: ReceiptSheetDraft | undefined;
  } | null>(opened.last);
  const [dismissed, setDismissed] = useState<CreateGoodsReceiptRequest | null>(null);
  const over =
    order && held.banner?.messageKey === EXCEEDS ? overOrderLines(held.refusalDetails) : [];

  const write: WriteState<GoodsReceipt> = !order
    ? held
    : {
        ...held,
        submit: async (body) => {
          if (values.current) typedFor.set(body, values.current);
          setLast({ body: body as CreateGoodsReceiptRequest, typed: values.current });
          const saved = await held.submit(body);
          // Refused or unclear: what is left on the order may have changed.
          if (!saved) void qc.invalidateQueries({ predicate: (q) => isOrderRead(q.queryKey) });
          return saved;
        },
      };

  const start = opened.start;
  const typedQuantity = (v: ReceiptSheetDraft | undefined, ref: string | undefined) =>
    v?.lines.find((l) => l.orderLineRef === ref)?.quantity;
  /** The earlier try still has no clear answer and the form still shows it. */
  const showsUnclear = (v: ReceiptSheetDraft): boolean => {
    const sent = held.unclear ? typedFor.get(held.unclear) : undefined;
    return opened.resumed && JSON.stringify(sent) === JSON.stringify(v);
  };
  return {
    write,
    over,
    /** The server's figures for a line, only while it still has the refused quantity. */
    overOf: (line: GoodsLineDraft) =>
      typedQuantity(last?.typed, line.orderLineRef) === line.quantity ? over : [],
    /** The refused body to ask about, until the person goes back. */
    asking: over.length > 0 && last && last.body !== dismissed && !held.pending ? last.body : null,
    dismiss: () => setDismissed(last?.body ?? null),
    sync: (v: ReceiptSheetDraft) => {
      values.current = v;
    },
    blank: start ? () => start : plainBlank,
    dirtyOf: start
      ? (v: ReceiptSheetDraft) => JSON.stringify(v) !== JSON.stringify(start)
      : plainDirty,
    bodyToSend: (built: CreateGoodsReceiptRequest | undefined) =>
      built && order
        ? replayOrNew(built, held.unclear as CreateGoodsReceiptRequest | undefined)
        : built,
    effect: (body: CreateGoodsReceiptRequest) => {
      const base = t("purchasing.confirm.receiptEffect");
      if (!order) return base;
      const extra = hasAcceptedExtra(body) ? ` ${t("purchaseOrders.receive.withExtra")}` : "";
      return `${base} ${t("purchaseOrders.receive.effect")}${extra}`;
    },
    notes: (v: ReceiptSheetDraft) =>
      order ? (
        <>
          <p className="d-muted">{t("purchaseOrders.receive.intro")}</p>
          {showsUnclear(v) ? <Note kind="warn">{t("purchaseOrders.receive.resumed")}</Note> : null}
        </>
      ) : null,
  };
}

/** "More than was ordered": what is left and what is extra per line, accepted before sending. */
export function ExtraDialog({
  order,
  against,
  onAccept,
}: Readonly<{
  order: PurchaseOrder;
  against: ReturnType<typeof useOrderReceipt>;
  onAccept: (body: CreateGoodsReceiptRequest) => void;
}>) {
  const t = useT();
  const { asking, over } = against;
  if (!asking) return null;
  return (
    <ConfirmDialog
      title={t("purchaseOrders.extra.title")}
      body={
        <>
          <p>{t("purchaseOrders.extra.lead")}</p>
          <ul className="d-transfer-confirm" data-testid="order-extra">
            {over.map((o) => {
              const line = order.lines.find((l) => l.lineRef === o.orderLineRef);
              const unit = line?.stockingUnit ?? "";
              return (
                <li key={o.orderLineRef}>
                  <bdi dir="auto">{line?.productName}</bdi>
                  {": "}
                  {t.rich("purchaseOrders.receive.over", {
                    left: <Qty value={o.leftQuantity} unit={unit} />,
                    extra: <Qty value={o.extraQuantity} unit={unit} />,
                  })}
                </li>
              );
            })}
          </ul>
          <p>{t("purchaseOrders.extra.twice")}</p>
        </>
      }
      confirmLabel={t("purchaseOrders.extra.accept")}
      cancelLabel={t("purchasing.confirm.back")}
      onConfirm={() => onAccept(withAcceptedExtra(asking, over))}
      onCancel={against.dismiss}
    />
  );
}
