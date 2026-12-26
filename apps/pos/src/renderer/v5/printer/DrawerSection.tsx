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
type Props = Readonly<{
  bridge: PrinterBridgeAPI;
  /** Saves the picked printer, which the test goes through; false when it was not saved. */
  beforeTest: () => Promise<boolean>;
}>;

export function DrawerSection(props: Props): JSX.Element {
  const allowed = useOperatorSessionStore(
    (s) =>
      s.state.kind === 'signedIn' &&
      (s.state.session.role === 'manager' || s.state.session.role === 'admin'),
  );
  return allowed ? <DrawerControls {...props} /> : <></>;
}

/** The till's setting; `failed` when it could not be read, so the manager can try again. */
function useDrawerSetting(bridge: PrinterBridgeAPI) {
  const [hasDrawer, setHasDrawer] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setFailed(false);
    bridge.drawerGet().then(
      (answer) => {
        if (!live) return;
        if (answer.kind === 'ok') setHasDrawer(answer.hasDrawer);
        else setFailed(true);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [bridge, attempt]);

  const retry = (): void => {
    setAttempt((n) => n + 1);
  };
  return { hasDrawer, setHasDrawer, failed, retry };
}

function DrawerControls({ bridge, beforeTest }: Props): JSX.Element {
  const { hasDrawer, setHasDrawer, failed, retry } = useDrawerSetting(bridge);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);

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
      if (!(await beforeTest())) return null;
      const answer = await bridge.drawerTest();
      if (answer.kind === 'refused') return refusedMessage(answer);
      return answer.kind === 'accepted'
        ? { tone: 'info', text: PRINTER_COPY.drawerTestSent }
        : { tone: 'warning', text: PRINTER_COPY.drawerTestFailed };
    });
  };

  if (failed) {
    return (
      <Notice
        tone="warning"
        action={
          <button type="button" className="v5-btn" onClick={retry}>
            {PRINTER_COPY.retry}
          </button>
        }
      >
        {refusalMessage('bridge_failed')}
      </Notice>
    );
  }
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
