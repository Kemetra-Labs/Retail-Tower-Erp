import type { CatalogScope } from "@/catalog-core/useCatalog";
import { type MessageKey, useLocale, useT } from "@/i18n";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { SavedToast, useToast } from "../panel/Toast";
import { usePanelDraft } from "../panel/draft";
import { type PanelFocus, usePanel } from "../panel/usePanel";
import { ScrollRegion } from "../table";
import { dateTimeLabel } from "../today/format";
import { Panel } from "../today/parts";
import { Button } from "../ui";
import { CreateNameSheet, RowNameSheet } from "./NameSheet";
import type { ProductsCopy } from "./copy";
import { type NameKind, type NameListRead, type NameRow, rowById } from "./nameKind";
import { filterByName } from "./namesLogic";
import { FailureView, Loading, Message } from "./parts";

/**
 * A view of the Products workspace over a flat list of names: Brands (RT-1743, RT-1734 D1, D6) and
 * Categories (RTV-165). The list is the tenant's whole non-retired set, by name: a search over it is
 * local, and its count is the real count. A name opens the Catalog filtered to it. Those who manage
 * add, rename and (categories) retire in the workspace's side sheet (`?panel`), so Back, unsaved
 * changes and focus behave as on the product page (RT-1744). One read: the list.
 */
interface Props {
  c: ProductsCopy;
  scope: CatalogScope;
  kind: NameKind;
}

const headingOf = (kind: NameKind) => `d-${kind.dom}-h`;
const newOpenerOf = (kind: NameKind) => `d-${kind.dom}-new`;
const renameOpener = (kind: NameKind, id: string) => `d-${kind.dom}-rn-${id}`;
const retireOpener = (kind: NameKind, id: string) => `d-${kind.dom}-rt-${id}`;
const listKey = (kind: NameKind, word: string) => `${kind.ns}.list.${word}` as MessageKey;

interface RowActions {
  rename: (id: string) => void;
  /** Absent when the kind has no retire. */
  retire?: (id: string) => void;
}

function Search({
  c,
  kind,
  query,
  onQuery,
}: Readonly<{ c: ProductsCopy; kind: NameKind; query: string; onQuery: (q: string) => void }>) {
  const label = kind.words(c).search;
  return (
    <form
      className="d-prod-search"
      // A local filter, not unsaved work: the shell's leave guard ignores it.
      data-dirty-guard="off"
      onSubmit={(e) => e.preventDefault()}
    >
      <label className="d-input d-input--search">
        <span className="d-sr">{label}</span>
        <input
          type="search"
          value={query}
          placeholder={label}
          dir="auto"
          autoComplete="off"
          onChange={(e) => onQuery(e.target.value)}
        />
      </label>
      {query === "" ? null : (
        <button type="button" className="d-btn d-btn--text d-btn--sm" onClick={() => onQuery("")}>
          {c.searchClear}
        </button>
      )}
    </form>
  );
}

function Row({
  kind,
  row,
  actions,
}: Readonly<{ kind: NameKind; row: NameRow; actions: RowActions | null }>) {
  const t = useT();
  const locale = useLocale();
  return (
    <tr>
      <td>
        <Link className="d-prod-rowlink" to={kind.productsPath(row.id)}>
          <bdi dir="auto">{row.name}</bdi>
        </Link>
      </td>
      <td className="d-hide-sm">
        <span className="d-tnum">{dateTimeLabel(row.updatedAt, locale)}</span>
      </td>
      {actions ? (
        <td className="d-brands-act">
          <Button
            id={renameOpener(kind, row.id)}
            size="sm"
            variant="quiet"
            aria-label={t(listKey(kind, "renameLabel"), { name: row.name })}
            onClick={() => actions.rename(row.id)}
          >
            {t(listKey(kind, "rename"))}
          </Button>
          {actions.retire ? (
            <Button
              id={retireOpener(kind, row.id)}
              size="sm"
              variant="quiet"
              aria-label={t(listKey(kind, "retireLabel"), { name: row.name })}
              onClick={() => actions.retire?.(row.id)}
            >
              {t(listKey(kind, "retire"))}
            </Button>
          ) : null}
        </td>
      ) : null}
    </tr>
  );
}

function Table({
  c,
  kind,
  shown,
  all,
  actions,
}: Readonly<{
  c: ProductsCopy;
  kind: NameKind;
  shown: readonly NameRow[];
  all: number;
  actions: RowActions | null;
}>) {
  const t = useT();
  const caption = t(listKey(kind, "caption"));
  return (
    <Panel id={headingOf(kind)} title={kind.title(c)}>
      <ScrollRegion caption={caption}>
        <table className="d-table d-prod-table">
          <caption className="d-sr">{caption}</caption>
          <thead>
            <tr>
              <th>{t(listKey(kind, "col.name"))}</th>
              <th className="d-hide-sm">{t(listKey(kind, "col.updated"))}</th>
              {actions ? <th className="d-brands-act">{t(listKey(kind, "col.actions"))}</th> : null}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <Row key={row.id} kind={kind} row={row} actions={actions} />
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      <div className="d-tfoot d-prod-foot">
        <span className="d-muted d-tnum" aria-live="polite">
          {kind.words(c).shown(shown.length, all)}
        </span>
      </div>
    </Panel>
  );
}

/** What the list area shows: a state in words, or the table. */
function Body({
  c,
  kind,
  list,
  query,
  onQuery,
  actions,
}: Readonly<{
  c: ProductsCopy;
  kind: NameKind;
  list: NameListRead;
  query: string;
  onQuery: (q: string) => void;
  actions: RowActions | null;
}>): React.JSX.Element {
  const t = useT();
  const words = kind.words(c);
  if (list.isLoading) return <Loading c={c} height={240} />;
  if (list.failure) return <FailureView c={c} failure={list.failure} retry={list.retry} />;
  if (list.rows.length === 0) {
    return <Message title={words.emptyTitle} body={t(listKey(kind, "empty"))} />;
  }
  const shown = filterByName(list.rows, query);
  if (shown.length === 0) {
    return (
      <Message title={words.noMatchTitle} body={words.noMatchBody}>
        <button type="button" className="d-btn d-btn--sm" onClick={() => onQuery("")}>
          {c.searchClear}
        </button>
      </Message>
    );
  }
  return <Table c={c} kind={kind} shown={shown} all={list.rows.length} actions={actions} />;
}

/**
 * Focus after a sheet closes: its opener (the Add button, the row's button), else the list's
 * heading, else the Add button (a row filtered out of view or just retired). Entries are kept once
 * seen, so a row that left the list still has its fallback.
 */
function useNameFocus(kind: NameKind, rows: readonly NameRow[]): PanelFocus {
  const map = useRef<PanelFocus>({});
  map.current[kind.panels.newValue] = { opener: newOpenerOf(kind), fallback: headingOf(kind) };
  const fallback = newOpenerOf(kind);
  for (const row of rows) {
    // A linked id may differ in case from the list's (it is matched without case).
    for (const id of [row.id, row.id.toLowerCase(), row.id.toUpperCase()]) {
      map.current[kind.panels.renameValue(id)] = { opener: renameOpener(kind, row.id), fallback };
      map.current[kind.panels.retireValue(id)] = { opener: retireOpener(kind, row.id), fallback };
    }
  }
  return map.current;
}

function Sheets({
  c,
  kind,
  tenantId,
  list,
  panel,
  draft,
  note,
}: Readonly<{
  c: ProductsCopy;
  kind: NameKind;
  tenantId: string;
  list: NameListRead;
  panel: ReturnType<typeof usePanel>;
  draft: ReturnType<typeof usePanelDraft>;
  note: (text: string) => void;
}>): React.JSX.Element | null {
  const value = panel.panel;
  const words = kind.words(c);
  const saved = (text: string) => () => {
    note(text);
    panel.close();
  };
  const form = { c, kind, tenantId, draft, onClose: panel.close };
  if (value === kind.panels.newValue) {
    return <CreateNameSheet {...form} panel={value} onSaved={saved(words.created)} />;
  }
  const renameId = kind.panels.renameIdOf(value);
  const rowId = renameId ?? kind.panels.retireIdOf(value);
  if (value === null || rowId === null) return null;
  const action = renameId === null ? "retire" : "rename";
  return (
    <RowNameSheet
      // A new row id is a new form (its own draft and its own snapshot).
      key={value}
      {...form}
      panel={value}
      action={action}
      row={rowById(list.rows, rowId)}
      loading={list.isLoading}
      failed={list.failed}
      retry={list.retry}
      onSaved={saved(action === "rename" ? words.renamed : (words.retired ?? words.renamed))}
    />
  );
}

export function NameList({ c, scope, kind }: Readonly<Props>): React.JSX.Element {
  const t = useT();
  const list = kind.useList(scope.tenantId);
  const manage = kind.useCanManage(scope.role) && scope.tenantId !== null;
  const retires = kind.ns === "categories";
  const [query, setQuery] = useState("");
  // A linked form gets its own history entry only when it will show: by role and form kind, never
  // by whether the list (not read yet) holds the row (RT-1744).
  const shows = (v: string) =>
    manage &&
    (v === kind.panels.newValue ||
      kind.panels.renameIdOf(v) !== null ||
      (retires && kind.panels.retireIdOf(v) !== null));
  const panel = usePanel(useNameFocus(kind, list.rows), shows);
  const draft = usePanelDraft(panel, shows);
  const toast = useToast();

  if (scope.tenantId === null) {
    // The read is not made without a tenant: never shown as an empty list.
    return <Message title={kind.words(c).scopeTitle} body={t(listKey(kind, "scopePrompt"))} />;
  }
  const actions: RowActions | null = manage
    ? {
        rename: (id) => panel.open(kind.panels.renameValue(id)),
        ...(retires ? { retire: (id) => panel.open(kind.panels.retireValue(id)) } : {}),
      }
    : null;
  return (
    <>
      <section className="d-panel d-prod-filters d-brands-bar" aria-label={kind.title(c)}>
        <Search c={c} kind={kind} query={query} onQuery={setQuery} />
        {manage ? (
          <Button
            id={newOpenerOf(kind)}
            variant="primary"
            onClick={() => panel.open(kind.panels.newValue)}
          >
            {t(listKey(kind, "create"))}
          </Button>
        ) : null}
      </section>
      <Body c={c} kind={kind} list={list} query={query} onQuery={setQuery} actions={actions} />
      {panel.panel && shows(panel.panel) ? (
        <Sheets
          c={c}
          kind={kind}
          tenantId={scope.tenantId}
          list={list}
          panel={panel}
          draft={draft}
          note={toast.note}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </>
  );
}
