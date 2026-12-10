import type { OfferState } from "@/lib/offer-queries";
import { OFFER_STATES, canReadOffers } from "@/lib/offerLogic";
import type { PillKind } from "../ui";

/**
 * RT-1763 (W9) Sales > Offers in VNext: paths, the pause panel, the state pills and who sees the
 * view. Classic reads offers for owner, tenant_admin and store_manager (`canReadOffers`) where the
 * shell offers `/offers`; the server filters a store_manager's reads to their own stores and
 * re-checks every write. The editor (create, edit, preview, publish) stays classic (D2).
 */
export const OFFER_PAUSE_PANEL = "offer-pause";

export function offersPath(offerId?: string): string {
  return offerId ? `/next/sales/offers/${offerId}` : "/next/sales/offers";
}

/** The classic editor for one offer, or for a new one (D2). */
export function classicOfferPath(offerId?: string): string {
  return offerId ? `/offers/${offerId}` : "/offers/new";
}

export function canSeeOffers(role: string | null | undefined, allowed: ReadonlySet<string>) {
  return canReadOffers(role) && allowed.has("/offers");
}

/** Live reads ok, paused needs attention, a draft is pending, ended and archived are muted. */
const PILLS: Readonly<Record<OfferState, PillKind>> = {
  draft: "info",
  scheduled: "info",
  active: "ok",
  paused: "warn",
  ended: "unknown",
  archived: "unknown",
};

export function offerPill(state: string): PillKind {
  return Object.hasOwn(PILLS, state) ? PILLS[state as OfferState] : "crit";
}

/** The state filter from the URL; anything else is no filter. */
export function stateParam(raw: string | null): OfferState | undefined {
  return (OFFER_STATES as readonly string[]).includes(raw ?? "") ? (raw as OfferState) : undefined;
}

/** The offer's name in the page's language: English when asked for and present, else Arabic. */
export function offerName(
  d: { nameAr: string; nameEn?: string | null } | undefined,
  locale: string,
): string {
  if (!d) return "";
  return locale === "en" && d.nameEn ? d.nameEn : d.nameAr;
}
