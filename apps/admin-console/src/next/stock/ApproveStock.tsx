import { useOverviewSession } from "@/attention/useOverviewPanels";
import { canReadStockLevels } from "@/catalog-core/stockLevelLogic";
import { useStockLevelsOf } from "@/catalog-core/useStockLevels";
import { useT } from "@/i18n";
import type { OnHand, ShipmentTransfer } from "@/lib/inventory-queries";
import type { ProductStockLevels } from "@/lib/stock-level-queries";
import {
  type ApproveStockNote,
  type ReadOf,
  approveStockNotes,
} from "@/stock-core/approveStockLogic";
import { useLineStocks } from "@/stock-core/useLineStocks";
import { fmtQty } from "../quantity";
import type { TransferNames } from "./TransferActionSheet";

const NO_LEVELS = (productId: string): ProductStockLevels => ({
  productId,
  tenantLevel: null,
  storeLevels: [],
});

/**
 * Whether the levels this caller reads hold the source store's own level. A store manager's read
 * is narrowed to the active store: with another store active, a source store level would be
 * missing and the tenant level used in its place, so the bands are not checked (not known).
 */
function levelsCoverSource(
  scope: { role: string | null; activeStoreId: string | null },
  sourceStoreId: string,
): boolean {
  return !(
    scope.role === "store_manager" &&
    scope.activeStoreId &&
    scope.activeStoreId !== sourceStoreId
  );
}

/** The source store's on-hand and levels of each product, as the logic reads them. */
function useApproveReads(transfer: ShipmentTransfer) {
  const scope = useOverviewSession();
  const ids = transfer.lines.map((l) => l.tenantProductRef);
  const source = transfer.sourceStoreId;
  const stocks = useLineStocks(scope, source, ids);
  const mayReadLevels = canReadStockLevels(scope.role) && levelsCoverSource(scope, source);
  const levels = useStockLevelsOf(scope.tenantId, scope.activeStoreId, ids, mayReadLevels);
  const readable = Boolean(scope.tenantId && source);
  const onHand = new Map<string, ReadOf<OnHand>>(
    [...stocks].map(([id, s]) => [id, !readable || s.state === "failed" ? "failed" : s.onHand]),
  );
  const noLevels = !canReadStockLevels(scope.role);
  const levelReads = new Map<string, ReadOf<ProductStockLevels>>(
    ids.map((id) => [id, noLevels ? NO_LEVELS(id) : levels.get(id)]),
  );
  return approveStockNotes(transfer.lines, source, onHand, levelReads);
}

function NoteLine({
  note,
  names,
}: Readonly<{ note: ApproveStockNote; names: TransferNames }>): React.JSX.Element {
  const t = useT();
  const product = names.product(note.productId);
  if (note.kind === "short") {
    return (
      <li>
        {t("transfers.approve.stock.short", {
          product,
          quantity: fmtQty(note.quantity),
          available: fmtQty(note.available),
        })}
      </li>
    );
  }
  if (note.kind === "unknown") return <li>{t("transfers.approve.stock.unknown", { product })}</li>;
  return (
    <li>
      {t(`transfers.approve.stock.${note.kind}`, {
        product,
        after: fmtQty(note.after),
        level: fmtQty(note.level),
      })}
    </li>
  );
}

function ApproveStockReads({
  transfer,
  names,
}: Readonly<{ transfer: ShipmentTransfer; names: TransferNames }>): React.JSX.Element {
  const t = useT();
  const notes = useApproveReads(transfer);
  return (
    <section className="d-approve-stock" aria-live="polite">
      <h3>{t("transfers.approve.stock.title", { store: names.source })}</h3>
      {notes === null ? <p className="d-muted">{t("transfers.approve.stock.checking")}</p> : null}
      {notes?.length === 0 ? <p className="d-muted">{t("transfers.approve.stock.fine")}</p> : null}
      {notes && notes.length > 0 ? (
        <>
          <ul className="d-approve-warn">
            {notes.map((n) => (
              <NoteLine key={n.productId} note={n} names={names} />
            ))}
          </ul>
          <p className="d-muted">{t("transfers.approve.stock.still")}</p>
        </>
      ) : null}
    </section>
  );
}

/**
 * RT-1806 D2: what approving leaves at the source store, before the approve. A hint only: the
 * approve stays enabled whatever it says. Read and shown only while the Transfer is a draft (after
 * approval its reservation is already counted in the figures).
 */
export function ApproveStock({
  transfer,
  names,
}: Readonly<{ transfer: ShipmentTransfer; names: TransferNames }>): React.JSX.Element | null {
  return transfer.state === "draft" ? (
    <ApproveStockReads transfer={transfer} names={names} />
  ) : null;
}
