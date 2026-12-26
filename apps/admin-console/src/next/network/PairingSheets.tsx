import { useT } from "@/i18n";
import { usePrintInPlace, writeClipboard } from "@/lib/codeHandoff";
import type { PairingCodeIssued } from "@/lib/device-queries";
import {
  EMPTY_ISSUE_DRAFT,
  type FieldProblem,
  type IssueDraft,
  type IssueProblems,
  buildIssueBody,
  groupPairingCode,
  isPrefilled,
  minutesToLive,
  validateIssueDraft,
  validityOf,
} from "@/lib/pairingLogic";
import { useIssuePairingCode } from "@/lib/useIssuePairingCode";
import { useRateLimit } from "@/lib/useRateLimit";
import { useReceiptPrefill } from "@/lib/useReceiptPrefill";
import { useSingleFlight } from "@/lib/useSingleFlight";
import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router";
import { Sheet } from "../panel/Sheet";
import { WriteNoticeLine } from "../panel/WriteNotice";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, RefSelect, useFocusFirstInvalid } from "../panel/formParts";
import { PANEL_PARAM } from "../panel/param";
import { Button, ConfirmDialog, Field, TextInput } from "../ui";
import { Barcode } from "./Barcode";
import type { NetworkCopy } from "./copy";
import { When } from "./deviceParts";
import type { Directory } from "./directory";
import { useIssueStores } from "./issueScope";
import {
  type IssueNotice,
  type IssuePrefill,
  PAIRING_ISSUE,
  issueNotice,
} from "./pairingWriteLogic";

/**
 * RT-1798 (N5a) issue a plain pairing code (`?panel=pairing-issue`), as the classic `PairDrawer`:
 * the store and the terminal binding, then the code is shown ONCE. The code lives in this sheet's
 * state only: never in the page's draft, a toast, the query cache, storage or the URL. While it is
 * shown, Close, Escape and Back ask first ("the code will not be shown again"). Each submit makes a
 * new key and is never retried; no answer stops and points at the pending codes.
 */

function GroupedCode({ code }: Readonly<{ code: string }>) {
  return (
    <code dir="ltr" className="d-net-code">
      {groupPairingCode(code)}
    </code>
  );
}

export interface Shown {
  issued: PairingCodeIssued;
  storeName: string;
  zone?: string;
}

/** The printout: mounted only while printing, then the only thing on the page (print in place). */
function PrintSheet({ shown }: Readonly<{ shown: Shown }>) {
  const t = useT();
  return createPortal(
    <section className="d-net-print" data-ui="vnext" aria-hidden="true">
      <h2>{t("devices.issue.print.title")}</h2>
      <dl>
        <dt>{t("devices.issue.field.store")}</dt>
        <dd>
          <bdi dir="auto">{shown.storeName}</bdi>
        </dd>
        <dt>{t("devices.issue.print.terminal")}</dt>
        <dd>
          <bdi dir="auto">{shown.issued.terminalLabel}</bdi>
        </dd>
        <dt>{t("devices.issue.print.code")}</dt>
        <dd>
          <GroupedCode code={shown.issued.code} />
        </dd>
      </dl>
      <Barcode value={shown.issued.code} label={t("devices.issue.issued.barcode")} />
      <p>
        {t.rich("devices.issue.print.expires", {
          time: <When value={shown.issued.expiresAt} zone={shown.zone} />,
        })}
      </p>
    </section>,
    document.body,
  );
}

/** Copy says "copied" only once the clipboard took it; Print prints in place, as classic. */
function CodeActions({ shown }: Readonly<{ shown: Shown }>) {
  const t = useT();
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const { printing, print } = usePrintInPlace();
  async function copyCode(): Promise<void> {
    setCopy("idle");
    setCopy((await writeClipboard(shown.issued.code)) ? "copied" : "failed");
  }
  return (
    <div className="d-net-code-acts">
      <Button onClick={() => void copyCode()}>{t("devices.issue.issued.copy")}</Button>
      <Button onClick={print}>{t("devices.issue.issued.print")}</Button>
      <output className={copy === "failed" ? "d-net-copy-failed" : "d-muted"}>
        {copy === "copied" ? t("devices.issue.issued.copied") : null}
        {copy === "failed" ? t("devices.issue.issued.copyFailed") : null}
      </output>
      {printing ? <PrintSheet shown={shown} /> : null}
    </div>
  );
}

/** The issued code, its barcode, Copy and Print, and how long it is valid in store time. */
function IssuedCode({ shown }: Readonly<{ shown: Shown }>) {
  const t = useT();
  const validity = validityOf(minutesToLive(shown.issued));
  return (
    <section className="d-net-issued" aria-labelledby="d-net-issued-h">
      <h3 id="d-net-issued-h">{t("devices.issue.issued.title")}</h3>
      <div className="d-net-issued-code">
        <span className="d-muted">{t("devices.issue.issued.code")}</span>
        <GroupedCode code={shown.issued.code} />
        <Barcode value={shown.issued.code} label={t("devices.issue.issued.barcode")} />
      </div>
      <CodeActions shown={shown} />
      <p className="d-net-once">{t("devices.issue.issued.once")}</p>
      <p>
        {t.rich(validity.key, {
          count: validity.count,
          time: <When value={shown.issued.expiresAt} zone={shown.zone} />,
        })}
      </p>
    </section>
  );
}

/**
 * The sheet while the code is shown. Back took `?panel` off the URL (the page keeps this sheet
 * mounted meanwhile): ask, then Close ends it, Keep goes forward to its entry again.
 */
export function IssuedSheet({
  c,
  shown,
  onDone,
  onForward,
  panel = PAIRING_ISSUE,
  title,
}: Readonly<{
  c: NetworkCopy;
  shown: Shown;
  onDone: () => void;
  onForward: () => void;
  /** The sheet's `?panel` value: Back took it off when the URL no longer has it. */
  panel?: string;
  title?: string;
}>) {
  const t = useT();
  const [params] = useSearchParams();
  const away = params.get(PANEL_PARAM) !== panel;
  const [asked, setAsked] = useState(false);
  const asking = asked || away;
  return (
    <>
      <Sheet
        title={title ?? t("devices.issue.title.pair")}
        closeLabel={c.close}
        onClose={() => setAsked(true)}
        footer={
          <Button variant="primary" onClick={onDone}>
            {t("devices.flow.done")}
          </Button>
        }
      >
        <IssuedCode shown={shown} />
      </Sheet>
      {asking ? (
        <ConfirmDialog
          title={c.leaveCodeTitle}
          body={<p>{c.leaveCodeBody}</p>}
          confirmLabel={c.leaveCode}
          cancelLabel={c.keepCode}
          destructive
          onConfirm={onDone}
          onCancel={() => {
            setAsked(false);
            if (away) onForward();
          }}
        />
      ) : null}
    </>
  );
}

const err = (t: ReturnType<typeof useT>, p?: FieldProblem) => (p ? t(p.key, p.params) : undefined);

/** One free-text field of the binding: either script, so its direction follows what is typed. */
export function TextField({
  label,
  hint,
  problem,
  value,
  required,
  optional,
  ltr,
  area,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  hint?: string;
  problem?: FieldProblem;
  value: string;
  required?: boolean;
  optional?: string;
  ltr?: boolean;
  area?: boolean;
  disabled: boolean;
  onChange: (v: string) => void;
}>) {
  const t = useT();
  return (
    <Field
      label={label}
      hint={hint}
      error={err(t, problem)}
      required={required}
      optionalLabel={optional}
    >
      {(ids) =>
        area ? (
          <span className="d-input d-prod-textarea">
            <textarea
              id={ids.id}
              aria-describedby={ids.describedBy}
              aria-invalid={ids.invalid || undefined}
              aria-required={required || undefined}
              rows={3}
              dir="auto"
              value={value}
              disabled={disabled}
              onChange={(e) => onChange(e.target.value)}
            />
          </span>
        ) : (
          <TextInput
            id={ids.id}
            aria-describedby={ids.describedBy}
            aria-required={required || undefined}
            invalid={ids.invalid}
            dir={ltr ? "ltr" : "auto"}
            autoComplete="off"
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          />
        )
      }
    </Field>
  );
}

function storesHint(
  c: NetworkCopy,
  state: "loading" | "ready" | "error",
  count: number,
): string | undefined {
  if (state === "loading") return c.loadingStores;
  if (state === "error") return c.storesNotLoaded;
  return count === 0 ? c.noStoresToIssue : undefined;
}

interface IssueFieldProps {
  c: NetworkCopy;
  values: IssueDraft;
  problems: IssueProblems;
  stores: ReadonlyArray<readonly [string, string]>;
  storesState: "loading" | "ready" | "error";
  onRetryStores: () => void;
  disabled: boolean;
  set: (patch: Partial<IssueDraft>) => void;
}

export function IssueFields({
  c,
  values,
  problems,
  stores,
  storesState,
  onRetryStores,
  disabled,
  set,
  fixedStore,
}: Readonly<
  IssueFieldProps & {
    /** A replacement stays in its device's store: the store is named, not chosen (classic). */
    fixedStore?: string;
  }
>) {
  const t = useT();
  useReceiptPrefill(values, set);
  return (
    <>
      {fixedStore === undefined ? (
        <StorePick
          c={c}
          values={values}
          problems={problems}
          stores={stores}
          storesState={storesState}
          onRetryStores={onRetryStores}
          disabled={disabled}
          set={set}
        />
      ) : (
        <p className="d-net-fixed">
          <span className="d-muted">{t("devices.issue.field.store")}</span>{" "}
          <bdi dir="auto">{fixedStore}</bdi>
        </p>
      )}
      <IssueTextFields values={values} problems={problems} disabled={disabled} set={set} />
    </>
  );
}

function StorePick({
  c,
  values,
  problems,
  stores,
  storesState,
  onRetryStores,
  disabled,
  set,
}: Readonly<IssueFieldProps>) {
  const t = useT();
  return (
    <>
      <RefSelect
        label={t("devices.issue.field.store")}
        required
        error={err(t, problems.storeId)}
        hint={storesHint(c, storesState, stores.length)}
        value={values.storeId}
        options={[["", t("devices.issue.field.storeChoose")], ...stores]}
        disabled={disabled}
        onChange={(storeId) => set({ storeId })}
      />
      {storesState === "error" ? (
        <Button size="sm" onClick={onRetryStores}>
          {t("devices.list.retry")}
        </Button>
      ) : null}
    </>
  );
}

function IssueTextFields({
  values,
  problems,
  disabled,
  set,
}: Readonly<{
  values: IssueDraft;
  problems: IssueProblems;
  disabled: boolean;
  set: (patch: Partial<IssueDraft>) => void;
}>) {
  const t = useT();
  return (
    <>
      <TextField
        label={t("devices.issue.field.terminalLabel")}
        hint={t("devices.issue.field.terminalLabelHelp")}
        problem={problems.terminalLabel}
        value={values.terminalLabel}
        disabled={disabled}
        onChange={(terminalLabel) => set({ terminalLabel })}
      />
      <fieldset className="d-net-binding">
        <legend>{t("devices.issue.bindingTitle")}</legend>
        <p className="d-muted">{t("devices.issue.bindingHelp")}</p>
        <TextField
          label={t("devices.issue.field.branchName")}
          required
          problem={problems.branchName}
          value={values.branchName}
          disabled={disabled}
          onChange={(branchName) => set({ branchName })}
        />
        <TextField
          label={t("devices.issue.field.branchAddress")}
          required
          area
          problem={problems.branchAddress}
          value={values.branchAddress}
          disabled={disabled}
          onChange={(branchAddress) => set({ branchAddress })}
        />
        <TextField
          label={t("devices.issue.field.taxRegistrationId")}
          required
          ltr
          problem={problems.taxRegistrationId}
          value={values.taxRegistrationId}
          disabled={disabled}
          onChange={(taxRegistrationId) => set({ taxRegistrationId })}
        />
      </fieldset>
    </>
  );
}

export function IssueNoticeLine({
  notice,
  onCodes,
}: Readonly<{ notice: IssueNotice; onCodes: () => void }>) {
  const t = useT();
  return (
    <WriteNoticeLine
      notice={{
        kind: "render",
        render: {
          kind: "banner",
          messageKey: notice.messageKey,
          requestId: notice.requestId,
          variant: notice.variant,
        },
      }}
      action={
        notice.codesLink ? (
          <Button size="sm" onClick={onCodes}>
            {t("devices.issue.viewCodes")}
          </Button>
        ) : undefined
      }
    />
  );
}

/** The form until the code is issued. Its draft holds the five fields only, never the code. */
function IssueForm({
  c,
  draft,
  prefill,
  directory,
  onClose,
  onIssued,
  onCodes,
}: Readonly<{
  c: NetworkCopy;
  draft: DraftRef;
  prefill?: IssuePrefill;
  directory: Directory;
  onClose: () => void;
  onIssued: (shown: Shown) => void;
  onCodes: () => void;
}>) {
  const t = useT();
  const formId = useId();
  const form = useDraftForm<IssueDraft>(draft, PAIRING_ISSUE);
  const issue = useIssuePairingCode();
  const singleFlight = useSingleFlight();
  const waiting = useRateLimit().active;
  const focusInvalid = useFocusFirstInvalid(formId);
  const owned = useIssueStores();
  const [values, setValues] = useState<IssueDraft>(
    () => form.restored ?? { ...EMPTY_ISSUE_DRAFT, ...prefill },
  );
  const [problems, setProblems] = useState<IssueProblems>({});
  const [notice, setNotice] = useState<IssueNotice>();
  const busy = issue.isPending;
  const start = { ...EMPTY_ISSUE_DRAFT, ...prefill };
  const dirty = (Object.keys(start) as (keyof IssueDraft)[]).some(
    (k) => values[k] !== start[k] && !isPrefilled(values, k),
  );
  form.sync(values, dirty);
  // The D7 rule: only the person's own stores, narrowed as the server narrows the issue.
  const stores = owned.stores;
  // A prefilled store the person cannot issue in (a reissue from another scope) is not chosen.
  const storeId = stores.some(([id]) => id === values.storeId) ? values.storeId : "";

  async function issueOnce(): Promise<boolean> {
    try {
      const res = await issue.mutateAsync(buildIssueBody({ ...values, storeId }));
      if (res.status === 201 && res.data) {
        const issued = res.data;
        issue.reset();
        form.settle();
        onIssued({
          issued,
          storeName: directory.nameOf(issued.storeId) ?? t("devices.list.unknownStore"),
          zone: directory.zoneOf(issued.storeId),
        });
        return true;
      }
      setNotice(issueNotice(res));
    } catch {
      setNotice(issueNotice(null));
    }
    return false;
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy) return;
    const found = validateIssueDraft({ ...values, storeId });
    setProblems(found);
    if (Object.keys(found).length > 0) {
      focusInvalid();
      return;
    }
    setNotice(undefined);
    await singleFlight(() => form.track(issueOnce, () => setNotice(issueNotice(null))));
  }

  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      title={t("devices.issue.title.pair")}
      initialFocus="select"
      formId={formId}
      submitLabel={t("devices.issue.confirm")}
      submitDisabled={waiting}
    >
      {notice ? (
        <IssueNoticeLine
          notice={notice}
          onCodes={() => {
            // Nothing typed is kept: the person goes to the list to check what the server made.
            form.settle();
            onCodes();
          }}
        />
      ) : null}
      <p className="d-muted">{t("devices.issue.intro.pair")}</p>
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        <IssueFields
          c={c}
          values={{ ...values, storeId }}
          problems={problems}
          stores={stores}
          storesState={owned.state}
          onRetryStores={owned.retry}
          disabled={busy}
          set={(patch) => setValues((v) => ({ ...v, ...patch }))}
        />
      </form>
    </FormSheet>
  );
}

/**
 * The issue sheet: the form, then the code. The page keeps this mounted while `shown` (passed back
 * through `onShown`), so Back cannot drop the code unasked.
 */
export function IssueSheet({
  c,
  draft,
  prefill,
  directory,
  onClose,
  onShown,
  onForward,
  onCodes,
}: Readonly<{
  c: NetworkCopy;
  draft: DraftRef;
  prefill?: IssuePrefill;
  directory: Directory;
  onClose: () => void;
  /** The code is on screen (true) or gone (false): the page keeps the sheet while it is shown. */
  onShown: (shown: boolean) => void;
  /** Back while the code shows, then Keep: forward to the sheet's entry again. */
  onForward: () => void;
  /** No answer: close and show the pending codes, read again. */
  onCodes: () => void;
}>) {
  const [shown, setShown] = useState<Shown | null>(null);
  if (shown) {
    return (
      <IssuedSheet
        c={c}
        shown={shown}
        onForward={onForward}
        onDone={() => {
          setShown(null);
          onShown(false);
          onClose();
        }}
      />
    );
  }
  return (
    <IssueForm
      c={c}
      draft={draft}
      prefill={prefill}
      directory={directory}
      onClose={onClose}
      onCodes={onCodes}
      onIssued={(next) => {
        setShown(next);
        onShown(true);
      }}
    />
  );
}
