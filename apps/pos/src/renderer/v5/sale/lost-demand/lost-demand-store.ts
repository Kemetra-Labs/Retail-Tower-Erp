import { create } from 'zustand';

/**
 * RT-1836 — the last scanned barcode the local catalogue did not know, so «طلبه عميل ولم يتوفر» can offer it
 * pre-filled (`item_kind: barcode`). Renderer memory only: it is a convenience, never a record. Cleared once
 * the cashier records it, and replaced by the next unknown scan.
 */
interface LostDemandScanState {
  readonly lastUnknownBarcode: string | null;
  rememberUnknownScan(barcode: string): void;
  clear(): void;
}

export const useLostDemandScanStore = create<LostDemandScanState>((set) => ({
  lastUnknownBarcode: null,
  rememberUnknownScan: (barcode) => {
    const value = barcode.trim();
    if (value.length > 0) set({ lastUnknownBarcode: value });
  },
  clear: () => {
    set({ lastUnknownBarcode: null });
  },
}));
