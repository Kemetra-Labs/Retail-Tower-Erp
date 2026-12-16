/**
 * RT-1849: the persistent message and the retry button every Tier-0 Ask panel shows for a state
 * that is not an answer (extracted from the Manager Sales panel, RT-1541, unchanged). Copy comes
 * from the Console's catalogue by key; raw server text is never shown (O-7).
 */
import { Banner } from "@/components/Banner";
import { useT } from "@/i18n";
import type { MessageKey } from "@/i18n";
import type { SharedOutcome, UnavailableCode } from "./outcome";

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

/** The keys of the non-answer states; each panel keeps its own catalogue. */
export interface OutcomeCopy {
  retry: MessageKey;
  invalid: MessageKey;
  denied: MessageKey;
  deniedHint: MessageKey;
  session: MessageKey;
  rateLimited: MessageKey;
  rateLimitedHint: MessageKey;
  generic: MessageKey;
}

/**
 * RT-1850: one persistent state per server outcome, shared by the Shift & Cash and sync-doctor
 * panels (extracted from the Shift & Cash panel, RT-1849, with no change to what it renders). The
 * answer itself and the copy of a refusal or an `unavailable` code come from the panel.
 */
export function AskOutcomeView<A, R extends string>({
  outcome,
  copy,
  answer,
  refusalKey,
  unavailableView,
  onRetry,
}: Readonly<{
  outcome: SharedOutcome<A, R> | { kind: "invalid"; requestId?: string };
  copy: OutcomeCopy;
  answer: (answer: A) => React.JSX.Element;
  refusalKey: (code: R) => MessageKey;
  unavailableView: (code: UnavailableCode) => { messageKey: MessageKey; retry: boolean };
  onRetry: () => void;
}>): React.JSX.Element {
  const t = useT();
  const retry = <Retry onRetry={onRetry} labelKey={copy.retry} />;
  switch (outcome.kind) {
    case "answer":
      return answer(outcome.answer);
    case "refusal":
      return <Message messageKey={refusalKey(outcome.code)} />;
    case "unavailable": {
      const view = unavailableView(outcome.code);
      return view.retry ? (
        <Banner variant="danger" message={t(view.messageKey)} action={retry} />
      ) : (
        <Message messageKey={view.messageKey} />
      );
    }
    case "invalid":
      return <Banner variant="warning" message={t(copy.invalid)} requestId={outcome.requestId} />;
    case "denied":
      return <Message messageKey={copy.denied} hintKey={copy.deniedHint} />;
    case "session":
      return <Message messageKey={copy.session} tone="warning" />;
    case "rate-limited":
      return (
        <div className="ams-message-stack">
          <Message messageKey={copy.rateLimited} hintKey={copy.rateLimitedHint} tone="warning" />
          {retry}
        </div>
      );
    default:
      return (
        <Banner
          variant="danger"
          message={t(copy.generic)}
          requestId={outcome.requestId}
          action={retry}
        />
      );
  }
}
