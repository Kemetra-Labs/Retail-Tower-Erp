/**
 * RT-1726 (design RT-1725 §3-§4): where `/` and `/alerts` send a person, as one pure resolver, so the
 * answer cannot differ between the entry that redirects and the route that admits.
 *
 * Two questions, kept apart on purpose (owner invariant 2026-12-06):
 *
 *  1. ADMISSION, who may open `/next` at all. This is the owner-only preview of RT-1717
 *     (`PREVIEW_ROLES`), and only in a build made with `VITE_VNEXT_PREVIEW=on`.
 *  2. LANDING, who is sent to `/next` from `/` and `/alerts`. This is `LANDING_ROLES`, and it is EMPTY:
 *     the automatic cutover is OFF for everyone until the owner approves it. Being admitted to the
 *     preview never moves anyone's landing. Widening is a one-line owner step, never automatic.
 *
 * The loop guard (I1) is built into the shape: a person is sent to `/next` only if `vnextAdmits` holds
 * for them, and `NextArea` renders `/next` only if the same `vnextAdmits` holds. A person `/next`
 * would bounce is therefore never sent there, so `/ -> /next -> /` cannot start. I2 is the belt and
 * braces: a redirect away from `/next` carries `NEXT_DENIED_STATE`, and the landing gate never
 * redirects while it is present.
 *
 * Nothing here is authorization: Backend-Core decides every request, and no role gains a destination.
 * This module imports no VNext code, so a preview-off build keeps no VNext bytes (RT-1718).
 */
import { canOpenToday } from "@/attention/gates";

interface LandingContext {
  user?: { is_platform_admin?: boolean } | null;
  active_tenant?: { id?: string } | null;
  active_role_code?: string | null;
}

/**
 * Who may open the VNext preview (owner decision 2026-12-05): actual tenant owners, by membership
 * role. Platform-admin status alone grants nothing (D2).
 */
export const PREVIEW_ROLES: ReadonlySet<string> = new Set(["owner"]);

/**
 * Who `/` and `/alerts` redirect to `/next` (RT-1725 C3). EMPTY by default: automatic landing is not
 * activated for any role. A role listed here lands in VNext only if it is also admitted
 * (`PREVIEW_ROLES`) and opens Today, so listing never admits anyone.
 */
export const LANDING_ROLES: ReadonlySet<string> = new Set();

/** Router state a redirect away from `/next` carries (I2). */
export const NEXT_DENIED_STATE = { from: "next-denied" } as const;

export function isNextDenied(state: unknown): boolean {
  return (state as { from?: unknown } | null | undefined)?.from === NEXT_DENIED_STATE.from;
}

/**
 * The VNext preview switch (RT-1717): off unless the build says exactly `on`. Used by the landing
 * resolver and by `NextArea`; the route tree reads the constant inline so the bundler can drop the
 * VNext branch (see nextRoutes.tsx).
 */
export const nextPreviewEnabled = (): boolean => import.meta.env.VITE_VNEXT_PREVIEW === "on";

/**
 * The membership role the server reports for the open organization. A platform admin who is not a
 * member has none, and is not admitted by that status alone (D2).
 */
export function audienceOf(context: LandingContext | null | undefined): string | null {
  return context?.active_role_code ?? null;
}

/** Whether `/next` admits this person (preview build on, and a previewing role). */
export function vnextAdmits(
  context: LandingContext | null | undefined,
  previewBuild: boolean = nextPreviewEnabled(),
  previewRoles: ReadonlySet<string> = PREVIEW_ROLES,
): boolean {
  const audience = audienceOf(context);
  return previewBuild && audience !== null && previewRoles.has(audience);
}

export interface LandingOptions {
  readonly previewBuild?: boolean;
  readonly previewRoles?: ReadonlySet<string>;
  readonly landingRoles?: ReadonlySet<string>;
}

/** The landing of `/` and `/alerts`: `/next` only when admitted, listed and Today opens for the role. */
export function landingFor(
  context: LandingContext | null | undefined,
  options: LandingOptions = {},
): "/next" | "/" {
  const { previewBuild, previewRoles, landingRoles = LANDING_ROLES } = options;
  const audience = audienceOf(context);
  if (audience === null || !landingRoles.has(audience)) return "/";
  if (!vnextAdmits(context, previewBuild, previewRoles)) return "/";
  return canOpenToday(audience) ? "/next" : "/";
}
