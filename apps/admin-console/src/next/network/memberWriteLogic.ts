import type { MessageKey } from "@/i18n";
import type { InvitationCreateBody, MembershipUpdateBody } from "@/lib/client";
import type { MemberRow } from "@/lib/useMembers";
import type { WriteNotice } from "../panel/WriteNotice";

/**
 * RT-1797 (N4) the rules of the Team sheets that need no React: the `?panel` values, which role and
 * store choices a person is offered (a client mirror of the server's membership hierarchy, D1–D5a
 * and the store-scope rule in Backend-Core `membership-hierarchy.ts`; the server still decides),
 * the request bodies (the classic ones, D7) and how a failed edit or revoke is said.
 */

export const MEMBER_INVITE = "member-invite";
export const MEMBER_EDIT = "member-edit";

export const isTeamPanel = (value: string): boolean =>
  value === MEMBER_INVITE || value === MEMBER_EDIT;

/** The opener of each sheet takes focus back when it closes; the Team heading if it is gone. */
export const TEAM_OPENERS = {
  [MEMBER_INVITE]: { opener: "d-net-invite", fallback: "d-net-team-h" },
  [MEMBER_EDIT]: { opener: "d-net-medit", fallback: "d-net-team-h" },
} as const;

/** D1 rank order, widest first: the four roles every tenant is seeded with. */
const HIERARCHY_ROLES = ["owner", "tenant_admin", "store_manager", "store_staff"] as const;

const OWNER = "owner";

/** One of the four roles the console knows (any other code is shown as "Unknown role"). */
export const isKnownRole = (code: string): boolean =>
  (HIERARCHY_ROLES as readonly string[]).includes(code);

/** Who is acting: their user id, role in the active tenant, and whether their own grant is limited. */
export interface Actor {
  userId: string | undefined;
  role: string | null;
  limited: boolean;
}

/** What a membership grants: role and store access (the stores only for `specific`). */
export interface Grant {
  role: string;
  access: "all" | "specific";
  stores: string[];
}

const isOwnerActor = (actor: Actor): boolean => actor.role === OWNER;
const isSelf = (actor: Actor, row: MemberRow): boolean =>
  actor.userId !== undefined && actor.userId === row.userId;

/** D2: only an owner offers the owner role. */
export function roleChoices(actor: Actor): string[] {
  return HIERARCHY_ROLES.filter((r) => r !== OWNER || isOwnerActor(actor));
}

/** D5a: an owner always has every store. A store-limited actor never grants all stores. */
export function accessChoices(actor: Actor, role: string): Array<"all" | "specific"> {
  if (role === OWNER) return ["all"];
  return actor.limited ? ["specific"] : ["all", "specific"];
}

/** The roles whose work is one store's (RT-1811): they start on chosen stores, never on all. */
const STORE_ROLES: readonly string[] = ["store_manager", "store_staff"];

/**
 * RT-1811 (least privilege): the access an invitation starts from once a role is chosen. A store
 * role starts on "specific stores" with none chosen, so all stores is never granted unnoticed and
 * the invitation cannot be sent until a store is chosen (`grantErrors`). An organization role
 * keeps the widest access it may have. The server still decides.
 */
export function defaultAccess(actor: Actor, role: string): "all" | "specific" {
  const allowed = accessChoices(actor, role);
  if (STORE_ROLES.includes(role) && allowed.includes("specific")) return "specific";
  return allowed[0];
}

/**
 * RT-1811: an invitation's grant after its role changes. Access moves to the role's default, except
 * that stores already chosen are kept (never silently widened to all stores).
 */
export function inviteRoleChange(actor: Actor, g: Grant, role: string): Grant {
  const keep = g.access === "specific" && g.stores.length > 0;
  const allowed = accessChoices(actor, role);
  const access = keep && allowed.includes("specific") ? "specific" : defaultAccess(actor, role);
  return { ...g, role, access };
}

/** D2 + D4: no one edits themselves; only an owner edits an owner; a revoked row is history. */
export function canEditMember(actor: Actor, row: MemberRow): boolean {
  if (row.revoked || isSelf(actor, row)) return false;
  return row.roleCode !== OWNER || isOwnerActor(actor);
}

/** D4: self-revoke is allowed (the server keeps the last owner, D3); otherwise as edit. */
export function canRevokeMember(actor: Actor, row: MemberRow): boolean {
  if (row.revoked) return false;
  if (isSelf(actor, row)) return true;
  return row.roleCode !== OWNER || isOwnerActor(actor);
}

/** The grant a form starts from: a new invitation, or the member's current one. */
export function grantOf(actor: Actor, row?: MemberRow): Grant {
  if (row) {
    return {
      role: row.roleCode,
      access: row.storeAccessKind,
      stores: [...row.accessibleStoreIds],
    };
  }
  return { role: "", access: actor.limited ? "specific" : "all", stores: [] };
}

/** The grant as it will be sent: an owner has all stores; `all` carries no store list. */
export function normalGrant(actor: Actor, g: Grant): Grant {
  const allowed = accessChoices(actor, g.role);
  const access = allowed.includes(g.access) ? g.access : allowed[0];
  return { role: g.role, access, stores: access === "specific" ? g.stores : [] };
}

export const sameGrant = (a: Grant, b: Grant): boolean =>
  a.role === b.role &&
  a.access === b.access &&
  a.stores.length === b.stores.length &&
  a.stores.every((s) => b.stores.includes(s));

export interface GrantErrors {
  role?: "roleRequired";
  stores?: "storesRequired";
}

export function grantErrors(g: Grant): GrantErrors {
  return {
    role: g.role === "" ? "roleRequired" : undefined,
    stores: g.access === "specific" && g.stores.length === 0 ? "storesRequired" : undefined,
  };
}

/** The classic invitation body (`InviteMember`): `store_ids` only for specific access. */
export function inviteBody(email: string, g: Grant): InvitationCreateBody {
  return {
    email: email.trim(),
    role_code: g.role,
    store_access_kind: g.access,
    store_ids: g.access === "specific" ? g.stores : undefined,
  };
}

/**
 * The classic update body (`EditMember`). A role code the console does not know is shown, never
 * typed over: it is sent only when the person picked another role (D7).
 */
export function updateBody(row: MemberRow, g: Grant): MembershipUpdateBody {
  const keepUnknown = !isKnownRole(row.roleCode) && g.role === row.roleCode;
  return {
    ...(keepUnknown ? {} : { role_code: g.role }),
    store_access_kind: g.access,
    store_ids: g.access === "specific" ? g.stores : undefined,
  };
}

/**
 * How a failed edit or revoke is said. Both commands document a uniform 404 (classic
 * `operators.edit.notFound`). A hierarchy refusal is a 403 whose reason is English text only, so
 * VNext says the generic refusal with the request id (gap G1). Anything else is generic.
 */
export function memberFailure(status: number, requestId?: string): WriteNotice {
  const messageKey: MessageKey =
    status === 404
      ? "operators.edit.notFound"
      : status === 403
        ? "errors.forbidden"
        : "errors.generic";
  return { kind: "render", render: { kind: "banner", messageKey, requestId } };
}

/** A failed member write that leaves nothing more to try: the membership is gone, or refused. */
export const locksMember = (status: number): boolean => status === 404 || status === 403;

/** An invite that threw before any HTTP status (offline): the answer is unclear. */
export const INVITE_UNCLEAR: WriteNotice = {
  kind: "render",
  render: { kind: "banner", messageKey: "operators.invite.errors.generic" },
};
