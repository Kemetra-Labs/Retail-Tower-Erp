import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type Locale, useT } from "@/i18n";
import type { CountSession, CountSessionState } from "@/lib/count-session-queries";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { KeyedAttempt } from "@/lib/write-outcome";
import { FILTER_STATES, countStateKey } from "@/stock-core/countLogic";
import { useCountSessions } from "@/stock-core/useCounts";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Ic } from "../icons";
import { usePanelDraft } from "../panel/draft";
import { PANEL_PARAM } from "../panel/param";
import { usePanel } from "../panel/usePanel";
import { ScrollRegion } from "../table";
import { dateTimeLabel, fmtInt } from "../today/format";
import { Panel } from "../today/parts";
import { Button } from "../ui";
import { OpenCountSheet } from "./OpenCountSheet";
import type { StockCopy } from "./copy";
import { CountReadError, NameOrRef, StatePill } from "./countParts";
import type { CountsCopy } from "./countsCopy";
import { OPEN_PANEL, countsPath } from "./countsLogic";
import { Loading } from "./parts";

/**
 * RT-1753 (W1) one store's count sessions in VNext (`/next/stock/counts/:storeId`), on the classic
 * reads (RT-1425): newest first, keyset paged (Load more keeps the rows when a later page fails),
 * a status filter, and "Open a count session" in the side sheet. The list never carries an
 * expected quantity (blind capture). The page is offered where the current console's inventory
 * screens are; the server decides every refusal.
 */

const OPENER = "d-count-open";
const LIST_H = "d-count-list-h";

interface Props {
  s: StockCopy;
  c: CountsCopy;
  storeId: string;
  storeName: string;
  locale: Locale;
}

function Row({
  c,
  storeId,
  row,
  locale,
  people,
}: Readonly<{
  c: CountsCopy;
  storeId: string;
  row: CountSession;
  locale: Locale;
  people: ReadonlyMap<string, string>;
}>): React.JSX.Element {
  return (
    <tr>
      <th scope="row">
        <Link className="d-count-rowlink" to={countsPath(storeId, row.id)}>
          <span className="d-num">{dateTimeLabel(row.openedAt, locale)}</span>
        </Link>
      </th>
      <td>
        <StatePill state={row.state} />
      </td>
      <td>{c.products(row.scope.productIds.length)}</td>
      <td className="d-hide-sm">
        <NameOrRef id={row.openedBy} name={people.get(row.openedBy.toLowerCase())} />
      </td>
      <td className="r d-hide-sm d-num">{fmtInt(row.lateEventFindingCount)}</td>
    </tr>
  );
}

function Filter({
  value,
  onChange,
}: Readonly<{ value: CountSessionState | ""; onChange: (v: CountSessionState | "") => void }>) {
  const t = useT();
  return (
    <label className="d-input d-count-filter">
      <span className="d-muted">{t("counts.list.filter")}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as CountSessionState | "")}>
        <option value="">{t("counts.list.filter.all")}</option>
        {FILTER_STATES.map((st) => (
          <option key={st} value={st}>
            {t(countStateKey(st))}
          </option>
        ))}
      </select>
    </label>
  );
}

function Sessions({ s, c, storeId, locale }: Readonly<Omit<Props, "storeName">>) {
  const t = useT();
  const scope = useOverviewSession();
  const [state, setState] = useState<CountSessionState | "">("");
  const list = useCountSessions({ scope, storeId }, state);
  const people = usePeopleNames(list.rows.map((r) => r.openedBy));
  // A failed re-read (rows or not) keeps what was read and says so, with Retry.
  const inline = list.inlineError ? (
    <div className="d-stock-pad">
      <CountReadError
        error={list.inlineError}
        keys={{ failed: "counts.list.loadFailed", notFound: "counts.store.notFound" }}
        retry={list.retry}
        retryLabel={s.retry}
      />
    </div>
  ) : null;
  let body: React.ReactNode;
  if (list.isLoading) body = <Loading c={s} height={160} />;
  else if (list.error) {
    body = (
      <div className="d-stock-pad">
        <CountReadError
          error={list.error}
          keys={{ failed: "counts.list.loadFailed", notFound: "counts.store.notFound" }}
          retry={list.retry}
          retryLabel={s.retry}
        />
      </div>
    );
  } else if (list.rows.length === 0 && !list.hasMore) {
    body = (
      <>
        <p className="d-muted d-stock-pad">
          {state ? t("counts.list.emptyFiltered") : t("counts.list.empty")}
        </p>
        {inline}
      </>
    );
  } else {
    body = (
      <>
        <ScrollRegion caption={t("counts.list.caption")}>
          <table className="d-table">
            <caption className="d-sr">{t("counts.list.caption")}</caption>
            <thead>
              <tr>
                <th>{t("counts.list.col.opened")}</th>
                <th>{t("counts.list.col.state")}</th>
                <th>{t("counts.list.col.products")}</th>
                <th className="d-hide-sm">{t("counts.list.col.openedBy")}</th>
                <th className="r d-hide-sm">{t("counts.list.col.findings")}</th>
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => (
                <Row
                  key={row.id}
                  c={c}
                  storeId={storeId}
                  row={row}
                  locale={locale}
                  people={people}
                />
              ))}
            </tbody>
          </table>
        </ScrollRegion>
        {inline}
        {list.hasMore ? (
          <div className="d-stock-pad">
            <Button onClick={list.loadMore} disabled={list.isFetchingNextPage}>
              {list.isFetchingNextPage ? s.loadingLabel : t("counts.list.loadMore")}
            </Button>
          </div>
        ) : null}
      </>
    );
  }
  return (
    <Panel
      id={LIST_H}
      title={t("counts.list.title")}
      aside={<Filter value={state} onChange={setState} />}
    >
      {body}
    </Panel>
  );
}

export function CountStore({
  s,
  c,
  storeId,
  storeName,
  locale,
}: Readonly<Props>): React.JSX.Element {
  const t = useT();
  const scope = useOverviewSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // Read when the create answers, not when Save was pressed: Back may have closed the sheet since.
  const paramsNow = useRef(params);
  paramsNow.current = params;
  const shows = (v: string) => v === OPEN_PANEL;
  const focus = useMemo(() => ({ [OPEN_PANEL]: { opener: OPENER, fallback: LIST_H } }), []);
  const panel = usePanel(focus, shows);
  const draft = usePanelDraft(panel, shows);
  const openAttempt = useRef(new KeyedAttempt());
  // A create that answers after the caller left this page (Back twice) must not pull them back.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <>
      <div className="d-count-head">
        <Link className="d-btn d-btn--text d-btn--sm" to={countsPath()}>
          {/* Back points against the reading direction: left in English, right in Arabic. */}
          <Ic name="arrow" size="sm" className="d-count-backic" />
          {c.backToCounts}
        </Link>
        <h2 className="d-count-title">
          {t("counts.title")}
          <span className="d-muted">
            {" "}
            · <bdi dir="auto">{storeName}</bdi>
          </span>
        </h2>
        <Button id={OPENER} variant="primary" onClick={() => panel.open(OPEN_PANEL)}>
          {t("counts.open.title")}
        </Button>
      </div>
      <p className="d-muted d-count-notes">
        {t("counts.note.blind")} {t("counts.note.deskGuard")}
      </p>
      <Sessions s={s} c={c} storeId={storeId} locale={locale} />
      {panel.panel === OPEN_PANEL && scope.tenantId ? (
        <OpenCountSheet
          attempt={openAttempt.current}
          c={c}
          tenantId={scope.tenantId}
          storeId={storeId}
          storeName={storeName}
          draft={draft}
          panel={OPEN_PANEL}
          onClose={panel.close}
          onOpened={(id) => {
            if (!mounted.current) return;
            // The sheet's own entry becomes the session (Back returns to this list, not the sheet).
            void navigate(countsPath(storeId, id), {
              replace: paramsNow.current.get(PANEL_PARAM) === OPEN_PANEL,
            });
          }}
        />
      ) : null}
    </>
  );
}
