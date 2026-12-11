import { type MessageKey, useT } from "@/i18n";
import type { SalesByStoreErrorRender } from "@/lib/sales-by-store-queries";
import type { SalesSummaryErrorRender } from "@/lib/sales-summary-queries";
import { RANGE_PROBLEM_KEY } from "@/sales-core/dailyLogic";
import { Ic } from "../icons";
import type { InsightsCopy } from "./copy";

/**
 * RT-1781/RT-1782 the body of an Insights read that failed (RT-1748 plan 3.3). A 400 about the
 * period is the filter's (nothing here). A 404 is the non-disclosing no-access line. A scope too
 * large to rank is a notice with no retry. «حاول مرة أخرى» / "Try again" appears only where a retry
 * can help (429 and a retryable 5xx); a final error names why instead.
 */
export function Failure({
  c,
  error,
  retry,
}: Readonly<{
  c: InsightsCopy;
  error: SalesSummaryErrorRender | SalesByStoreErrorRender;
  retry: () => void;
}>): React.JSX.Element | null {
  const t = useT();
  if (error.kind === "range" || error.kind === "field") return null;
  if (error.kind === "not-found") {
    return (
      <section className="d-panel">
        <div className="d-empty">
          <p>{c.viewNoAccess}</p>
        </div>
      </section>
    );
  }
  if (error.kind === "scope-too-large") {
    return (
      <section className="d-panel" aria-live="polite">
        <div className="d-empty">
          <h3>{t("salesByStore.scopeTooLarge")}</h3>
          <p>{t("salesByStore.scopeTooLargeHint")}</p>
        </div>
      </section>
    );
  }
  const limited = error.kind === "rate-limited";
  const retryable = limited || error.kind === "server";
  const requestId = limited ? undefined : error.requestId;
  return (
    <section className="d-panel d-ins-fail" role="alert">
      <p>
        <Ic name="alert" size="sm" /> {limited ? c.rateLimitedBody : c.failed}
        {/* A final error says why no retry helps; a retryable one has its button. */}
        {error.kind === "generic" ? ` ${t(error.messageKey)}` : null}
      </p>
      {requestId ? (
        <p className="d-muted">
          {c.requestId}: <bdi className="d-mono">{requestId}</bdi>
        </p>
      ) : null}
      {retryable ? (
        <button type="button" className="d-btn d-btn--sm" onClick={retry}>
          {c.retry}
        </button>
      ) : null}
    </section>
  );
}

/** A summary read's 400 belongs at the To field (By day, Posting); every other failure is the body's. */
export function summaryFieldError(
  error: SalesSummaryErrorRender | undefined,
): MessageKey | undefined {
  if (error?.kind === "range") return RANGE_PROBLEM_KEY[error.problem];
  return error?.kind === "field" ? "salesDaily.range.rejected" : undefined;
}
