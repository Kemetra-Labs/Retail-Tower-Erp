import { type MessageKey, type Params, useLocale, useT } from "@/i18n";
import { CURRENCY } from "@/i18n/format";
import { type VoucherIssueBody, consoleIssueVouchers } from "@/lib/client";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { useRateLimit } from "@/lib/useRateLimit";
import { copyCodes, downloadCodes } from "@/lib/voucherCodes";
import {
  MAX_COUNT,
  type VoucherDraftErrors,
  type VoucherIssueDraft,
  buildIssueBody,
} from "@/lib/voucherIssueForm";
import { type VoucherIssueResponse, currencyDigits, formatVoucherAmount } from "@/lib/voucherLogic";
import { classifyIssueOutcome } from "@/lib/voucherOutcomes";
import { useEffect, useId, useRef, useState } from "react";
import { Sheet } from "../panel/Sheet";
import { panelCopyFor } from "../panel/copy";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { ScrollRegion } from "../table";
import { dateTimeYearLabel } from "../today/format";
import type { ScopeStores } from "../types";
import { Button, ConfirmDialog, Field } from "../ui";
import { Mono, NoticeLine } from "./writeParts";

/**
 * RT-1761 (W7) "Issue vouchers" (`?panel=voucher-issue` on Sales > Vouchers), as the classic drawer
 * (RT-1109): how many, the value of each, an optional expiry, where they are valid and an optional
 * note, then one POST and the codes, once.
 *
 * Issue is not replayable (RT-82 K3): every submit mints a NEW Idempotency-Key and nothing is ever
 * retried, so this is the one VNext write that does not hold its key. When the answer is lost or
 * unclear (no answer, 5xx, 425, a key conflict) the batch may exist without its codes: the sheet
 * says so, stops offering Issue and sends the operator to the list to cancel what they cannot hand
 * out (the contract's recovery).
 *
 * The codes live in the page's memory only while this sheet shows them (`IssueHeld`): never in the
 * panel draft (it records only that codes are showing), a toast, the query cache, storage or the URL.
 * Closing, Escape, the backdrop and Back all ask first, because the codes will not be shown again;
 * once closed they are gone. The tenant currency is assumed to be `CURRENCY` (EGP), as classic.
 */

/** What the page holds for the sheet while it is open: the codes once, or the unconfirmed attempt. */
export type IssueHeld =
  | { kind: "codes"; batch: VoucherIssueResponse }
  | { kind: "uncertain"; attempt: VoucherIssueBody; at: string; requestId?: string };

interface FormValues {
  count: string;
  amount: string;
  expiresAt: string;
  scope: "all" | "stores";
  storeIds: string[];
  note: string;
}

/** The panel draft: the form as typed, or only the fact that the sheet holds codes or a warning. */
type SheetDraft = { form: FormValues } | { held: IssueHeld["kind"] };

interface Banner {
  messageKey: MessageKey;
  requestId?: string;
}

type Step = { held: IssueHeld } | { banner: Banner };

function emptyForm(tenantWide: boolean): FormValues {
  return {
    count: "1",
    amount: "",
    expiresAt: "",
    scope: tenantWide ? "all" : "stores",
    storeIds: [],
    note: "",
  };
}

function isDirty(v: FormValues, tenantWide: boolean): boolean {
  const e = emptyForm(tenantWide);
  return (
    v.count !== e.count ||
    v.amount.trim() !== "" ||
    v.expiresAt !== "" ||
    v.scope !== e.scope ||
    v.storeIds.length > 0 ||
    v.note.trim() !== ""
  );
}

function uncertain(body: VoucherIssueBody, requestId?: string): Step {
  return { held: { kind: "uncertain", attempt: body, at: new Date().toISOString(), requestId } };
}

/** One issue attempt under a NEW key; never retried. Lost or unclear answers are uncertain. */
async function issueOnce(body: VoucherIssueBody): Promise<Step> {
  try {
    const res = await consoleIssueVouchers(body, newIdempotencyKey());
    const outcome = classifyIssueOutcome(res);
    if (outcome.kind === "issued") {
      // A 201 without a body lost the codes: the uncertain case.
      return res.data
        ? { held: { kind: "codes", batch: res.data as VoucherIssueResponse } }
        : uncertain(body);
    }
    if (outcome.kind === "uncertain") return uncertain(body, outcome.requestId);
    if (outcome.kind === "session") return { banner: { messageKey: outcome.messageKey } };
    return { banner: { messageKey: outcome.messageKey, requestId: outcome.requestId } };
  } catch {
    // The request left and no answer came back: the batch may exist.
    return uncertain(body);
  }
}

/** A reload or tab close while an answer is on its way or the codes show would lose them: ask. */
function useLeaveGuard(atRisk: boolean): void {
  useEffect(() => {
    if (!atRisk) return;
    const warn = (event: BeforeUnloadEvent): void => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [atRisk]);
}

function StoreChoices({
  stores,
  chosen,
  error,
  disabled,
  onToggle,
}: Readonly<{
  stores: ScopeStores;
  chosen: readonly string[];
  error?: string;
  disabled: boolean;
  onToggle: (id: string) => void;
}>) {
  const t = useT();
  const errId = useId();
  return (
    <fieldset
      className="d-sw-choices"
      aria-describedby={error ? errId : undefined}
      disabled={disabled}
    >
      <legend>{t("vouchers.issue.stores")}</legend>
      {stores.state === "loading" ? <p className="d-muted">{t("common.loading")}</p> : null}
      {stores.state === "error" ? (
        <NoticeLine
          messageKey="inventory.stores.loadFailed"
          retry={stores.retry}
          retryLabel={t("catalog.picker.retry")}
        />
      ) : null}
      {stores.state === "ready" && stores.rows.length === 0 ? (
        <p className="d-muted">{t("vouchers.issue.noStores")}</p>
      ) : null}
      {stores.rows.map((store) => (
        <label key={store.id} className="d-check">
          <input
            type="checkbox"
            checked={chosen.includes(store.id)}
            onChange={() => onToggle(store.id)}
          />
          <bdi dir="auto">{store.name ?? store.id}</bdi>
        </label>
      ))}
      {error ? (
        <p id={errId} className="d-sw-err">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

function TextField({
  label,
  hint,
  error,
  required,
  optional,
  value,
  disabled,
  inputMode,
  type = "text",
  ltr,
  onChange,
}: Readonly<{
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  optional?: string;
  value: string;
  disabled: boolean;
  inputMode?: "numeric" | "decimal";
  type?: "text" | "datetime-local";
  ltr?: boolean;
  onChange: (v: string) => void;
}>) {
  return (
    <Field label={label} hint={hint} error={error} required={required} optionalLabel={optional}>
      {(ids) => (
        <span className="d-input">
          <input
            id={ids.id}
            aria-describedby={ids.describedBy}
            aria-invalid={ids.invalid || undefined}
            aria-required={ids.required || undefined}
            type={type}
            inputMode={inputMode}
            autoComplete="off"
            dir={ltr ? "ltr" : "auto"}
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          />
        </span>
      )}
    </Field>
  );
}

interface FormProps {
  draft: DraftRef;
  panel: string;
  tenantWide: boolean;
  stores: ScopeStores;
  onHeld: (held: IssueHeld) => void;
  onClose: () => void;
}

function IssueForm({ draft, panel, tenantWide, stores, onHeld, onClose }: Readonly<FormProps>) {
  const t = useT();
  const c = panelCopyFor(useLocale());
  const formId = useId();
  const form = useDraftForm<SheetDraft>(draft, panel);
  const restored = form.restored && "form" in form.restored ? form.restored.form : undefined;
  const [values, setValues] = useState<FormValues>(() => restored ?? emptyForm(tenantWide));
  const [errors, setErrors] = useState<VoucherDraftErrors>({});
  const [banner, setBanner] = useState<Banner | undefined>();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const waiting = useRateLimit().active;
  const focusInvalid = useFocusFirstInvalid(formId);
  useLeaveGuard(pending);
  const dirty = isDirty(values, tenantWide);
  form.sync({ form: values }, dirty);

  const set = (patch: Partial<FormValues>) => setValues((v) => ({ ...v, ...patch }));
  const fieldError = (field: keyof VoucherDraftErrors): string | undefined => {
    const e = errors[field];
    return e ? t(e.messageKey, e.params as Params | undefined) : undefined;
  };

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    // One request per press: a second click while the first is on its way sends nothing.
    if (inFlight.current || waiting) return;
    setBanner(undefined);
    const typed: VoucherIssueDraft = { ...values, storeIds: values.storeIds };
    const built = buildIssueBody(typed, currencyDigits(CURRENCY));
    if (!built.ok) {
      setErrors(built.errors);
      focusInvalid();
      return; // the client guard: nothing is sent
    }
    setErrors({});
    inFlight.current = true;
    setPending(true);
    // Never "saved": a 201 keeps the sheet open on the codes, so Back mid-flight brings it back.
    await form.track(
      async () => {
        const step = await issueOnce(built.body);
        if ("held" in step) onHeld(step.held);
        else setBanner(step.banner);
        return false;
      },
      () => onHeld({ kind: "uncertain", attempt: built.body, at: new Date().toISOString() }),
    );
    inFlight.current = false;
    setPending(false);
  }

  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={pending}
      onClose={onClose}
      title={t("vouchers.issue.title")}
      initialFocus="input"
      formId={formId}
      submitLabel={t("vouchers.issue.submit")}
      submitDisabled={waiting}
    >
      <NoticeLine messageKey="vouchers.issue.onceNote" tone="info" />
      {banner ? <NoticeLine messageKey={banner.messageKey} requestId={banner.requestId} /> : null}
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-sw-form">
        <TextField
          label={t("vouchers.issue.count")}
          hint={t("vouchers.issue.countHint", { max: MAX_COUNT })}
          error={fieldError("count")}
          required
          value={values.count}
          disabled={pending}
          inputMode="numeric"
          ltr
          onChange={(count) => set({ count })}
        />
        <TextField
          label={t("vouchers.issue.amount")}
          hint={t("vouchers.issue.amountHint")}
          error={fieldError("amount")}
          required
          value={values.amount}
          disabled={pending}
          inputMode="decimal"
          ltr
          onChange={(amount) => set({ amount })}
        />
        <TextField
          label={t("vouchers.issue.expiresAt")}
          hint={t("vouchers.issue.expiresHint")}
          error={fieldError("expiresAt")}
          value={values.expiresAt}
          disabled={pending}
          type="datetime-local"
          onChange={(expiresAt) => set({ expiresAt })}
        />
        <fieldset className="d-sw-choices" disabled={pending}>
          <legend>{t("vouchers.issue.scope")}</legend>
          <label className="d-check">
            <input
              type="radio"
              name={`${formId}-scope`}
              checked={values.scope === "all"}
              // A store-limited member cannot issue for all stores (the server answers 403).
              disabled={!tenantWide}
              onChange={() => set({ scope: "all" })}
            />
            <span>{t("vouchers.issue.scopeAll")}</span>
          </label>
          <label className="d-check">
            <input
              type="radio"
              name={`${formId}-scope`}
              checked={values.scope === "stores"}
              onChange={() => set({ scope: "stores" })}
            />
            <span>{t("vouchers.issue.scopeStores")}</span>
          </label>
        </fieldset>
        {values.scope === "stores" ? (
          <StoreChoices
            stores={stores}
            chosen={values.storeIds}
            error={fieldError("storeIds")}
            disabled={pending}
            onToggle={(id) =>
              set({
                storeIds: values.storeIds.includes(id)
                  ? values.storeIds.filter((s) => s !== id)
                  : [...values.storeIds, id],
              })
            }
          />
        ) : null}
        <TextField
          label={t("vouchers.issue.note")}
          hint={t("vouchers.issue.noteHint")}
          error={fieldError("note")}
          value={values.note}
          disabled={pending}
          onChange={(note) => set({ note })}
        />
      </form>
    </FormSheet>
  );
}

function CodesTable({ batch }: Readonly<{ batch: VoucherIssueResponse }>) {
  const t = useT();
  const locale = useLocale();
  return (
    <ScrollRegion caption={t("vouchers.codes.caption")}>
      <table className="d-table">
        <caption className="d-sr">{t("vouchers.codes.caption")}</caption>
        <thead>
          <tr>
            <th>{t("vouchers.codes.col.code")}</th>
            <th className="r">{t("vouchers.codes.col.value")}</th>
            <th>{t("vouchers.codes.col.expires")}</th>
          </tr>
        </thead>
        <tbody>
          {batch.vouchers.map((v) => (
            <tr key={v.voucher_id} data-testid="voucher-code">
              <th scope="row">
                <Mono value={v.code} />
              </th>
              <td className="r">
                <Mono value={formatVoucherAmount(v.amount_minor, v.currency_code)} />
              </td>
              <td className="d-num">
                {v.expires_at
                  ? dateTimeYearLabel(v.expires_at, locale)
                  : t("vouchers.list.noExpiry")}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

/** The codes, once. Every way out but "I saved the codes" asks first; then they are gone. */
function CodesSheet({
  batch,
  draft,
  panel,
  onClose,
}: Readonly<{ batch: VoucherIssueResponse; draft: DraftRef; panel: string; onClose: () => void }>) {
  const t = useT();
  const c = panelCopyFor(useLocale());
  const form = useDraftForm<SheetDraft>(draft, panel);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  useLeaveGuard(true);
  // Only the fact that codes show, so Back comes back here and asks; never the codes.
  form.sync({ held: "codes" }, true);
  const leave = () => {
    form.settle();
    onClose();
  };
  const ask = () => {
    if (!form.ask) form.setAsk(true);
  };
  return (
    <>
      <Sheet
        title={t("vouchers.codes.title")}
        closeLabel={c.close}
        initialFocus="[data-codes-download]"
        onClose={ask}
        footer={
          <Button variant="primary" onClick={leave}>
            {t("vouchers.codes.done")}
          </Button>
        }
      >
        <NoticeLine
          messageKey="vouchers.codes.issued"
          params={{ count: batch.vouchers.length }}
          tone="ok"
        />
        <NoticeLine messageKey="vouchers.codes.warning" />
        <div className="d-sw-actions">
          <Button data-codes-download="" onClick={() => downloadCodes(batch)}>
            {t("vouchers.codes.download")}
          </Button>
          <Button
            onClick={() => void copyCodes(batch).then((ok) => setCopy(ok ? "copied" : "failed"))}
          >
            {t("vouchers.codes.copy")}
          </Button>
        </div>
        <output className="d-muted">
          {copy === "copied" ? t("vouchers.codes.copied") : null}
          {copy === "failed" ? t("vouchers.codes.copyFailed") : null}
        </output>
        <CodesTable batch={batch} />
      </Sheet>
      {form.ask ? (
        <ConfirmDialog
          title={t("vouchers.next.leaveTitle")}
          body={<p>{t("vouchers.next.leaveBody")}</p>}
          confirmLabel={t("vouchers.next.leaveConfirm")}
          cancelLabel={t("vouchers.next.leaveKeep")}
          destructive
          onConfirm={leave}
          onCancel={() => form.setAsk(false)}
        />
      ) : null}
    </>
  );
}

/** The unconfirmed attempt: no Issue here, only the way to the list to cancel what was not handed out. */
function UncertainSheet({
  held,
  draft,
  panel,
  onClose,
}: Readonly<{
  held: Extract<IssueHeld, { kind: "uncertain" }>;
  draft: DraftRef;
  panel: string;
  onClose: () => void;
}>) {
  const t = useT();
  const locale = useLocale();
  const c = panelCopyFor(locale);
  const form = useDraftForm<SheetDraft>(draft, panel);
  form.sync({ held: "uncertain" }, false);
  const leave = () => {
    form.settle();
    onClose();
  };
  const { attempt } = held;
  return (
    <Sheet
      title={t("vouchers.issue.title")}
      closeLabel={c.close}
      onClose={leave}
      footer={
        <Button variant="primary" onClick={leave}>
          {t("vouchers.issue.uncertainAction")}
        </Button>
      }
    >
      <NoticeLine messageKey="vouchers.issue.uncertain" requestId={held.requestId} />
      <p className="d-muted">
        {t("vouchers.issue.uncertainAttempt", {
          count: attempt.count,
          amount: formatVoucherAmount(attempt.amount_minor, CURRENCY),
          time: dateTimeYearLabel(held.at, locale),
        })}
      </p>
    </Sheet>
  );
}

export function VoucherIssueSheet({
  held,
  onHeld,
  ...rest
}: Readonly<FormProps & { held: IssueHeld | null }>): React.JSX.Element {
  if (held?.kind === "codes") {
    return (
      <CodesSheet batch={held.batch} draft={rest.draft} panel={rest.panel} onClose={rest.onClose} />
    );
  }
  if (held?.kind === "uncertain") {
    return (
      <UncertainSheet held={held} draft={rest.draft} panel={rest.panel} onClose={rest.onClose} />
    );
  }
  return <IssueForm {...rest} onHeld={onHeld} />;
}
