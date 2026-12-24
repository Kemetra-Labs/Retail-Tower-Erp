import { type MessageKey, useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import { type InvoiceLine, type InvoiceRefusal, readInvoice } from "@/lib/einvoiceLogic";
import type { Supplier } from "@/lib/purchasing-queries";
import { MAX_GOODS_LINES } from "@/lib/purchasingLogic";
import { readText } from "@/lib/read-file";
import { type ReactNode, useRef, useState } from "react";
import { Mono } from "../panel/Mono";
import { Button, Note } from "../ui";
import type { ReceiptSheetDraft } from "./ReceiptSheet";
import {
  type OpenReason,
  type ReceiptInvoice,
  closeLine,
  fillFromInvoice,
  findProducts,
  invoiceFits,
  placeChecked,
  placeOpen,
  removeInvoice,
} from "./receiptInvoiceLogic";

/**
 * RTV-115 "Fill in from the supplier's e-invoice" on "Receive goods". The file is read in the
 * browser and fills in the draft; the person counts, corrects and records it as before.
 */

const REFUSED: Record<InvoiceRefusal, MessageKey> = {
  notInvoice: "purchasing.einvoice.refused.notInvoice",
  several: "purchasing.einvoice.refused.several",
  note: "purchasing.einvoice.refused.note",
  status: "purchasing.einvoice.refused.status",
  currency: "purchasing.einvoice.refused.currency",
  tooMany: "purchasing.einvoice.refused.tooMany",
};
const WHY: Record<OpenReason, MessageKey> = {
  notFound: "purchasing.einvoice.why.notFound",
  unsure: "purchasing.einvoice.why.unsure",
  already: "purchasing.einvoice.why.already",
  unchecked: "purchasing.einvoice.why.unchecked",
};
const UNITS = new Map<string, MessageKey>([
  ["EA", "purchasing.einvoice.unit.EA"],
  ["CT", "purchasing.einvoice.unit.CT"],
  ["BOX", "purchasing.einvoice.unit.BOX"],
  ["CS", "purchasing.einvoice.unit.CS"],
  ["PK", "purchasing.einvoice.unit.PK"],
  ["DZN", "purchasing.einvoice.unit.DZN"],
  ["BO", "purchasing.einvoice.unit.BO"],
  ["KGM", "purchasing.einvoice.unit.KGM"],
]);
/** An invoice of 200 lines is well under this; a larger file is not one. */
const MAX_BYTES = 5_000_000;

type Edit = (patch: (v: ReceiptSheetDraft) => ReceiptSheetDraft) => void;

/** Reading a file, then its products, then the draft in one step; a refused file changes nothing. */
export function useInvoiceFill(
  values: ReceiptSheetDraft,
  edit: Edit,
  suppliers: readonly Supplier[],
) {
  const [reading, setReading] = useState(false);
  const [refused, setRefused] = useState<InvoiceRefusal | null>(null);
  // The supplier list can arrive while the products are being found.
  const known = useRef(suppliers);
  known.current = suppliers;

  async function choose(file: File): Promise<void> {
    if (reading) return;
    setReading(true);
    setRefused(null);
    const raw = file.size > MAX_BYTES ? "" : await readText(file).catch(() => "");
    const read = readInvoice(raw);
    if (!read.ok) setRefused(read.why);
    else if (!invoiceFits(values, read.invoice)) setRefused("tooMany");
    else {
      const found = await findProducts(read.invoice.lines);
      edit((v) => fillFromInvoice(v, read.invoice, found, known.current));
    }
    setReading(false);
  }

  async function checkAgain(): Promise<void> {
    const open = (values.invoice?.open ?? []).filter((o) => o.why === "unchecked");
    if (reading || open.length === 0) return;
    setReading(true);
    const found = await findProducts(open.map((o) => o.line));
    edit((v) => placeChecked(v, found));
    setReading(false);
  }

  return { reading, refused, choose, checkAgain };
}

/** What the invoice says about one item, in the invoice's own unit. */
export function InvoiceSays({
  line,
  onReceipt = false,
}: Readonly<{ line: InvoiceLine; onReceipt?: boolean }>): React.JSX.Element | null {
  const t = useT();
  if (!line.quantity) return null;
  const unit = UNITS.get(line.unit);
  const parts = {
    quantity: (
      <bdi className="d-num" dir="ltr">
        {line.quantity}
      </bdi>
    ),
    unit: unit ? t(unit) : <bdi dir="ltr">{line.unit}</bdi>,
    cost: (
      <bdi className="d-num" dir="ltr">
        {line.cost}
      </bdi>
    ),
  };
  return (
    <p className="d-muted" data-testid="invoice-says">
      {t.rich(line.cost ? "purchasing.einvoice.says" : "purchasing.einvoice.saysNoCost", parts)}
      {onReceipt && line.unit !== "EA" ? ` ${t("purchasing.einvoice.convert")}` : null}
    </p>
  );
}

/** What to check on the filled draft, most important first. */
function cautions(v: ReceiptSheetDraft, held: ReceiptInvoice, suppliers: readonly Supplier[]) {
  const { about } = held;
  const chosen = suppliers.find((s) => s.supplierId === v.supplierId);
  const other = Boolean(about.taxNumber) && chosen?.taxRegistrationNumber !== about.taxNumber;
  const all: [boolean, MessageKey][] = [
    [!chosen, "purchasing.einvoice.supplierUnknown"],
    [Boolean(chosen) && other, "purchasing.einvoice.supplierOther"],
    [held.noteKept, "purchasing.einvoice.noteKept"],
    [about.extraDiscount, "purchasing.einvoice.extraDiscount"],
    [about.itemsDiscount, "purchasing.einvoice.itemsDiscount"],
    [about.otherTax, "purchasing.einvoice.otherTax"],
  ];
  return all.filter(([on]) => on).map(([, key]) => key);
}

function Filled({
  values,
  held,
  suppliers,
}: Readonly<{
  values: ReceiptSheetDraft;
  held: ReceiptInvoice;
  suppliers: readonly Supplier[];
}>): React.JSX.Element {
  const t = useT();
  const { about } = held;
  const taxNumber = (
    <bdi className="d-num" dir="ltr">
      {about.taxNumber || "-"}
    </bdi>
  );
  return (
    <div className="d-purchase-invoice" data-testid="invoice-filled">
      <output>
        {t.rich("purchasing.einvoice.from", {
          number: <bdi dir="ltr">{about.number || "-"}</bdi>,
          supplier: <bdi dir="auto">{about.issuerName || "-"}</bdi>,
          date: <bdi dir="ltr">{about.date || "-"}</bdi>,
        })}{" "}
        {t("purchasing.einvoice.filled", {
          count: values.lines.filter((l) => held.from[l.key]).length,
        })}
      </output>
      <Note kind="warn">
        <p>{t("purchasing.einvoice.countFirst")}</p>
        {cautions(values, held, suppliers).map((key) => (
          <p key={key}>{t.rich(key, { taxNumber })}</p>
        ))}
      </Note>
    </div>
  );
}

function OpenLines({
  held,
  busy,
  edit,
  onCheckAgain,
  search,
}: Readonly<{
  held: ReceiptInvoice;
  busy: boolean;
  edit: Edit;
  onCheckAgain: () => void;
  search: (label: string, onAdd: (p: CatalogProduct) => void) => ReactNode;
}>): React.JSX.Element {
  const t = useT();
  const [finding, setFinding] = useState<number | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const done = (patch: (v: ReceiptSheetDraft) => ReceiptSheetDraft) => {
    edit(patch);
    setFinding(null);
    // The row that held the focus is gone: go to the list's title, not to the page's start.
    heading.current?.focus();
  };
  return (
    <div className="d-purchase-invoice" data-testid="invoice-open">
      <h4 ref={heading} tabIndex={-1}>
        {t("purchasing.einvoice.openTitle", { count: held.open.length })}
      </h4>
      {held.open.some((o) => o.why === "unchecked") ? (
        <Button size="sm" disabled={busy} onClick={onCheckAgain}>
          {t("purchasing.einvoice.checkAgain")}
        </Button>
      ) : null}
      <ul>
        {held.open.map(({ line, why }) => {
          const name =
            line.description || t("purchasing.einvoice.noName", { number: String(line.number) });
          return (
            <li key={line.number} className="d-transfer-line" data-testid="invoice-open-line">
              <div className="d-transfer-linehead">
                <bdi dir="auto">{name}</bdi>
                {line.code ? <Mono value={line.code} /> : null}
              </div>
              <InvoiceSays line={line} />
              <p>{t(WHY[why])}</p>
              <div className="d-purchase-openactions">
                {why === "already" ? null : (
                  <Button
                    size="sm"
                    disabled={busy}
                    aria-expanded={finding === line.number}
                    aria-label={t("purchasing.einvoice.findOf", { item: name })}
                    onClick={() => setFinding(finding === line.number ? null : line.number)}
                  >
                    {t("purchasing.einvoice.find")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="text"
                  disabled={busy}
                  aria-label={t("purchasing.einvoice.leaveOutOf", { item: name })}
                  onClick={() => done((v) => closeLine(v, line.number))}
                >
                  {t("purchasing.einvoice.leaveOut")}
                </Button>
              </div>
              {finding === line.number
                ? search(t("purchasing.einvoice.findOf", { item: name }), (p) =>
                    done((v) => placeOpen(v, line, p)),
                  )
                : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function ReceiptInvoicePart({
  fill,
  values,
  edit,
  suppliers,
  disabled,
  search,
}: Readonly<{
  fill: ReturnType<typeof useInvoiceFill>;
  values: ReceiptSheetDraft;
  edit: Edit;
  suppliers: readonly Supplier[];
  disabled: boolean;
  search: (label: string, onAdd: (p: CatalogProduct) => void) => ReactNode;
}>): React.JSX.Element {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const busy = disabled || fill.reading;
  const held = values.invoice;
  return (
    <section
      className="d-transfer-lines d-purchase-invoice"
      aria-label={t("purchasing.einvoice.title")}
    >
      <h3>{t("purchasing.einvoice.title")}</h3>
      <p className="d-muted">{t("purchasing.einvoice.hint")}</p>
      <input
        ref={input}
        type="file"
        hidden
        aria-label={t("purchasing.einvoice.file")}
        accept=".json,application/json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void fill.choose(file);
        }}
      />
      {held ? (
        <Button disabled={busy} onClick={() => edit(removeInvoice)}>
          {t("purchasing.einvoice.remove")}
        </Button>
      ) : (
        <Button disabled={busy} onClick={() => input.current?.click()}>
          {t("purchasing.einvoice.choose")}
        </Button>
      )}
      {fill.reading ? <output>{t("purchasing.einvoice.reading")}</output> : null}
      {fill.refused ? (
        <Note kind="crit">{t(REFUSED[fill.refused], { max: MAX_GOODS_LINES })}</Note>
      ) : null}
      {held ? <Filled values={values} held={held} suppliers={suppliers} /> : null}
      {held && held.open.length > 0 ? (
        <OpenLines
          held={held}
          busy={busy}
          edit={edit}
          onCheckAgain={() => void fill.checkAgain()}
          search={search}
        />
      ) : null}
    </section>
  );
}
