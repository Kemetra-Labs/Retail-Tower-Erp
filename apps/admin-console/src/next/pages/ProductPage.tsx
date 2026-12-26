import {
  type StoreDeviations,
  identifierKey,
  storeDeviations,
} from "@/catalog-core/catalogDetailLogic";
import { canWriteCatalog } from "@/catalog-core/productFormLogic";
import { canSetProductPrice } from "@/catalog-core/productPriceLogic";
import type { LevelTarget } from "@/catalog-core/stockLevelLogic";
import { canWriteOverrides } from "@/catalog-core/storeOverrideLogic";
import type { CatalogScope } from "@/catalog-core/useCatalog";
import { useCatalogProduct } from "@/catalog-core/useCatalogProduct";
import { TaxCategoryLabel } from "@/components/TaxCategoryLabel";
import { useLocale, useT } from "@/i18n";
import type { CatalogProductDetail } from "@/lib/catalog-queries";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import { Ic } from "../icons";
import { SavedToast, type ToastNote } from "../panel/Toast";
import { type DraftRef, usePanelDraft } from "../panel/draft";
import { type PanelFocus, usePanel } from "../panel/usePanel";
import { AddCodeSheet, RetireCode } from "../products/Codes";
import { EditSheet } from "../products/EditSheet";
import { type LevelOutcome, LevelSheet } from "../products/LevelSheet";
import { PriceSheet } from "../products/PriceSheet";
import { RetireAction } from "../products/Retire";
import {
  type LevelPanels,
  StockLevelsSection,
  levelPanelOf,
  levelTargetOf,
  useLevelPanels,
  withLevelFocus,
} from "../products/StockLevels";
import { StoreEditor, editingStoreOf } from "../products/StoreEditor";
import {
  type StoreEditing,
  type StoreName,
  StoreValuesDrawer,
  fieldLabel,
} from "../products/StoreValuesDrawer";
import { TrackingSection } from "../products/Tracking";
import { type ProductsCopy, trackingLabel } from "../products/copy";
import {
  CODES_VALUE,
  EDIT_VALUE,
  PRICE_VALUE,
  PRODUCTS_BASE,
  type ProductLinkKey,
  STORE_VALUES_VALUE,
  orderStores,
  productLinks,
} from "../products/logic";
import { FailureView, Loading, Message, Price, StatusPill } from "../products/parts";
import { ScrollRegion } from "../table";
import { dateTimeLabel } from "../today/format";
import { Panel } from "../today/parts";
import { Button } from "../ui";
import { useStoreAccess } from "../useStoreAccess";
import { ClassicLinks } from "../workspace";

/**
 * RT-1735 the product page (RT-1734 S1): a deep link, a child of the workspace. ONE
 * `consoleGetCatalogProduct` read. It shows the tenant's facts, the active identifiers, and each
 * store's override as the raw deviation it is, beside the tenant value it replaces: a store value is
 * never computed (`override ?? tenant` is never evaluated; RT-752 D8). RT-1740 (S2): the store
 * values sit in a view-only drawer opened from the page (its state is `?panel=stores`, so the
 * inspector links straight to it with no request of its own), and owner and tenant admin get the
 * tracking profile from one read of its own. Every change is a role-gated link to the current console; a retired
 * product gets none. Store names come from the shell's own store list, asked for only when the
 * product names a store.
 */
interface Props {
  c: ProductsCopy;
  scope: CatalogScope;
  /** A route id the API would accept, or null (then nothing is read). */
  productId: string | null;
}

const STORE_VALUES_OPENER = "d-prod-stores-open";
const STORE_VALUES_HEADING = "d-prod-stores-h";
const EDIT_OPENER = "d-prod-edit-open";
const PRICE_OPENER = "d-prod-price-open";
const CODES_OPENER = "d-prod-codes-open";
const CODES_HEADING = "d-prod-ids-h";
const PAGE_TITLE = "d-prod-title";

function BackLink({ c }: Readonly<{ c: ProductsCopy }>) {
  return (
    <Link className="d-btn d-btn--text d-btn--sm d-prod-back" to={PRODUCTS_BASE}>
      {/* Back points against the reading direction: left in English, right in Arabic. */}
      <Ic name="arrow" size="sm" className="d-prod-backic" />
      {c.back}
    </Link>
  );
}

function Facts({
  c,
  product,
  onPrice,
}: Readonly<{
  c: ProductsCopy;
  product: CatalogProductDetail;
  /** Opens the price sheet; null for a person who may not change this price. */
  onPrice: (() => void) | null;
}>) {
  const locale = useLocale();
  const t = useT();
  const s = product.summary;
  const opener = onPrice ? (
    <Button size="sm" id={PRICE_OPENER} aria-haspopup="dialog" onClick={onPrice}>
      {t("catalog.price.start")}
    </Button>
  ) : null;
  return (
    <Panel id="d-prod-facts-h" title={c.facts} aside={opener}>
      <dl className="d-kv d-prod-kv">
        <dt>{c.category}</dt>
        <dd>{s.categoryName ? <bdi>{s.categoryName}</bdi> : c.noCategory}</dd>
        <dt>{c.brand}</dt>
        <dd>{s.brandName ? <bdi>{s.brandName}</bdi> : c.noBrand}</dd>
        <dt>{c.tenantPrice}</dt>
        <dd>
          <Price c={c} money={s.defaultPrice} />
        </dd>
        <dt>{c.tax}</dt>
        <dd>
          <TaxCategoryLabel value={s.taxCategory} />
        </dd>
        <dt>{c.tracking}</dt>
        <dd>{trackingLabel(c, s.trackingMode)}</dd>
        <dt>{c.expiry}</dt>
        <dd>{product.expiryRequired ? c.yes : c.no}</dd>
        <dt>{c.description}</dt>
        <dd>
          {product.description ? (
            <bdi dir="auto">{product.description}</bdi>
          ) : (
            <span className="d-muted">{c.noDescription}</span>
          )}
        </dd>
        <dt>{c.created}</dt>
        <dd>
          <span className="d-tnum">{dateTimeLabel(product.createdAt, locale)}</span>
        </dd>
        <dt>{c.updatedAt}</dt>
        <dd>
          <span className="d-tnum">{dateTimeLabel(s.updatedAt, locale)}</span>
        </dd>
      </dl>
    </Panel>
  );
}

/** Codes editing on the page (RT-1741 S3b), owner and tenant admin on a product not retired. */
interface CodeEditCtx {
  tenantId: string;
  reload: () => Promise<CatalogProductDetail | undefined>;
  onAdd: () => void;
  onRetired: () => void;
}

function Identifiers({
  c,
  product,
  storeName,
  edit,
}: Readonly<{
  c: ProductsCopy;
  product: CatalogProductDetail;
  storeName: StoreName;
  edit: CodeEditCtx | null;
}>) {
  const t = useT();
  const opener = edit ? (
    <Button size="sm" id={CODES_OPENER} aria-haspopup="dialog" onClick={edit.onAdd}>
      {t("catalog.identifier.add.start")}
    </Button>
  ) : null;
  return (
    <Panel id={CODES_HEADING} title={c.identifiers} aside={opener}>
      {product.identifiers.length === 0 ? (
        <p className="d-muted d-prod-pad">{c.noIdentifiers}</p>
      ) : (
        <ScrollRegion caption={c.identifiers}>
          <table className="d-table">
            <caption className="d-sr">{c.identifiers}</caption>
            <thead>
              <tr>
                <th>{c.idType}</th>
                <th>{c.idValue}</th>
                <th>{c.idStore}</th>
                {edit ? (
                  <th>
                    <span className="d-sr">{t("catalog.identifier.col.actions")}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {product.identifiers.map((i) => (
                <tr key={identifierKey(i)}>
                  <td>{c.idTypeLabel(i.identifierType)}</td>
                  <td>
                    <bdi dir="ltr" className="d-mono">
                      {i.value}
                    </bdi>
                    {/* Two external POS ids may share a value: the source tells them apart. */}
                    {i.sourceSystem ? (
                      <span className="d-muted">
                        {" "}
                        (<bdi dir="ltr">{i.sourceSystem}</bdi>)
                      </span>
                    ) : null}
                  </td>
                  <td className="d-prod-wrap">
                    {i.storeId ? <bdi>{storeName(i.storeId)}</bdi> : c.tenantWide}
                  </td>
                  {edit ? (
                    <td className="d-prod-rowact">
                      <RetireCode
                        c={c}
                        identifier={i}
                        productId={product.summary.productId}
                        tenantId={edit.tenantId}
                        storeLabel={i.storeId ? storeName(i.storeId) : c.tenantWide}
                        reload={edit.reload}
                        onRetired={edit.onRetired}
                      />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      )}
    </Panel>
  );
}

/**
 * RT-1740 (S2) the page's store values summary: which store sets which of its own values, and the
 * opener of the view-only drawer that shows them beside the organization value. Everything comes
 * from the one detail read already on screen.
 */
function StoreValues({
  c,
  stores,
  storeName,
  writable,
  onOpen,
}: Readonly<{
  c: ProductsCopy;
  stores: readonly StoreDeviations[];
  storeName: StoreName;
  writable: boolean;
  onOpen: () => void;
}>) {
  const opener =
    stores.length > 0 || writable ? (
      <button
        type="button"
        id={STORE_VALUES_OPENER}
        className="d-btn d-btn--sm"
        aria-haspopup="dialog"
        onClick={onOpen}
      >
        {c.storeValuesOpen}
      </button>
    ) : null;
  return (
    <Panel id={STORE_VALUES_HEADING} title={c.storeValues} aside={opener}>
      {stores.length === 0 ? (
        <p className="d-muted d-prod-pad">{c.noOverrides}</p>
      ) : (
        <ul className="d-lines d-prod-pad d-prod-storelist">
          {stores.map((s) => (
            <li key={s.storeId}>
              <span>
                <bdi>{storeName(s.storeId)}</bdi>
              </span>
              <span className="d-muted">
                {s.deviations.length === 0
                  ? c.setsNothing
                  : c.storeValuesSets(s.deviations.map((d) => fieldLabel(c, d.field)))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function ClassicActions({
  c,
  links,
  storeName,
}: Readonly<{ c: ProductsCopy; links: Array<[string, ProductLinkKey]>; storeName: string }>) {
  if (links.length === 0) return null;
  return (
    <nav aria-label={c.pageClassic}>
      <ClassicLinks
        className="d-prod-actions"
        label={c.pageClassic}
        links={links.map(([to]) => [to, c.linkStock(storeName)])}
      />
    </nav>
  );
}

/** Store values editing on the page (RT-1741 S3b); null for a person who may not set them. */
interface StoreEditCtx {
  writable: boolean;
  tenantId: string;
  draft: DraftRef;
  reload: () => Promise<CatalogProductDetail | undefined>;
  note: (text: string) => void;
}

/** What the sections need beyond the product: the scope, the panel, store values editing. */
interface SectionCtx {
  scope: CatalogScope;
  panel: ReturnType<typeof usePanel>;
  storeEdit: StoreEditCtx | null;
  codeEdit: CodeEditCtx | null;
  onPrice: (() => void) | null;
}

const PANEL_FOCUS: PanelFocus = {
  [STORE_VALUES_VALUE]: { opener: STORE_VALUES_OPENER, fallback: STORE_VALUES_HEADING },
  [EDIT_VALUE]: { opener: EDIT_OPENER, fallback: PAGE_TITLE },
  [PRICE_VALUE]: { opener: PRICE_OPENER, fallback: PAGE_TITLE },
  [CODES_VALUE]: { opener: CODES_OPENER, fallback: CODES_HEADING },
};

/** RT-1757 the level panels (`level-tenant`, `level-store:<id>`) are looked up on demand. */
const PAGE_FOCUS = withLevelFocus(PANEL_FOCUS);

/** Edit and Retire, owner and tenant admin only, on a product that is not retired. */
function PageActions({
  c,
  product,
  tenantId,
  reload,
  onEdit,
  onRetired,
}: Readonly<{
  c: ProductsCopy;
  product: CatalogProductDetail;
  tenantId: string;
  reload: () => Promise<CatalogProductDetail | undefined>;
  onEdit: () => void;
  onRetired: () => void;
}>) {
  return (
    <fieldset className="d-group d-prod-headacts" aria-label={c.pageActions}>
      <Button id={EDIT_OPENER} aria-haspopup="dialog" onClick={onEdit}>
        {c.editProduct}
      </Button>
      <RetireAction
        c={c}
        product={product}
        tenantId={tenantId}
        reload={reload}
        onRetired={onRetired}
      />
    </fieldset>
  );
}

/** The drawer's editing side: each store's form, kept in the page's draft. */
function storeEditing(
  c: ProductsCopy,
  product: CatalogProductDetail,
  ctx: SectionCtx,
  guard: StoreEditing["guard"],
): StoreEditing | null {
  const edit = ctx.storeEdit;
  if (!edit) return null;
  return {
    writable: edit.writable,
    initial: editingStoreOf(edit.draft, STORE_VALUES_VALUE),
    guard,
    render: (storeId, storeName, done) => (
      <StoreEditor
        key={storeId.toLowerCase()}
        c={c}
        product={product}
        storeId={storeId}
        storeName={storeName}
        mayCreate={ctx.scope.activeStoreId?.toLowerCase() === storeId.toLowerCase()}
        role={ctx.scope.role}
        tenantId={edit.tenantId}
        draft={edit.draft}
        panel={STORE_VALUES_VALUE}
        reload={edit.reload}
        guard={guard}
        closePanel={ctx.panel.close}
        onDone={(note) => {
          if (note) edit.note(note);
          done();
        }}
      />
    ),
  };
}

function Sections({
  c,
  product,
  storeName,
  ctx,
}: Readonly<{
  c: ProductsCopy;
  product: CatalogProductDetail;
  storeName: StoreName;
  ctx: SectionCtx;
}>) {
  const open = ctx.panel.panel === STORE_VALUES_VALUE;
  const guard = useRef<((then: () => void) => void) | null>(null);
  const stores = orderStores(
    storeDeviations(product.storeOverrides, product.summary),
    ctx.scope.activeStoreId,
  );
  return (
    <>
      <Facts c={c} product={product} onPrice={ctx.onPrice} />
      <TrackingSection
        c={c}
        tenantId={ctx.scope.tenantId}
        memberRole={ctx.scope.role}
        productId={product.summary.productId}
      />
      <Identifiers c={c} product={product} storeName={storeName} edit={ctx.codeEdit} />
      <StoreValues
        c={c}
        stores={stores}
        storeName={storeName}
        writable={ctx.storeEdit?.writable === true}
        onOpen={() => ctx.panel.open(STORE_VALUES_VALUE)}
      />
      {open ? (
        <StoreValuesDrawer
          c={c}
          productName={product.summary.name}
          stores={stores}
          activeStoreId={ctx.scope.activeStoreId}
          storeName={storeName}
          editing={storeEditing(c, product, ctx, guard)}
          onClose={ctx.panel.close}
        />
      ) : null}
    </>
  );
}

type NameRows = ReadonlyArray<readonly [string, string]>;

/**
 * Reads the shell's store list, mounted only when the product names a store, and hands the names
 * up. It sits beside the sections (never around them), so the sections and an open drawer keep
 * their state when the first store value or store code appears or the last one goes.
 */
function StoreNames({ onRows }: Readonly<{ onRows: (rows: NameRows) => void }>) {
  const { adapter } = useShell();
  const rows = adapter.useStores().rows;
  const key = rows.map((r) => `${r.id}\u0000${r.name ?? ""}`).join("\u0001");
  const latest = useRef(onRows);
  latest.current = onRows;
  useEffect(() => {
    latest.current(
      key === "" ? [] : key.split("\u0001").map((x) => x.split("\u0000") as [string, string]),
    );
  }, [key]);
  return null;
}

/** A store's name from the shell's list, else the fallback label. */
const namedBy =
  (rows: NameRows, fallback: StoreName): StoreName =>
  (id) => {
    const row = rows.find(([rid, name]) => rid.toLowerCase() === id.toLowerCase() && name !== "");
    return row?.[1] ?? fallback(id);
  };

/** Which forms this person may open, and so which panels a form brought back by Back renders in. */
function formPanels(scope: CatalogScope, storeAccess: ReturnType<typeof useStoreAccess>) {
  const { tenantId } = scope;
  const catalog = tenantId !== null && canWriteCatalog(scope.role);
  const stores = tenantId !== null && canWriteOverrides(scope.role);
  const price = tenantId !== null && canSetProductPrice(scope.role, storeAccess);
  return {
    tenantId,
    catalog,
    stores,
    price,
    renders: (value: string): boolean =>
      ((value === EDIT_VALUE || value === CODES_VALUE) && catalog) ||
      (value === PRICE_VALUE && price) ||
      (value === STORE_VALUES_VALUE && stores),
  };
}

/** Codes editing: opening the add sheet, and after a retire the toast and focus (the row is gone). */
function useCodeEdit(
  reload: CodeEditCtx["reload"],
  onAdd: () => void,
  note: (text: string) => void,
): (tenantId: string) => CodeEditCtx {
  const t = useT();
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    if (focusTick === 0) return;
    (document.getElementById(CODES_OPENER) ?? document.getElementById(CODES_HEADING))?.focus();
  }, [focusTick]);
  return (tenantId) => ({
    tenantId,
    reload,
    onAdd,
    onRetired: () => {
      note(t("catalog.identifier.retiredDone"));
      setFocusTick((n) => n + 1);
    },
  });
}

/** The product (or its levels) names a store, so the shell's store list is read for names. */
const namesAStore = (product: CatalogProductDetail, levels: LevelPanels): boolean =>
  product.storeOverrides.length > 0 ||
  product.identifiers.some((i) => i.storeId !== null) ||
  (levels.state.levels?.storeLevels.length ?? 0) > 0;

/** What the page says when a level sheet's write is over. */
function levelDoneText(
  t: ReturnType<typeof useT>,
  outcome: LevelOutcome,
  storeId: string | null,
  storeName: StoreName,
): string {
  if (outcome === "gone") return t("catalog.stockLevels.gone");
  if (storeId === null) {
    return t(
      outcome === "saved" ? "catalog.stockLevels.tenantSaved" : "catalog.stockLevels.tenantRemoved",
    );
  }
  return t(
    outcome === "saved" ? "catalog.stockLevels.storeSaved" : "catalog.stockLevels.storeRemoved",
    { store: storeName(storeId) },
  );
}

/**
 * The level the open panel names, as the server spells it, or null. A sheet already open (its draft)
 * stays when the product turns out retired; it says so and locks. The store is checked once, before
 * the sheet first shows: a re-read that no longer lists it (someone removed that level meanwhile)
 * must not close an open sheet with what was typed. That is kept only while the sheet's draft lives,
 * so a sheet opened again later is checked afresh. A link to a store the read does not list (and not
 * the active store) offers nothing: it closes.
 */
function useLevelTarget(
  value: string | null,
  levels: LevelPanels,
  draft: DraftRef,
  close: () => void,
): LevelTarget | null {
  const read = levels.state.levels;
  const allowed = value !== null && (levels.mayOpen(value) || draft.current?.panel === value);
  const named = allowed ? levelTargetOf(value) : null;
  const resolved = named && read ? levels.resolve(named, read) : null;
  const shown = useRef<{ value: string; target: LevelTarget } | null>(null);
  if (resolved && value) shown.current = { value, target: resolved };
  if (!value) shown.current = null;
  const kept =
    shown.current?.value === value && draft.current?.panel === value ? shown.current.target : null;
  const target = resolved ?? kept;
  const unknown = named !== null && read !== undefined && target === null;
  // `close` is a new function each render: read the latest, so the effect runs once per unknown.
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!unknown) return;
    draft.current = null;
    closeRef.current();
  }, [unknown, draft]);
  return target;
}

/**
 * RT-1757 the open level sheet, if any: on a level panel this person may hold, once the levels are
 * read. A sheet already open stays when the product turns out retired; the write says so and locks.
 */
function LevelSlot({
  c,
  scope,
  product,
  levels,
  panel,
  draft,
  storeName,
  note,
}: Readonly<{
  c: ProductsCopy;
  scope: CatalogScope;
  product: CatalogProductDetail;
  levels: LevelPanels;
  panel: ReturnType<typeof usePanel>;
  draft: DraftRef;
  storeName: StoreName;
  note: (text: string) => void;
}>) {
  const t = useT();
  const value = panel.panel;
  const read = levels.state.levels;
  const target = useLevelTarget(value, levels, draft, panel.close);
  if (!value || !target || !read || !scope.tenantId || !levels.renders(value)) return null;
  const storeId = target.kind === "store" ? target.storeId : null;
  return (
    <LevelSheet
      key={levelPanelOf(target)}
      c={c}
      target={target}
      levels={read}
      storeName={storeId ? storeName(storeId) : ""}
      tenantId={scope.tenantId}
      activeStoreId={scope.activeStoreId}
      productName={product.summary.name}
      reload={levels.state.reload}
      draft={draft}
      panel={value}
      onClose={panel.close}
      onDone={(outcome) => {
        note(levelDoneText(t, outcome, storeId, storeName));
        panel.close();
      }}
    />
  );
}

/** The open form sheet of the product itself, if any: its details, its price or a new code. */
function FormSlots({
  c,
  product,
  tenantId,
  mayPrice,
  sheetOpen,
  reload,
  draft,
  onClose,
  onDone,
}: Readonly<{
  c: ProductsCopy;
  product: CatalogProductDetail;
  tenantId: string;
  mayPrice: boolean;
  sheetOpen: (value: string) => boolean;
  reload: () => Promise<CatalogProductDetail | undefined>;
  draft: DraftRef;
  onClose: () => void;
  /** Saved: what the page says before it closes the panel. */
  onDone: (text: string) => void;
}>) {
  const t = useT();
  const shared = { c, tenantId, draft, onClose };
  if (sheetOpen(EDIT_VALUE)) {
    return (
      <EditSheet
        {...shared}
        product={product}
        reload={reload}
        panel={EDIT_VALUE}
        onSaved={() => onDone(c.saved)}
      />
    );
  }
  if (mayPrice && sheetOpen(PRICE_VALUE)) {
    return (
      <PriceSheet
        {...shared}
        product={product}
        reload={reload}
        panel={PRICE_VALUE}
        onSaved={() => onDone(t("catalog.price.saved"))}
      />
    );
  }
  if (!sheetOpen(CODES_VALUE)) return null;
  return (
    <AddCodeSheet
      {...shared}
      productId={product.summary.productId}
      productName={product.summary.name}
      panel={CODES_VALUE}
      onAdded={() => onDone(t("catalog.identifier.added"))}
    />
  );
}

function Loaded({
  c,
  scope,
  product,
  reload,
}: Readonly<{
  c: ProductsCopy;
  scope: CatalogScope;
  product: CatalogProductDetail;
  reload: () => Promise<CatalogProductDetail | undefined>;
}>) {
  const { adapter } = useShell();
  const s = product.summary;
  const retired = s.status === "retired";
  const forms = formPanels(scope, useStoreAccess());
  const canEdit = forms.catalog;
  const writer = canEdit && !retired;
  const levels = useLevelPanels(
    scope.tenantId,
    scope.role,
    scope.activeStoreId,
    s.productId,
    retired,
  );
  // A linked panel gets its own history entry only when it will show (RT-1744).
  const panel = usePanel(
    PAGE_FOCUS,
    (v) => v === STORE_VALUES_VALUE || (writer && forms.renders(v)) || levels.mayOpen(v),
  );
  const draft = usePanelDraft(panel, (v) => forms.renders(v) || levels.renders(v));
  const [toast, setToast] = useState<ToastNote | null>(null);
  const clearToast = useCallback(() => setToast(null), []);
  const note = (text: string) => setToast((t) => ({ text, seq: (t?.seq ?? 0) + 1 }));
  // An open sheet stays open when a write or Reload finds the product retired: it says so and locks.
  const sheetOpen = (value: string) =>
    canEdit && panel.panel === value && (!retired || draft.current?.panel === value);
  const codes = useCodeEdit(reload, () => panel.open(CODES_VALUE), note);
  const fallback: StoreName = (id) =>
    c.storeLabel(id === scope.activeStoreId ? scope.activeStoreName : null, id);
  const [nameRows, setNameRows] = useState<NameRows>([]);
  const storeName = namedBy(nameRows, fallback);
  const namesStores = namesAStore(product, levels);
  const links = productLinks({
    role: scope.role,
    productId: s.productId,
    storeId: scope.activeStoreId,
    allowed: adapter.allowedPaths,
  });
  const ctx: SectionCtx = {
    scope,
    panel,
    storeEdit:
      forms.tenantId && forms.stores
        ? { writable: !retired, tenantId: forms.tenantId, draft, reload, note }
        : null,
    codeEdit: forms.tenantId && writer ? codes(forms.tenantId) : null,
    onPrice: writer && forms.price ? () => panel.open(PRICE_VALUE) : null,
  };
  const onRetired = () => {
    note(c.retiredToast);
    // The actions are gone: the page title (with the retired banner under it) takes focus.
    const title = document.getElementById(PAGE_TITLE);
    title?.focus({ preventScroll: true });
  };
  return (
    <>
      <div className="d-wshead d-prod-pagehead">
        <div>
          <h1 id={PAGE_TITLE} tabIndex={-1}>
            <bdi dir="auto">{s.name}</bdi>
          </h1>
          <div className="sub">
            <StatusPill c={c} status={s.status} />
          </div>
        </div>
        {writer && scope.tenantId ? (
          <PageActions
            c={c}
            product={product}
            tenantId={scope.tenantId}
            reload={reload}
            onEdit={() => panel.open(EDIT_VALUE)}
            onRetired={onRetired}
          />
        ) : null}
      </div>
      {retired ? (
        <output className="d-linebanner">
          <Ic name="info" />
          <span>{c.retiredBanner}</span>
        </output>
      ) : null}
      <ClassicActions c={c} links={links} storeName={fallback(scope.activeStoreId ?? "")} />
      {namesStores ? <StoreNames onRows={setNameRows} /> : null}
      <Sections c={c} product={product} storeName={storeName} ctx={ctx} />
      <StockLevelsSection
        c={c}
        panels={levels}
        activeStoreId={scope.activeStoreId}
        retired={retired}
        storeName={storeName}
        onOpen={(target) => panel.open(levelPanelOf(target))}
      />
      <LevelSlot
        c={c}
        scope={scope}
        product={product}
        levels={levels}
        panel={panel}
        draft={draft}
        storeName={storeName}
        note={note}
      />
      {scope.tenantId ? (
        <FormSlots
          c={c}
          product={product}
          tenantId={scope.tenantId}
          mayPrice={forms.price}
          sheetOpen={sheetOpen}
          reload={reload}
          draft={draft}
          onClose={panel.close}
          onDone={(text) => {
            note(text);
            panel.close();
          }}
        />
      ) : null}
      <SavedToast note={toast} onDone={clearToast} />
    </>
  );
}

export function ProductPage({ c, scope, productId }: Readonly<Props>): React.JSX.Element {
  const read = useCatalogProduct(scope.tenantId, productId);
  let body: React.ReactNode;
  if (productId === null) {
    body = <Message title={c.notAvailableTitle} body={c.notAvailableBody} />;
  } else if (read.isLoading) {
    body = <Loading c={c} height={360} />;
  } else if (read.product && read.error?.kind !== "not-found") {
    // A failed re-read (Reload after a stale write) keeps the product on screen: the form says so.
    body = (
      <Loaded key={productId} c={c} scope={scope} product={read.product} reload={read.reload} />
    );
  } else if (read.error) {
    body = <FailureView c={c} failure={read.error} retry={read.retry} />;
  } else {
    body = null;
  }
  // The loaded page is headed by the product's name; every other state by the workspace's.
  const named =
    productId !== null && read.product !== undefined && read.error?.kind !== "not-found";
  return (
    <div className="d-stack">
      <BackLink c={c} />
      {named ? null : (
        <div className="d-wshead">
          <h1>{c.title}</h1>
        </div>
      )}
      {body}
    </div>
  );
}
