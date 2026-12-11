/**
 * RT-1726 (design RT-1725 §3-§4): where `/` and `/alerts` send a person, as one pure resolver, so the
 * answer cannot differ between the entry that redirects and the route that admits.
 *
 * Two questions, kept apart on purpose (owner invariant 2026-12-06):
 *
 *  1. ADMISSION, who may open `/next` at all (`PREVIEW_ROLES`). Off only in a build made with
 *     `VITE_VNEXT_PREVIEW=off`, the rollback build.
 *  2. LANDING, who is sent to `/next` from `/` and `/alerts` (`LANDING_ROLES`).
 *
 * RT-1750 cutover (owner go 2026-12-11, no users before the January 2027 launch, so the staged
 * widening and the soak were waived): both lists hold every role that opens Today, VNext is in every
 * build, and `/` lands on `/next`. A role Today does not serve (a cashier, store staff) keeps the
 * classic console. `/classic` stays the way back.
 *
 * RT-1750 parity (owner-delegated 2026-12-11, supersedes D2 for VNext): the role is the one the
 * classic console renders with, `roleCodeOf`. A platform admin with an organization open is shown
 * what an owner sees there (RT-1468), so VNext admits them as it does an owner; with no
 * organization open they have no role and are not admitted. The same server guards decide every
 * request, so this widens no access beyond what the classic screens they replace already gave.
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
import { roleCodeOf } from "@/context/effectiveRole";

interface LandingContext {
  user?: { is_platform_admin?: boolean } | null;
  active_tenant?: { id?: string } | null;
  active_role_code?: string | null;
}

/** The membership roles that open the console (and Today); the cutover admits and lands each. */
const CONSOLE_ROLES = ["owner", "tenant_admin", "store_manager"] as const;

/**
 * Who may open VNext, by the console role (RT-1750 cutover, 2026-12-11). VNext adds no permission
 * logic: each workspace shows what the role can open.
 */
export const PREVIEW_ROLES: ReadonlySet<string> = new Set(CONSOLE_ROLES);

/**
 * Who `/` and `/alerts` redirect to `/next` (RT-1725 C3, activated by the RT-1750 cutover). A role
 * listed here lands in VNext only if it is also admitted (`PREVIEW_ROLES`) and opens Today, so
 * listing never admits anyone.
 */
export const LANDING_ROLES: ReadonlySet<string> = new Set(CONSOLE_ROLES);

/** Router state a redirect away from `/next` carries (I2). */
export const NEXT_DENIED_STATE = { from: "next-denied" } as const;

export function isNextDenied(state: unknown): boolean {
  return (state as { from?: unknown } | null | undefined)?.from === NEXT_DENIED_STATE.from;
}

/**
 * The VNext switch (RT-1717): on unless the build says exactly `off` (RT-1750 cutover; `off` is the
 * rollback build). Used by the landing resolver and by `NextArea`; the route tree reads the constant
 * inline so the bundler can drop the VNext branch (see nextRoutes.tsx).
 */
export const nextPreviewEnabled = (): boolean => import.meta.env.VITE_VNEXT_PREVIEW !== "off";

/**
 * The role the console renders with for the open organization (`roleCodeOf`): the membership role,
 * or `owner` for a platform admin with an organization open (RT-1468), exactly as the classic
 * screens gate. No organization open, no role.
 */
export function audienceOf(context: LandingContext | null | undefined): string | null {
  return roleCodeOf(context);
}

/** Whether `/next` admits this person (VNext built in, and an admitted role). */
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
