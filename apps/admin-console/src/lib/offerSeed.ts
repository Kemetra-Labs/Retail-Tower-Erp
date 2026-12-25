/**
 * RTV-143: what "Prepare an offer" on Stock › Not selling hands to the new-offer form: one product
 * and one store, in the history state. Nothing is saved or published until the person does it.
 */
import { UUID_PATTERN } from "@/lib/backend-envelope";

export interface OfferSeed {
  productId: string;
  storeId: string;
}

const KEY = "offerSeed";

export const offerSeedState = (seed: OfferSeed): Record<string, OfferSeed> => ({ [KEY]: seed });

const isId = (v: unknown): v is string => typeof v === "string" && UUID_PATTERN.test(v);

/** The seed in a history state, or null for anything else. */
export function offerSeedFrom(state: unknown): OfferSeed | null {
  if (typeof state !== "object" || state === null) return null;
  const held = (state as Record<string, unknown>)[KEY];
  if (typeof held !== "object" || held === null) return null;
  const { productId, storeId } = held as Record<string, unknown>;
  return isId(productId) && isId(storeId) ? { productId, storeId } : null;
}
