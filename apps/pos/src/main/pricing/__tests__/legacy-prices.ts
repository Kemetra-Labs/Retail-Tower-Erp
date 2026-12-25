import type { Prices } from '../price-list.js';

/** A till whose catalogue is under `legacy`: for tests of the cart that are not about prices. */
export const LEGACY_PRICES: Prices = {
  authority: () => 'legacy',
  reading: () => ({ usable: false, priceOf: () => null }),
  admits: () => Promise.resolve(true),
  checking: () => false,
};
