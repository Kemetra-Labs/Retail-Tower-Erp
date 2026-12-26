/**
 * RT-1704: the books cutover page at `/books-cutover`
 * (`consoleGetBooksCutover` / `consoleSubmitBooksCutoverBatch`,
 * `console-books-cutover.openapi.yaml` 1.5.0-draft). Lab and synthetic
 * tenants only: for every other tenant the server answers the
 * non-disclosing 404 and the page says the cutover is not available.
 *
 * - Owner: the status, and the batch form while there is no batch or the
 *   latest one failed (a failed batch is replaced by naming it, once the
 *   server says nothing blocks it: RTV-91, `RecoveryPanel`). 409, 422
 *   and 403 are explained and the read is fetched again; a retry after no
 *   answer, a 425 or a 429 reuses the Idempotency-Key.
 * - tenant_admin: the status only.
 * - Anyone else: not available (the API refuses them the same way).
 *
 * The server decides every state; nothing here posts to the ERP site.
 */
import { Banner } from "@/components/Banner";
import { ListState } from "@/components/ListState";
import { PageHeader } from "@/components/PageHeader";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import { type MessageKey, useT } from "@/i18n";
import type { BooksCutover, SubmitBooksCutoverBody } from "@/lib/books-cutover-queries";
import { PeopleNames } from "@/people/PersonRef";
import { useStoreList } from "@/stores/useStoreQueries";
import { useMemo, useRef, useState } from "react";
import { ChangedLines } from "./ChangedLines";
import { CutoverForm } from "./CutoverForm";
import { CutoverStatus } from "./CutoverStatus";
import { RecoveryArea } from "./RecoveryPanel";
import { UnmetDetails } from "./UnmetDetails";
import { WaitPanel } from "./WaitPanel";
import {
  type BooksCutoverRead,
  type BooksCutoverView,
  type SettledSubmit,
  type SubmitOutcome,
  booksCutoverViewFor,
  canSubmit,
} from "./booksCutoverLogic";
import { sendBlockKey, showsEarlierDoubt, waitsOnServer } from "./openingRecovery";
import { waitOf } from "./openingWait";
import { useBooksCutoverQuery, useBooksCutoverSubmit } from "./useBooksCutover";
import "../shell/surface.css";
import "./books-cutover.css";

function plain(outcome: SubmitOutcome): {
  variant: "success" | "warning" | "danger";
  key: MessageKey;
} {
  switch (outcome.kind) {
    case "saved":
      return { variant: "success", key: "booksCutover.submit.saved" };
    case "changed":
      return { variant: "warning", key: "booksCutover.submit.changed" };
    case "alreadyPosted":
      return { variant: "warning", key: "booksCutover.submit.alreadyPosted" };
    case "notYet":
      return { variant: "warning", key: outcome.key };
    case "postedPartChanged":
      return { variant: "danger", key: "booksCutover.submit.postedPartChanged" };
    case "preconditionsUnmet":
      return { variant: "warning", key: "booksCutover.submit.preconditionsUnmet" };
    case "unprocessable":
      return { variant: "danger", key: outcome.key };
    case "ownerRequired":
      return { variant: "danger", key: "booksCutover.submit.ownerRequired" };
    case "forbidden":
      return { variant: "danger", key: "booksCutover.submit.forbidden" };
    case "unavailable":
      return { variant: "warning", key: "booksCutover.unavailable" };
    case "sessionExpired":
      return { variant: "danger", key: "booksCutover.sessionExpired" };
    case "inProgress":
      return { variant: "warning", key: "booksCutover.submit.inProgress" };
    case "rateLimited":
      return { variant: "warning", key: "booksCutover.submit.rateLimited" };
    case "rejected":
      return { variant: "danger", key: "booksCutover.submit.rejected" };
    case "failed":
      return { variant: "danger", key: "booksCutover.submit.failed" };
  }
}

function OutcomeNotice({ outcome }: Readonly<{ outcome: SettledSubmit | undefined }>) {
  const t = useT();
  if (!outcome) return null;
  const { variant, key } = plain(outcome);
  const requestId = "requestId" in outcome ? outcome.requestId : undefined;
  const code = outcome.kind === "rejected" && outcome.code ? ` (${outcome.code})` : "";
  return (
    <>
      <Banner
        variant={variant}
        message={`${t(key, { status: outcome.kind === "rejected" ? outcome.status : 0 })}${code}`}
        requestId={requestId}
      />
      {showsEarlierDoubt(outcome, outcome.earlierUnknown) ? (
        <Banner variant="warning" message={t("booksCutover.submit.earlierUnknown")} />
      ) : null}
    </>
  );
}

function ReadFailed({
  read,
  onRetry,
}: Readonly<{ read: Extract<BooksCutoverRead, { kind: "error" }>; onRetry: () => void }>) {
  const t = useT();
  return (
    <Banner
      variant="danger"
      message={t(read.status === 401 ? "booksCutover.sessionExpired" : "booksCutover.loadFailed")}
      requestId={read.requestId}
      action={
        <button type="button" className="btn-secondary" onClick={onRetry}>
          {t("booksCutover.retry")}
        </button>
      }
    />
  );
}

function useStoreNames(tenantId: string): ReadonlyMap<string, string> {
  const { result } = useStoreList(tenantId);
  return useMemo(
    () => new Map(result?.kind === "rows" ? result.rows.map((s) => [s.id, s.name]) : []),
    [result],
  );
}

function ManageArea({
  cutover,
  view,
  tenantId,
  storeNames,
  onOutcome,
}: Readonly<{
  cutover: BooksCutover;
  view: BooksCutoverView;
  tenantId: string;
  storeNames: ReadonlyMap<string, string>;
  onOutcome: (outcome: SettledSubmit, currency?: string) => void;
}>) {
  const t = useT();
  const submit = useBooksCutoverSubmit(tenantId);
  /** The batch the form was last open for. */
  const formOf = useRef<string | null>(null);
  if (view !== "manage") return <p className="content__sub">{t("booksCutover.sub.view")}</p>;
  const open = canSubmit(cutover);
  if (open) formOf.current = cutover.latestBatchId;
  // Sending a refused part again closes the form for a while; the chosen files stay for a new refusal.
  const waiting =
    cutover.latestBatchId !== null &&
    formOf.current === cutover.latestBatchId &&
    waitsOnServer(cutover);
  // Until everything has posted a refusal is still possible, and its way out is not an adjusting entry.
  const closedKey =
    cutover.status === "posted" ? "booksCutover.corrections" : "booksCutover.stillPosting";
  const closed = <p className="content__sub">{t(closedKey)}</p>;
  if (!open && !waiting) return closed;
  return (
    <>
      {open ? null : closed}
      <div hidden={!open}>
        <CutoverForm
          key={cutover.latestBatchId ?? "first"}
          expectedBatchId={cutover.latestBatchId}
          blockedKey={sendBlockKey(cutover)}
          wait={waitOf(cutover)}
          tenantId={tenantId}
          storeNames={storeNames}
          pending={submit.pending}
          onSubmit={(body: SubmitBooksCutoverBody) =>
            void submit.submit(body).then((o) => onOutcome(o, body.currencyCode))
          }
        />
      </div>
    </>
  );
}

function PageBody({ tenantId, view }: Readonly<{ tenantId: string; view: BooksCutoverView }>) {
  const t = useT();
  const query = useBooksCutoverQuery(tenantId);
  const storeNames = useStoreNames(tenantId);
  // The outcome lives above the read's states, so it survives a re-read.
  const [settled, setSettled] = useState<
    | { outcome: SettledSubmit; batchId: string | null | undefined; currency?: string | undefined }
    | undefined
  >();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const read = query.data;
  const retry = (): void => void query.refetch();
  // A failed re-read keeps the last status on screen, so the owner's draft and
  // a retained Idempotency-Key survive it; the server still checks the batch.
  const lastOk = useRef<BooksCutover | undefined>(undefined);
  if (read?.kind === "ok") lastOk.current = read.cutover;
  const cutover = read?.kind === "ok" || read?.kind === "error" ? lastOk.current : undefined;

  // Once another batch is in, what stopped the earlier try no longer matters.
  const outdated =
    settled?.outcome.kind === "preconditionsUnmet" && settled.batchId !== cutover?.latestBatchId;
  const outcome = outdated ? undefined : settled?.outcome;

  function settle(result: SettledSubmit, currency?: string): void {
    setSettled({ outcome: result, batchId: cutover?.latestBatchId, currency });
    // The form may give way to the status: the heading owns focus (UX-11.8).
    requestAnimationFrame(() => headingRef.current?.focus());
  }

  /** The pressed button may be gone with its part; focus must not fall to the page (UX-11.8). */
  function keepFocus(): void {
    if (document.activeElement === document.body) headingRef.current?.focus();
  }

  if (read?.kind === "unavailable") {
    return <Banner variant="warning" message={t("booksCutover.unavailable")} />;
  }
  return (
    <section className="books-cutover" aria-labelledby="books-cutover-status-title">
      <h2
        id="books-cutover-status-title"
        ref={headingRef}
        tabIndex={-1}
        className="surface__section-title"
      >
        {t("booksCutover.statusTitle")}
      </h2>
      <OutcomeNotice outcome={outcome} />
      {outcome?.kind === "postedPartChanged" && outcome.details ? (
        <ChangedLines details={outcome.details} storeNames={storeNames} />
      ) : null}
      {outcome?.kind === "preconditionsUnmet" && outcome.details ? (
        <UnmetDetails
          details={outcome.details}
          tenantId={tenantId}
          storeNames={storeNames}
          currency={settled?.currency}
        />
      ) : null}
      {!read ? <ListState state="loading" label={t("booksCutover.loadingNoun")} /> : null}
      {read?.kind === "error" ? <ReadFailed read={read} onRetry={retry} /> : null}
      {cutover ? (
        <PeopleNames ids={[cutover.submittedByUserId]}>
          <CutoverStatus cutover={cutover} storeNames={storeNames} />
          <WaitPanel
            cutover={cutover}
            tenantId={tenantId}
            storeNames={storeNames}
            manage={view === "manage"}
          />
          <RecoveryArea
            cutover={cutover}
            tenantId={tenantId}
            storeNames={storeNames}
            manage={view === "manage"}
            onAnswered={keepFocus}
          />
          <ManageArea
            cutover={cutover}
            view={view}
            tenantId={tenantId}
            storeNames={storeNames}
            onOutcome={settle}
          />
        </PeopleNames>
      ) : null}
    </section>
  );
}

export function BooksCutoverPage(): React.JSX.Element {
  const t = useT();
  const { context } = useActiveContextValue();
  const tenantId = context?.active_tenant?.id;
  const view = booksCutoverViewFor(roleCodeOf(context));
  return (
    <div className="surface">
      <PageHeader title={t("booksCutover.title")} subtitle={t("booksCutover.sub.manage")} />
      {tenantId && view ? (
        <PageBody tenantId={tenantId} view={view} />
      ) : (
        <Banner variant="warning" message={t("booksCutover.unavailable")} />
      )}
    </div>
  );
}
