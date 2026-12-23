import type { OfflineValue } from "@/lib/pricing-offline-settings-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { useStoreList } from "@/lib/useStoreList";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Line, RereadLine, WriteLine } from "../org/parts";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { ConfirmDialog, Field, TextInput } from "../ui";
import type { OfflineCopy } from "./copy";
import {
  type Answer,
  type Draft,
  EMPTY_DRAFT,
  type FieldProblem,
  MODES,
  NUMBER_FIELDS,
  type NumberKey,
  ORG_PANEL,
  type Problems,
  STORE_CLEAR_PANEL,
  STORE_SET_PANEL,
  edit,
  hasProblems,
  inUnit,
  isDirty,
  mergeValue,
  needsReread,
  reasonProblem,
} from "./logic";
import { type Current, publishStore, publishTenant } from "./useOfflineSettings";

/**
 * RTV-20 B6: change the organization's offline price settings, set a store's own, or go back to the
 * organization's (owner). The sheet holds only what was changed over the value it opened with, and
 * publishes against that value's revision. After a refusal or a lost answer it reads the value
 * again: changed fields stay, the others take what is there now. Nothing is sent on its own.
 */
type Target =
  | { level: "tenant"; tenantId: string }
  | { level: "store"; tenantId: string; storeId: string; clear: boolean };

const panelOf = (target: Target): string => {
  if (target.level === "tenant") return ORG_PANEL;
  return target.clear ? STORE_CLEAR_PANEL : STORE_SET_PANEL;
};

function send(
  qc: QueryClient,
  target: Target,
  value: OfflineValue,
  revision: string | null,
  reason: string,
): Promise<Answer> {
  const expectedRevisionId = revision;
  if (target.level === "tenant") {
    return publishTenant(qc, target.tenantId, { expectedRevisionId, value, reason });
  }
  return publishStore(
    qc,
    target.tenantId,
    target.storeId,
    target.clear
      ? { expectedRevisionId, kind: "clear", reason }
      : { expectedRevisionId, kind: "set", value, reason },
  );
}

/** A field's value in words, in the unit the form uses. */
export function shownValue(c: OfflineCopy, value: OfflineValue, key: "offlineMode" | NumberKey) {
  if (key === "offlineMode") return c.mode[value.offlineMode];
  const unit = NUMBER_FIELDS.find((f) => f.key === key)?.unit ?? 1;
  return inUnit(value[key], unit);
}

const KEYS = ["offlineMode", ...NUMBER_FIELDS.map((f) => f.key)] as const;

function problemText(c: OfflineCopy, key: NumberKey, problem: FieldProblem | undefined) {
  if (problem === undefined) return undefined;
  if (problem === "warnAfterStale") return c.warnAfterStale;
  if (problem === "windowUnderPoll") return c.windowUnderPoll;
  if (key === "pollIntervalSeconds") return c.pollRange;
  return key === "onlineWindowSeconds" ? c.windowRange : c.hoursRange;
}

interface FieldsProps {
  c: OfflineCopy;
  name: string;
  draft: Draft;
  base: Current;
  problems: Problems["fields"];
  disabled: boolean;
  set: (key: keyof Draft, value: string) => void;
}

/** Under a field: what is in force now (once changed), and the organization's value for a store. */
function hintOf(
  c: OfflineCopy,
  draft: Draft,
  base: Current,
  key: "offlineMode" | NumberKey,
): string | undefined {
  const parts = [
    draft[key] === undefined ? null : c.now(shownValue(c, base.value, key)),
    base.organization ? c.organizationValue(shownValue(c, base.organization, key)) : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function ValueFields({ c, name, draft, base, problems, disabled, set }: Readonly<FieldsProps>) {
  const modeHint = hintOf(c, draft, base, "offlineMode");
  return (
    <>
      <fieldset className="d-org-choices" disabled={disabled}>
        <legend>{c.modeLabel}</legend>
        {MODES.map((mode) => (
          <label key={mode} className="d-check">
            <input
              type="radio"
              name={name}
              checked={(draft.offlineMode ?? base.value.offlineMode) === mode}
              onChange={() => set("offlineMode", mode)}
            />
            <span>{c.mode[mode]}</span>
          </label>
        ))}
        {modeHint ? <p className="d-muted">{modeHint}</p> : null}
      </fieldset>
      {NUMBER_FIELDS.map(({ key, unit }) => (
        <Field
          key={key}
          label={c.field[key]}
          hint={hintOf(c, draft, base, key)}
          error={problemText(c, key, problems[key])}
        >
          {(f) => (
            <TextInput
              id={f.id}
              aria-describedby={f.describedBy}
              invalid={f.invalid}
              value={draft[key] ?? inUnit(base.value[key], unit)}
              disabled={disabled}
              inputMode="decimal"
              dir="ltr"
              autoComplete="off"
              onChange={(e) => set(key, e.target.value)}
            />
          )}
        </Field>
      ))}
    </>
  );
}

/** The stores whose own setting is looser, by name when the store list has it. */
function LooserStores({ tenantId, ids }: Readonly<{ tenantId: string; ids: readonly string[] }>) {
  const list = useStoreList(tenantId);
  const rows = list.result?.kind === "rows" ? list.result.rows : [];
  return (
    <ul>
      {ids.map((id) => {
        const name = rows.find((s) => s.id === id)?.name;
        return (
          <li key={id}>
            {name ? (
              <bdi>{name}</bdi>
            ) : (
              <bdi dir="ltr" className="d-mono">
                {id}
              </bdi>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** What the last Send got back, the revision it was sent against, and whether one got no answer. */
interface Outcome {
  answer: Answer;
  sent: string | null;
  unanswered: boolean;
}

function answerText(c: OfflineCopy, o: Outcome, now: string | null, unread: boolean): string {
  const words: Record<Exclude<Answer["kind"], "saved" | "unknown">, string> = {
    stale: c.stale,
    looserStores: c.looserStores,
    looser: c.looser,
    notActive: c.notActive,
    invalid: c.invalid,
    session: c.sessionEnded,
    forbidden: c.forbidden,
    unavailable: c.unavailable,
    limited: c.limited,
  };
  if (o.answer.kind === "saved") return "";
  // The earlier try may have landed after it was read as not saved: don't say "someone else".
  if (o.answer.kind === "stale" && o.unanswered) return c.staleAfterNoAnswer;
  if (o.answer.kind !== "unknown") return words[o.answer.kind];
  if (unread) return c.noAnswer;
  return now === o.sent ? c.notSavedYet : c.changedSince;
}

function AnswerLines({
  c,
  outcome,
  tenantId,
  now,
  unread,
  onRetry,
}: Readonly<{
  c: OfflineCopy;
  outcome: Outcome | null;
  tenantId: string;
  now: string | null;
  unread: boolean;
  onRetry: () => void;
}>) {
  const answer = outcome?.answer;
  return (
    <>
      {outcome && answer && answer.kind !== "saved" ? (
        <WriteLine text={answerText(c, outcome, now, unread)} requestId={answer.requestId} />
      ) : null}
      {answer?.kind === "looserStores" ? (
        <LooserStores tenantId={tenantId} ids={answer.storeIds} />
      ) : null}
      {unread ? <RereadLine text={c.rereadFailed} retry={c.retry} onRetry={onRetry} /> : null}
    </>
  );
}

function Confirm({
  c,
  target,
  before,
  after,
  busy,
  onConfirm,
  onCancel,
}: Readonly<{
  c: OfflineCopy;
  target: Target;
  before: OfflineValue;
  after: OfflineValue;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}>) {
  return (
    <ConfirmDialog
      title={c.confirmTitle}
      body={
        <div className="d-org-confirm">
          <p>{c.noEffectYet}</p>
          <p>{target.level === "tenant" ? c.appliesOrg : c.appliesStore}</p>
          {target.level === "store" && !target.clear ? <p>{c.keepsOwn}</p> : null}
          <dl className="d-org-kvs">
            {KEYS.map((key) => {
              const next = shownValue(c, after, key);
              const old = shownValue(c, before, key);
              return (
                <Line key={key} label={key === "offlineMode" ? c.modeLabel : c.field[key]}>
                  {next === old ? next : <strong>{c.was(next, old)}</strong>}
                </Line>
              );
            })}
          </dl>
        </div>
      }
      confirmLabel={c.save}
      cancelLabel={c.cancel}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

interface SheetProps {
  c: OfflineCopy;
  target: Target;
  title: string;
  /** The organization's or the store's name. */
  name: string;
  /** The last value read; the sheet keeps the one it opened with until it reads again. */
  current: Current;
  reread: () => Promise<Current | undefined>;
  draft: DraftRef;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * What a panel brought back by Back must keep: what was typed, and also the value and revision it
 * was typed over, so it is never published over a newer one unseen.
 */
interface Kept {
  draft: Draft;
  base: Current;
  outcome: Outcome | null;
  unread: boolean;
}

/** The sheet's write: the base it publishes against, what came back, and reading it again. */
function usePublish(p: SheetProps, kept: Kept | undefined) {
  const qc = useQueryClient();
  const [base, setBase] = useState(kept?.base ?? p.current);
  const [outcome, setOutcome] = useState<Outcome | null>(kept?.outcome ?? null);
  const [unread, setUnread] = useState(kept?.unread ?? false);
  const [busy, setBusy] = useState(false);
  // A second confirm lands before `busy` re-renders: only one request leaves.
  const sending = useRef(false);

  async function readAgain(): Promise<void> {
    const fresh = await p.reread();
    if (fresh) setBase(fresh);
    setUnread(fresh === undefined);
  }

  /** True when saved. */
  async function publish(value: OfflineValue, reason: string): Promise<boolean | undefined> {
    if (sending.current) return undefined;
    sending.current = true;
    setBusy(true);
    // A try with no answer can still land only while the revision it was sent over is current.
    const unanswered =
      outcome !== null &&
      outcome.sent === base.revision &&
      (outcome.unanswered || outcome.answer.kind === "unknown");
    setOutcome(null);
    const sent = base.revision;
    try {
      const answer = await send(qc, p.target, value, sent, reason);
      if (answer.kind === "saved") return true;
      if (needsReread(answer)) await readAgain();
      setOutcome({ answer, sent, unanswered });
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return { base, outcome, unread, busy, readAgain, publish };
}

export function OfflineSheet(p: Readonly<SheetProps>): React.JSX.Element {
  const { c, target } = p;
  const formId = useId();
  const panel = panelOf(target);
  const clearing = target.level === "store" && target.clear;
  const form = useDraftForm<Kept>(p.draft, panel);
  const { base, outcome, unread, busy, readAgain, publish } = usePublish(p, form.restored);
  const waiting = useRateLimit().active;
  const [draft, setDraft] = useState<Draft>(() => form.restored?.draft ?? EMPTY_DRAFT);
  const [submitted, setSubmitted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const dirty = isDirty(draft);
  form.sync({ draft, base, outcome, unread }, dirty);
  const merged = clearing
    ? { value: base.organization ?? base.value, fields: {} }
    : mergeValue(base.value, draft);
  const problems: Problems = { fields: merged.fields, reason: reasonProblem(draft.reason) };
  const shown: Problems = submitted ? problems : { fields: {} };
  // Nothing of its own to remove: the store already follows the organization.
  const nothingToClear = clearing && !base.overridden;
  const blocked = waiting || busy || unread || nothingToClear;
  const focusInvalid = useFocusFirstInvalid(formId);
  const set = (key: keyof Draft, value: string) =>
    setDraft((d) => edit(d, base.value, key, value as Draft[typeof key]));

  function review(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (blocked) return;
    setSubmitted(true);
    if (hasProblems(problems)) focusInvalid();
    else setConfirming(true);
  }

  async function confirm(): Promise<void> {
    await form.track(
      async () => {
        const saved = await publish(merged.value, draft.reason.trim());
        if (saved === undefined) return false;
        setConfirming(false);
        if (saved) {
          form.settle();
          p.onSaved();
        }
        return saved;
      },
      () => setConfirming(false),
    );
  }

  const reasonError = shown.reason === "empty" ? c.reasonEmpty : c.reasonLong;
  return (
    <>
      <FormSheet
        c={c}
        form={form}
        dirty={dirty}
        busy={busy}
        onClose={p.onClose}
        title={p.title}
        productName={p.name}
        initialFocus={clearing ? "input" : "input:checked"}
        formId={formId}
        submitLabel={c.review}
        submitDisabled={blocked}
      >
        <p className="d-muted">{c.noEffectYet}</p>
        {target.level === "store" && !clearing ? <p className="d-muted">{c.stricterOnly}</p> : null}
        {/* Also after a lost answer or a 409: why there is nothing left to send. */}
        {nothingToClear && !unread && outcome?.answer.kind !== "notActive" ? (
          <p>{c.notActive}</p>
        ) : null}
        <AnswerLines
          c={c}
          outcome={outcome}
          tenantId={target.tenantId}
          now={base.revision}
          unread={unread}
          onRetry={() => void readAgain()}
        />
        <form id={formId} onSubmit={review} noValidate className="d-org-form">
          {clearing ? null : (
            <ValueFields
              c={c}
              name={`${formId}-mode`}
              draft={draft}
              base={base}
              problems={shown.fields}
              disabled={busy}
              set={set}
            />
          )}
          <Field
            label={c.reasonLabel}
            hint={c.reasonHint}
            error={shown.reason ? reasonError : undefined}
          >
            {(f) => (
              <TextInput
                id={f.id}
                aria-describedby={f.describedBy}
                invalid={f.invalid}
                value={draft.reason}
                disabled={busy}
                dir="auto"
                autoComplete="off"
                onChange={(e) => set("reason", e.target.value)}
              />
            )}
          </Field>
        </form>
      </FormSheet>
      {confirming ? (
        <Confirm
          c={c}
          target={target}
          before={base.value}
          after={merged.value}
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={() => {
            if (!busy) setConfirming(false);
          }}
        />
      ) : null}
    </>
  );
}
