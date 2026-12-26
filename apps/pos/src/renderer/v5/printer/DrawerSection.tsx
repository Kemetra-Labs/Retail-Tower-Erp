import { useEffect, useState, type JSX } from 'react';

import type { PrinterBridgeAPI, PrinterRefused } from '../../../shared/printer/types';
import { useOperatorSessionStore } from '../../stores/operator-session-store';
import { Notice } from '../foundation/Notice';
import { PRINTER_COPY, refusalMessage } from './printer-copy';

type Message = { tone: 'info' | 'success' | 'warning'; text: string };

/** A refusal as one line. */
const refusedMessage = (answer: PrinterRefused): Message => ({
  tone: 'warning',
  text: refusalMessage(answer.reason),
});

/**
 * RTV-154 — the cash drawer of this till, for a manager or admin: whether it has one, and a test
 * opening through the chosen printer. Main checks the role again on every call.
 */
export function DrawerSection({ bridge }: Readonly<{ bridge: PrinterBridgeAPI }>): JSX.Element {
  const allowed = useOperatorSessionStore(
    (s) =>
      s.state.kind === 'signedIn' &&
      (s.state.session.role === 'manager' || s.state.session.role === 'admin'),
  );
  return allowed ? <DrawerControls bridge={bridge} /> : <></>;
}

function DrawerControls({ bridge }: Readonly<{ bridge: PrinterBridgeAPI }>): JSX.Element {
  const [hasDrawer, setHasDrawer] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);

  useEffect(() => {
    let live = true;
    bridge.drawerGet().then(
      (answer) => {
        if (live && answer.kind === 'ok') setHasDrawer(answer.hasDrawer);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [bridge]);

  const run = (task: () => Promise<Message | null>): void => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    task()
      .then(setMessage, () => {
        setMessage({ tone: 'warning', text: refusalMessage('bridge_failed') });
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const change = (next: boolean): void => {
    run(async () => {
      const answer = await bridge.drawerSet({ hasDrawer: next });
      if (answer.kind !== 'ok') return refusedMessage(answer);
      setHasDrawer(answer.hasDrawer);
      return { tone: 'success', text: PRINTER_COPY.drawerSaved };
    });
  };

  const test = (): void => {
    run(async () => {
      const answer = await bridge.drawerTest();
      if (answer.kind === 'refused') return refusedMessage(answer);
      return answer.kind === 'accepted'
        ? { tone: 'info', text: PRINTER_COPY.drawerTestSent }
        : { tone: 'warning', text: PRINTER_COPY.drawerTestFailed };
    });
  };

  if (hasDrawer === null) return <></>;
  return (
    <fieldset className="v5-printer-choices" data-testid="drawer-section">
      <legend>{PRINTER_COPY.drawerLegend}</legend>
      <label className="v5-printer-choice">
        <input
          type="checkbox"
          checked={hasDrawer}
          disabled={busy}
          onChange={(event) => {
            change(event.target.checked);
          }}
        />
        <span>{PRINTER_COPY.drawerHas}</span>
      </label>
      {hasDrawer && (
        <button type="button" className="v5-btn" disabled={busy} onClick={test}>
          {PRINTER_COPY.drawerTest}
        </button>
      )}
      <div role="status" aria-live="polite">
        {message !== null && (
          <Notice tone={message.tone} announce={false}>
            {message.text}
          </Notice>
        )}
      </div>
    </fieldset>
  );
}
