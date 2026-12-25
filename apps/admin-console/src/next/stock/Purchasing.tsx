import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type MessageKey, useT } from "@/i18n";
import {
  type GoodsReceipt,
  type PostingState,
  type Supplier,
  type SupplierReturn,
  type SupplierReturnRequestResult,
  createGoodsReceipt,
  listGoodsReceipts,
  listSupplierReturns,
  listSuppliers,
  requestSupplierReturn,
} from "@/lib/purchasing-queries";
import { useOrdersSwitch } from "@/lib/usePurchaseOrders";
import {
  ANSWER_LIMIT_MS,
  type PagedList,
  purchasingKeys,
  usePagedList,
  usePurchasingWrite,
  useRefreshWhile,
} from "@/lib/usePurchasing";
import { invalidateAfterWrite } from "@/stock-core/useWriteOffs";
import { requestPath } from "@/stock-core/writeOffLogic";
import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useRef } from "react";
import { NavLink, useSearchParams } from "react-router";
import { useShell } from "../frame/context";
import { SavedToast, useToast } from "../panel/Toast";
import { type DraftRef, usePanelDraft } from "../panel/draft";
import { useOpenCreated } from "../panel/useOpenCreated";
import { usePanel } from "../panel/usePanel";
import { DocTable } from "../table";
import { Panel } from "../today/parts";
import type { ScopeStores } from "../types";
import { Button } from "../ui";
import { Orders } from "./Orders";
import {
  DocLines,
  LinesToggle,
  ListFoot,
  ListState,
  MoneyText,
  PostingPill,
  useOpenRows,
} from "./PurchasingParts";
import { ReceiptSheet, type SuppliersRead } from "./ReceiptSheet";
import { useResend } from "./Resend";
import { REASON_KEY, ReturnSheet } from "./ReturnSheet";
import { Suppliers } from "./Suppliers";
import type { StockCopy } from "./copy";
import {
  PURCHASING_SECTIONS,
  type PurchasingSection,
  RECEIPT_NEW_PANEL,
  RETURN_NEW_PANEL,
  addSupplierHref,
  chosenStore,
  purchasingPath,
} from "./purchasingPaths";
import "./purchasing.css";

/**
 * RT-1759 (W6a) Stock > Purchasing in VNext: a store's goods receipts and returns to suppliers,
 * newest first, paged by the server's token (Load more keeps the rows when a later page fails), and
 * the two creates in the side sheet. The store comes from the caller's own stores (`?store=`, else
 * the shell's active store). Totals and costs are the server's. Each write's key is held per store outside
 * the screen, so a resend after an unclear answer (after Back or a store switch) replays the same key.
 */

const LIST_H = "d-purchase-list-h";

function SectionNav({
  section,
  search,
  orders,
}: Readonly<{ section: PurchasingSection; search: string; orders: boolean }>) {
  const t = useT();
  const label = {
    orders: "purchaseOrders.tab",
    receipts: "purchasing.tab.receipts",
    returns: "purchasing.tab.returns",
    suppliers: "purchasing.tab.suppliers",
  } as const;
  return (
    <nav className="d-seg d-group d-purchase-nav" aria-label={t("purchasing.v.sections")}>
      {PURCHASING_SECTIONS.filter((id) => id !== "orders" || orders).map((id) => (
        <NavLink
          key={id}
          to={{ pathname: purchasingPath(id), search }}
          aria-current={section === id ? "page" : undefined}
        >
          {t(label[id])}
        </NavLink>
      ))}
    </nav>
  );
}

function StorePicker({
  stores,
  value,
  onChange,
}: Readonly<{ stores: ScopeStores; value: string; onChange: (id: string) => void }>) {
  const t = useT();
  return (
    <label className="d-input d-count-filter">
      <span className="d-muted">{t("purchasing.field.store")}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {stores.rows.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name ?? s.id}
          </option>
        ))}
      </select>
    </label>
  );
}

function useSuppliers(tenantId: string | null) {
  return usePagedList<Supplier>(
    purchasingKeys.list(tenantId, "suppliers", "active"),
    Boolean(tenantId),
    (pageToken) => listSuppliers({ pageToken }),
  );
}

/** RT-1814: whether the receipt sheet may say there are none, or that the read failed. */
function suppliersReadOf(l: {
  isLoading: boolean;
  error?: unknown;
  hasMore: boolean;
}): SuppliersRead {
  if (l.isLoading) return "loading";
  if (l.error) return "failed";
  return l.hasMore ? "partial" : "all";
}

function useReceipts(tenantId: string | null, storeId: string) {
  return usePagedList<GoodsReceipt>(
    purchasingKeys.list(tenantId, "receipts", storeId, ""),
    Boolean(tenantId && storeId),
    (pageToken) => listGoodsReceipts(storeId, { pageToken }),
  );
}

/** The section's create: its panel, the draft kept across Back, and the toast once recorded. */
function useCreatePanel(panelName: string, opener: string) {
  const shows = (v: string) => v === panelName;
  const focus = useMemo(() => ({ [panelName]: { opener, fallback: LIST_H } }), [panelName, opener]);
  const panel = usePanel(focus, shows);
  const draft = usePanelDraft(panel, shows);
  return { panel, draft, open: panel.panel === panelName };
}

interface SectionProps {
  s: StockCopy;
  tenantId: string;
  storeId: string;
  storeName: string;
  /** RT-1760: owners and tenant admins add suppliers (RT-1814: offered from an empty receipt). */
  manage: boolean;
  /** RTV-59 the tenant keeps purchase orders. */
  ordersOn: boolean;
}

interface Doc {
  supplierName: string;
  businessDate: string;
  totalCost: string;
  currencyCode: string;
  posting: PostingState;
  lines: Parameters<typeof DocLines>[0]["lines"];
}

/** A document's row (date, supplier, its own cells, total, posting) and its items under it. */
function DocRows<T extends Doc>({
  rows,
  idOf,
  what,
  middle,
  testId,
  action,
}: Readonly<{
  rows: readonly T[];
  idOf: (row: T) => string;
  what: string;
  middle: (row: T) => React.ReactNode;
  testId: string;
  /** RTV-79: what a refused document offers beside its posting state. */
  action: (row: T) => React.ReactNode;
}>) {
  const t = useT();
  const [open, toggle] = useOpenRows();
  return (
    <>
      {rows.map((r) => {
        const id = idOf(r);
        const linesId = `d-doc-lines-${id}`;
        const shown = open.has(id);
        return [
          <tr key={id} data-testid={testId}>
            <th scope="row">
              <span className="d-num">{r.businessDate}</span>
            </th>
            <td>
              <bdi dir="auto">{r.supplierName}</bdi>
            </td>
            {middle(r)}
            <td className="r">
              <MoneyText amount={r.totalCost} currency={r.currencyCode} />
            </td>
            <td>
              <PostingPill status={r.posting.status} />
              {action(r)}
            </td>
            <td>
              <LinesToggle
                id={linesId}
                open={shown}
                label={t("purchasing.v.showLines", {
                  what,
                  supplier: r.supplierName,
                  date: r.businessDate,
                })}
                onToggle={() => toggle(id)}
              />
            </td>
          </tr>,
          shown ? (
            <tr key={`${id}-lines`} id={linesId}>
              <td colSpan={6}>
                <DocLines lines={r.lines} currency={r.currencyCode} />
              </td>
            </tr>
          ) : null,
        ];
      })}
    </>
  );
}

/**
 * One section: its list in a panel with the create button, and the create sheet at `?panel=`. The
 * page passes the sheet, so the section holds the write and the draft for it.
 */
function DocSection<T>({
  s,
  title,
  addLabel,
  panelName,
  list,
  empty,
  middleHead,
  rows,
  notice,
  arrival,
  answer,
  sheet,
}: Readonly<{
  s: StockCopy;
  title: string;
  addLabel: string;
  panelName: string;
  list: PagedList<T>;
  empty: MessageKey;
  middleHead: React.ReactNode;
  rows: React.ReactNode;
  /** Above the list while the sheet is closed, with what opens it. */
  notice?: (open: () => void) => React.ReactNode;
  /** An earlier document was accepted after all: say so. The sheet closes itself if it still holds it. */
  arrival?: { note: string; seen: () => void } | false;
  /** RTV-79: the confirmation and answer of "send again". */
  answer: React.ReactNode;
  sheet: (create: {
    draft: DraftRef;
    close: () => void;
    done: (note: string) => void;
  }) => React.ReactNode;
}>) {
  const t = useT();
  const toast = useToast();
  const opener = `d-${panelName}`;
  const create = useCreatePanel(panelName, opener);
  const tell = useRef(() => {});
  tell.current = () => {
    if (!arrival) return;
    toast.note(arrival.note);
    arrival.seen();
  };
  const arrived = Boolean(arrival);
  useLayoutEffect(() => {
    if (arrived) tell.current();
  }, [arrived]);
  return (
    <>
      {create.open ? null : notice?.(() => create.panel.open(panelName))}
      <Panel
        id={LIST_H}
        title={title}
        aside={
          <Button id={opener} variant="primary" onClick={() => create.panel.open(panelName)}>
            {addLabel}
          </Button>
        }
      >
        {answer}
        <ListState s={s} list={list} empty={empty} />
        {list.rows.length > 0 ? (
          <DocTable
            caption={title}
            head={
              <>
                <th>{t("purchasing.field.businessDate")}</th>
                <th>{t("purchasing.field.supplier")}</th>
                {middleHead}
                <th className="r">{t("purchasing.col.total")}</th>
                <th>{t("purchasing.col.posting")}</th>
                <th>
                  <span className="d-sr">{t("purchasing.col.actions")}</span>
                </th>
              </>
            }
          >
            {rows}
          </DocTable>
        ) : null}
        <ListFoot s={s} list={list} />
      </Panel>
      {create.open
        ? sheet({
            draft: create.draft,
            close: create.panel.close,
            done: (note) => {
              toast.note(note);
              create.panel.close();
            },
          })
        : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </>
  );
}

/** RTV-59 the orders section, shown only while the switch reads on; otherwise it says why. */
function OrdersSection(
  props: Readonly<SectionProps & { orders: ReturnType<typeof useOrdersSwitch> }>,
) {
  const t = useT();
  const { orders, s } = props;
  const suppliers = useSuppliers(props.tenantId);
  if (orders.state === "loading") return <p className="d-muted d-stock-pad">{s.loadingLabel}</p>;
  if (orders.state === "off") {
    return <p className="d-muted d-stock-pad">{t("purchaseOrders.off")}</p>;
  }
  if (orders.state === "failed") return null;
  return (
    <Orders
      s={s}
      tenantId={props.tenantId}
      storeId={props.storeId}
      storeName={props.storeName}
      suppliers={suppliers.rows}
      suppliersRead={suppliersReadOf(suppliers)}
    />
  );
}

/** RTV-59 the switch could not be read: say so (never as "no orders"), receipts keep working. */
function SwitchFailed({ s, retry }: Readonly<{ s: StockCopy; retry: () => void }>) {
  const t = useT();
  return (
    <div className="d-today-readerr d-stock-pad" data-testid="order-switch-error">
      <span>{t("purchaseOrders.switchReadFailed")}</span>
      <Button size="sm" onClick={retry}>
        {s.retry}
      </Button>
    </div>
  );
}

function Receipts({ s, tenantId, storeId, storeName, manage }: Readonly<SectionProps>) {
  const t = useT();
  const resend = useResend(tenantId, manage);
  const list = useReceipts(tenantId, storeId);
  const suppliers = useSuppliers(tenantId);
  // Held per store outside the screen, not by the sheet: a draft restored after Back, or after a
  // store or section switch, retries with the same key.
  const write = usePurchasingWrite<GoodsReceipt>(
    tenantId,
    (body, key) => createGoodsReceipt(storeId, body, key),
    `receipt:${storeId}`,
  );
  return (
    <DocSection
      s={s}
      title={t("purchasing.tab.receipts")}
      addLabel={t("purchasing.receipts.add")}
      panelName={RECEIPT_NEW_PANEL}
      list={list}
      empty="purchasing.receipts.empty"
      answer={resend.ui}
      middleHead={<th className="d-hide-sm">{t("purchasing.col.billing")}</th>}
      rows={
        <DocRows
          rows={list.rows}
          idOf={(r) => r.receiptId}
          what={t("purchasing.v.receipt")}
          testId="receipt-row"
          action={resend.button}
          middle={(r) => (
            <td className="d-hide-sm">
              {t(
                r.billing === "billed"
                  ? "purchasing.billing.billed"
                  : "purchasing.billing.unbilled",
              )}
            </td>
          )}
        />
      }
      sheet={(create) => (
        <ReceiptSheet
          tenantId={tenantId}
          storeName={storeName}
          suppliers={suppliers.rows}
          suppliersRead={suppliersReadOf(suppliers)}
          addSupplierHref={manage ? addSupplierHref(storeId) : null}
          write={write}
          draft={create.draft}
          panel={RECEIPT_NEW_PANEL}
          onClose={create.close}
          onDone={() => create.done(t("purchasing.v.receiptDone"))}
        />
      )}
    />
  );
}

function Returns({ s, tenantId, storeId, storeName, ordersOn, manage }: Readonly<SectionProps>) {
  const t = useT();
  const resend = useResend(tenantId, manage);
  const list = usePagedList<SupplierReturn>(
    purchasingKeys.list(tenantId, "returns", storeId),
    Boolean(tenantId && storeId),
    (pageToken) => listSupplierReturns(storeId, { pageToken }),
  );
  const receipts = useReceipts(tenantId, storeId);
  const qc = useQueryClient();
  const openRequest = useOpenCreated(RETURN_NEW_PANEL);
  const userId = useShell().adapter.userId ?? "";
  const write = usePurchasingWrite<SupplierReturnRequestResult>(
    tenantId,
    (body, key) => requestSupplierReturn(storeId, body, key),
    // Per person: an unclear return is never shown to whoever signs in next on this tab.
    `return:${userId}:${storeId}`,
    ANSWER_LIMIT_MS,
    () => invalidateAfterWrite(qc),
  );
  const unclear = Boolean(write.unclear) && !write.pending;
  // A refusal that no open sheet could show.
  const refused = write.banner?.variant === "danger" ? write.banner.messageKey : undefined;
  // Also with the sheet closed: the person looks for the return in these lists.
  useRefreshWhile(unclear, () => invalidateAfterWrite(qc));
  return (
    <DocSection
      s={s}
      title={t("purchasing.tab.returns")}
      addLabel={t("purchasing.returns.add")}
      panelName={RETURN_NEW_PANEL}
      list={list}
      empty="purchasing.returns.empty"
      answer={resend.ui}
      arrival={
        write.arrived !== undefined && {
          note: t("purchasing.returns.arrived", { store: storeName }),
          seen: write.acknowledge,
        }
      }
      notice={(open) =>
        unclear || refused ? (
          <div className="d-linebanner d-linebanner--warn" role="alert" data-testid="return-held">
            <span>{refused ? t(refused) : t("purchasing.returns.held", { store: storeName })}</span>
            <Button size="sm" onClick={open}>
              {t("purchasing.returns.heldOpen")}
            </Button>
          </div>
        ) : null
      }
      middleHead={<th className="d-hide-sm">{t("purchasing.field.reason")}</th>}
      rows={
        <DocRows
          rows={list.rows}
          idOf={(r) => r.returnId}
          what={t("purchasing.v.return")}
          testId="return-row"
          action={resend.button}
          middle={(r) => <td className="d-hide-sm">{t(REASON_KEY[r.reason])}</td>}
        />
      }
      sheet={(create) => (
        <ReturnSheet
          storeName={storeName}
          receipts={receipts.rows}
          ordersOn={ordersOn}
          write={write}
          draft={create.draft}
          panel={RETURN_NEW_PANEL}
          onClose={create.close}
          onDone={(saved) => {
            // Nothing was returned yet: its own page says so, and who may approve it.
            if (saved.state === "pending") openRequest(requestPath(storeId, saved.requestId));
            else create.done(t("purchasing.v.returnDone"));
          }}
        />
      )}
    />
  );
}

/** The open store section: orders (RTV-59), returns or receipts; suppliers are tenant-wide. */
function Body({
  section,
  orders,
  ...props
}: Readonly<
  Omit<SectionProps, "ordersOn"> & {
    section: PurchasingSection;
    orders: ReturnType<typeof useOrdersSwitch>;
  }
>) {
  if (section === "orders") {
    return <OrdersSection {...props} ordersOn={orders.state === "on"} orders={orders} />;
  }
  const Section = section === "returns" ? Returns : Receipts;
  return <Section {...props} ordersOn={orders.state === "on"} />;
}

export function Purchasing({
  s,
  section,
  stores,
  manage,
}: Readonly<{
  s: StockCopy;
  section: PurchasingSection;
  stores: ScopeStores;
  /** RT-1760: owners and tenant admins add and edit suppliers. */
  manage: boolean;
}>) {
  const t = useT();
  const session = useOverviewSession();
  const [params, setParams] = useSearchParams();
  const storeId = chosenStore(stores.rows, params.get("store"), session.activeStoreId);
  const storeName = stores.rows.find((r) => r.id === storeId)?.name ?? storeId;
  const setStore = (id: string) => {
    const next = new URLSearchParams(params);
    next.set("store", id);
    setParams(next, { replace: true });
  };
  const search = params.get("store") ? `?store=${encodeURIComponent(storeId)}` : "";
  const ready = Boolean(session.tenantId && storeId);
  const tenantWide = section === "suppliers";
  const orders = useOrdersSwitch(session.tenantId);
  return (
    <>
      <div className="d-count-head">
        <h2 className="d-count-title">{t("purchasing.title")}</h2>
        {stores.rows.length > 1 && !tenantWide ? (
          <StorePicker stores={stores} value={storeId} onChange={setStore} />
        ) : null}
      </div>
      {tenantWide ? null : <p className="d-muted d-count-notes">{t("purchasing.v.intro")}</p>}
      <SectionNav section={section} search={search} orders={orders.state === "on"} />
      {orders.state === "failed" ? <SwitchFailed s={s} retry={orders.retry} /> : null}
      {tenantWide && session.tenantId ? (
        <Suppliers s={s} tenantId={session.tenantId} manage={manage} />
      ) : ready && session.tenantId && !tenantWide ? (
        <Body
          key={`${section}:${storeId}`}
          section={section}
          orders={orders}
          s={s}
          tenantId={session.tenantId}
          storeId={storeId}
          storeName={storeName}
          manage={manage}
        />
      ) : (
        <p className="d-muted d-stock-pad">
          {stores.state === "loading" ? s.loadingLabel : t("purchasing.v.storeNone")}
        </p>
      )}
    </>
  );
}
