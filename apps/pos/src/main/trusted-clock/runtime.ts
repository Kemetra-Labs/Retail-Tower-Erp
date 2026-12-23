/**
 * RTV-20 B4 — the process's one trusted clock. The Offer Pack reads it today; pricing will.
 *
 * `bootstrap/trusted-clock.ts` binds the sealed store once the database is open. Until then the marks
 * cannot be read, so nothing is saved and no trusted time exists. Offers do not need one: they judge
 * only their own last reading.
 */
import type { TrustedClockStore } from './marks.js';
import { TrustedClock } from './trusted-clock.js';

let boundStore: TrustedClockStore | null = null;

function store(): TrustedClockStore {
  if (boundStore === null) throw new Error('trusted clock store: not bound yet');
  return boundStore;
}

/** The monotonic clock of the process: never the wall clock, never adjusted by the OS. */
export const processMonotonicMs = (): number => performance.now();

export const trustedClock = new TrustedClock({
  monotonicMs: processMonotonicMs,
  wallMs: () => Date.now(),
  store: {
    load: () => store().load(),
    save: (marks, incidents) => {
      store().save(marks, incidents);
    },
  },
});

export function bindTrustedClockStore(next: TrustedClockStore): void {
  boundStore = next;
}
