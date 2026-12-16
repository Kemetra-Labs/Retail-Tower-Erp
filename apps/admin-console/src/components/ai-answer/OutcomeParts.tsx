/**
 * RT-1849: the persistent message and the retry button every Tier-0 Ask panel shows for a state
 * that is not an answer (extracted from the Manager Sales panel, RT-1541, unchanged). Copy comes
 * from the Console's catalogue by key; raw server text is never shown (O-7).
 */
import { useT } from "@/i18n";
import type { MessageKey } from "@/i18n";

export function Retry({
  onRetry,
  labelKey,
}: Readonly<{ onRetry: () => void; labelKey: MessageKey }>): React.JSX.Element {
  const t = useT();
  return (
    <button type="button" className="btn-secondary" onClick={onRetry}>
      {t(labelKey)}
    </button>
  );
}

export function Message({
  messageKey,
  hintKey,
  tone = "info",
}: Readonly<{
  messageKey: MessageKey;
  hintKey?: MessageKey;
  tone?: "info" | "warning";
}>): React.JSX.Element {
  const t = useT();
  return (
    <div className={`ams-message ams-message--${tone}`}>
      <p className="ams-message__text">{t(messageKey)}</p>
      {hintKey ? <p className="ams-message__hint">{t(hintKey)}</p> : null}
    </div>
  );
}
