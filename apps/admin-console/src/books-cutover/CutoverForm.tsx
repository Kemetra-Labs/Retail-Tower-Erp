/**
 * RT-1704: the owner's opening balance batch. The cutover date, four CSV
 * files from the accountant (opening stock with cost, receivables, payables,
 * the opening Trial Balance), each previewed with its bad rows named, the
 * exact balance the server will check, an explicit confirmation for every
 * zero-cost stock line, and the accountant's sign-off (name, date and the
 * SHA-256 of the signed file, computed here; the file itself is not sent).
 *
 * With a books start date, what is still open on the older purchases is added
 * to the batch from Retail Tower's own list (RTV-127), and a tenant with no
 * stock, debt or balance at all can say there is nothing to open.
 *
 * The send stays off until every file reads cleanly and the batch balances;
 * Backend-Core checks everything again and its answer is shown above.
 */
import { Banner } from "@/components/Banner";
import { FormField } from "@/components/FormField";
import { GatedButton } from "@/components/GatedButton";
import { type MessageKey, formatMoney, useT } from "@/i18n";
import type { BooksOpeningWait, SubmitBooksCutoverBody } from "@/lib/books-cutover-queries";
import { readText } from "@/lib/read-file";
import { useCallback, useMemo, useState } from "react";
import { GoodsOnTheWay, type StoreNames } from "./GoodsOnTheWay";
import { OlderPurchases } from "./OlderPurchases";
import { NAME_MAX, sha256Hex, todayIso } from "./booksCutoverLogic";
import {
  type BatchTotals,
  INVOICE_COLUMNS,
  JOURNAL_COLUMNS,
  type JournalLine,
  LIMITS,
  type OpeningInvoice,
  type Parsed,
  type ParsedStock,
  type RowError,
  STOCK_COLUMNS,
  batchTotals,
  confirmZeroCosts,
  isIsoDate,
  journalRowsInErpnext,
  parseInvoices,
  parseJournal,
  parseStock,
} from "./cutoverCsv";
import { hasOlder, hasUnbilled, olderKey, olderPayables, repeatedInFile } from "./olderPurchases";
import { countedOf } from "./openingWait";
import { type OlderPurchasesRead, useOlderPurchases } from "./useBooksCutover";
import { useLatestRead } from "./useLatestRead";

const SHOWN_ERRORS = 10;
type Section = "stock" | "receivables" | "payables" | "journal";
const SECTIONS: readonly Section[] = ["stock", "receivables", "payables", "journal"];
const COLUMNS: Record<Section, readonly string[]> = {
  stock: STOCK_COLUMNS,
  receivables: INVOICE_COLUMNS,
  payables: INVOICE_COLUMNS,
  journal: JOURNAL_COLUMNS,
};

function RowErrors({ errors }: Readonly<{ errors: readonly RowError[] }>) {
  const t = useT();
  if (errors.length === 0) return null;
  return (
    <ul className="books-cutover__errors" role="alert">
      {errors.slice(0, SHOWN_ERRORS).map((e) => (
        <li key={`${e.line}|${e.column ?? ""}|${e.key}`}>
          {t(e.column ? "booksCutover.csv.at" : "booksCutover.csv.atLine", {
            line: e.line,
            column: e.column ?? "",
          })}{" "}
          {t(e.key)}
        </li>
      ))}
      {errors.length > SHOWN_ERRORS ? (
        <li>{t("booksCutover.csv.more", { count: errors.length - SHOWN_ERRORS })}</li>
      ) : null}
    </ul>
  );
}

function ReadFailed() {
  const t = useT();
  return (
    <p className="field__error" role="alert" data-testid="books-cutover-read-failed">
      {t("booksCutover.file.readFailed")}
    </p>
  );
}

/** One CSV file: the picker, the columns it needs, and the preview of what it read. */
function CsvField({
  section,
  parsed,
  count,
  onText,
}: Readonly<{
  section: Section;
  parsed: Parsed<unknown> | undefined;
  count: number;
  onText: (text: string | undefined, unsettled: boolean) => void;
}>) {
  const t = useT();
  const id = `books-cutover-${section}`;
  const { read, failed } = useLatestRead(onText);
  return (
    <FormField
      id={id}
      label={t(`booksCutover.file.${section}` as MessageKey)}
      hint={t("booksCutover.file.columns", { columns: COLUMNS[section].join(",") })}
    >
      {(aria) => (
        <div className="books-cutover__file" data-testid={`${id}-field`}>
          <input
            id={id}
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => {
              const file = e.target.files?.[0];
              read(file ? () => readText(file) : undefined);
            }}
            {...aria}
          />
          {failed ? <ReadFailed /> : null}
          {parsed ? (
            <p className="books-cutover__read" data-testid={`${id}-read`}>
              {t("booksCutover.file.read", { count })}
            </p>
          ) : null}
          {parsed ? <RowErrors errors={parsed.errors} /> : null}
        </div>
      )}
    </FormField>
  );
}

function Totals({ totals, currency }: Readonly<{ totals: BatchTotals; currency: string }>) {
  const t = useT();
  const rows: [MessageKey, string][] = [
    ["booksCutover.totals.stock", totals.stock],
    ["booksCutover.totals.receivables", totals.receivables],
    ["booksCutover.totals.payables", totals.payables],
    ["booksCutover.totals.journal", totals.journal],
  ];
  if (totals.unbilled !== "0.0000")
    rows.splice(3, 0, ["booksCutover.totals.unbilled", totals.unbilled]);
  return (
    <section className="books-cutover__totals" aria-label={t("booksCutover.totals.label")}>
      <dl className="surface__detail">
        {rows.map(([key, value]) => (
          <div className="field-row" key={key}>
            <dt className="field-row__label">{t(key)}</dt>
            <dd className="field-row__value">
              <bdi dir="ltr">{formatMoney(value, currency)}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      <p data-testid="books-cutover-balance">
        {totals.balanced ? (
          t("booksCutover.totals.balanced")
        ) : (
          <>
            {t("booksCutover.totals.unbalanced")}{" "}
            <bdi dir="ltr">{formatMoney(totals.difference, currency)}</bdi>
          </>
        )}
      </p>
    </section>
  );
}

interface Draft {
  cutoverDate: string;
  currencyCode: string;
  texts: Partial<Record<Section, string>>;
  /** Sections whose chosen file is still being read, or could not be read. */
  reading: Partial<Record<Section, boolean>>;
  zeroConfirmed: boolean;
  /** `goodsKey` of the Transfers whose goods the owner says are in the receiving store's opening stock (RTV-92). */
  counted: ReadonlySet<string>;
  /** `olderKey` of the older purchases the owner confirmed. */
  olderConfirmed: string | null;
  nothingToOpen: boolean;
  accountantName: string;
  signedOn: string;
  fileSha256: string | null;
}

const EMPTY: Draft = {
  cutoverDate: "",
  currencyCode: "EGP",
  texts: {},
  reading: {},
  zeroConfirmed: false,
  counted: new Set(),
  olderConfirmed: null,
  nothingToOpen: false,
  accountantName: "",
  signedOn: "",
  fileSha256: null,
};

type ParsedBatch = {
  stock: ParsedStock | undefined;
  receivables: Parsed<OpeningInvoice> | undefined;
  payables: Parsed<OpeningInvoice> | undefined;
  journal: Parsed<JournalLine> | undefined;
};

function parseAll({ texts, cutoverDate }: Draft, wait: BooksOpeningWait | null): ParsedBatch {
  const last = { cutoverDate, beforeIt: wait !== null };
  const read = <T,>(text: string | undefined, parse: (text: string) => T) =>
    text === undefined ? undefined : parse(text);
  return {
    stock: read(texts.stock, parseStock),
    receivables: read(texts.receivables, (x) => parseInvoices(x, last)),
    payables: read(texts.payables, (x) => parseInvoices(x, last)),
    journal: read(texts.journal, parseJournal),
  };
}

/** What the older purchases add to the batch, and whether they are read at all. */
interface OlderFacts {
  read: boolean;
  payables: OpeningInvoice[];
  receivedNotBilled: string | undefined;
  repeated: readonly string[];
  unconfirmed: boolean;
}

function olderFacts(
  read: OlderPurchasesRead,
  confirmed: string | null,
  file: readonly OpeningInvoice[],
): OlderFacts {
  if (read.kind !== "ok") {
    return {
      read: false,
      payables: [],
      receivedNotBilled: undefined,
      repeated: [],
      unconfirmed: false,
    };
  }
  const { older } = read;
  return {
    read: true,
    payables: olderPayables(older),
    receivedNotBilled: hasUnbilled(older) ? older.receivedNotBilled : undefined,
    repeated: repeatedInFile(older, file),
    unconfirmed: hasOlder(older) && confirmed !== olderKey(older),
  };
}

/**
 * Whether "there is nothing to open" may be said: the first batch of a tenant with a start date,
 * no file chosen and nothing still open from before the start.
 */
function mayBeNothing(
  draft: Draft,
  older: OlderFacts,
  wait: BooksOpeningWait | null,
  expectedBatchId: string | null,
): boolean {
  return (
    wait !== null &&
    expectedBatchId === null &&
    older.read &&
    older.payables.length === 0 &&
    older.receivedNotBilled === undefined &&
    SECTIONS.every((s) => draft.texts[s] === undefined && draft.reading[s] !== true)
  );
}

/** Why the batch's figures cannot be sent; not asked of a batch that says there is nothing. */
function figureChecks(
  draft: Draft,
  parsed: ParsedBatch,
  totals: BatchTotals,
  older: OlderFacts,
): [boolean, MessageKey][] {
  const journal = parsed.journal?.rows ?? [];
  const payables = (parsed.payables?.rows.length ?? 0) + older.payables.length;
  const hasRows =
    SECTIONS.some((s) => (parsed[s]?.rows.length ?? 0) > 0) ||
    older.payables.length > 0 ||
    older.receivedNotBilled !== undefined;
  return [
    [SECTIONS.some((s) => (parsed[s]?.errors.length ?? 0) > 0), "booksCutover.block.rows"],
    [!hasRows, "booksCutover.block.empty"],
    [(parsed.stock?.zeroCostLines ?? 0) > 0 && !draft.zeroConfirmed, "booksCutover.block.zeroCost"],
    [older.repeated.length > 0, "booksCutover.block.olderRepeated"],
    [older.unconfirmed, "booksCutover.block.older"],
    [payables > LIMITS.invoices, "booksCutover.block.tooManyPayables"],
    [
      journalRowsInErpnext(journal, older.receivedNotBilled !== undefined) > LIMITS.journal,
      "booksCutover.csv.tooManyJournalRows",
    ],
    [!totals.balanced, "booksCutover.block.unbalanced"],
  ];
}

/** Why the batch cannot be sent yet, as catalog keys (empty when it can). */
function blockersFor(
  draft: Draft,
  parsed: ParsedBatch,
  totals: BatchTotals,
  wait: BooksOpeningWait | null,
  older: OlderFacts,
  nothing: boolean,
): MessageKey[] {
  const name = draft.accountantName.trim();
  const badDate = !isIsoDate(draft.cutoverDate) || draft.cutoverDate > todayIso();
  const uncounted = (wait?.transfersOnTheWay.length ?? 0) > countedOf(wait, draft.counted).length;
  const checks: [boolean, MessageKey][] = [
    // A recorded start date is not the owner's to choose here; the server says when its day has begun.
    [wait === null && badDate, "booksCutover.block.date"],
    [!/^[A-Z]{3}$/.test(draft.currencyCode), "booksCutover.block.currency"],
    [SECTIONS.some((s) => draft.reading[s] === true), "booksCutover.block.reading"],
    [!older.read, "booksCutover.block.olderUnread"],
    ...(nothing ? [] : figureChecks(draft, parsed, totals, older)),
    [uncounted, "booksCutover.block.transfers"],
    [name.length < 1 || name.length > NAME_MAX, "booksCutover.block.accountantName"],
    [!isIsoDate(draft.signedOn), "booksCutover.block.signedOn"],
    [draft.fileSha256 === null, "booksCutover.block.signedFile"],
  ];
  return checks.filter(([bad]) => bad).map(([, key]) => key);
}

/** Every file read, the older purchases added, the totals, and why the batch cannot be sent yet. */
function useBatch(
  chosen: Draft,
  wait: BooksOpeningWait | null,
  olderRead: OlderPurchasesRead,
  expectedBatchId: string | null,
) {
  return useMemo(() => {
    const draft = wait ? { ...chosen, cutoverDate: wait.startDate } : chosen;
    const parsed = parseAll(draft, wait);
    const older = olderFacts(olderRead, draft.olderConfirmed, parsed.payables?.rows ?? []);
    const totals = batchTotals(
      parsed.stock?.rows ?? [],
      parsed.receivables?.rows ?? [],
      [...older.payables, ...(parsed.payables?.rows ?? [])],
      parsed.journal?.rows ?? [],
      older.receivedNotBilled,
    );
    const nothingOffered = mayBeNothing(draft, older, wait, expectedBatchId);
    const nothing = nothingOffered && draft.nothingToOpen;
    const blockers = blockersFor(draft, parsed, totals, wait, older, nothing);
    return { draft, parsed, totals, older, nothingOffered, nothing, blockers };
  }, [chosen, wait, olderRead, expectedBatchId]);
}

function toBody(
  draft: Draft,
  batch: Readonly<{ parsed: ParsedBatch; older: OlderFacts; nothing: boolean }>,
  expectedBatchId: string | null,
  wait: BooksOpeningWait | null,
): SubmitBooksCutoverBody {
  const { parsed, older, nothing } = batch;
  const countedTransfers = [...countedOf(wait, draft.counted)];
  return {
    expectedBatchId,
    cutoverDate: draft.cutoverDate,
    currencyCode: draft.currencyCode,
    stock: confirmZeroCosts(parsed.stock?.rows ?? []),
    receivables: parsed.receivables?.rows ?? [],
    payables: [...older.payables, ...(parsed.payables?.rows ?? [])],
    journalLines: parsed.journal?.rows ?? [],
    // A server without a start date for this tenant refuses these fields.
    ...(countedTransfers.length > 0 ? { countedTransfers } : {}),
    ...(older.receivedNotBilled ? { receivedNotBilled: older.receivedNotBilled } : {}),
    ...(nothing ? { nothingToOpen: true as const } : {}),
    accountant: {
      name: draft.accountantName.trim(),
      signedOn: draft.signedOn,
      fileSha256: draft.fileSha256 ?? "",
    },
  };
}

function AccountantFields({
  draft,
  update,
}: Readonly<{ draft: Draft; update: (patch: Partial<Draft>) => void }>) {
  const t = useT();
  const applySha = useCallback(
    (fileSha256: string | undefined) => update({ fileSha256: fileSha256 ?? null }),
    [update],
  );
  const { read: readSha, failed } = useLatestRead(applySha);
  return (
    <fieldset className="books-cutover__accountant">
      <legend>{t("booksCutover.accountant.legend")}</legend>
      <FormField
        id="books-cutover-accountant-name"
        label={t("booksCutover.accountant.name")}
        required
      >
        {(aria) => (
          <input
            id="books-cutover-accountant-name"
            className="input"
            dir="auto"
            maxLength={NAME_MAX}
            value={draft.accountantName}
            onChange={(e) => update({ accountantName: e.target.value })}
            {...aria}
          />
        )}
      </FormField>
      <FormField
        id="books-cutover-signed-on"
        label={t("booksCutover.accountant.signedOn")}
        required
      >
        {(aria) => (
          <input
            id="books-cutover-signed-on"
            className="input"
            type="date"
            value={draft.signedOn}
            onChange={(e) => update({ signedOn: e.target.value })}
            {...aria}
          />
        )}
      </FormField>
      <FormField
        id="books-cutover-signed-file"
        label={t("booksCutover.accountant.file")}
        hint={t("booksCutover.accountant.fileHint")}
        required
      >
        {(aria) => (
          <>
            <input
              id="books-cutover-signed-file"
              type="file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                readSha(file ? () => sha256Hex(file) : undefined);
              }}
              {...aria}
            />
            {failed ? <ReadFailed /> : null}
          </>
        )}
      </FormField>
    </fieldset>
  );
}

/** The older purchases and the owner's confirmation of them, for a tenant with a start date. */
function OlderSection({
  show,
  read,
  draft,
  repeated,
  update,
}: Readonly<{
  show: boolean;
  read: OlderPurchasesRead;
  draft: Draft;
  repeated: readonly string[];
  update: (patch: Partial<Draft>) => void;
}>) {
  if (!show) return null;
  const key = read.kind === "ok" ? olderKey(read.older) : null;
  return (
    <OlderPurchases
      read={read}
      currency={draft.currencyCode || "EGP"}
      repeated={repeated}
      confirmed={key !== null && draft.olderConfirmed === key}
      onConfirm={(yes) => update({ olderConfirmed: yes ? key : null })}
    />
  );
}

function NothingToOpen({
  offered,
  checked,
  update,
}: Readonly<{ offered: boolean; checked: boolean; update: (patch: Partial<Draft>) => void }>) {
  const t = useT();
  if (!offered) return null;
  return (
    <label className="surface__impact-review">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => update({ nothingToOpen: e.target.checked })}
        data-testid="books-cutover-nothing"
      />
      <span>{t("booksCutover.nothing.confirm")}</span>
    </label>
  );
}

function ZeroCostConfirm({
  lines,
  draft,
  update,
}: Readonly<{ lines: number; draft: Draft; update: (patch: Partial<Draft>) => void }>) {
  const t = useT();
  if (lines === 0) return null;
  return (
    <label className="surface__impact-review">
      <input
        type="checkbox"
        checked={draft.zeroConfirmed}
        onChange={(e) => update({ zeroConfirmed: e.target.checked })}
        data-testid="books-cutover-zero-cost"
      />
      <span>{t("booksCutover.zeroCost.confirm", { count: lines })}</span>
    </label>
  );
}

function DateField({
  value,
  fixed,
  update,
}: Readonly<{ value: string; fixed: boolean; update: (patch: Partial<Draft>) => void }>) {
  const t = useT();
  return (
    <FormField
      id="books-cutover-date"
      label={t("booksCutover.form.cutoverDate")}
      hint={t(fixed ? "booksCutover.form.startDateHint" : "booksCutover.form.cutoverDateHint")}
      required
    >
      {(aria) => (
        <input
          id="books-cutover-date"
          className="input"
          type="date"
          max={fixed ? undefined : todayIso()}
          readOnly={fixed}
          value={value}
          onChange={(e) => update({ cutoverDate: e.target.value })}
          {...aria}
        />
      )}
    </FormField>
  );
}

export function CutoverForm({
  expectedBatchId,
  blockedKey,
  wait,
  tenantId,
  storeNames,
  pending,
  onSubmit,
}: Readonly<{
  expectedBatchId: string | null;
  /** Why the server would refuse a replacement now; the files stay, the send waits. */
  blockedKey: MessageKey | undefined;
  /** What the recorded books start date asks for; null without one. */
  wait: BooksOpeningWait | null;
  tenantId: string;
  storeNames: StoreNames;
  pending: boolean;
  onSubmit: (body: SubmitBooksCutoverBody) => void;
}>) {
  const t = useT();
  const [chosen, setDraft] = useState<Draft>(EMPTY);
  const [tried, setTried] = useState(false);
  const update = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const older = useOlderPurchases(tenantId, wait !== null);
  const batch = useBatch(chosen, wait, older, expectedBatchId);
  const { draft, parsed, totals, blockers } = batch;
  const counts: Record<Section, number> = {
    stock: parsed.stock?.rows.reduce((n, s) => n + s.lines.length, 0) ?? 0,
    receivables: parsed.receivables?.rows.length ?? 0,
    payables: parsed.payables?.rows.length ?? 0,
    journal: parsed.journal?.rows.length ?? 0,
  };

  function submit(): void {
    if (blockedKey) return;
    setTried(true);
    if (blockers.length > 0) return;
    onSubmit(toBody(draft, batch, expectedBatchId, wait));
  }

  return (
    <section
      className="books-cutover__form"
      aria-label={t("booksCutover.form.label")}
      data-testid="books-cutover-form"
    >
      <Banner
        variant="warning"
        title={t(
          expectedBatchId ? "booksCutover.form.replaceTitle" : "booksCutover.form.warnTitle",
        )}
        message={t(
          expectedBatchId ? "booksCutover.form.replaceBody" : "booksCutover.form.warnBody",
        )}
      />
      <DateField value={draft.cutoverDate} fixed={wait !== null} update={update} />
      <FormField id="books-cutover-currency" label={t("booksCutover.form.currency")} required>
        {(aria) => (
          <input
            id="books-cutover-currency"
            className="input"
            dir="ltr"
            maxLength={3}
            value={draft.currencyCode}
            onChange={(e) => update({ currencyCode: e.target.value.toUpperCase() })}
            {...aria}
          />
        )}
      </FormField>
      {SECTIONS.map((section) => (
        <CsvField
          key={section}
          section={section}
          parsed={parsed[section]}
          count={counts[section]}
          onText={(text, unsettled) =>
            setDraft((d) => ({
              ...d,
              texts: { ...d.texts, [section]: text },
              reading: { ...d.reading, [section]: unsettled },
              // A new stock file needs its zero-cost lines and the goods on the way confirmed again.
              zeroConfirmed: section === "stock" ? false : d.zeroConfirmed,
              counted: section === "stock" ? EMPTY.counted : d.counted,
            }))
          }
        />
      ))}
      <ZeroCostConfirm lines={parsed.stock?.zeroCostLines ?? 0} draft={draft} update={update} />
      <GoodsOnTheWay
        transfers={wait?.transfersOnTheWay ?? []}
        tenantId={tenantId}
        storeNames={storeNames}
        confirm={{
          confirmed: draft.counted,
          onChange: (goods, counted) =>
            setDraft((d) => {
              const next = new Set(d.counted);
              if (counted) next.add(goods);
              else next.delete(goods);
              return { ...d, counted: next };
            }),
        }}
      />
      <OlderSection
        show={wait !== null}
        read={older}
        draft={draft}
        repeated={batch.older.repeated}
        update={update}
      />
      <NothingToOpen offered={batch.nothingOffered} checked={draft.nothingToOpen} update={update} />
      <Totals totals={totals} currency={draft.currencyCode || "EGP"} />
      <AccountantFields draft={draft} update={update} />
      {tried && blockers.length > 0 ? (
        <ul className="books-cutover__errors" role="alert" data-testid="books-cutover-blockers">
          {blockers.map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ul>
      ) : null}
      {blockedKey ? (
        <p id="books-cutover-blocked" data-testid="books-cutover-blocked">
          {t(blockedKey)}
        </p>
      ) : null}
      <div className="surface__actions">
        <GatedButton
          type="button"
          className="btn-primary"
          busy={pending}
          disabled={blockedKey !== undefined}
          aria-describedby={blockedKey ? "books-cutover-blocked" : undefined}
          onClick={submit}
        >
          {t(expectedBatchId ? "booksCutover.form.submitCorrected" : "booksCutover.form.submit")}
        </GatedButton>
      </div>
    </section>
  );
}
