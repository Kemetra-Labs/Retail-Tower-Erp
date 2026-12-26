import { useId, useState, type JSX } from 'react';

import type {
  SupportFileBridgeAPI,
  SupportFileResult,
} from '../../../../shared/support-file/types';
import { DIAGNOSTICS_COPY } from './diagnostics-copy';
import '../manager.css';

/**
 * RTV-168 — «Save support file». Main does everything (manager check, save
 * window, contents); this panel shows the closed result code.
 */
function messageOf(result: SupportFileResult): string {
  const copy = DIAGNOSTICS_COPY.support;
  if (result.kind === 'saved') return copy.saved;
  return result.kind === 'cancelled' ? '' : copy[result.reason];
}

export function SupportFilePanel({
  save,
}: Readonly<{ save: SupportFileBridgeAPI['save'] }>): JSX.Element {
  const headingId = useId();
  const copy = DIAGNOSTICS_COPY.support;
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  const onSave = async (): Promise<void> => {
    setSaving(true);
    setMessage(copy.saving);
    try {
      setMessage(messageOf(await save()));
    } catch {
      setMessage(copy.failed);
    }
    setSaving(false);
  };

  return (
    <section
      className="v5-manager-panel"
      aria-labelledby={headingId}
      data-testid="diagnostics-support"
    >
      <div className="v5-manager-panel__head">
        <h2 id={headingId}>{copy.heading}</h2>
      </div>
      <div className="v5-manager-panel__body">
        <p className="v5-manager-sub">{copy.note}</p>
        <div>
          <button
            type="button"
            className="v5-manager-btn v5-btn"
            data-testid="diagnostics-support-save"
            disabled={saving}
            onClick={() => void onSave()}
          >
            {copy.save}
          </button>
        </div>
        <output data-testid="diagnostics-support-status">{message}</output>
      </div>
    </section>
  );
}
