import { useEffect, useRef, useState, type JSX } from 'react';

import type { ShiftCashupBridgeAPI, ShiftSlipRequest } from '../../../shared/shift-cashup/types';
import { Notice } from '../foundation/Notice';
import { Icon } from '../../icons/Icon';
import { callShift, useSingleFlight } from './shift-bridge';
import { SHIFT_COPY, shiftRefusalMessage } from './shift-copy';

/**
 * RTV-155 — prints a recorded fact's slip once, and says so when the printer did not take it.
 * The fact is already committed: nothing here can undo it.
 */
export function ShiftSlip({
  bridge,
  request,
}: Readonly<{ bridge: ShiftCashupBridgeAPI; request: ShiftSlipRequest }>): JSX.Element | null {
  const [failed, setFailed] = useState(false);
  const { busy, run } = useSingleFlight();
  const asked = useRef(false);

  const print = (): void => {
    run(async () => {
      const answer = await callShift(() => bridge.printSlip(request));
      setFailed(answer.kind === 'print_failed' || answer.kind === 'refused');
    });
  };

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    print();
  });

  if (!failed) return null;
  return (
    <Notice
      tone="warning"
      testId="shift-slip-failed"
      action={
        <button type="button" className="v5-shift-btn v5-btn" disabled={busy} onClick={print}>
          <Icon name="retry" />
          {SHIFT_COPY.retry}
        </button>
      }
    >
      {SHIFT_COPY.slipFailed}
    </Notice>
  );
}

/** RTV-155 — a copy of the last closed shift's slip on this till. */
export function ReprintShiftSlip({
  bridge,
}: Readonly<{ bridge: ShiftCashupBridgeAPI }>): JSX.Element {
  const [message, setMessage] = useState<{ tone: 'success' | 'warning'; text: string } | null>(
    null,
  );
  const { busy, run } = useSingleFlight();

  const print = (): void => {
    setMessage(null);
    run(async () => {
      const answer = await callShift(() => bridge.printSlip({ kind: 'close', reprint: true }));
      if (answer.kind === 'printed') setMessage({ tone: 'success', text: SHIFT_COPY.slipSent });
      else if (answer.kind === 'nothing_to_print')
        setMessage({ tone: 'warning', text: SHIFT_COPY.slipNone });
      else if (answer.kind === 'print_failed')
        setMessage({ tone: 'warning', text: SHIFT_COPY.slipFailed });
      else setMessage({ tone: 'warning', text: shiftRefusalMessage(answer.reason) });
    });
  };

  return (
    <div className="v5-shift-commit">
      <button type="button" className="v5-shift-btn v5-btn" disabled={busy} onClick={print}>
        {SHIFT_COPY.slipReprint}
      </button>
      {message !== null && <Notice tone={message.tone}>{message.text}</Notice>}
    </div>
  );
}

/** RTV-154 — opens the drawer so the closing cashier can count it, once per shift. */
export function CountDrawer({ bridge }: Readonly<{ bridge: ShiftCashupBridgeAPI }>): JSX.Element {
  const [message, setMessage] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();

  const open = (): void => {
    setMessage(null);
    run(async () => {
      const answer = await callShift(() => bridge.openCountDrawer());
      if (answer.kind === 'refused') setMessage(shiftRefusalMessage(answer.reason));
      else if (answer.outcome === 'failed') setMessage(SHIFT_COPY.drawerFault);
      else if (answer.outcome === 'already_opened') setMessage(SHIFT_COPY.drawerAlreadyOpened);
    });
  };

  return (
    <>
      <button type="button" className="v5-shift-btn v5-btn" disabled={busy} onClick={open}>
        {SHIFT_COPY.drawerForCount}
      </button>
      {message !== null && <Notice tone="warning">{message}</Notice>}
    </>
  );
}
