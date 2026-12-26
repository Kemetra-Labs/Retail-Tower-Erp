import { openShiftsAllowed } from "@/attention/gates";
import { useActiveStoreZone } from "@/attention/useOverviewPanels";
import { type Locale, type MessageKey, Money, useT } from "@/i18n";
import { shiftListLink } from "@/lib/cashDifferencesLogic";
import {
  type Check,
  type CheckId,
  type CheckStatus,
  type Reason,
  type ReasonKey,
  type Verdict,
  dayCloseChecks,
  dayVerdict,
} from "@/lib/dayCloseLogic";
import { isCalendarDate, todayIn } from "@/lib/shiftCloseDates";
import { addDays } from "@/sales-core/dailyLogic";
import type { SaleScope } from "@/sales-core/useSales";
import { useId } from "react";
import { Link, useSearchParams } from "react-router";
import { dateTimeYearLabel } from "../today/format";
import { Field, Note, Pill, type PillKind, TextInput } from "../ui";
import { useStoreAccess } from "../useStoreAccess";
import { LoadingPanel } from "../workspace";
import type { InsightsCopy } from "./copy";
import { type DayCloseReads, useDayCloseReads } from "./useDayClose";

/**
 * RTV-156 Insights › Day close: did this store's business day close cleanly? Five checks, each
 * done, not done or not known, with a link to the screen that deals with it. Read-only. The store is
 * the scope header's; the day is in the URL (`date`), by default the store's last ended day. "Clean"
 * is said only for an ended day with all five done (`dayCloseLogic`).
 */
const TITLE: Readonly<Record<CheckId, MessageKey>> = {
  tills: "dayClose.check.tills",
  posting: "dayClose.check.posting",
  refused: "dayClose.check.refused",
  shifts: "dayClose.check.shifts",
  cash: "dayClose.check.cash",
};

const STATUS: Readonly<Record<CheckStatus, { kind: PillKind; label: MessageKey }>> = {
  done: { kind: "ok", label: "dayClose.status.done" },
  open: { kind: "warn", label: "dayClose.status.open" },
  unknown: { kind: "unknown", label: "dayClose.status.unknown" },
  loading: { kind: "info", label: "dayClose.status.loading" },
};

const VERDICT: Readonly<Record<Verdict, { kind: "info" | "warn"; text: MessageKey }>> = {
  loading: { kind: "info", text: "dayClose.verdict.loading" },
  clean: { kind: "info", text: "dayClose.verdict.clean" },
  open: { kind: "warn", text: "dayClose.verdict.open" },
  unknown: { kind: "info", text: "dayClose.verdict.unknown" },
};

const REASON: Readonly<Record<ReasonKey, MessageKey>> = {
  noRead: "dayClose.reason.noRead",
  noRole: "dayClose.reason.noRole",
  dayRunning: "dayClose.reason.dayRunning",
  noTill: "dayClose.reason.noTill",
  moreTills: "dayClose.reason.moreTills",
  neverReported: "dayClose.reason.neverReported",
  silent: "dayClose.reason.silent",
  pendingNewer: "dayClose.reason.pendingNewer",
  revokedSilent: "dayClose.reason.revokedSilent",
  tillsUnheard: "dayClose.reason.tillsUnheard",
  tillsNotConfirmed: "dayClose.reason.tillsNotConfirmed",
  tillNotCounted: "dayClose.reason.tillNotCounted",
  laterClose: "dayClose.reason.laterClose",
  laterShort: "dayClose.reason.laterShort",
  laterVoid: "dayClose.reason.laterVoid",
  voidCash: "dayClose.reason.voidCash",
  voidCashUnknown: "dayClose.reason.voidCashUnknown",
  moreCloses: "dayClose.reason.moreCloses",
  pending: "dayClose.reason.pending",
  refusedOnTill: "dayClose.reason.refusedOnTill",
  heldOnTill: "dayClose.reason.heldOnTill",
  notPosted: "dayClose.reason.notPosted",
  postingFailed: "dayClose.reason.postingFailed",
  postingUnknown: "dayClose.reason.postingUnknown",
  needsRepair: "dayClose.reason.needsRepair",
  quarantined: "dayClose.reason.quarantined",
  openShifts: "dayClose.reason.openShifts",
  uncounted: "dayClose.reason.uncounted",
  silentTills: "dayClose.reason.silentTills",
  noCount: "dayClose.reason.noCount",
  atLimit: "dayClose.reason.atLimit",
  noLimit: "dayClose.reason.noLimit",
};

/** What each done line proves, in words: "done" is never more than this. */
const PROVES: Readonly<Record<CheckId, MessageKey>> = {
  tills: "dayClose.proves.tills",
  posting: "dayClose.proves.posting",
  refused: "dayClose.proves.refused",
  shifts: "dayClose.proves.shifts",
  cash: "dayClose.proves.cash",
};

interface LinkTo {
  gate: string;
  to: string;
  label: MessageKey;
}

type CashLimit = NonNullable<DayCloseReads["data"]>["cashLimit"];

interface LinkFacts {
  storeId: string;
  date: string;
  limit: CashLimit;
  openShiftsPage: boolean;
}

/** The screens that deal with a line, before the member's own gates. */
function linksOf(id: CheckId, { storeId, date, limit, openShiftsPage }: LinkFacts): LinkTo[] {
  const period = { from: date, to: date };
  const range = new URLSearchParams(period).toString();
  const shifts = new URLSearchParams({ store: storeId, ...period }).toString();
  switch (id) {
    case "tills":
      return [{ gate: "/devices", to: "/next/network/devices", label: "dayClose.link.devices" }];
    case "posting":
      return [
        {
          gate: "/erp-connection",
          to: `/next/insights/posting?${range}`,
          label: "dayClose.link.posting",
        },
      ];
    case "refused":
      return [
        { gate: "/sales-needing-repair", to: "/next/books/repair", label: "dayClose.link.repair" },
        { gate: "/quarantined-sales", to: "/next/books/refused", label: "dayClose.link.refused" },
      ];
    case "shifts":
      return [
        { gate: "/shift-closes", to: `/shift-closes?${shifts}`, label: "dayClose.link.shifts" },
        ...(openShiftsPage
          ? [
              {
                gate: "/shift-closes",
                to: `/stores/${storeId}/open-shifts`,
                label: "dayClose.link.openShifts" as const,
              },
            ]
          : []),
      ];
    case "cash":
      return [
        {
          gate: "/shift-closes",
          to: limit
            ? shiftListLink(storeId, period, {
                amount: limit.amount,
                currency: limit.currencyCode,
              })
            : `/shift-closes?${shifts}`,
          label: "dayClose.link.differences",
        },
      ];
  }
}

function ReasonLine({ reason }: Readonly<{ reason: Reason }>) {
  const t = useT();
  const text = t.rich(REASON[reason.key], {
    count: reason.count ?? 0,
    till: <bdi>{reason.till ?? t("dayClose.reason.unnamedTill")}</bdi>,
  });
  return <li>{text}</li>;
}

function CheckRow({
  check,
  links,
  limit,
}: Readonly<{ check: Check; links: readonly LinkTo[]; limit: CashLimit }>) {
  const t = useT();
  const id = useId();
  const status = STATUS[check.status];
  return (
    <li className="d-dc-row" aria-labelledby={id} data-check={check.id}>
      <div className="d-dc-head">
        <h3 id={id}>{t(TITLE[check.id])}</h3>
        <Pill kind={status.kind}>{t(status.label)}</Pill>
      </div>
      {check.reasons.length > 0 ? (
        <ul className="d-dc-why">
          {check.reasons.map((r) => (
            <ReasonLine key={`${r.key}:${r.deviceId ?? ""}`} reason={r} />
          ))}
        </ul>
      ) : null}
      {check.status === "done" ? (
        <p className="d-muted">
          {t.rich(PROVES[check.id], {
            amount: limit ? <Money value={limit.amount} currency={limit.currencyCode} /> : null,
          })}
        </p>
      ) : null}
      {check.status !== "done" && links.length > 0 ? (
        <p className="d-dc-links">
          {links.map((l) => (
            <Link key={l.to} className="d-cx-drill" to={l.to}>
              {t(l.label)}
            </Link>
          ))}
        </p>
      ) : null}
    </li>
  );
}

function Result({
  storeId,
  date,
  reads,
  allowed,
  openShiftsPage,
  retryLabel,
  loadingLabel,
  locale,
}: Readonly<{
  storeId: string;
  date: string;
  reads: DayCloseReads;
  allowed: ReadonlySet<string>;
  openShiftsPage: boolean;
  retryLabel: string;
  loadingLabel: string;
  locale: Locale;
}>): React.JSX.Element {
  const t = useT();
  if (reads.dayFailed) {
    return (
      <section className="d-panel d-cx-pad" role="alert">
        <p>{t("dayClose.failed")}</p>
        <button type="button" className="d-btn d-btn--sm" onClick={reads.retry}>
          {retryLabel}
        </button>
      </section>
    );
  }
  if (!reads.data) return <LoadingPanel label={loadingLabel} height={260} />;
  const { day, cashLimit } = reads.data;
  const ended = date < day.current;
  const checks = dayCloseChecks({
    date,
    timeZone: day.timeZone,
    ended,
    ...reads.data.reads,
  });
  const verdict = VERDICT[dayVerdict(checks, ended)];
  const failed = Object.values(reads.data.reads).some((s) => s?.state === "failed");
  const facts = { storeId, date, limit: cashLimit, openShiftsPage };
  return (
    <>
      <p className="d-muted d-ins-context d-cx-pad">
        {t.rich("dayClose.context", {
          zone: <bdi dir="ltr">{day.timeZone}</bdi>,
          asOf: <bdi className="d-tnum">{dateTimeYearLabel(day.asOf, locale)}</bdi>,
        })}
      </p>
      <div aria-live="polite">
        <Note kind={verdict.kind}>
          <p>
            <b>{t(verdict.text)}</b>
          </p>
          {ended ? null : <p>{t("dayClose.reason.dayRunning")}</p>}
        </Note>
      </div>
      <section className="d-panel" aria-label={t("dayClose.checks")}>
        <ul className="d-dc-list">
          {checks.map((check) => (
            <CheckRow
              key={check.id}
              check={check}
              limit={cashLimit}
              links={linksOf(check.id, facts).filter((l) => allowed.has(l.gate))}
            />
          ))}
        </ul>
        {failed ? (
          <p className="d-cx-pad">
            <button type="button" className="d-btn d-btn--sm" onClick={reads.retry}>
              {retryLabel}
            </button>
          </p>
        ) : null}
      </section>
    </>
  );
}

function Day({
  c,
  scope,
  storeId,
  storeName,
  allowed,
  locale,
}: Readonly<{
  c: InsightsCopy;
  scope: SaleScope;
  storeId: string;
  storeName: string | null;
  allowed: ReadonlySet<string>;
  locale: Locale;
}>): React.JSX.Element {
  const t = useT();
  const [search, setSearch] = useSearchParams();
  const access = useStoreAccess();
  const zone = useActiveStoreZone(scope);
  const today = todayIn(zone.timeZone);
  const asked = search.get("date");
  // With no day in the URL: yesterday in the store's zone, the last day that has ended.
  const fallback = zone.ready ? addDays(today, -1) : null;
  const date = asked && isCalendarDate(asked) ? asked : fallback;
  const reads = useDayCloseReads(scope, storeId, date);
  return (
    <>
      <section className="d-panel d-cx-pad d-dc-pick">
        <h2>
          <bdi>{storeName ?? ""}</bdi>
        </h2>
        <Field label={t("dayClose.day")}>
          {({ id }) => (
            <TextInput
              id={id}
              type="date"
              value={date ?? ""}
              max={today}
              onChange={(e) => {
                if (isCalendarDate(e.target.value)) setSearch({ date: e.target.value });
              }}
            />
          )}
        </Field>
      </section>
      {date ? (
        <Result
          storeId={storeId}
          date={date}
          reads={reads}
          allowed={allowed}
          openShiftsPage={openShiftsAllowed(scope.role, access)}
          retryLabel={c.retry}
          loadingLabel={c.loadingLabel}
          locale={locale}
        />
      ) : (
        <LoadingPanel label={c.loadingLabel} height={260} />
      )}
    </>
  );
}

export function InsightsDayClose({
  c,
  scope,
  storeName,
  allowed,
  locale,
}: Readonly<{
  c: InsightsCopy;
  scope: SaleScope;
  storeName: string | null;
  /** The console paths this member may open; a link shows only when its screen does. */
  allowed: ReadonlySet<string>;
  locale: Locale;
}>): React.JSX.Element {
  const t = useT();
  return (
    <div className="d-stack">
      {scope.activeStoreId ? (
        <Day
          key={`${scope.tenantId}:${scope.activeStoreId}`}
          c={c}
          scope={scope}
          storeId={scope.activeStoreId}
          storeName={storeName}
          allowed={allowed}
          locale={locale}
        />
      ) : (
        <section className="d-panel">
          <div className="d-empty">
            <p>{t("dayClose.chooseStore")}</p>
          </div>
        </section>
      )}
      <p className="d-muted d-cx-pad">{t("dayClose.note")}</p>
    </div>
  );
}
