/**
 * RT-1729 "Updated" is when the figures on screen were last read successfully, not when a request last
 * ended. A failed refresh leaves the old figures up, so it must not move the time (it would say a stale
 * page is fresh). With several reads on screen the page is only as fresh as its oldest figures.
 */
export interface ReadState {
  /** Observers on screen: a read nothing displays is not part of the page. */
  observers: number;
  /** 0 when the read never succeeded (loading, or failed with nothing to show). */
  dataUpdatedAt: number;
}

export function lastGoodRead(reads: readonly ReadState[]): number | null {
  const shown = reads.filter((r) => r.observers > 0 && r.dataUpdatedAt > 0);
  return shown.length === 0 ? null : Math.min(...shown.map((r) => r.dataUpdatedAt));
}
