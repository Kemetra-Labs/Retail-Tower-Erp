import { useT } from "@/i18n";
import type {
  NeedsDecisionReason,
  ItemSetupProduct as Product,
  ItemSetup as Setup,
} from "@/lib/item-setup-queries";
import {
  SETUP_MAX_PRODUCTS,
  SETUP_MAX_UNIT,
  SETUP_STATUSES,
  type SetupFilter,
  cleanUnit,
  isSetupStatus,
  setupFilterOf,
  takesUnit,
} from "@/lib/itemSetupLogic";
import {
  useAskItemSetupAgain,
  useChooseItemSetupUnit,
  useItemSetupProducts,
} from "@/lib/useItemSetup";
import { useRateLimit } from "@/lib/useRateLimit";
import { useState } from "react";
import { Link } from "react-router";
import type { SetParams } from "../panel/useSetParams";
import { FilterSelect } from "../sales/writeParts";
import { Button, Field, Pill, type PillKind, TextInput } from "../ui";
import { type ListSelection, useListSelection } from "../useListSelection";
import { LinkSheet } from "./LinkSheets";
import { cursorOf, linkShown, useLinkWrite } from "./LinkWrites";
import { QueueBody } from "./Queue";
import { OutcomeLine, focusHeading, useFocusHeadingWhenLost } from "./Writes";
import type { BooksCopy } from "./copy";
import { BooksPanel, Mono, When } from "./parts";
import type { SetupCopy } from "./setupCopy";

/**
 * RTV-147 the products of Item setup and where each one stands, with two actions on the selected
 * ones: ask ERPNext again, and choose the unit of a product no stock record has a unit for. A
 * product that has a link cannot be selected: both actions leave it as it is. The selection holds
 * rows on screen only, never "all matching", and a change of filter empties it.
 */

const LIST_H = "d-books-setup-l-h";

const STATUS_PILL: Readonly<Record<Product["status"], PillKind>> = {
  needs_decision: "warn",
  suggested: "info",
  ready: "info",
  waiting: "unknown",
  linked: "ok",
};

const hasLink = (p: Product): boolean => p.status === "linked" || p.status === "suggested";

const reasonGuard =
  (s: SetupCopy) =>
  (value: string): value is NeedsDecisionReason =>
    Object.hasOwn(s.reasons, value);

function Filters({
  s,
  filter,
  setup,
  set,
}: Readonly<{ s: SetupCopy; filter: SetupFilter; setup: Setup | undefined; set: SetParams }>) {
  const known = reasonGuard(s);
  const reasons = (setup?.reasons ?? []).filter((r) => known(r.reason));
  // A reason in the URL that holds no product now stays selectable, so the empty list explains itself.
  const chosen = filter.reason;
  const missing = chosen && !reasons.some((r) => r.reason === chosen);
  return (
    <div className="d-books-filters">
      <FilterSelect
        className="d-books-sel"
        label={s.statusFilter}
        value={filter.status ?? ""}
        onChange={(status) => set({ status: status || null, reason: null })}
        options={[["", s.allStatuses], ...SETUP_STATUSES.map((x) => [x, s.status[x]] as const)]}
      />
      {filter.status === "needs_decision" ? (
        <FilterSelect
          className="d-books-sel"
          label={s.reasonFilter}
          value={chosen ?? ""}
          onChange={(reason) => set({ reason: reason || null })}
          options={[
            ["", s.allReasons],
            ...reasons.map(
              (r) => [r.reason, s.counted(s.reasons[r.reason].title, r.count)] as const,
            ),
            ...(missing ? [[chosen, s.reasons[chosen].title] as const] : []),
          ]}
        />
      ) : null}
    </div>
  );
}

/** What a person does about this product; a reason this build does not know shows its code. */
function Needs({ s, p }: Readonly<{ s: SetupCopy; p: Product }>) {
  if (p.status === "suggested") {
    return (
      <Link className="d-books-runlink" to="/next/books/links?state=suggested">
        {s.confirmLink}
      </Link>
    );
  }
  if (p.reason === null) return <span className="d-muted">{s.nothingNeeded}</span>;
  if (!reasonGuard(s)(p.reason)) {
    return (
      <>
        {s.unknownValue} <Mono value={p.reason} />
      </>
    );
  }
  const reason = s.reasons[p.reason];
  return (
    <div className="d-books-stack">
      <strong>{reason.title}</strong>
      <span>{reason.fix}</span>
    </div>
  );
}

function Items({ s, p }: Readonly<{ s: SetupCopy; p: Product }>) {
  if (p.itemCode) return <Mono value={p.itemCode} />;
  if (p.foundItems.length === 0) return <span className="d-muted">—</span>;
  return (
    <ul className="d-books-pairs">
      {p.foundItems.map((item) => (
        <li key={item.itemCode}>
          <Mono value={item.itemCode} /> <bdi dir="auto">{item.itemName}</bdi>{" "}
          <span className="d-muted">
            ({item.matchedBy.map((m) => s.matchedBy[m] ?? m).join(s.listJoin)})
          </span>
        </li>
      ))}
    </ul>
  );
}

function Units({ s, p }: Readonly<{ s: SetupCopy; p: Product }>) {
  if (p.units.length === 0) return <span className="d-muted">—</span>;
  return (
    <>
      {p.units.map((unit, i) => (
        <span key={unit}>
          {i > 0 ? s.listJoin : null}
          <bdi dir="auto">{unit}</bdi>
        </span>
      ))}
      {takesUnit(p) ? <span className="d-muted"> ({s.chosenHere})</span> : null}
    </>
  );
}

function Check({
  label,
  checked,
  onChange,
}: Readonly<{ label: string; checked: boolean; onChange: (on: boolean) => void }>) {
  return (
    <label className="d-books-hit">
      <input
        type="checkbox"
        checked={checked}
        aria-label={label}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

function ProductRow({
  s,
  p,
  selection,
}: Readonly<{ s: SetupCopy; p: Product; selection: ListSelection }>) {
  return (
    <tr className="d-books-resrow">
      <td className="d-books-check">
        {hasLink(p) ? null : (
          <Check
            label={s.selectRow(p.name)}
            checked={selection.ids.has(p.productId)}
            onChange={(on) => selection.toggle(p.productId, on)}
          />
        )}
      </td>
      <td className="em d-books-resname">
        <bdi dir="auto">{p.name}</bdi>
      </td>
      <td>
        <Pill kind={STATUS_PILL[p.status] ?? "unknown"}>
          {isSetupStatus(p.status) ? s.status[p.status] : s.unknownValue}
        </Pill>
      </td>
      <td className="d-books-meaning">
        <Needs s={s} p={p} />
      </td>
      <td className="d-books-resname">
        <Items s={s} p={p} />
      </td>
      <td>
        <Units s={s} p={p} />
      </td>
      <td className="d-hide-sm">
        <When none="erp.map.setup.never" at={p.checkedAt} />
      </td>
    </tr>
  );
}

function UnitSheet({
  c,
  s,
  products,
  write,
  onSaved,
  onClose,
}: Readonly<{
  c: BooksCopy;
  s: SetupCopy;
  products: readonly Product[];
  write: ReturnType<typeof useUnitWrite>;
  onSaved: () => void;
  onClose: () => void;
}>) {
  const [unit, setUnit] = useState("");
  const [tried, setTried] = useState(false);
  const invalid = tried && cleanUnit(unit) === null;
  return (
    <LinkSheet
      c={c}
      write={write}
      // Nothing holds this Sheet's place in the history: it closes with the view.
      onWrite={() => undefined}
      onSaved={onSaved}
      onClose={onClose}
      title={s.chooseUnitFor(products.length)}
      submit={s.chooseUnit}
      done={s.unitDone}
      initialFocus="input"
      build={() => {
        setTried(true);
        const clean = cleanUnit(unit);
        if (clean === null) return null;
        return { productIds: products.map((p) => p.productId), unit: clean };
      }}
    >
      <>
        <p>{s.chooseUnitBody}</p>
        <Field
          label={s.unitLabel}
          hint={s.unitHint}
          required
          error={invalid ? s.unitError(SETUP_MAX_UNIT) : undefined}
        >
          {(ids) => (
            <TextInput
              id={ids.id}
              aria-describedby={ids.describedBy}
              aria-required="true"
              invalid={ids.invalid}
              dir="auto"
              autoComplete="off"
              value={unit}
              disabled={write.pending}
              onChange={(e) => setUnit(e.target.value)}
            />
          )}
        </Field>
      </>
    </LinkSheet>
  );
}

const useUnitWrite = (tenantId: string) =>
  useLinkWrite("chooseSetupUnit", useChooseItemSetupUnit(tenantId));

function BulkBar({
  c,
  s,
  tenantId,
  off,
  chosen,
  selection,
}: Readonly<{
  c: BooksCopy;
  s: SetupCopy;
  tenantId: string;
  /** Setup is off: a request is recorded, but nothing is asked yet. */
  off: boolean;
  chosen: readonly Product[];
  selection: ListSelection;
}>) {
  const t = useT();
  const waiting = useRateLimit().active;
  const again = useLinkWrite("askSetupAgain", useAskItemSetupAgain(tenantId));
  const unit = useUnitWrite(tenantId);
  // The Sheet keeps the products it was opened for: a save clears the selection behind it.
  const [unitFor, setUnitFor] = useState<readonly Product[] | null>(null);
  useFocusHeadingWhenLost(unitFor !== null, LIST_H);
  const n = chosen.length;
  const over = n > SETUP_MAX_PRODUCTS;
  const idle = n > 0 && !over && !waiting && !again.pending;
  const noUnit = n > 0 && !chosen.every(takesUnit);
  const shown = linkShown(c, t, again, off ? s.askAgainOff : s.askAgainDone);

  async function askAgain(): Promise<void> {
    const outcome = await again.send(chosen.map((p) => p.productId));
    if (!outcome?.ok) return;
    selection.clear();
    // The button that had focus is off with nothing selected.
    focusHeading(LIST_H);
  }

  return (
    <div className="d-books-bulk">
      <div className="d-books-actrow">
        <output className="d-tnum">{n > 0 ? s.selected(n) : s.askAgainNote}</output>
        {n > 0 ? (
          <Button size="sm" variant="text" onClick={selection.clear}>
            {s.clearSelection}
          </Button>
        ) : null}
        <Button
          size="sm"
          disabled={!idle}
          aria-busy={again.pending || undefined}
          onClick={() => void askAgain()}
        >
          {s.askAgain}
        </Button>
        <Button
          size="sm"
          disabled={!idle || noUnit}
          onClick={() => {
            unit.reset();
            setUnitFor(chosen);
          }}
        >
          {s.chooseUnit}
        </Button>
      </div>
      {over ? (
        <p className="d-books-err d-books-lead" role="alert">
          {s.tooMany(SETUP_MAX_PRODUCTS)}
        </p>
      ) : null}
      {noUnit ? <p className="d-muted d-books-lead">{s.unitNotTaken}</p> : null}
      {shown ? <OutcomeLine shown={shown} /> : null}
      {unitFor ? (
        <UnitSheet
          c={c}
          s={s}
          products={unitFor}
          write={unit}
          onSaved={selection.clear}
          onClose={() => setUnitFor(null)}
        />
      ) : null}
    </div>
  );
}

export function SetupProducts({
  c,
  s,
  tenantId,
  setup,
  params,
  set,
}: Readonly<{
  c: BooksCopy;
  s: SetupCopy;
  tenantId: string;
  /** The setting and the numbers, or undefined while they are not read. */
  setup: Setup | undefined;
  params: URLSearchParams;
  set: SetParams;
}>): React.JSX.Element {
  const filter = setupFilterOf(params, reasonGuard(s));
  const list = useItemSetupProducts(tenantId, filter);
  const open = list.rows.filter((p) => !hasLink(p));
  const selection = useListSelection(
    [tenantId, filter.status, filter.reason].join("|"),
    open.map((p) => p.productId),
  );
  const chosen = open.filter((p) => selection.ids.has(p.productId));
  const filtered = filter.status !== undefined;
  return (
    <BooksPanel id={LIST_H} title={s.listTitle} note={s.listNote}>
      <Filters s={s} filter={filter} setup={setup} set={set} />
      <BulkBar
        c={c}
        s={s}
        tenantId={tenantId}
        off={setup?.mode === "off"}
        chosen={chosen}
        selection={selection}
      />
      <QueueBody
        c={c}
        list={cursorOf(list)}
        caption={s.listTitle}
        empty={
          <div className="d-empty">
            <h3>{filtered ? c.filteredEmpty : s.empty}</h3>
            {filtered ? (
              <Button size="sm" onClick={() => set({ status: null, reason: null })}>
                {c.clearFilters}
              </Button>
            ) : null}
          </div>
        }
        head={[
          {
            key: "select",
            control:
              open.length > 0 ? (
                <Check
                  label={s.selectShown}
                  checked={chosen.length === open.length}
                  onChange={selection.setAll}
                />
              ) : null,
          },
          s.colProduct,
          s.colStatus,
          s.colNeeds,
          s.colItems,
          s.colUnit,
          [s.colChecked, "d-hide-sm"],
        ]}
        row={(p) => <ProductRow key={p.productId} s={s} p={p} selection={selection} />}
      />
    </BooksPanel>
  );
}
