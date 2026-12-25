import { useEffect } from 'react';
import { create } from 'zustand';

import type { PreloadBridgeAPI } from '../../../shared/bridge-api';
import type { PricingStatus } from '../../../shared/catalogue/pricing-status';
import { useTerminalStatusStore } from '../../terminal-status/terminal-status-store';

/**
 * RTV-20 (spec 043 §7.3) — how current the till's prices are, read from main. The frame's notices keep it
 * up to date; the receipt preview and the diagnostics only read it. Null: nothing to say.
 */
export const usePricingStatusStore = create<{
  status: PricingStatus | null;
  /** Counts the refreshes that a person asked for. */
  asked: number;
}>()(() => ({ status: null, asked: 0 }));

/** Prices grow old without an event, so the frame asks again. */
const IDLE_MS = 60_000;
/** Sooner while a notice shows: it must go when the prices are current again. */
const NOTICE_MS = 10_000;
/** What a refresh or a new connection starts has most often ended by then. */
const SETTLED_MS = 4_000;

/** A status that cannot be read changes nothing on screen: the last known one stands. */
async function loadPricingStatus(): Promise<void> {
  const api = (window as unknown as { api?: Partial<PreloadBridgeAPI> }).api;
  try {
    const answer = await api?.catalogue?.pricingStatus();
    if (answer?.kind === 'ok') usePricingStatusStore.setState({ status: answer.status });
  } catch {
    // Read again at the next turn.
  }
}

/** After a refresh that a person asked for. */
export function pricingRefreshAsked(): void {
  usePricingStatusStore.setState((s) => ({ asked: s.asked + 1 }));
}

/** Once per frame. */
export function usePricingStatusFeed(): void {
  const showing = usePricingStatusStore((s) => (s.status?.notice ?? null) !== null);
  const connection = useTerminalStatusStore((s) => s.snapshot?.connection);
  const asked = usePricingStatusStore((s) => s.asked);
  useEffect(() => {
    void loadPricingStatus();
    const timer = setTimeout(() => void loadPricingStatus(), SETTLED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [connection, asked]);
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
