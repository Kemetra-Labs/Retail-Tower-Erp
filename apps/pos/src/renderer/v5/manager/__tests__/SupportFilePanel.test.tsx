import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SupportFileResult } from '../../../../shared/support-file/types';
import { DIAGNOSTICS_COPY } from '../diagnostics/diagnostics-copy';
import { SupportFilePanel } from '../diagnostics/SupportFilePanel';

afterEach(cleanup);

const press = (): void => {
  fireEvent.click(screen.getByTestId('diagnostics-support-save'));
};
const status = (): string => screen.getByTestId('diagnostics-support-status').textContent;
const copy = DIAGNOSTICS_COPY.support;

describe('SupportFilePanel (RTV-168)', () => {
  it.each<[SupportFileResult, string]>([
    [{ kind: 'saved' }, copy.saved],
    [{ kind: 'cancelled' }, ''],
    [{ kind: 'refused', reason: 'disk_full' }, copy.disk_full],
    [{ kind: 'refused', reason: 'not_writable' }, copy.not_writable],
  ])('shows the message for %o', async (result, message) => {
    render(<SupportFilePanel save={() => Promise.resolve(result)} />);
    press();
    await waitFor(() => {
      expect(screen.getByTestId<HTMLButtonElement>('diagnostics-support-save').disabled).toBe(
        false,
      );
      expect(status()).toBe(message);
    });
  });

  it('cannot be pressed twice while the save window is open', () => {
    const save = vi.fn(() => new Promise<SupportFileResult>(() => undefined));
    render(<SupportFilePanel save={save} />);
    press();
    press();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('says it could not save when the bridge fails', async () => {
    render(<SupportFilePanel save={() => Promise.reject(new Error('ipc'))} />);
    press();
    await waitFor(() => {
      expect(status()).toBe(copy.failed);
    });
  });
});
