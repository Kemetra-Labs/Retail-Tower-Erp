import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type Locale, useT } from "@/i18n";
import type { CountSession } from "@/lib/count-session-queries";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { KeyedAttempt } from "@/lib/write-outcome";
import {
  canCancel,
  canCapture,
  hasReview,
  isErpState,
  isRefusedForZone,
  isSelfApproved,
} from "@/stock-core/countLogic";
import { useStockLocations } from "@/stock-core/inventoryRead";
import { useCountSession, useProductNames } from "@/stock-core/useCounts";
import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import { SavedToast, useToast } from "../panel/Toast";
import { usePanelDraft } from "../panel/draft";
import { usePanel } from "../panel/usePanel";
import { dateTimeLabel, fmtInt } from "../today/format";
import { Panel } from "../today/parts";
import { Note } from "../ui";
import { CountCapture } from "./CountCapture";
import { CancelCountSheet, CountCommands } from "./CountCommands";
import { CountReview } from "./CountReview";
import { RecountSheet } from "./RecountSheet";
import type { StockCopy } from "./copy";
import { CountReadError, NameOrRef, StatePill } from "./countParts";
import type { CountsCopy } from "./countsCopy";
import { CANCEL_PANEL, RECOUNT_PANEL, classicSessionPath, countsPath } from "./countsLogic";
import { Loading } from "./parts";

/**
 * RT-1753 (W1) one count session in VNext (`/next/stock/counts/:storeId/:sessionId`): its facts,
 * blind capture (after the cut, RTV-37), and the cut, submit and cancel commands. What shows follows the
 * server's `state`; after any recorded write every count read is read again, so the page shows the
 * server's state, never a guess. RT-1754 (W2) adds the variance review: per-line acknowledgement,
 * recount and approve. Late findings and the ERP posting status stay on the current console, linked.
 */

/** The product names looked up for one session: bounded, the rest show their id (as classic). */
const NAME_LOOKUP_LIMIT = 100;
const EMPTY: ReadonlySet<string> = new Set();

interface Target {
  storeId: string;
  sessionId: string;
}

/** Who approved, when, and under which policy (classic CountStatusPanel parity). */
function ApprovalFact({
  session,
  people,
  locale,
}: Readonly<{
  session: CountSession;
  people: ReadonlyMap<string, string>;
  locale: Locale;
}>): React.JSX.Element | null {
  const t = useT();
  const { approval } = session;
  if (!approval) return null;
  return (
    <div>
      <dt>{t("counts.fact.approved")}</dt>
      <dd>
        <NameOrRef id={approval.approvedBy} name={people.get(approval.approvedBy.toLowerCase())} />{" "}
        · <span className="d-tnum">{dateTimeLabel(approval.approvedAt, locale)}</span> ·{" "}
        {t(
          approval.policy === "small_merchant_exception"
            ? "counts.policy.exception"
            : "counts.policy.strict",
        )}
      </dd>
    </div>
  );
}

function Facts({
  c,
  session,
  locale,
}: Readonly<{ c: CountsCopy; session: CountSession; locale: Locale }>): React.JSX.Element {
  const t = useT();
  const people = usePeopleNames([
    session.openedBy,
    session.submittedBy,
    session.cut?.takenBy,
    session.cancellation?.cancelledBy,
    session.approval?.approvedBy,
  ]);
  const { cut, cancellation } = session;
  return (
    <Panel
      id="d-count-status-h"
      title={t("counts.status.title")}
      aside={<StatePill state={session.state} />}
    >
      {isRefusedForZone(session) ? (
        <div className="d-count-body" data-testid="count-zone-refused">
          <Note kind="warn" title={t("counts.zoneRefused.title")}>
            {t("counts.zoneRefused.message")}
          </Note>
        </div>
      ) : null}
      {isSelfApproved(session) ? (
        <div className="d-count-body" data-testid="count-self-approved">
          <Note kind="warn" title={t("counts.selfApproved.title")}>
            {t("counts.selfApproved.message")}
          </Note>
        </div>
      ) : null}
      <dl className="d-stock-meta d-count-facts">
        <div>
          <dt>{t("counts.fact.opened")}</dt>
          <dd>
            <NameOrRef id={session.openedBy} name={people.get(session.openedBy.toLowerCase())} /> ·{" "}
            <span className="d-tnum">{dateTimeLabel(session.openedAt, locale)}</span>
          </dd>
        </div>
        {cut ? (
          <div>
            <dt>{t("counts.fact.cut")}</dt>
            <dd className="d-tnum">{dateTimeLabel(cut.cutAt, locale)}</dd>
          </div>
        ) : null}
        {session.submittedAt && session.submittedBy ? (
          <div>
            <dt>{t("counts.fact.submitted")}</dt>
            <dd>
              <NameOrRef
                id={session.submittedBy}
                name={people.get(session.submittedBy.toLowerCase())}
              />{" "}
              · <span className="d-tnum">{dateTimeLabel(session.submittedAt, locale)}</span>
            </dd>
          </div>
        ) : null}
        <ApprovalFact session={session} people={people} locale={locale} />
        {cancellation ? (
          <div>
            <dt>{t("counts.fact.cancelled")}</dt>
            <dd>
              <NameOrRef
                id={cancellation.cancelledBy}
                name={people.get(cancellation.cancelledBy.toLowerCase())}
              />{" "}
              · <span className="d-tnum">{dateTimeLabel(cancellation.cancelledAt, locale)}</span> ·{" "}
              <bdi dir="auto">{cancellation.reason}</bdi>
            </dd>
          </div>
        ) : null}
        {session.note ? (
          <div>
            <dt>{t("counts.fact.note")}</dt>
            <dd>
              <bdi dir="auto">{session.note}</bdi>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>{t("counts.fact.products")}</dt>
          <dd>{c.products(session.scope.productIds.length)}</dd>
        </div>
        <div>
          <dt>{t("counts.fact.findings")}</dt>
          <dd className="d-num">{fmtInt(session.lateEventFindingCount)}</dd>
        </div>
      </dl>
    </Panel>
  );
}

/** Late findings and the ERP posting status stay on the current console (after W2). */
function ReviewLink({ c, session }: Readonly<{ c: CountsCopy; session: CountSession }>) {
  if (!isErpState(session.state) && session.lateEventFindingCount === 0) return null;
  return (
    <Panel id="d-count-review-h" title={c.reviewTitle}>
      <div className="d-count-body">
        <p className="d-muted">{c.reviewBody}</p>
        <p>
          <Link className="d-btn d-btn--sm" to={classicSessionPath(session.storeId, session.id)}>
            {c.openClassic}
            <Ic name="arrow" size="sm" flip />
          </Link>
        </p>
      </div>
    </Panel>
  );
}

function SessionBody({
  s,
  c,
  session,
  storeName,
  locale,
}: Readonly<{
  s: StockCopy;
  c: CountsCopy;
  session: CountSession;
  storeName: string;
  locale: Locale;
}>) {
  const scope = useOverviewSession();
  const locations = useStockLocations({ scope, storeId: session.storeId });
  const names = useProductNames(scope, session.scope.productIds.slice(0, NAME_LOOKUP_LIMIT));
  const [capturing, setCapturing] = useState(false);
  const [picked, setPicked] = useState<{ state: string; ids: ReadonlySet<string> }>(() => ({
    state: session.state,
    ids: new Set(),
  }));
  // The recount ticks belong to one review: any state change (e.g. a recount done elsewhere, then a
  // new submit) drops them, so they never come back with the next review.
  if (picked.state !== session.state) setPicked({ state: session.state, ids: EMPTY });
  const recount = picked.state === session.state ? picked.ids : EMPTY;
  const setRecount = (ids: ReadonlySet<string>) => setPicked({ state: session.state, ids });
  const cancellable = canCancel(session.state);
  const recountable = session.state === "submitted" && recount.size > 0;
  const shows = (v: string) =>
    (v === CANCEL_PANEL && cancellable) || (v === RECOUNT_PANEL && recountable);
  const focus = useMemo(
    () => ({
      [CANCEL_PANEL]: { opener: "d-count-cancel", fallback: "d-count-status-h" },
      [RECOUNT_PANEL]: { opener: "d-count-recount", fallback: "d-count-variance-h" },
    }),
    [],
  );
  const panel = usePanel(focus, shows);
  const draft = usePanelDraft(panel, shows);
  const toast = useToast();
  const cancelAttempt = useRef(new KeyedAttempt());
  const recountAttempt = useRef(new KeyedAttempt());
  const all = locations.data?.items ?? [];
  const active = all.filter((l) => l.isActive);
  const locationNames = new Map(all.map((l) => [l.id, l.name || l.code]));
  return (
    <>
      <Facts c={c} session={session} locale={locale} />
      {canCapture(session.state) ? (
        <CountCapture
          c={c}
          tenantId={scope.tenantId}
          session={session}
          names={names}
          locations={active}
          locationsFailed={Boolean(locations.error)}
          onBusyChange={setCapturing}
        />
      ) : null}
      {hasReview(session.state) ? (
        <CountReview
          s={s}
          c={c}
          session={session}
          storeName={storeName}
          names={names}
          locationNames={locationNames}
          recount={recount}
          onRecountChange={setRecount}
          onRecount={() => panel.open(RECOUNT_PANEL)}
          onSaved={toast.note}
        />
      ) : null}
      <CountCommands
        c={c}
        session={session}
        storeName={storeName}
        captureBusy={capturing}
        onSaved={toast.note}
        onCancel={() => panel.open(CANCEL_PANEL)}
      />
      <ReviewLink c={c} session={session} />
      {panel.panel === CANCEL_PANEL && cancellable ? (
        <CancelCountSheet
          attempt={cancelAttempt.current}
          c={c}
          session={session}
          storeName={storeName}
          draft={draft}
          panel={CANCEL_PANEL}
          onClose={panel.close}
          onCancelled={() => {
            toast.note(c.cancelled);
            panel.close();
          }}
        />
      ) : null}
      {panel.panel === RECOUNT_PANEL && recountable ? (
        <RecountSheet
          attempt={recountAttempt.current}
          c={c}
          session={session}
          storeName={storeName}
          productIds={[...recount]}
          names={names}
          draft={draft}
          onClose={panel.close}
          onSent={() => {
            setRecount(new Set());
            toast.note(c.recountSent);
            panel.close();
          }}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </>
  );
}

export function CountSessionView({
  s,
  c,
  target,
  storeName,
  locale,
}: Readonly<{
  s: StockCopy;
  c: CountsCopy;
  target: Target;
  storeName: string;
  locale: Locale;
}>): React.JSX.Element {
  const t = useT();
  const scope = useOverviewSession();
  const session = useCountSession({ scope, ...target });
  let body: React.ReactNode;
  if (session.isLoading) body = <Loading c={s} height={200} />;
  else if (session.error || !session.data) {
    body = (
      <section className="d-panel d-stock-pad">
        <CountReadError
          error={session.error ?? { kind: "generic" }}
          keys={{ failed: "counts.session.loadFailed", notFound: "counts.session.notFound" }}
          retry={session.retry}
          retryLabel={s.retry}
        />
      </section>
    );
  } else {
    // A failed re-read keeps the page (and what this page recorded); it says the status may be old.
    body = (
      <>
        {session.inlineError ? (
          <section className="d-panel d-stock-pad">
            <CountReadError
              error={session.inlineError}
              keys={{ failed: "counts.session.loadFailed", notFound: "counts.session.notFound" }}
              retry={session.retry}
              retryLabel={s.retry}
            />
          </section>
        ) : null}
        <SessionBody
          s={s}
          key={`${scope.tenantId}:${target.storeId}:${target.sessionId}`}
          c={c}
          session={session.data}
          storeName={storeName}
          locale={locale}
        />
      </>
    );
  }
  return (
    <>
      <div className="d-count-head">
        <Link className="d-btn d-btn--text d-btn--sm" to={countsPath(target.storeId)}>
          {/* Back points against the reading direction: left in English, right in Arabic. */}
          <Ic name="arrow" size="sm" className="d-count-backic" />
          {c.backToStore}
        </Link>
        <h2 className="d-count-title">
          {t("counts.session.title")}
          <span className="d-muted">
            {" "}
            · <bdi dir="auto">{storeName}</bdi>
          </span>
        </h2>
      </div>
      {body}
    </>
  );
}
