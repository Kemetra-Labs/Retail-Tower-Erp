import { formatDateTime, useLocale, useT } from "@/i18n";
import {
  type Rf2ErrorRender,
  type StoreTimezoneChangePreview,
  mapRf2Error,
  rf2QueryKeys,
} from "@/lib/rf2-queries";
import { saveStore } from "@/lib/saveStore";
import {
  DEFAULT_STORE_TIMEZONE,
  isIanaTimezone,
  timezoneOptions,
  zoneLabel,
} from "@/lib/timezones";
import { useRateLimit } from "@/lib/useRateLimit";
import { type StoreFormErrors, useStoreFormErrors } from "@/lib/useStoreFormErrors";
import type { Store, StoreListResult } from "@/lib/useStoreList";
import {
  storeStatusMutationKey,
  useRefreshStoreTimezone,
  useStoreMutations,
  useStoreStatusMutation,
} from "@/lib/useStoreWrites";
import { type TimezoneChange, useTimezoneChange } from "@/lib/useTimezoneChange";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState } from "react";
import { type WriteNotice, WriteNoticeLine } from "../panel/WriteNotice";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, RefSelect, useFocusFirstInvalid } from "../panel/formParts";
import { Mono } from "../sales/writeParts";
import { Button, Check, ConfirmDialog, Field, TextInput } from "../ui";
import type { NetworkCopy } from "./copy";
import {
  type CreateCheck,
  REQUEST_FAILED,
  STORE_EDIT,
  STORE_NEW,
  STORE_ZONE,
  checkCreate,
  idsOf,
  locksForm,
  noticeOf,
} from "./storeWriteLogic";

/**
 * RT-1796 (N3) the store sheets of the Stores & team workspace, on the existing store commands
 * (`POST /stores`, `PATCH /stores/:id`, the time-zone preview) and the classic hooks moved to `lib`
 * (`useStoreMutations`, `saveStore`, `useStoreFormErrors`, `useTimezoneChange`): the same bodies and
 * the same error words as the classic form. Create (`?panel=store-new`) takes name, code and zone.
 * Edit (`?panel=store-edit`) renames only; the code never changes. The zone change
 * (`?panel=store-timezone`) sends its three fields together, and only after the impact review box is
 * ticked on a fresh preview. Nothing is retried on its own.
 */

interface SheetProps {
  c: NetworkCopy;
  tenantId: string;
  draft: DraftRef;
  onClose: () => void;
}

/** A line above the form: a failed save, or where an unanswered create stands. */
function Notice({ notice }: Readonly<{ notice: WriteNotice | undefined }>) {
  return notice ? <WriteNoticeLine notice={notice} /> : null;
}

/** The line a failed save leaves (classic `useStoreFormErrors` keeps the render). */
function failureOf(errors: StoreFormErrors, editing: boolean): WriteNotice | undefined {
  if (errors.scopeLost) {
    return noticeOf({ kind: "scope-required", messageKey: "stores.errors.scopeRequired" }, editing);
  }
  return errors.banner ? noticeOf(errors.banner, editing) : undefined;
}

/**
 * The zone sheet's own rule: "close the open shift" is dropped once the fresh preview says the pricing
 * blocks the change, because closing it would not help (RTV-20 B6). The impact then says why.
 */
function zoneFailureOf(errors: StoreFormErrors, pricingBlocked: boolean): WriteNotice | undefined {
  const openShift = errors.banner?.messageKey === "stores.errors.storeHasOpenShift";
  return pricingBlocked && openShift ? undefined : failureOf(errors, true);
}

/** The status toggle and a name or zone save never run at the same time (classic rule). */
function useStatusBusy(storeId: string | undefined): boolean {
  return useIsMutating({ mutationKey: storeStatusMutationKey(storeId ?? "") }) > 0;
}

/**
 * The store time-zone select (classic `TimezoneField`): common zones first, then every other zone.
 * The store's own zone is always one of the options, so it is shown, never replaced.
 */
function ZoneSelect(
  p: Readonly<{
    label: string;
    hint: string;
    value: string;
    current?: string;
    error?: string;
    required?: boolean;
    disabled: boolean;
    onChange: (zone: string) => void;
  }>,
) {
  const t = useT();
  const locale = useLocale();
  const groups = useMemo(() => {
    const zones = timezoneOptions(p.current);
    const pairs = (list: readonly string[]) => list.map((z) => [z, zoneLabel(z, locale)] as const);
    return [
      { label: t("stores.form.timezoneGroupCommon"), options: pairs(zones.common) },
      { label: t("stores.form.timezoneGroupOther"), options: pairs(zones.other) },
    ];
  }, [p.current, locale, t]);
  return <RefSelect {...p} options={[]} groups={groups} />;
}

/** The store name field, shared by create and rename. */
function NameField({
  label,
  error,
  value,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  error?: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}>) {
  return (
    <Field label={label} error={error} required>
      {(ids) => (
        <TextInput
          id={ids.id}
          aria-describedby={ids.describedBy}
          aria-required
          invalid={ids.invalid}
          value={value}
          disabled={disabled}
          dir="auto"
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

/** A zone as the classic `ZoneName`: the IANA name, isolated left to right. */
function Zone({ zone }: Readonly<{ zone: string }>) {
  return <bdi dir="ltr">{zone}</bdi>;
}

/**
 * What stands in the way, or that nothing does. The pricing block replaces the open-shift line: nobody
 * should close a shift for a change that would still be refused (RTV-20 B6).
 */
function ImpactBlock({
  open,
  pricingBlocked,
}: Readonly<{ open: number; pricingBlocked: boolean }>) {
  const t = useT();
  if (pricingBlocked) {
    return <li className="d-net-impact-block">{t("stores.timezone.impact.pricingBlocked")}</li>;
  }
  return (
    <li className={open > 0 ? "d-net-impact-block" : undefined}>
      {open > 0
        ? t("stores.timezone.impact.openShifts", { count: open })
        : t("stores.timezone.impact.noOpenShifts")}
    </li>
  );
}

/** RTV-70: a recent stock count holds the zone. The time is in the store's own zone, as it is now. */
function CountBlock({ preview }: Readonly<{ preview: StoreTimezoneChangePreview }>) {
  const t = useT();
  const until = preview.stock_count_blocks_change_until;
  if (!until) return null;
  const time = formatDateTime(until, { timeZone: preview.current_timezone });
  return (
    <li className="d-net-impact-block">{t("stores.timezone.impact.countBlocked", { time })}</li>
  );
}

/**
 * The impact facts (classic `TimezoneImpact`). The business dates are plain `YYYY-MM-DD` strings,
 * shown as they are: parsing them as instants would move them a day in some zones.
 */
function ImpactFacts({
  preview,
  pricingBlocked,
}: Readonly<{ preview: StoreTimezoneChangePreview; pricingBlocked: boolean }>) {
  const t = useT();
  return (
    <ul className="d-net-impact">
      <li>
        {t.rich("stores.timezone.impact.zones", {
          current: <Zone zone={preview.current_timezone} />,
          proposed: <Zone zone={preview.proposed_timezone} />,
        })}
      </li>
      <li>
        {preview.business_date_changes_now
          ? t.rich("stores.timezone.impact.dateChanges", {
              from: <bdi dir="ltr">{preview.business_date_current}</bdi>,
              to: <bdi dir="ltr">{preview.business_date_proposed}</bdi>,
            })
          : t.rich("stores.timezone.impact.dateSame", {
              date: <bdi dir="ltr">{preview.business_date_current}</bdi>,
            })}
      </li>
      <ImpactBlock open={preview.open_shift_count} pricingBlocked={pricingBlocked} />
      {pricingBlocked ? null : <CountBlock preview={preview} />}
      <li className="d-muted">{t("stores.timezone.impact.history")}</li>
    </ul>
  );
}

function ImpactBody({ change, busy }: Readonly<{ change: TimezoneChange; busy: boolean }>) {
  const t = useT();
  const result = change.previewResult;
  if (change.isPreviewing || !result) return <output>{t("stores.timezone.impact.loading")}</output>;
  if (result.kind === "error") {
    const { render } = result;
    const requestId = "requestId" in render ? render.requestId : undefined;
    return (
      <WriteNoticeLine
        notice={{
          kind: "render",
          render: { kind: "banner", messageKey: render.messageKey, requestId },
        }}
      />
    );
  }
  if (change.noOp) return <p>{t("stores.timezone.impact.noChange")}</p>;
  return (
    <>
      <ImpactFacts preview={result.preview} pricingBlocked={change.pricingBlocked} />
      {change.blocked ? null : (
        <Check
          label={t("stores.timezone.impact.review")}
          checked={change.reviewed}
          disabled={busy}
          onChange={(e) => change.setReviewed(e.target.checked)}
        />
      )}
    </>
  );
}

/** Nothing until a zone other than the store's own is chosen; then the review, read fresh. */
function Impact({
  c,
  change,
  busy,
}: Readonly<{ c: NetworkCopy; change: TimezoneChange; busy: boolean }>) {
  const t = useT();
  if (!change.changed) return <p className="d-muted">{c.zoneUnchanged}</p>;
  return (
    <section className="d-net-review" aria-label={t("stores.timezone.impact.title")}>
      <h3>{t("stores.timezone.impact.title")}</h3>
      {/* Polite: the preview arriving, or an open shift, is announced. */}
      <div aria-live="polite">
        <ImpactBody change={change} busy={busy} />
      </div>
    </section>
  );
}

/* ---------- create ---------- */

interface CreateDraft {
  name: string;
  code: string;
  zone: string;
}

/** The line each check state shows; `created` and `taken` show none (the sheet closes or the field says it). */
function checkLineOf(
  c: NetworkCopy,
  check: CreateCheck | "checking" | null,
): { words: string; warn: boolean; retry: boolean } | null {
  if (check === null) return null;
  if (check === "checking") return { words: c.createChecking, warn: false, retry: false };
  switch (check.kind) {
    case "absent":
      return { words: c.createAbsent, warn: false, retry: false };
    case "other":
      return { words: c.createdEarlier, warn: true, retry: false };
    case "unknown":
      return { words: c.createUnknown, warn: true, retry: true };
    default:
      return null;
  }
}

function CheckLine({
  c,
  check,
  onCheck,
}: Readonly<{ c: NetworkCopy; check: CreateCheck | "checking" | null; onCheck: () => void }>) {
  const line = checkLineOf(c, check);
  if (!line) return null;
  return (
    <div
      className={line.warn ? "d-linebanner d-linebanner--warn" : "d-linebanner"}
      role={line.warn ? "alert" : "status"}
    >
      <span className="sp">{line.words}</span>
      {line.retry ? (
        <button type="button" className="d-btn d-btn--sm" onClick={onCheck}>
          {c.checkAgain}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Add a store (`?panel=store-new`) to the active organization. The zone is required with Africa/Cairo
 * chosen (owner decision RT-477 c12083; the contract keeps it optional). The create is unkeyed: when
 * it never answers, the roster is read again and searched for the code before Save is offered again
 * (a store found is opened, never created twice).
 */
export function CreateStoreSheet(
  p: Readonly<
    SheetProps & { tenantName: string; onCreated: (storeId: string, name: string) => void }
  >,
): React.JSX.Element {
  const { c } = p;
  const t = useT();
  const qc = useQueryClient();
  const formId = useId();
  const { create } = useStoreMutations(p.tenantId);
  const waiting = useRateLimit().active;
  const form = useDraftForm<CreateDraft>(p.draft, STORE_NEW);
  const [values, setValues] = useState<CreateDraft>(
    () => form.restored ?? { name: "", code: "", zone: DEFAULT_STORE_TIMEZONE },
  );
  const [submitted, setSubmitted] = useState(false);
  const [check, setCheck] = useState<CreateCheck | "checking" | null>(null);
  const [locked, setLocked] = useState(false);
  // The roster's store ids when Save was pressed: a code found later on one of them was not this create.
  const rosterIds = useRef<ReadonlySet<string>>(new Set());
  /**
   * The code of creates that got no answer and are not yet seen, with the roster read before the
   * first and what each of them sent: a store found later is one of them only if it matches one.
   */
  const unanswered = useRef<{
    code: string;
    ids: ReadonlySet<string>;
    sent: ReadonlyArray<{ name: string; timezone: string }>;
  } | null>(null);
  const errors = useStoreFormErrors(() => {});
  const focusInvalid = useFocusFirstInvalid(formId);
  const dirty = values.name !== "" || values.code !== "" || values.zone !== DEFAULT_STORE_TIMEZONE;
  form.sync(values, dirty);
  const busy = create.isPending || check === "checking";
  const blank = (v: string) => submitted && v.trim() === "";
  const nameError = blank(values.name) ? c.nameRequired : undefined;
  const codeError = blank(values.code)
    ? c.codeRequired
    : errors.codeError
      ? t(errors.codeError)
      : undefined;
  const zoneError = errors.timezoneError ? t(errors.timezoneError) : undefined;
  const unknown = check !== null && check !== "checking" && check.kind === "unknown";
  const set = (patch: Partial<CreateDraft>) => setValues((v) => ({ ...v, ...patch }));

  /** What the form sends now. */
  const sending = () => ({ name: values.name.trim(), timezone: values.zone });
  /** What the unanswered creates of this code sent (none for another code). */
  const heldSends = (code: string) =>
    unanswered.current?.code === code ? unanswered.current.sent : [];
  /** A create of this code got no answer: keep what it sent, beside any earlier one. */
  function remember(code: string, sent: { name: string; timezone: string }): void {
    const held = unanswered.current?.code === code ? unanswered.current : null;
    unanswered.current = {
      code,
      ids: held?.ids ?? rosterIds.current,
      sent: [...(held?.sent ?? []), sent],
    };
  }

  /** Read the roster again and look for the code: the only way to know an unanswered create. */
  async function lookFor(code: string): Promise<boolean> {
    const before = rosterIds.current;
    setCheck("checking");
    const key = rf2QueryKeys.stores(p.tenantId);
    let found: CreateCheck = { kind: "unknown" };
    try {
      await qc.refetchQueries({ queryKey: key, exact: true }, { throwOnError: true });
      // A failed read keeps the roster read before: it says nothing about the new store.
      const state = qc.getQueryState(key);
      const fresh = state?.status === "success" && state.dataUpdatedAt >= state.errorUpdatedAt;
      const roster = qc.getQueryData<StoreListResult>(key);
      if (fresh) found = checkCreate(roster, code, before, sending(), heldSends(code));
    } catch {
      found = { kind: "unknown" };
    }
    setCheck(found);
    // The code was another store's before this create: a conflict, said on the code field.
    if (found.kind === "taken") {
      errors.show({ kind: "conflict", field: "code", messageKey: "stores.errors.codeConflict" });
      focusInvalid();
    }
    // Until the roster shows it, an unanswered create of this code may still land: keep the roster
    // read before it, so a later conflict on the same code is checked against that, not a newer one.
    unanswered.current =
      found.kind === "created" ? null : { code, ids: before, sent: heldSends(code) };
    if (found.kind !== "created") return false;
    form.settle();
    p.onCreated(found.storeId, values.name.trim());
    return true;
  }

  async function write(name: string, code: string): Promise<boolean> {
    try {
      const outcome = await saveStore({
        mode: "create",
        submit: () => create.mutateAsync({ name, code, timezone: values.zone }),
      });
      if ("render" in outcome) {
        // A conflict on the code of an earlier unanswered create may be that very store. As with
        // `checkCreate`, a store someone else made with this code since that read counts too.
        const own = outcome.render.kind === "conflict" && unanswered.current?.code === code;
        if (own) return lookFor(code);
        errors.show(outcome.render);
        setLocked(locksForm(outcome.render));
        focusInvalid();
        return false;
      }
      form.settle();
      if (outcome.id) p.onCreated(outcome.id, name);
      else p.onClose();
      return true;
    } catch {
      // No answer: the store may exist. Never offer Save again before the roster says it does not.
      remember(code, { name, timezone: values.zone });
      return lookFor(code);
    }
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy || waiting || locked || unknown) return;
    setSubmitted(true);
    errors.clear();
    const name = values.name.trim();
    const code = values.code.trim();
    if (!name || !code) {
      focusInvalid();
      return;
    }
    if (!isIanaTimezone(values.zone)) {
      errors.setTimezoneError("stores.errors.timezoneInvalid");
      focusInvalid();
      return;
    }
    setCheck(null);
    const held = unanswered.current?.code === code ? unanswered.current.ids : null;
    rosterIds.current =
      held ?? idsOf(qc.getQueryData<StoreListResult>(rf2QueryKeys.stores(p.tenantId)));
    await form.track(
      () => write(name, code),
      () => errors.setBanner({ kind: "generic", messageKey: "errors.generic" }),
    );
  }

  const failure = failureOf(errors, false);
  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={busy}
      onClose={p.onClose}
      title={c.newStore}
      initialFocus="input"
      formId={formId}
      submitLabel={t("stores.form.create")}
      submitDisabled={waiting || locked || unknown || errors.scopeLost}
    >
      <Notice notice={failure} />
      <CheckLine c={c} check={check} onCheck={() => void lookFor(values.code.trim())} />
      <p className="d-muted">
        {t.rich("stores.form.scopeLine", { tenant: <bdi>{p.tenantName}</bdi> })}
      </p>
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        <NameField
          label={t("stores.form.nameLabel")}
          error={nameError}
          value={values.name}
          disabled={busy || locked}
          onChange={(name) => set({ name })}
        />
        <Field
          label={t("stores.form.codeLabel")}
          hint={t("stores.form.codeHintCreate")}
          error={codeError}
          required
        >
          {(ids) => (
            <TextInput
              id={ids.id}
              aria-describedby={ids.describedBy}
              aria-required
              invalid={ids.invalid}
              value={values.code}
              disabled={busy || locked}
              dir="ltr"
              className="d-mono"
              autoComplete="off"
              onChange={(e) => {
                set({ code: e.target.value });
                // A new code is a new store: what the last check found no longer applies.
                if (check !== "checking") setCheck(null);
              }}
            />
          )}
        </Field>
        <ZoneSelect
          label={t("stores.field.timezone")}
          hint={t("stores.form.timezoneHintCreate")}
          value={values.zone}
          error={zoneError}
          required
          disabled={busy || locked}
          onChange={(zone) => {
            errors.setTimezoneError(undefined);
            set({ zone });
          }}
        />
      </form>
    </FormSheet>
  );
}

/* ---------- edit (name) and time zone ---------- */

type EditProps = SheetProps & { store: Store; onSaved: () => void };

type UpdateBody = Parameters<ReturnType<typeof useStoreMutations>["update"]["mutateAsync"]>[0];

/**
 * What the rename and zone sheets share: one `PATCH /stores/:id` through `saveStore`, held by the
 * page while in flight, and the reasons Save waits (the rate-limit window, a status change in
 * flight, a form a failed answer locked).
 */
function useStoreUpdate(p: Readonly<EditProps>, panel: string) {
  const formId = useId();
  const { update } = useStoreMutations(p.tenantId, p.store.id);
  const waiting = useRateLimit().active;
  const statusBusy = useStatusBusy(p.store.id);
  const form = useDraftForm<string>(p.draft, panel);
  const [locked, setLocked] = useState(false);
  const focusInvalid = useFocusFirstInvalid(formId);
  const busy = update.isPending;
  /** Send `body`; a failed answer goes to `failed`, a throw to `thrown`. */
  const run = (body: UpdateBody, failed: (render: Rf2ErrorRender) => void, thrown: () => void) =>
    form.track(async () => {
      const outcome = await saveStore({
        mode: "edit",
        storeId: p.store.id,
        submit: () => update.mutateAsync(body),
      });
      if ("render" in outcome) {
        failed(outcome.render);
        setLocked(locksForm(outcome.render));
        focusInvalid();
        return false;
      }
      form.settle();
      p.onSaved();
      return true;
    }, thrown);
  return {
    formId,
    form,
    busy,
    statusBusy,
    locked,
    focusInvalid,
    run,
    /** Save waits: in flight, rate limited, a status change in flight, or locked by an answer. */
    held: busy || waiting || statusBusy || locked,
    sheet: {
      c: p.c,
      form,
      busy,
      onClose: p.onClose,
      productName: p.store.name,
      formId,
    },
    blocked: waiting || statusBusy || locked,
  };
}

/** The frame both edit sheets share: the sheet, the failure line, the status wait, the form. */
function UpdateSheet({
  c,
  w,
  dirty,
  title,
  initialFocus,
  submitLabel,
  submitDisabled,
  notice,
  onSubmit,
  children,
}: Readonly<{
  c: NetworkCopy;
  w: ReturnType<typeof useStoreUpdate>;
  dirty: boolean;
  title: string;
  initialFocus: string;
  submitLabel: string;
  submitDisabled: boolean;
  notice: WriteNotice | undefined;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => Promise<void>;
  children: React.ReactNode;
}>) {
  return (
    <FormSheet
      {...w.sheet}
      dirty={dirty}
      title={title}
      initialFocus={initialFocus}
      submitLabel={submitLabel}
      submitDisabled={submitDisabled}
    >
      <Notice notice={notice} />
      {w.statusBusy ? <p className="d-muted">{c.statusBusy}</p> : null}
      <form
        id={w.formId}
        onSubmit={(e) => void onSubmit(e)}
        noValidate
        className="d-prod-editfields"
      >
        {children}
      </form>
    </FormSheet>
  );
}

/** Rename a store (`?panel=store-edit`): the name only; the code is shown and never sent. */
export function EditStoreSheet(p: Readonly<EditProps>): React.JSX.Element {
  const { c, store } = p;
  const t = useT();
  const w = useStoreUpdate(p, STORE_EDIT);
  const [initial] = useState(store.name);
  const [name, setName] = useState(() => w.form.restored ?? initial);
  const [submitted, setSubmitted] = useState(false);
  const [notice, setNotice] = useState<WriteNotice>();
  // What is sent is the trimmed name: a change only when that differs from what is stored (spaces
  // typed around an unchanged name are not one; trimming a stored padded name is).
  const dirty = name !== initial && name.trim() !== initial;
  w.form.sync(name, dirty);
  const nameError = submitted && name.trim() === "" ? c.nameRequired : undefined;

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (w.held || !dirty) return;
    setSubmitted(true);
    if (name.trim() === "") {
      w.focusInvalid();
      return;
    }
    setNotice(undefined);
    await w.run(
      { name: name.trim() },
      (render) => setNotice(noticeOf(render, true)),
      () => setNotice(REQUEST_FAILED),
    );
  }

  return (
    <UpdateSheet
      c={c}
      w={w}
      dirty={dirty}
      title={c.editTitle}
      initialFocus="input"
      submitLabel={t("stores.form.saveChanges")}
      // An unchanged name has nothing to send.
      submitDisabled={w.blocked || !dirty}
      notice={notice}
      onSubmit={onSubmit}
    >
      <NameField
        label={t("stores.form.nameLabel")}
        error={nameError}
        value={name}
        disabled={w.busy || w.locked}
        onChange={setName}
      />
      <dl className="d-kv">
        <dt>{t("stores.form.codeLabel")}</dt>
        <dd>
          <Mono value={store.code} />
          <div className="d-muted">{t("stores.form.codeHintEdit")}</div>
        </dd>
      </dl>
    </UpdateSheet>
  );
}

/**
 * Change a store's time zone (`?panel=store-timezone`). The preview is read fresh for each zone and
 * never from cache; the three fields travel together, only once the review box is ticked on that
 * preview. When the zone moved under the person (`timezone_changed_concurrently`) or a shift opened
 * (`store_has_open_shift`) or the pricing blocks it (RTV-20 B6), the store is read again, the preview dropped and the review asked again.
 */
export function ZoneSheet(p: Readonly<EditProps>): React.JSX.Element {
  const { c, store } = p;
  const t = useT();
  const w = useStoreUpdate(p, STORE_ZONE);
  const change = useTimezoneChange(
    store.id,
    store.timezone,
    store.timezone ?? "UTC",
    w.form.restored,
  );
  const refresh = useRefreshStoreTimezone(store.id);
  const errors = useStoreFormErrors(() => {
    change.resetReview();
    void refresh();
  });
  w.form.sync(change.zone, change.changed);
  const ready = change.changed && !change.noOp && change.canSave;

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (w.held || !ready) return;
    errors.clear();
    const body = change.payload();
    // All three fields or none: without a reviewed preview there is nothing to send.
    if (!body.timezone) return;
    await w.run(body, errors.show, () =>
      errors.setBanner({ kind: "generic", messageKey: "errors.generic" }),
    );
  }

  return (
    <UpdateSheet
      c={c}
      w={w}
      dirty={change.changed}
      title={c.zoneTitle}
      initialFocus="select"
      submitLabel={c.zoneSave}
      submitDisabled={w.blocked || !ready || errors.scopeLost}
      notice={zoneFailureOf(errors, change.pricingBlocked)}
      onSubmit={onSubmit}
    >
      <ZoneSelect
        label={t("stores.field.timezone")}
        hint={t("stores.form.timezoneHintEdit")}
        value={change.zone}
        current={store.timezone}
        error={errors.timezoneError ? t(errors.timezoneError) : undefined}
        disabled={w.busy || w.locked}
        onChange={(zone) => {
          errors.setTimezoneError(undefined);
          change.select(zone);
        }}
      />
      <Impact c={c} change={change} busy={w.busy} />
    </UpdateSheet>
  );
}

/* ---------- status ---------- */

/**
 * Suspend or activate a store (classic `StoreStatusSection`: the V1 `is_active` flag, nothing more).
 * Suspending asks first, naming the store; activating is one press. A failure stays on the section
 * with the request id. While it is in flight the name and zone sheets cannot save.
 */
export function StatusControls({
  c,
  tenantId,
  store,
  onDone,
}: Readonly<{ c: NetworkCopy; tenantId: string; store: Store; onDone: (text: string) => void }>) {
  const t = useT();
  const status = useStoreStatusMutation(tenantId, store.id);
  const waiting = useRateLimit().active;
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState<WriteNotice>();
  const active = store.is_active !== false;

  async function apply(next: boolean): Promise<void> {
    setNotice(undefined);
    try {
      const res = await status.mutateAsync(next);
      if (res.status >= 400) setNotice(noticeOf(mapRf2Error({ ...res, context: "store" }), true));
      else onDone(next ? c.storeActivated : c.storeSuspended);
    } catch {
      setNotice(REQUEST_FAILED);
    } finally {
      setAsking(false);
    }
  }

  return (
    <>
      <Notice notice={notice} />
      <p className="d-net-act">
        <Button
          id="d-net-status"
          variant={active ? "danger" : undefined}
          onClick={active ? () => setAsking(true) : () => void apply(true)}
          disabled={status.isPending || waiting}
          aria-busy={status.isPending || undefined}
        >
          {t(active ? "stores.status.suspend" : "stores.status.activate")}
        </Button>
      </p>
      {asking ? (
        <ConfirmDialog
          title={c.suspendTitle}
          body={<p>{t.rich("stores.status.confirmPrompt", { name: <bdi>{store.name}</bdi> })}</p>}
          confirmLabel={t("stores.status.suspend")}
          cancelLabel={c.cancel}
          destructive
          busy={status.isPending}
          onConfirm={() => void apply(false)}
          onCancel={() => {
            if (!status.isPending) setAsking(false);
          }}
        />
      ) : null}
    </>
  );
}
