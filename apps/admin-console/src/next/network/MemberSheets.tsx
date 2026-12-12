import { roleKey, useT } from "@/i18n";
import { requestIdOf } from "@/lib/backend-envelope";
import { refreshSession } from "@/lib/client";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { type InviteResult, submitInvite } from "@/lib/inviteSubmit";
import { queryKeys } from "@/lib/query";
import {
  type MemberRow,
  useMemberInvalidate,
  useRevokeMembership,
  useUpdateMembership,
} from "@/lib/useMembers";
import { useRateLimit } from "@/lib/useRateLimit";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useShell } from "../frame/context";
import { type WriteNotice, WriteNoticeLine } from "../panel/WriteNotice";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, RefSelect, useFocusFirstInvalid } from "../panel/formParts";
import { ChoiceRadios, StoreChoices } from "../sales/writeParts";
import type { ScopeStores } from "../types";
import { Button, ConfirmDialog, Field, TextInput } from "../ui";
import type { NetworkCopy } from "./copy";
import {
  type Actor,
  type Grant,
  INVITE_UNCLEAR,
  MEMBER_EDIT,
  MEMBER_INVITE,
  accessChoices,
  defaultAccess,
  grantErrors,
  grantOf,
  inviteBody,
  isKnownRole,
  locksMember,
  memberFailure,
  normalGrant,
  roleChoices,
  sameGrant,
  updateBody,
} from "./memberWriteLogic";

/**
 * RT-1797 (N4) the Team sheets of the Stores & team workspace, on the existing membership commands
 * and the classic logic moved to `lib`: invite (`?panel=member-invite`, through `submitInvite`, the
 * same retry steps as the classic drawer), edit role and store access (`?panel=member-edit&sel=`,
 * `PATCH /memberships/:id`) and revoke (a confirm in the member inspector). The role is a select of
 * the four hierarchy roles and the stores a choice from the caller's own stores (D7): the same
 * request bodies as the classic free-text form. The server's hierarchy still decides.
 */

/** The role options: the roles this person may grant, an unknown current one, the prompt. */
function useRoleOptions(c: NetworkCopy, actor: Actor, role: string, current?: string) {
  const t = useT();
  const roles: Array<readonly [string, string]> = roleChoices(actor).map((r) => [r, t(roleKey(r))]);
  if (current && !isKnownRole(current)) roles.unshift([current, t("role.unknown")]);
  if (role === "") roles.unshift(["", c.roleChoose]);
  return roles;
}

/** Why the store access is narrowed: an owner has every store; a limited person grants their own. */
function accessHintOf(
  c: NetworkCopy,
  actor: Actor,
  role: string,
  currentAll: boolean,
): string | undefined {
  if (role === "owner") return c.ownerAllStores;
  if (!actor.limited) return undefined;
  return currentAll ? c.limitedFromAll : c.limitedStores;
}

/** How many of the chosen stores the person's own list does not hold (0 until it is read). */
function outsideCount(stores: ScopeStores, chosen: readonly string[]): number {
  if (stores.state !== "ready") return 0;
  const listed = new Set(stores.rows.map((s) => s.id));
  return chosen.filter((id) => !listed.has(id)).length;
}

/** Role, then store access, then the stores for specific access. */
function GrantFields({
  c,
  actor,
  grant,
  current,
  currentAll,
  invite = false,
  submitted,
  disabled,
  onChange,
}: Readonly<{
  c: NetworkCopy;
  actor: Actor;
  grant: Grant;
  /** A new invitation: choosing a role resets store access to that role's default (RT-1811). */
  invite?: boolean;
  /** The member's current role code, when editing (an unknown one is shown, never typed over). */
  current?: string;
  /** The member has all stores today (editing): a store-limited person can only narrow it. */
  currentAll?: boolean;
  submitted: boolean;
  disabled: boolean;
  onChange: (next: Grant) => void;
}>) {
  const t = useT();
  const stores = useShell().adapter.useStores();
  const errors = submitted ? grantErrors(normalGrant(actor, grant)) : {};
  const roles = useRoleOptions(c, actor, grant.role, current);
  const allowed = accessChoices(actor, grant.role);
  const access = allowed.includes(grant.access) ? grant.access : allowed[0];
  const outside = outsideCount(stores, grant.stores);
  const listed = (id: string) => stores.rows.some((s) => s.id === id);
  const accessHint = accessHintOf(c, actor, grant.role, currentAll === true);
  const keptUnknown = current !== undefined && grant.role === current && !isKnownRole(current);
  return (
    <>
      <RefSelect
        label={t("operators.form.role")}
        hint={keptUnknown ? c.unknownRoleKept : undefined}
        error={errors.role ? c.roleRequired : undefined}
        required
        value={grant.role}
        options={roles}
        disabled={disabled}
        onChange={(role) =>
          onChange(
            invite ? { ...grant, role, access: defaultAccess(actor, role) } : { ...grant, role },
          )
        }
      />
      {isKnownRole(grant.role) ? <p className="d-muted">{c.roleHelp[grant.role]}</p> : null}
      <ChoiceRadios
        legend={t("operators.form.storeAccess")}
        name="d-net-access"
        value={access}
        options={[
          ["all", t("operators.storeAccess.all"), !allowed.includes("all")],
          ["specific", t("operators.storeAccess.specific"), !allowed.includes("specific")],
        ]}
        disabled={disabled}
        onChange={(next) => onChange({ ...grant, access: next })}
      />
      {accessHint ? <p className="d-muted">{accessHint}</p> : null}
      {access === "specific" ? (
        <StoreChoices
          legend={t("operators.storeAccess.specific")}
          empty={c.noStoresToGrant}
          stores={stores}
          chosen={grant.stores}
          error={errors.stores ? c.storesRequired : undefined}
          disabled={disabled}
          onChange={(next) => onChange({ ...grant, stores: next })}
        />
      ) : null}
      {access === "specific" && outside > 0 ? (
        <div className="d-net-outside">
          <p className="d-muted">{c.outsideStores(outside)}</p>
          <Button
            disabled={disabled}
            onClick={() => onChange({ ...grant, stores: grant.stores.filter((id) => listed(id)) })}
          >
            {c.removeOutside}
          </Button>
        </div>
      ) : null}
    </>
  );
}

interface InviteValues {
  email: string;
  grant: Grant;
}

/** The key of an invitation whose answer never came: a retry of the same body reuses it (AC (d)). */
interface HeldKey {
  body: string;
  key: string;
}

/** What an invite result leaves on the sheet (invited is handled by the caller). */
function noticeOfInvite(result: InviteResult): WriteNotice | undefined {
  if (result.kind !== "banner") return undefined;
  const { messageKey, requestId } = result.banner;
  return { kind: "render", render: { kind: "banner", messageKey, requestId } };
}

/**
 * The send of one invitation, held by the sheet: the 425 countdown, and an abort when the sheet
 * goes away or the organization changes (the tenant comes from the session, so a retry after a
 * switch would invite into the new one: `submitInvite` checks the signal before every resubmit).
 */
function useInviteSend() {
  const { adapter } = useShell();
  const [tooEarly, setTooEarly] = useState<number | null>(null);
  const signal = useRef<AbortController | null>(null);
  // The Team view is keyed by organization, so a switch unmounts the sheet and aborts here.
  useEffect(() => {
    const ctl = new AbortController();
    signal.current = ctl;
    return () => ctl.abort();
  }, []);
  const send = (body: Parameters<typeof submitInvite>[0], key: string) =>
    submitInvite(body, key, {
      signOut: adapter.signOut,
      refresh: async () => {
        const r = await refreshSession();
        return { ok: r.status >= 200 && r.status < 300, status: r.status };
      },
      onTooEarly: setTooEarly,
      signal: signal.current?.signal,
    });
  return { send, tooEarly };
}

export function InviteSheet({
  c,
  tenantName,
  actor,
  draft,
  onClose,
  onInvited,
}: Readonly<{
  c: NetworkCopy;
  tenantName: string;
  actor: Actor;
  draft: DraftRef;
  onClose: () => void;
  onInvited: (email: string) => void;
}>): React.JSX.Element {
  const t = useT();
  const formId = useId();
  const form = useDraftForm<InviteValues>(draft, MEMBER_INVITE);
  const waiting = useRateLimit().active;
  const focusInvalid = useFocusFirstInvalid(formId);
  const { send, tooEarly } = useInviteSend();
  const [values, setValues] = useState<InviteValues>(
    () => form.restored ?? { email: "", grant: grantOf(actor) },
  );
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [emailServer, setEmailServer] = useState(false);
  const [notice, setNotice] = useState<WriteNotice>();
  const held = useRef<HeldKey | null>(null);
  const [unclear, setUnclear] = useState(false);
  const dirty = values.email !== "" || values.grant.role !== "" || values.grant.stores.length > 0;
  form.sync(values, dirty);
  const emailError = emailServer
    ? t("operators.invite.errors.validation")
    : submitted && values.email.trim() === ""
      ? c.emailRequired
      : undefined;

  async function invite(body: ReturnType<typeof inviteBody>, key: string): Promise<boolean> {
    const result = await send(body, key);
    held.current = null;
    setUnclear(false);
    if (result.kind === "invited") {
      form.settle();
      onInvited(body.email);
      return true;
    }
    if (result.kind === "field") {
      setEmailServer(true);
      focusInvalid();
    }
    setNotice(noticeOfInvite(result));
    return false;
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy) return;
    setSubmitted(true);
    const errs = grantErrors(normalGrant(actor, values.grant));
    if (values.email.trim() === "" || errs.role || errs.stores) {
      focusInvalid();
      return;
    }
    setNotice(undefined);
    setEmailServer(false);
    const body = inviteBody(values.email, normalGrant(actor, values.grant));
    const text = JSON.stringify(body);
    // One key per invitation; only a retry after no answer, of the same body, reuses it.
    const key = held.current?.body === text ? held.current.key : newIdempotencyKey();
    setBusy(true);
    await form.track(
      () => invite(body, key),
      () => {
        held.current = { body: text, key };
        setUnclear(true);
        setNotice(INVITE_UNCLEAR);
      },
    );
    setBusy(false);
  }

  const set = (next: Partial<InviteValues>) => setValues((v) => ({ ...v, ...next }));
  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      title={t("operators.invite.title")}
      initialFocus="input"
      formId={formId}
      submitLabel={
        tooEarly === null
          ? t("operators.invite.submit")
          : t("operators.invite.retrying", { count: tooEarly })
      }
      submitDisabled={waiting}
    >
      {notice ? <WriteNoticeLine notice={notice} /> : null}
      {unclear ? <p className="d-muted">{c.inviteUnclear}</p> : null}
      <p className="d-muted">
        {t.rich("operators.invite.scopeLine", { tenant: <bdi>{tenantName}</bdi> })}
      </p>
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        <Field label={t("operators.form.email")} error={emailError} required>
          {(ids) => (
            <TextInput
              id={ids.id}
              aria-describedby={ids.describedBy}
              aria-required
              invalid={ids.invalid}
              type="email"
              dir="ltr"
              autoComplete="off"
              value={values.email}
              disabled={busy}
              onChange={(e) => {
                setEmailServer(false);
                set({ email: e.target.value });
              }}
            />
          )}
        </Field>
        <GrantFields
          c={c}
          actor={actor}
          grant={values.grant}
          invite
          submitted={submitted}
          disabled={busy}
          onChange={(grant) => set({ grant })}
        />
      </form>
    </FormSheet>
  );
}

/** Edit a member's role and store access (`?panel=member-edit&sel=`); never one's own (D4). */
export function EditMemberSheet({
  c,
  tenantId,
  actor,
  row,
  draft,
  onClose,
  onSaved,
}: Readonly<{
  c: NetworkCopy;
  tenantId: string;
  actor: Actor;
  row: MemberRow;
  draft: DraftRef;
  onClose: () => void;
  onSaved: () => void;
}>): React.JSX.Element {
  const t = useT();
  const formId = useId();
  const form = useDraftForm<Grant>(draft, MEMBER_EDIT);
  const update = useUpdateMembership(tenantId);
  const waiting = useRateLimit().active;
  const focusInvalid = useFocusFirstInvalid(formId);
  const [start] = useState(() => grantOf(actor, row));
  const [grant, setGrant] = useState<Grant>(() => form.restored ?? start);
  const [submitted, setSubmitted] = useState(false);
  const [locked, setLocked] = useState(false);
  const [notice, setNotice] = useState<WriteNotice>();
  const dirty = !sameGrant(grant, start);
  // An unchanged grant (after the owner and store-scope rules) has nothing to send.
  const changed = !sameGrant(normalGrant(actor, grant), normalGrant(actor, start));
  form.sync(grant, dirty);
  const busy = update.isPending;

  async function save(): Promise<boolean> {
    const res = await update.mutateAsync({
      membershipId: row.membershipId,
      body: updateBody(row, normalGrant(actor, grant)),
    });
    if (res.status >= 400) {
      setNotice(memberFailure(res.status, requestIdOf(res.error)));
      setLocked(locksMember(res.status));
      return false;
    }
    form.settle();
    onSaved();
    return true;
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy || locked || !changed) return;
    setSubmitted(true);
    const errs = grantErrors(normalGrant(actor, grant));
    if (errs.role || errs.stores) {
      focusInvalid();
      return;
    }
    setNotice(undefined);
    // Unkeyed: nothing is retried on its own (AC (d)); a throw says the request did not complete.
    await form.track(save, () => setNotice(memberFailure(0)));
  }

  const name = row.displayName ?? row.email;
  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      title={t("operators.edit.title")}
      productName={name}
      initialFocus="select"
      formId={formId}
      submitLabel={t("operators.edit.save")}
      submitDisabled={waiting || locked || !changed}
    >
      {notice ? <WriteNoticeLine notice={notice} /> : null}
      {!changed && !notice ? <p className="d-muted">{c.grantUnchanged}</p> : null}
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        <GrantFields
          c={c}
          actor={actor}
          grant={grant}
          current={row.roleCode}
          currentAll={row.storeAccessKind === "all"}
          submitted={submitted}
          disabled={busy || locked}
          onChange={setGrant}
        />
      </form>
    </FormSheet>
  );
}

/**
 * Revoke a membership from the inspector (classic `EditMember` revoke step): the confirm names the
 * person and says access ends now and cannot be undone. One's own membership may be revoked (D4);
 * the server keeps the last owner (D3). A failure stays in the inspector with the request id.
 */
export function RevokeControl({
  c,
  tenantId,
  row,
  self,
  onDone,
}: Readonly<{
  c: NetworkCopy;
  tenantId: string;
  row: MemberRow;
  self: boolean;
  onDone: (text: string) => void;
}>): React.JSX.Element {
  const t = useT();
  const revoke = useRevokeMembership(tenantId);
  const qc = useQueryClient();
  const refetch = useMemberInvalidate(tenantId);
  const waiting = useRateLimit().active;
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState<WriteNotice>();
  const name = row.displayName ?? row.email;

  async function apply(): Promise<void> {
    setNotice(undefined);
    try {
      const res = await revoke.mutateAsync(row.membershipId);
      if (res.status >= 400) {
        setNotice(memberFailure(res.status, requestIdOf(res.error)));
        // A uniform 404 may mean it was revoked elsewhere: read the list again.
        if (res.status === 404) void refetch();
      } else {
        // One's own access ended: the shell's context (role, memberships) is read again.
        if (self) void qc.invalidateQueries({ queryKey: queryKeys.activeContext });
        onDone(self ? c.selfRevoked : c.memberRevoked);
      }
    } catch {
      setNotice(memberFailure(0));
    } finally {
      setAsking(false);
    }
  }

  return (
    <>
      {notice ? <WriteNoticeLine notice={notice} /> : null}
      <Button
        id="d-net-revoke"
        variant="danger"
        onClick={() => setAsking(true)}
        disabled={revoke.isPending || waiting}
        aria-busy={revoke.isPending || undefined}
      >
        {t("operators.edit.revoke.open")}
      </Button>
      {asking ? (
        <ConfirmDialog
          title={c.revokeTitle}
          body={<p>{self ? c.revokeSelfBody : c.revokeBody(name)}</p>}
          confirmLabel={t("operators.edit.revoke.confirm")}
          cancelLabel={c.cancel}
          destructive
          busy={revoke.isPending}
          onConfirm={() => void apply()}
          onCancel={() => {
            if (!revoke.isPending) setAsking(false);
          }}
        />
      ) : null}
    </>
  );
}
