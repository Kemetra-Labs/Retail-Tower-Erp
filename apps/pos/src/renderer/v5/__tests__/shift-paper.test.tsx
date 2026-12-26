/** RTV-154 / RTV-155 — the slip, the drawer-for-count button and the till's drawer setting. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PrinterBridgeAPI } from '../../../shared/printer/types';
import { DrawerSection } from '../printer/DrawerSection';
import { PRINTER_COPY, refusalMessage } from '../printer/printer-copy';
import { CountDrawer, ReprintShiftSlip, ShiftSlip } from '../shift/ShiftPaper';
import { SHIFT_COPY } from '../shift/shift-copy';
import { fakeShiftBridge, resetShiftStores, signIn } from './__helpers__/shift-test-kit';

afterEach(() => {
  cleanup();
  resetShiftStores();
});

describe('ShiftSlip', () => {
  it('prints once and says nothing when the printer took it', async () => {
    const bridge = fakeShiftBridge();
    const { rerender } = render(<ShiftSlip bridge={bridge} request={{ kind: 'close' }} />);
    rerender(<ShiftSlip bridge={bridge} request={{ kind: 'close' }} />);
    await waitFor(() => {
      expect(bridge.printSlip).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('shift-slip-failed')).toBeNull();
  });

  it('warns and offers a retry when it did not print', async () => {
    const bridge = fakeShiftBridge();
    bridge.printSlip.mockResolvedValueOnce({ kind: 'print_failed' });
    render(<ShiftSlip bridge={bridge} request={{ kind: 'close' }} />);
    expect(await screen.findByText(SHIFT_COPY.slipFailed)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: SHIFT_COPY.retry }));
    await waitFor(() => {
      expect(screen.queryByText(SHIFT_COPY.slipFailed)).toBeNull();
    });
  });

  it.each([
    [{ kind: 'printed' as const }, SHIFT_COPY.slipSent],
    [{ kind: 'nothing_to_print' as const }, SHIFT_COPY.slipNone],
    [{ kind: 'print_failed' as const }, SHIFT_COPY.slipFailed],
  ])('reprint answers %o', async (answer, message) => {
    const bridge = fakeShiftBridge();
    bridge.printSlip.mockResolvedValueOnce(answer);
    render(<ReprintShiftSlip bridge={bridge} />);
    fireEvent.click(screen.getByRole('button', { name: SHIFT_COPY.slipReprint }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(bridge.printSlip).toHaveBeenCalledWith({ kind: 'close', reprint: true });
  });
});

describe('CountDrawer', () => {
  it.each([
    ['failed' as const, SHIFT_COPY.drawerFault],
    ['already_opened' as const, SHIFT_COPY.drawerAlreadyOpened],
  ])('says why the drawer stayed shut: %s', async (outcome, message) => {
    const bridge = fakeShiftBridge();
    bridge.openCountDrawer.mockResolvedValueOnce({ kind: 'drawer', outcome });
    render(<CountDrawer bridge={bridge} />);
    fireEvent.click(screen.getByRole('button', { name: SHIFT_COPY.drawerForCount }));
    expect(await screen.findByText(message)).toBeInTheDocument();
  });
});

describe('DrawerSection', () => {
  const saved = () => Promise.resolve(true);

  const printerBridge = () => {
    const drawer = {
      drawerGet: vi.fn<PrinterBridgeAPI['drawerGet']>(() =>
        Promise.resolve({ kind: 'ok', hasDrawer: false }),
      ),
      drawerSet: vi.fn<PrinterBridgeAPI['drawerSet']>(({ hasDrawer }) =>
        Promise.resolve({ kind: 'ok', hasDrawer }),
      ),
      drawerTest: vi.fn<PrinterBridgeAPI['drawerTest']>(() => Promise.resolve({ kind: 'failed' })),
    };
    return drawer as unknown as PrinterBridgeAPI & typeof drawer;
  };

  it('is not shown to a cashier', () => {
    signIn('cashier');
    const bridge = printerBridge();
    render(<DrawerSection bridge={bridge} beforeTest={saved} />);
    expect(screen.queryByTestId('drawer-section')).toBeNull();
    expect(bridge.drawerGet).not.toHaveBeenCalled();
  });

  it('lets a manager turn the drawer on, then test it and hear that it failed', async () => {
    signIn('manager');
    const bridge = printerBridge();
    render(<DrawerSection bridge={bridge} beforeTest={saved} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: PRINTER_COPY.drawerHas }));
    expect(await screen.findByText(PRINTER_COPY.drawerSaved)).toBeInTheDocument();
    expect(bridge.drawerSet).toHaveBeenCalledWith({ hasDrawer: true });
    fireEvent.click(screen.getByRole('button', { name: PRINTER_COPY.drawerTest }));
    expect(await screen.findByText(PRINTER_COPY.drawerTestFailed)).toBeInTheDocument();
  });

  it.each([
    ['accepted', { kind: 'accepted' as const }, PRINTER_COPY.drawerTestSent],
    [
      'refused',
      { kind: 'refused' as const, reason: 'no_drawer' as const },
      refusalMessage('no_drawer'),
    ],
    ['lost', null, refusalMessage('bridge_failed')],
  ])('says what a test came to: %s', async (_name, answer, message) => {
    signIn('admin');
    const bridge = printerBridge();
    bridge.drawerGet.mockResolvedValue({ kind: 'ok', hasDrawer: true });
    if (answer === null) bridge.drawerTest.mockRejectedValue(new Error('gone'));
    else bridge.drawerTest.mockResolvedValue(answer);
    render(<DrawerSection bridge={bridge} beforeTest={saved} />);
    fireEvent.click(await screen.findByRole('button', { name: PRINTER_COPY.drawerTest }));
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('says why a change was refused, and keeps the box as it was', async () => {
    signIn('manager');
    const bridge = printerBridge();
    bridge.drawerSet.mockResolvedValue({ kind: 'refused', reason: 'session_locked' });
    render(<DrawerSection bridge={bridge} beforeTest={saved} />);
    const box = await screen.findByRole('checkbox', { name: PRINTER_COPY.drawerHas });
    fireEvent.click(box);
    expect(await screen.findByText(refusalMessage('session_locked'))).toBeInTheDocument();
    expect(box).not.toBeChecked();
  });

  it('sends no test while the picked printer is not saved', async () => {
    signIn('manager');
    const bridge = printerBridge();
    bridge.drawerGet.mockResolvedValue({ kind: 'ok', hasDrawer: true });
    const beforeTest = vi.fn(() => Promise.resolve(false));
    render(<DrawerSection bridge={bridge} beforeTest={beforeTest} />);
    fireEvent.click(await screen.findByRole('button', { name: PRINTER_COPY.drawerTest }));
    await waitFor(() => {
      expect(beforeTest).toHaveBeenCalled();
    });
    expect(bridge.drawerTest).not.toHaveBeenCalled();
  });

  it.each([
    ['refused', false],
    ['lost', true],
  ])('says the setting could not be read (%s), and reads it again', async (_name, lost) => {
    signIn('manager');
    const bridge = printerBridge();
    if (lost) bridge.drawerGet.mockRejectedValueOnce(new Error('gone'));
    else bridge.drawerGet.mockResolvedValueOnce({ kind: 'refused', reason: 'session_locked' });
    render(<DrawerSection bridge={bridge} beforeTest={saved} />);
    fireEvent.click(await screen.findByRole('button', { name: PRINTER_COPY.retry }));
    expect(await screen.findByTestId('drawer-section')).toBeInTheDocument();
  });
});
