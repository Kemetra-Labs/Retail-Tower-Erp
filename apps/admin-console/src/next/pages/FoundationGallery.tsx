import { useEffect, useMemo, useState } from "react";
import { useCopy } from "../copy";
import { FilterBar, FilterChip, ScopeChip, SearchBox } from "../filters";
import { type Column, DataTable, type SortDir } from "../table";
import {
  Button,
  Check,
  ConfirmDialog,
  EmptyState,
  Field,
  IconButton,
  Note,
  Num,
  Pill,
  Segmented,
  Skeleton,
  Switch,
  TextInput,
} from "../ui";

/**
 * RT-1717: the component library page (`/next/components`), the foundation the workspaces build on.
 * It is the evidence surface for the UI foundation: every state is a live component, not a picture.
 */
function Section({
  id,
  title,
  children,
}: Readonly<{ id: string; title: string; children: React.ReactNode }>): React.JSX.Element {
  return (
    <section className="d-panel" aria-labelledby={id} style={{ marginBlockEnd: "var(--d-5)" }}>
      <div className="d-panel__h">
        <h2 id={id}>{title}</h2>
      </div>
      <div
        style={{
          padding: "0 var(--d-5) var(--d-5)",
          display: "flex",
          flexWrap: "wrap",
          gap: "var(--d-3)",
          alignItems: "center",
        }}
      >
        {children}
      </div>
    </section>
  );
}

type Posting = "ok" | "warn" | "crit";
interface Receipt {
  id: string;
  store: "sNasr" | "sMaadi";
  pay: "cash" | "card";
  posting: Posting;
  total: number;
}

/** Synthetic rows: the gallery shows components, never tenant data. */
const RECEIPTS: readonly Receipt[] = [
  { id: "R-10412", store: "sNasr", pay: "cash", posting: "ok", total: 1284.5 },
  { id: "R-10413", store: "sMaadi", pay: "card", posting: "crit", total: 342 },
  { id: "R-10414", store: "sNasr", pay: "card", posting: "warn", total: 87.25 },
  { id: "R-10415", store: "sMaadi", pay: "cash", posting: "ok", total: 2310.75 },
  { id: "R-10416", store: "sNasr", pay: "cash", posting: "crit", total: 540 },
];
const money = (n: number): string => n.toLocaleString("en-US", { minimumFractionDigits: 2 });

function TablesAndFilters(): React.JSX.Element {
  const c = useCopy();
  const [query, setQuery] = useState("");
  const [posting, setPosting] = useState<string | null>("crit");
  const [pay, setPay] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: string; dir: SortDir }>({ key: "id", dir: "asc" });
  const [selected, setSelected] = useState<string | null>("R-10413");
  const pill = { ok: c.sPillOk, warn: c.sPillWarn, crit: c.sPillCrit } as const;
  const payName = { cash: c.optCash, card: c.optCard } as const;

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const kept = RECEIPTS.filter(
      (r) =>
        (!posting || r.posting === posting) &&
        (!pay || r.pay === pay) &&
        (!q || r.id.toLowerCase().includes(q) || money(r.total).includes(q)),
    );
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...kept].sort((a, b) =>
      sort.key === "total" ? (a.total - b.total) * dir : a.id.localeCompare(b.id) * dir,
    );
  }, [query, posting, pay, sort]);

  const count = (f: (r: Receipt) => boolean): number => RECEIPTS.filter(f).length;
  const columns: Column<Receipt>[] = [
    {
      key: "id",
      header: c.colReceipt,
      sortable: true,
      primary: true,
      cell: (r) => <span className="d-num">{r.id}</span>,
      total: c.totalLabel,
    },
    { key: "store", header: c.colStore, cell: (r) => <bdi>{c[r.store]}</bdi> },
    { key: "pay", header: c.colPayment, cell: (r) => payName[r.pay] },
    {
      key: "posting",
      header: c.colPosting,
      cell: (r) => <Pill kind={r.posting}>{pill[r.posting]}</Pill>,
    },
    {
      key: "total",
      header: c.colTotal,
      unit: c.unitEgp,
      align: "end",
      sortable: true,
      emphasis: true,
      cell: (r) => <Num>{money(r.total)}</Num>,
      total: <Num>{money(rows.reduce((s, r) => s + r.total, 0))}</Num>,
    },
  ];
  const clearAll = (): void => {
    setQuery("");
    setPosting(null);
    setPay(null);
  };
  const empty = (
    <EmptyState
      title={c.noMatchTitle}
      action={
        <Button size="sm" onClick={clearAll}>
          {c.clearFilters}
        </Button>
      }
    >
      {c.noMatchBody}
    </EmptyState>
  );
  const common = { caption: c.tblCaption, rowKey: (r: Receipt) => r.id, sortLabel: c.sortBy };
  return (
    <div style={{ display: "grid", gap: "var(--d-4)", inlineSize: "100%" }}>
      <FilterBar label={c.filtersLabel}>
        <SearchBox label={c.searchReceipts} value={query} onChange={setQuery} />
        <ScopeChip label={c.scopeWord}>{c.sMaadi}</ScopeChip>
        <FilterChip
          label={c.fPosting}
          clearLabel={c.clearOne}
          value={posting}
          onChange={setPosting}
          options={[
            { value: "ok", label: c.sPillOk, count: count((r) => r.posting === "ok") },
            { value: "warn", label: c.sPillWarn, count: count((r) => r.posting === "warn") },
            { value: "crit", label: c.sPillCrit, count: count((r) => r.posting === "crit") },
          ]}
        />
        <FilterChip
          label={c.fPayment}
          clearLabel={c.clearOne}
          value={pay}
          onChange={setPay}
          options={[
            { value: "cash", label: c.optCash, count: count((r) => r.pay === "cash") },
            { value: "card", label: c.optCard, count: count((r) => r.pay === "card") },
          ]}
        />
        <Button variant="text" onClick={clearAll}>
          {c.clearFilters}
        </Button>
      </FilterBar>
      <DataTable
        {...common}
        columns={columns}
        rows={rows}
        sort={sort}
        onSort={(key) =>
          setSort((s) => ({ key, dir: s.key === key && s.dir === "asc" ? "desc" : "asc" }))
        }
        selectedKey={selected}
        onOpen={(r) => setSelected(r.id)}
        totals
        stateNode={rows.length === 0 ? empty : undefined}
      />
      <DataTable {...common} columns={columns} rows={[]} loading loadingLabel={c.tblLoading} />
    </div>
  );
}

export function FoundationGallery(): React.JSX.Element {
  const c = useCopy();
  const [dialog, setDialog] = useState(false);
  const [name, setName] = useState("");
  const [seg, setSeg] = useState<"a" | "b">("a");
  // Same as a workspace page: the document is named (the shell moves focus to the content on a navigation).
  useEffect(() => {
    document.title = `${c.foundation} · ${c.previewTitle}`;
  }, [c.foundation, c.previewTitle]);
  return (
    <>
      <div className="d-wshead">
        <div>
          <h1>{c.foundation}</h1>
          <div className="sub">{c.foundationSub}</div>
        </div>
      </div>
      <Section id="g-buttons" title={c.gButtons}>
        <Button variant="primary">{c.sPrimary}</Button>
        <Button icon="download">{c.sSecondary}</Button>
        <Button variant="quiet">{c.sQuiet}</Button>
        <Button variant="text">{c.sText}</Button>
        <Button variant="danger">{c.sDanger}</Button>
        <Button variant="destructive">{c.sDanger}</Button>
        <Button disabled>{c.sDisabled}</Button>
        <Button size="sm">{c.sSecondary}</Button>
        <Button size="lg" variant="primary">
          {c.sPrimary}
        </Button>
        <IconButton icon="search" label={c.search} variant="secondary" />
      </Section>
      <Section id="g-status" title={c.gStatus}>
        <Pill kind="ok">{c.sPillOk}</Pill>
        <Pill kind="warn">{c.sPillWarn}</Pill>
        <Pill kind="crit">{c.sPillCrit}</Pill>
        <Pill kind="unknown">{c.sPillUnknown}</Pill>
        <Note kind="info">{c.previewBody}</Note>
        <Note kind="crit" title={c.sErrorTitle}>
          {c.sErrorBody}
        </Note>
      </Section>
      <Section id="g-fields" title={c.gFields}>
        {/* A real form: the console's unsaved-work guard watches edited forms inside the shell. */}
        <form
          className="d-fields"
          style={{ inlineSize: "100%" }}
          noValidate
          onSubmit={(e) => e.preventDefault()}
        >
          <Field label={c.sFieldLabel} hint={c.sFieldHelp} required>
            {({ id, describedBy, required }) => (
              <TextInput
                id={id}
                aria-describedby={describedBy}
                aria-required={required || undefined}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <Field label={c.sFieldLabel} error={c.sFieldError} required>
            {({ id, describedBy, invalid, required }) => (
              <TextInput
                id={id}
                aria-describedby={describedBy}
                aria-required={required || undefined}
                invalid={invalid}
                defaultValue=""
              />
            )}
          </Field>
        </form>
        <Check label={c.sFieldLabel} defaultChecked />
        <Switch label={c.theme} />
        <Segmented
          label={c.density}
          value={seg}
          options={[
            { value: "a", label: c.comfy },
            { value: "b", label: c.compact },
          ]}
          onChange={setSeg}
        />
      </Section>
      <Section id="g-filters" title={c.gTables}>
        <TablesAndFilters />
      </Section>
      <Section id="g-overlays" title={c.gOverlays}>
        <Button onClick={() => setDialog(true)}>{c.sOpenDialog}</Button>
        {dialog ? (
          <ConfirmDialog
            title={c.sDialogTitle}
            body={<p>{c.sDialogBody}</p>}
            confirmLabel={c.confirm}
            cancelLabel={c.cancel}
            onConfirm={() => setDialog(false)}
            onCancel={() => setDialog(false)}
          />
        ) : null}
      </Section>
      <Section id="g-states" title={c.gStates}>
        <div style={{ display: "grid", gap: "var(--d-4)", inlineSize: "100%" }}>
          <EmptyState title={c.sEmptyTitle}>{c.sEmptyBody}</EmptyState>
          <EmptyState
            title={c.sErrorTitle}
            action={
              <Button icon="retry" size="sm">
                {c.retry}
              </Button>
            }
          >
            {c.sErrorBody}
          </EmptyState>
          <div style={{ display: "grid", gap: 8 }} aria-busy="true">
            <Skeleton style={{ inlineSize: "60%" }} />
            <Skeleton style={{ inlineSize: "80%" }} />
            <Skeleton style={{ inlineSize: "40%" }} />
          </div>
        </div>
      </Section>
    </>
  );
}
