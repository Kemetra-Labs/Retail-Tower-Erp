import { buildListQuery, defaultFilters } from "@/catalog-core/catalogLogic";
import {
  type CatalogListState,
  type CatalogScope,
  useCatalogList,
} from "@/catalog-core/useCatalog";
import type { CatalogProduct } from "@/lib/catalog-queries";
import { usePrintInPlace } from "@/lib/codeHandoff";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { timeLabel } from "../today/format";
import { Panel } from "../today/parts";
import { Segmented } from "../ui";
import { LoadMoreButton } from "../workspace";
import { LabelPages } from "./LabelSheet";
import type { ProductsCopy } from "./copy";
import { type LabelsCopy, useLabelsCopy } from "./labelsCopy";
import {
  type Chosen,
  type LayoutId,
  MAX_COPIES,
  MAX_PRODUCTS,
  type Sheet,
  clampCopies,
  isStale,
} from "./labelsLogic";
import { LabelsReadError, readSheet } from "./labelsRead";
import { rowCode, rowPrice } from "./logic";
import { FailureView, Loading, Message, PriceCell } from "./parts";

/**
 * RTV-160 shelf labels of one store: find products, choose how many labels of each, preview, print
 * through the browser. The preview reads every chosen product again (`labelsRead`), and any change
 * to the choice drops it, so what is printed is what was read and shown.
 */

interface Props {
  c: ProductsCopy;
  scope: CatalogScope;
  scopeName: string;
}

function Row({
  c,
  l,
  product,
  chosen,
  full,
  add,
}: Readonly<{
  c: ProductsCopy;
  l: LabelsCopy;
  product: CatalogProduct;
  chosen: boolean;
  full: boolean;
  add: (p: CatalogProduct) => void;
}>) {
  const price = rowPrice(product, true);
  const code = rowCode({ primarySku: null, primaryBarcode: product.primaryBarcode });
  return (
    <tr>
      <td className="em d-prod-name">
        <bdi dir="auto">{product.name}</bdi>
      </td>
      <td className="d-hide-sm">
        {code.kind === "none" ? (
          <span className="d-muted">{c.noCode}</span>
        ) : (
          <bdi dir="ltr" className="d-mono">
            {code.value}
          </bdi>
        )}
      </td>
      <PriceCell c={c} price={price} />
      <td className="r">
        <button
          type="button"
          className="d-btn d-btn--sm"
          aria-label={l.addName(product.name)}
          disabled={chosen || full}
          onClick={() => add(product)}
        >
          {chosen ? l.added : l.add}
        </button>
      </td>
    </tr>
  );
}

function Results({
  c,
  l,
  list,
  chosen,
  add,
}: Readonly<{
  c: ProductsCopy;
  l: LabelsCopy;
  list: CatalogListState;
  chosen: readonly Chosen[];
  add: (p: CatalogProduct) => void;
}>) {
  if (list.isLoading) return <Loading c={c} height={240} />;
  if (list.error) return <FailureView c={c} failure={list.error} retry={list.retry} />;
  if (list.rows.length === 0 && list.ended) {
    return <Message title={c.filteredEmptyTitle} body={c.filteredEmptyBody} />;
  }
  const ids = new Set(chosen.map((x) => x.product.productId));
  return (
    <Panel id="d-label-find-h" title={l.results}>
      <table className="d-table d-prod-table">
        <caption className="d-sr">{l.results}</caption>
        <thead>
          <tr>
            <th>{c.product}</th>
            <th className="d-hide-sm">{c.barcode}</th>
            <th className="r">{c.storePrice}</th>
            <th>
              <span className="d-sr">{l.add}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {list.rows.map((p) => (
            <Row
              key={p.productId}
              c={c}
              l={l}
              product={p}
              chosen={ids.has(p.productId)}
              full={chosen.length >= MAX_PRODUCTS}
              add={add}
            />
          ))}
        </tbody>
      </table>
      {list.inlineError ? (
        <p className="d-tfoot d-prod-inline" role="alert">
          <span>{c.nextFailed}</span>
          <button type="button" className="d-btn d-btn--sm" onClick={list.retry}>
            {c.retry}
          </button>
        </p>
      ) : list.hasMore ? (
        <div className="d-tfoot">
          <LoadMoreButton
            busy={list.isFetchingNextPage}
            onLoad={list.loadMore}
            label={c.loadMore}
            busyLabel={c.loadingMore}
          />
        </div>
      ) : null}
    </Panel>
  );
}

function ChosenList({
  l,
  chosen,
  change,
}: Readonly<{ l: LabelsCopy; chosen: readonly Chosen[]; change: (next: Chosen[]) => void }>) {
  if (chosen.length === 0) return <p className="d-muted d-label-pad">{l.chosenEmpty}</p>;
  return (
    <ul className="d-label-chosen">
      {chosen.map(({ product, copies }) => (
        <li key={product.productId}>
          <bdi dir="auto">{product.name}</bdi>
          <label className="d-input d-label-copies">
            <span className="d-sr">{l.copiesOf(product.name)}</span>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_COPIES}
              value={copies}
              onChange={(e) =>
                change(
                  chosen.map((x) =>
                    x.product.productId === product.productId
                      ? { product, copies: clampCopies(e.target.valueAsNumber) }
                      : x,
                  ),
                )
              }
            />
          </label>
          <button
            type="button"
            className="d-btn d-btn--text d-btn--sm"
            aria-label={l.removeName(product.name)}
            onClick={() => change(chosen.filter((x) => x.product.productId !== product.productId))}
          >
            {l.remove}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Preview({
  l,
  sheet,
  layout,
  rows,
}: Readonly<{
  l: LabelsCopy;
  sheet: Sheet;
  layout: LayoutId;
  rows: readonly CatalogProduct[];
}>) {
  const { printing, print } = usePrintInPlace();
  // Set when Print found the preview too old; a changed price on screen is seen as it renders.
  const [expired, setExpired] = useState<Sheet | null>(null);
  const [seen] = useState(rows);
  const stale = expired === sheet || isStale(sheet, seen, rows, sheet.readAt);
  const count = sheet.labels.reduce((n, x) => n + x.copies, 0);
  return (
    <Panel id="d-label-preview-h" title={l.previewTitle(count)}>
      <div className="d-label-pad">
        <p className="d-muted">{l.priceReadAt(timeLabel(sheet.readAt))}</p>
        {sheet.skipped.length > 0 ? (
          <div role="alert">
            <h3>{l.skippedTitle}</h3>
            <ul>
              {sheet.skipped.map((s) => (
                <li key={s.productId}>
                  <bdi dir="auto">{s.name}</bdi>: {l.reasons[s.reason]}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {stale ? <p role="alert">{l.stale}</p> : null}
        {stale ? null : count === 0 ? (
          <p>{l.nothing}</p>
        ) : (
          <>
            <p className="d-muted">{l.printHint}</p>
            <button
              type="button"
              className="d-btn d-btn--primary"
              onClick={() => {
                if (isStale(sheet, seen, rows, Date.now())) setExpired(sheet);
                else print();
              }}
            >
              {l.print}
            </button>
            <div className="d-label-screen">
              <LabelPages labels={sheet.labels} layout={layout} />
            </div>
          </>
        )}
      </div>
      {printing
        ? createPortal(
            <section className="d-label-print" data-ui="vnext" aria-hidden="true">
              <LabelPages labels={sheet.labels} layout={layout} />
            </section>,
            document.body,
          )
        : null}
    </Panel>
  );
}

function StoreLabels({
  c,
  scope,
  store,
}: Readonly<{ c: ProductsCopy; scope: CatalogScope; store: string }>) {
  const l = useLabelsCopy();
  const storeId = scope.activeStoreId as string;
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<Chosen[]>([]);
  const [layout, setLayout] = useState<LayoutId>("a4");
  const list = useCatalogList(scope, buildListQuery({ ...defaultFilters(), q }, storeId));
  const read = useMutation({ mutationFn: (items: Chosen[]) => readSheet(items, storeId) });

  const change = (next: Chosen[]) => {
    read.reset();
    setChosen(next);
  };

  return (
    <div className="d-stack" data-dirty-guard="off">
      <p className="d-muted">{l.intro(store)}</p>
      <section className="d-panel d-prod-filters">
        <form
          className="d-prod-search"
          // A search is not unsaved work for the shell's leave guard (RT-1809).
          data-dirty-guard="off"
          onSubmit={(e) => {
            e.preventDefault();
            const v = new FormData(e.currentTarget).get("q");
            setQ(typeof v === "string" ? v : "");
          }}
        >
          <label className="d-input d-input--search">
            <span className="d-sr">{c.search}</span>
            <input name="q" type="search" placeholder={c.search} dir="auto" maxLength={100} />
          </label>
          <button type="submit" className="d-btn d-btn--sm">
            {c.searchGo}
          </button>
        </form>
      </section>
      <Results
        c={c}
        l={l}
        list={list}
        chosen={chosen}
        add={(product) => change([...chosen, { product, copies: 1 }])}
      />
      <Panel id="d-label-chosen-h" title={l.chosen}>
        <ChosenList l={l} chosen={chosen} change={change} />
        {chosen.length >= MAX_PRODUCTS ? (
          <p className="d-muted d-label-pad">{l.full(MAX_PRODUCTS)}</p>
        ) : null}
        <div className="d-label-actions">
          <Segmented
            label={l.layout}
            value={layout}
            options={[
              { value: "a4" as const, label: l.layoutA4 },
              { value: "roll" as const, label: l.layoutRoll },
            ]}
            onChange={setLayout}
          />
          <button
            type="button"
            className="d-btn d-btn--primary"
            disabled={chosen.length === 0 || read.isPending}
            onClick={() => read.mutate(chosen)}
          >
            {read.isPending ? l.reading : l.preview}
          </button>
        </div>
        {read.isError ? (
          <p className="d-label-pad" role="alert">
            {l.readFailed}
            {read.error instanceof LabelsReadError && read.error.requestId ? (
              <>
                {" "}
                <bdi className="d-mono">{read.error.requestId}</bdi>
              </>
            ) : null}
          </p>
        ) : null}
      </Panel>
      {read.data ? (
        <Preview key={read.submittedAt} l={l} sheet={read.data} layout={layout} rows={list.rows} />
      ) : null}
    </div>
  );
}

export function Labels({ c, scope, scopeName }: Readonly<Props>): React.JSX.Element {
  const l = useLabelsCopy();
  if (!scope.activeStoreId) return <Message title={l.pickStoreTitle} body={l.pickStoreBody} />;
  // A store change starts over: a choice and a preview never cross stores.
  return <StoreLabels key={scope.activeStoreId} c={c} scope={scope} store={scopeName} />;
}
