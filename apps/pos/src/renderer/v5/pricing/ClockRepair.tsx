import { useEffect, useRef, useState, type JSX } from 'react';

import type { PreloadBridgeAPI } from '../../../shared/bridge-api';
import { ConfirmDialog } from '../foundation/ConfirmDialog';
import { Notice } from '../foundation/Notice';
import { CLOCK_REPAIR_COPY as COPY, CLOCK_REPAIR_REFUSAL_COPY } from './pricing-copy';
import { pricingRefreshAsked } from './pricing-status-store';

/** The message to show, or null once the clock is repaired. */
async function repair(): Promise<string | null> {
  const api = (window as unknown as { api?: Partial<PreloadBridgeAPI> }).api;
  try {
    const answer = await api?.catalogue?.repairPriceClock();
    if (answer?.kind === 'ok') return null;
    return CLOCK_REPAIR_REFUSAL_COPY[answer?.reason ?? 'failed'];
  } catch {
    return CLOCK_REPAIR_REFUSAL_COPY.failed;
  }
}

/**
 * RTV-20 (spec 043 §4) — the manager's step when a wrong server time pushed the till's time far ahead. Main
 * decides: it asks the server again first, and checks the session on its own.
 */
export function ClockRepair({ offered }: Readonly<{ offered: boolean }>): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const doneRef = useRef<HTMLDivElement>(null);

  // The button that opened the dialog is gone, so the focus goes to what replaced it.
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);
  // Refused again later: the old success no longer holds.
  useEffect(() => {
    if (offered) setDone(false);
  }, [offered]);

  const confirm = async (): Promise<void> => {
    setBusy(true);
    const message = await repair();
    setBusy(false);
    setError(message);
    if (message === null) {
      setOpen(false);
      setDone(true);
    }
    pricingRefreshAsked();
  };

  if (done) {
    return (
      <div ref={doneRef} tabIndex={-1}>
        <Notice tone="success">{COPY.done}</Notice>
      </div>
    );
  }
  if (!offered && !open) return null;
  return (
    <>
      <Notice
        tone="warning"
        testId="diagnostics-clock-repair"
        action={
          <button
            type="button"
            className="v5-manager-btn v5-btn"
            onClick={() => {
              setError(null);
              setOpen(true);
            }}
          >
            {COPY.open}
          </button>
        }
      >
        {COPY.explain}
      </Notice>
      {open && (
        <ConfirmDialog
          label={COPY.title}
          title={COPY.title}
          body={COPY.body}
          cancelLabel={COPY.cancel}
          confirmLabel={COPY.confirm}
          busy={busy}
          error={error}
          onCancel={() => {
            setOpen(false);
          }}
          onConfirm={() => void confirm()}
        />
      )}
    </>
  );
}
