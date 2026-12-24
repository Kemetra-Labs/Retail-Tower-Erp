import { useEffect } from 'react';
import { create } from 'zustand';

import type { PreloadBridgeAPI } from '../../../shared/bridge-api';
import type { PricingStatus } from '../../../shared/catalogue/pricing-status';
import { useTerminalStatusStore } from '../../terminal-status/terminal-status-store';

/**
 * RTV-20 (spec 043 §7.3) — how current the till's prices are, read from main. The frame's notices keep it
 * up to date; the receipt preview and the diagnostics only read it. Null: nothing to say.
 */
export const usePricingStatusStore = create<{ status: PricingStatus | null }>()(() => ({
  status: null,
}));

/** Prices grow old without an event, so the frame asks again. */
const IDLE_MS = 60_000;
/** Sooner while a notice shows: it must go when the prices are current again. */
const NOTICE_MS = 10_000;

/** A status that cannot be read changes nothing on screen: the last known one stands. */
export async function loadPricingStatus(): Promise<void> {
  const api = (window as unknown as { api?: Partial<PreloadBridgeAPI> }).api;
  try {
    const answer = await api?.catalogue?.pricingStatus();
    if (answer?.kind === 'ok') usePricingStatusStore.setState({ status: answer.status });
  } catch {
    // Read again at the next turn.
  }
}

/** Once per frame. */
export function usePricingStatusFeed(): void {
  const showing = usePricingStatusStore((s) => (s.status?.notice ?? null) !== null);
  const connection = useTerminalStatusStore((s) => s.snapshot?.connection);
  useEffect(() => {
    void loadPricingStatus();
  }, [connection]);
  useEffect(() => {
    const timer = setInterval(() => void loadPricingStatus(), showing ? NOTICE_MS : IDLE_MS);
    return () => {
      clearInterval(timer);
    };
  }, [showing]);
  useEffect(
    () => () => {
      usePricingStatusStore.setState({ status: null });
    },
    [],
  );
}
