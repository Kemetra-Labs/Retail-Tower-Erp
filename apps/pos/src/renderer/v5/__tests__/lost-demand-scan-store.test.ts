/** RT-1836 — the renderer-only memory of the last unknown scan offered to «طلبه عميل ولم يتوفر». */
import { beforeEach, describe, expect, it } from 'vitest';

import { useLostDemandScanStore } from '../sale/lost-demand/lost-demand-store';

beforeEach(() => {
  useLostDemandScanStore.getState().clear();
});

describe('RT-1836 — useLostDemandScanStore', () => {
  it('remembers a trimmed unknown barcode and replaces it with the next one', () => {
    const store = useLostDemandScanStore.getState();
    store.rememberUnknownScan('  6221000000099 ');
    expect(useLostDemandScanStore.getState().lastUnknownBarcode).toBe('6221000000099');
    store.rememberUnknownScan('6221000000100');
    expect(useLostDemandScanStore.getState().lastUnknownBarcode).toBe('6221000000100');
  });

  it('ignores a blank scan and keeps the previous barcode', () => {
    const store = useLostDemandScanStore.getState();
    store.rememberUnknownScan('6221000000099');
    store.rememberUnknownScan('   ');
    store.rememberUnknownScan('');
    expect(useLostDemandScanStore.getState().lastUnknownBarcode).toBe('6221000000099');
  });

  it('forgets the barcode once cleared', () => {
    useLostDemandScanStore.getState().rememberUnknownScan('6221000000099');
    useLostDemandScanStore.getState().clear();
    expect(useLostDemandScanStore.getState().lastUnknownBarcode).toBeNull();
  });
});
