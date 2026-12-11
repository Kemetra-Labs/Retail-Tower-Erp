import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import { type MessageKey, useT } from "@/i18n";
import type { DeviceDetail, DeviceImpactPreview, RevokeReason } from "@/lib/device-queries";
import { revokeReasonKey } from "@/lib/deviceLogic";
import { type Draft, type FlowAction, isIssueAction } from "@/lib/flowTypes";
import { blockedByOpenShift, canForceClose } from "@/lib/forceCloseGate";
import { type ImpactDecision, blockedMessageKey } from "@/lib/impactDecision";
import { noticeKeyFor, requestIdOfFailure } from "@/lib/lifecycleFailure";
import { REVOKE_REASON_GROUPS } from "@/lib/lifecycleLogic";
import { type LifecycleFlowState, useLifecycleFlow } from "@/lib/useLifecycleFlow";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import { Sheet } from "../panel/Sheet";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { sheetCloser, useFocusFirstInvalid } from "../panel/formParts";
import { Facts, Mono, NoticeLine } from "../sales/writeParts";
import { Button, Check, Note } from "../ui";
import { IssueFields, IssueNoticeLine, IssuedSheet, type Shown, TextField } from "./PairingSheets";
import type { NetworkCopy } from "./copy";
import { TrustPill, When } from "./deviceParts";
import type { Directory } from "./directory";
import {
  ACTION_CONFIRMS,
  ACTION_TITLES,
  LIFECYCLE_PANEL,
  isDestructive,
  isDirtyDraft,
} from "./lifecycleWriteLogic";

/**
 * RT-1799 (N5b) one device lifecycle action in a sheet (`?panel=device-revoke|device-retire|
 * device-replace|device-move`), as the classic `LifecycleFlow`: details, then the server's impact
 * preview (asked fresh each time) and only what its `requires` asks for, then done. The console
 * decides nothing: the confirm exists only for a verdict that proceeds, a 409 shows the server's
 * fresh preview, and a blocked verdict has no override. Replace and move issue a pairing code under
 * N5a's rules: shown once, in the sheet only; Close, Escape and Back ask first; never retried.
 */

type Ready = Extract<ImpactDecision, { kind: "ready" }>;
type T = ReturnType<typeof useT>;
const errOf = (t: T, key?: MessageKey) => (key ? t(key) : undefined);

const STEPS = [
  ["details", "devices.flow.step.details"],
  ["review", "devices.flow.step.review"],
  ["done", "devices.flow.step.done"],
] as const;

/** Where the flow is: the current step by `aria-current` and weight, announced politely. */
function Steps({
  step,
  headingId,
}: Readonly<{ step: LifecycleFlowState["step"]; headingId: string }>) {
  const t = useT();
  const at = Math.max(
    0,
    STEPS.findIndex(([id]) => id === step),
  );
  return (
    <>
      <ol className="d-net-steps" aria-label={t("devices.flow.steps")}>
        {STEPS.map(([id, key]) => (
          <li key={id} aria-current={id === step ? "step" : undefined}>
            {t(key)}
          </li>
        ))}
      </ol>
      <h3 id={headingId} tabIndex={-1} className="d-sr">
        {t("devices.flow.stepStatus", { n: at + 1, total: STEPS.length, name: t(STEPS[at][1]) })}
      </h3>
    </>
  );
}

/** The revoke reasons, security set apart as its own group by structure and words (D-Q3). */
function RevokeDetails({ flow, busy }: Readonly<{ flow: LifecycleFlowState; busy: boolean }>) {
  const t = useT();
  const { draft, problems, patch } = flow;
  const errId = useId();
  const other = draft.reason === "other";
  return (
    <>
      <p className="d-muted">{t("devices.revoke.intro")}</p>
      {REVOKE_REASON_GROUPS.map((group) => (
        <fieldset
          key={group.id}
          className={`d-sw-choices d-net-reasons--${group.id}`}
          disabled={busy}
        >
          <legend>{t(group.legendKey)}</legend>
          {group.id === "security" ? (
            <p className="d-muted">{t("devices.revoke.group.securityHelp")}</p>
          ) : null}
          {group.reasons.map((r) => (
            <label key={r} className="d-check">
              <input
                type="radio"
                name="d-net-revoke-reason"
                required
                checked={draft.reason === r}
                aria-invalid={problems.reason ? true : undefined}
                aria-describedby={problems.reason ? errId : undefined}
                onChange={() => patch({ reason: r as RevokeReason })}
              />
              <span>{t(revokeReasonKey({ revokeReason: r }))}</span>
            </label>
          ))}
        </fieldset>
      ))}
      {problems.reason ? (
        <p id={errId} className="d-sw-err">
          {t(problems.reason)}
        </p>
      ) : null}
      <TextField
        label={t("devices.revoke.note")}
        hint={t(other ? "devices.revoke.noteHelpRequired" : "devices.revoke.noteHelp")}
        problem={problems.note ? { key: problems.note } : undefined}
        value={draft.note}
        required={other}
        area
        disabled={busy}
        onChange={(note) => patch({ note })}
      />
    </>
  );
}

function RetireDetails({ flow, busy }: Readonly<{ flow: LifecycleFlowState; busy: boolean }>) {
  const t = useT();
  const { problems } = flow;
  return (
    <>
      <p className="d-muted">{t("devices.retire.intro")}</p>
      <TextField
        label={t("devices.retire.reason")}
        hint={t("devices.retire.reasonHelp")}
        problem={problems.retireReason ? { key: problems.retireReason } : undefined}
        value={flow.draft.retireReason}
        required
        area
        disabled={busy}
        onChange={(retireReason) => flow.patch({ retireReason })}
      />
    </>
  );
}

/** Replace stays in the device's store; move offers the person's other stores (D7 rule). */
function IssueDetails({
  c,
  action,
  flow,
  device,
  directory,
  busy,
}: Readonly<{
  c: NetworkCopy;
  action: "replace" | "move";
  flow: LifecycleFlowState;
  device: DeviceDetail;
  directory: Directory;
  busy: boolean;
}>) {
  const t = useT();
  const owned = useShell().adapter.useStores();
  const stores = owned.rows
    .filter((s) => s.id !== device.storeId)
    .map((s) => [s.id, s.name ?? s.id] as const);
  return (
    <IssueFields
      c={c}
      values={flow.draft.issue}
      problems={flow.problems.issue ?? {}}
      stores={stores}
      storesState={owned.state}
      onRetryStores={owned.retry}
      disabled={busy}
      set={flow.patchIssue}
      fixedStore={
        action === "replace"
          ? (directory.nameOf(device.storeId) ?? t("devices.list.unknownStore"))
          : undefined
      }
    />
  );
}

function Details(p: Readonly<SheetParts>) {
  const { action, flow, busy } = p;
  if (isIssueAction(action)) return <IssueDetails {...p} action={action} />;
  if (action === "revoke") return <RevokeDetails flow={flow} busy={busy} />;
  return <RetireDetails flow={flow} busy={busy} />;
}

function VerdictLine({ decision, action }: Readonly<{ decision: ImpactDecision; action: string }>) {
  const t = useT();
  switch (decision.kind) {
    case "ready":
      return decision.custody ? (
        <Note kind="warn">
          <p>{t("devices.impact.verdict.allowedCustody")}</p>
        </Note>
      ) : (
        <p className="em">{t("devices.impact.verdict.allowed")}</p>
      );
    case "forbidden":
      return (
        <Note kind="crit">
          <p>{t("devices.impact.verdict.forbidden")}</p>
        </Note>
      );
    case "no_change":
      return (
        <Note>
          <p>{t("devices.impact.verdict.noChange")}</p>
        </Note>
      );
    case "blocked":
      return (
        <Note kind="crit">
          <p>{t(blockedMessageKey(decision.known ? decision.blockCode : null, action))}</p>
          {decision.known || decision.blockCode === null ? null : (
            <Mono value={decision.blockCode} />
          )}
        </Note>
      );
  }
}

const SOURCE_KEYS: Readonly<Record<string, MessageKey>> = {
  cash_up: "devices.impact.source.cash_up",
  legacy: "devices.impact.source.legacy",
};

/** The open shift's two facts: when and from what it was opened, and the cash the server received. */
function useShiftRows(
  shift: DeviceImpactPreview["openShift"],
  zone?: string,
): ReadonlyArray<readonly [string, ReactNode]> {
  const t = useT();
  if (!shift) return [[t("devices.impact.field.openShift"), t("devices.impact.openShift.none")]];
  const sourceKey = SOURCE_KEYS[shift.source];
  return [
    [
      t("devices.impact.field.openShift"),
      <span key="shift">
        {t.rich("devices.impact.openShift.line", {
          time: <When value={shift.openedAt} zone={zone} />,
          source: sourceKey ? t(sourceKey) : shift.source,
        })}{" "}
        <Mono value={shift.shiftId} />
      </span>,
    ],
    [
      t("devices.impact.field.cashFacts"),
      shift.cashFacts ? (
        <span key="cash">
          {t.rich("devices.impact.cashFacts.value", {
            count: shift.cashFacts.receivedCount,
            time: <When value={shift.cashFacts.lastReceivedAt} zone={zone} />,
          })}
          <small className="d-muted"> {t("devices.impact.cashFacts.note")}</small>
        </span>
      ) : (
        <span key="cash" className="d-net-impact-block">
          {t("devices.impact.cashFacts.unknown")}
        </span>
      ),
    ],
  ];
}

/** The server's preview, every fact a field of it; `null` stays unknown, never zero. */
function ImpactFacts({ preview, zone }: Readonly<{ preview: DeviceImpactPreview; zone?: string }>) {
  const t = useT();
  const shiftRows = useShiftRows(preview.openShift, zone);
  const { cascade } = preview;
  return (
    <Facts
      rows={[
        [t("devices.impact.field.state"), <TrustPill key="s" trustState={preview.trustState} />],
        ...shiftRows,
        [
          t("devices.impact.field.custody"),
          preview.custodyExceptionShiftId
            ? t.rich("devices.impact.custody.shift", {
                shift: <Mono value={preview.custodyExceptionShiftId} />,
              })
            : t("devices.impact.custody.none"),
        ],
        [
          t("devices.impact.field.sessions"),
          cascade ? String(cascade.operatorSessionCount) : t("devices.impact.cascade.none"),
        ],
        cascade ? [t("devices.impact.field.codes"), String(cascade.pendingPairingCodeCount)] : null,
      ]}
    />
  );
}

/** D4: a block that clears when the shift is closed links to the classic open shifts, as classic. */
function ForceCloseLink({ storeId }: Readonly<{ storeId: string }>) {
  const t = useT();
  const { context } = useActiveContextValue();
  const shown = canForceClose(
    roleCodeOf(context),
    Boolean(context?.support_session),
    context?.user?.is_platform_admin === true,
  );
  if (!shown) return null;
  return (
    <p className="d-net-act">
      <Link to={`/stores/${encodeURIComponent(storeId)}/open-shifts`}>
        {t("forceActions.deviceLink")}
      </Link>
    </p>
  );
}

/** What the server's `requires` asks: the note (the recovery's drawer question), then the acknowledgement. */
function Requirements({
  decision,
  flow,
  busy,
}: Readonly<{ decision: Ready; flow: LifecycleFlowState; busy: boolean }>) {
  const t = useT();
  const { draft, problems, patch } = flow;
  // Asked once per preview: a note the details step already holds is not asked twice, and the field
  // does not vanish once the person starts typing in it (the page keys this on the preview).
  const [askNote] = useState(
    () => decision.needs.note && (decision.needs.acknowledge || draft.note.trim() === ""),
  );
  return (
    <>
      {askNote ? (
        <TextField
          label={t(
            decision.needs.acknowledge ? "devices.revoke.noteRecovery" : "devices.revoke.note",
          )}
          hint={t("devices.revoke.noteHelpRequired")}
          problem={problems.note ? { key: problems.note } : undefined}
          value={draft.note}
          required
          area
          disabled={busy}
          onChange={(note) => patch({ note })}
        />
      ) : null}
      {decision.needs.acknowledge ? (
        <Confirm
          label={t("devices.revoke.acknowledge")}
          checked={draft.acknowledge}
          error={errOf(t, problems.acknowledge)}
          disabled={busy}
          onChange={(acknowledge) => patch({ acknowledge })}
        />
      ) : null}
    </>
  );
}

function Confirm({
  label,
  checked,
  error,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  checked: boolean;
  error?: string;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}>) {
  const errId = useId();
  return (
    <div>
      <Check
        label={label}
        checked={checked}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errId : undefined}
        onChange={(e) => onChange(e.target.checked)}
      />
      {error ? (
        <p id={errId} className="d-sw-err">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The retire of a revoked device cancels the codes that replace it: say so, and ask. */
function ReplacementCodes({ flow, busy }: Readonly<{ flow: LifecycleFlowState; busy: boolean }>) {
  const t = useT();
  const { codes } = flow;
  if (codes.isLoading)
    return <output className="d-muted">{t("devices.retire.checkingCodes")}</output>;
  if (codes.failed) {
    return (
      <NoticeLine
        messageKey="devices.retire.codesLoadFailed"
        retry={codes.retry}
        retryLabel={t("devices.impact.retry")}
      />
    );
  }
  if (!flow.codesToConfirm) return null;
  return (
    <>
      <Note kind="warn">
        <p>
          {t("devices.retire.pendingCodes", { count: codes.count ?? 0 })}{" "}
          {t("devices.retire.pendingCodesHelp")}
        </p>
      </Note>
      <Confirm
        label={t("devices.retire.pendingCodesConfirm")}
        checked={flow.draft.confirmCodes}
        error={errOf(t, flow.problems.codes)}
        disabled={busy}
        onChange={(confirmCodes) => flow.patch({ confirmCodes })}
      />
    </>
  );
}

function ImpactFailure({ flow }: Readonly<{ flow: LifecycleFlowState }>) {
  const t = useT();
  const failure = flow.impact.error;
  if (!failure) return null;
  // A rejected value (400) is not fixed by asking again; only a server failure is retried.
  const retryable = failure.kind === "generic";
  return (
    <NoticeLine
      messageKey={retryable ? "devices.impact.loadFailed" : noticeKeyFor(failure)}
      requestId={requestIdOfFailure(failure)}
      retry={retryable ? flow.impact.retry : undefined}
      retryLabel={t("devices.impact.retry")}
    />
  );
}

/** AC (e) beside the confirm: where a code pairs (move names the new store), or that it is final. */
function ConfirmScope({ action, flow, directory }: Readonly<SheetParts>) {
  const t = useT();
  if (isIssueAction(action)) {
    const storeId = flow.draft.issue.storeId;
    return (
      <Facts
        rows={[
          [
            t("devices.issue.field.store"),
            <bdi key="store" dir="auto">
              {directory.nameOf(storeId) ?? t("devices.list.unknownStore")}
            </bdi>,
          ],
        ]}
      />
    );
  }
  return (
    <p className="em">{t(action === "revoke" ? "devices.revoke.intro" : "devices.retire.intro")}</p>
  );
}

function Review(p: Readonly<SheetParts>) {
  const { action, flow, device, zone, busy } = p;
  const t = useT();
  const { preview, decision } = flow;
  if (flow.impact.error && !preview) return <ImpactFailure flow={flow} />;
  if (!preview || !decision)
    return <output className="d-muted">{t("devices.flow.checking")}</output>;
  return (
    <section className="d-net-review" aria-label={t("devices.impact.title")}>
      <h3>{t("devices.impact.title")}</h3>
      <VerdictLine decision={decision} action={preview.action} />
      <ImpactFacts preview={preview} zone={zone} />
      <ConfirmScope {...p} />
      <p className="d-muted">
        {t.rich("devices.impact.snapshot", {
          time: <When value={preview.evaluatedAt} zone={zone} />,
        })}
      </p>
      {decision.kind === "blocked" && blockedByOpenShift(decision.blockCode) ? (
        <ForceCloseLink storeId={device.storeId} />
      ) : null}
      {decision.kind === "ready" ? (
        <Requirements key={preview.evaluatedAt} decision={decision} flow={flow} busy={busy} />
      ) : null}
      {action === "retire" ? <ReplacementCodes flow={flow} busy={busy} /> : null}
    </section>
  );
}

function Done({ flow }: Readonly<{ flow: LifecycleFlowState }>) {
  const t = useT();
  return (
    <div className="d-stack">
      {flow.outcome ? <output className="em">{t(flow.outcome)}</output> : null}
      {flow.offerReplace ? <p className="d-muted">{t("devices.revoke.nextStep")}</p> : null}
    </div>
  );
}

interface SheetParts {
  c: NetworkCopy;
  action: FlowAction;
  flow: LifecycleFlowState;
  device: DeviceDetail;
  directory: Directory;
  zone?: string;
  busy: boolean;
}

function DoneFooter({
  offer,
  onDone,
  onReplace,
}: Readonly<{ offer: boolean; onDone: () => void; onReplace: () => void }>) {
  const t = useT();
  return (
    <>
      {offer ? (
        <Button variant="primary" onClick={onReplace}>
          {t("devices.revoke.offerReplace")}
        </Button>
      ) : null}
      <Button variant={offer ? "secondary" : "primary"} onClick={onDone}>
        {t("devices.flow.done")}
      </Button>
    </>
  );
}

function Footer({
  action,
  flow,
  formId,
  busy,
  waiting,
  onCancel,
  onDone,
  onReplace,
}: Readonly<{
  action: FlowAction;
  flow: LifecycleFlowState;
  formId: string;
  busy: boolean;
  waiting: boolean;
  onCancel: () => void;
  onDone: () => void;
  onReplace: () => void;
}>) {
  const t = useT();
  if (flow.step === "done") {
    return <DoneFooter offer={flow.offerReplace} onDone={onDone} onReplace={onReplace} />;
  }
  const reviewing = flow.step === "review";
  return (
    <>
      <Button onClick={onCancel} disabled={busy}>
        {t("common.cancel")}
      </Button>
      {reviewing ? (
        <Button onClick={flow.back} disabled={busy}>
          {t("devices.flow.back")}
        </Button>
      ) : null}
      {/* No answer to an issue stops here (N5a): the next step is the pending codes, not a resend. */}
      {reviewing &&
      (!flow.canConfirm || (isIssueAction(action) && flow.notice?.codesLink)) ? null : (
        <Button
          type="submit"
          form={formId}
          variant={reviewing && isDestructive(action) ? "danger" : "primary"}
          disabled={busy || (reviewing && waiting)}
          aria-busy={busy || undefined}
        >
          {t(reviewing ? ACTION_CONFIRMS[action] : "devices.flow.review")}
        </Button>
      )}
    </>
  );
}

export interface LifecycleSheetProps {
  c: NetworkCopy;
  action: FlowAction;
  device: DeviceDetail;
  directory: Directory;
  draft: DraftRef;
  /** The rate-limit window is open: the confirm waits (it never retries on its own). */
  waiting: boolean;
  onClose: () => void;
  /** The flow reached done (`code`: a code is shown): the page keeps the sheet past a refetch. */
  onKept: (code: boolean) => void;
  /** After a security or recovery revoke: hand over to Replace. */
  onReplace: () => void;
  /** Back while the code shows, then Keep: forward to the sheet's entry again. */
  onForward: () => void;
  /** An issue with no answer: show the pending codes. */
  onCodes: () => void;
}

/**
 * The sheet: the flow's form until done; an issued code then shows once in N5a's code sheet. The
 * page renders it while `?panel` names it, while a write holds it, and once done (`onKept`).
 */
export function LifecycleSheet(p: Readonly<LifecycleSheetProps>) {
  const t = useT();
  const { c, action, device, directory, draft } = p;
  const panel = LIFECYCLE_PANEL[action];
  const formId = useId();
  const headingId = useId();
  const form = useDraftForm<Draft>(draft, panel);
  const flow = useLifecycleFlow(action, device, {
    initial: form.restored,
    track: form.track,
    onDone: (done) => {
      form.settle();
      p.onKept(Boolean(done.issued));
    },
  });
  const busy = flow.pending;
  const dirty = flow.step !== "done" && isDirtyDraft(action, flow.draft, device.storeId);
  form.sync(flow.draft, dirty);
  const focusInvalid = useFocusFirstInvalid(formId);
  const { step } = flow;
  // A new step (forward or Back) is announced and takes focus at its status heading: the button
  // that moved it is gone. Not on the first mount, where the sheet's own initial focus applies.
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    document.getElementById(headingId)?.focus({ preventScroll: true });
  }, [step, headingId]);
  if (flow.issued) {
    const shown: Shown = {
      issued: flow.issued,
      storeName: directory.nameOf(flow.issued.storeId) ?? t("devices.list.unknownStore"),
      zone: directory.zoneOf(flow.issued.storeId),
    };
    return (
      <IssuedSheet
        c={c}
        shown={shown}
        panel={panel}
        title={t(ACTION_TITLES[action])}
        onDone={p.onClose}
        onForward={p.onForward}
      />
    );
  }
  const zone = directory.zoneOf(device.storeId);
  const parts: SheetParts = { c, action, flow, device, directory, zone, busy };
  const { requestClose, discard } = sheetCloser(c, form, dirty, busy, p.onClose);
  const storeName = directory.nameOf(device.storeId) ?? t("devices.list.unknownStore");
  return (
    <>
      <Sheet
        title={t(ACTION_TITLES[action])}
        productName={`${device.label || t("devices.list.unlabelled")} · ${storeName}`}
        closeLabel={c.close}
        initialFocus={isIssueAction(action) ? "input, select" : "input"}
        onClose={step === "done" ? p.onClose : requestClose}
        footer={
          <Footer
            action={action}
            flow={flow}
            formId={formId}
            busy={busy}
            waiting={p.waiting}
            onCancel={requestClose}
            onDone={p.onClose}
            onReplace={p.onReplace}
          />
        }
      >
        <Steps step={step} headingId={headingId} />
        {flow.notice ? (
          <IssueNoticeLine
            notice={{ ...flow.notice, messageKey: flow.notice.key }}
            onCodes={() => {
              form.settle();
              p.onCodes();
            }}
          />
        ) : null}
        <form
          id={formId}
          noValidate
          className="d-prod-editfields"
          onSubmit={(e) => {
            flow.onSubmit(e);
            focusInvalid();
          }}
        >
          {step === "details" ? <Details {...parts} /> : null}
          {step === "review" ? <Review {...parts} /> : null}
          {step === "done" ? <Done flow={flow} /> : null}
        </form>
      </Sheet>
      {discard}
    </>
  );
}
