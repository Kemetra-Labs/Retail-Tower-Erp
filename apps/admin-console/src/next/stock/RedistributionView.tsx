import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type Locale, useT } from "@/i18n";
import type { RedistributionProposal } from "@/lib/redistribution-queries";
import { exclusionKey, warningKey } from "@/lib/redistributionLogic";
import { useRedistributionProposal, useRedistributionWrites } from "@/lib/useRedistribution";
import { isUuid } from "@/stock-core/inventoryReadLogic";
import { useProductNames } from "@/stock-core/useCounts";
import { Link } from "react-router";
import { Ic } from "../icons";
import { ScrollRegion } from "../table";
import { Panel } from "../today/parts";
import { Pill } from "../ui";
import type { LineNames } from "./RedistributionDecide";
import { Decisions } from "./RedistributionDecisions";
import { ObjectiveFacts, ProposalReadError, ProposalStatePill, When } from "./RedistributionParts";
import { useStoreNames } from "./Transfers";
import type { StockCopy } from "./copy";
import { Loading } from "./parts";
import { redistributionPath } from "./redistributionPaths";
import "./transfers.css";

/**
 * RT-1758 (W5) one redistribution proposal in VNext (`/next/stock/redistribution/:proposalId`): its
 * state and phase, the plan's size, each line with its review and accept result, the stores read and
 * the warnings, all as the server sent them. While it waits on a decision: review ("would accept" /
 * "would reject", both phases), accept of the selected lines (live phase) and reject. Every command
 * is keyed as classic and an answer that says the proposal moved re-reads it.
 */

const NAME_LOOKUP_LIMIT = 100;

function Facts({
  proposal,
  locale,
}: Readonly<{ proposal: RedistributionProposal; locale: Locale }>) {
  const t = useT();
  return (
    <Panel
      id="d-redistribution-status-h"
      title={t("redistribution.detail.title")}
      aside={<ProposalStatePill state={proposal.state} />}
    >
      <p className="d-muted d-stock-pad">
        {t(proposal.acceptEnabled ? "redistribution.phase.live" : "redistribution.phase.shadow")}
      </p>
      <dl className="d-stock-meta d-count-facts">
        <div>
          <dt>{t("redistribution.detail.computedAt")}</dt>
          <dd>
            <When iso={proposal.computedAt} locale={locale} />
          </dd>
        </div>
        <div>
          <dt>{t("redistribution.detail.expiresAt")}</dt>
          <dd>
            <When iso={proposal.expiresAt} locale={locale} />
          </dd>
        </div>
        <ObjectiveFacts objective={proposal.objective} />
        {proposal.rejectReason ? (
          <div>
            <dt>{t("redistribution.reject.reason")}</dt>
            <dd>
              <bdi dir="auto">{proposal.rejectReason}</bdi>
            </dd>
          </div>
        ) : null}
      </dl>
    </Panel>
  );
}

function Stores({
  proposal,
  names,
  locale,
}: Readonly<{ proposal: RedistributionProposal; names: LineNames; locale: Locale }>) {
  const t = useT();
  return (
    <Panel id="d-redistribution-stores-h" title={t("redistribution.stores.title")}>
      <ScrollRegion caption={t("redistribution.stores.caption")}>
        <table className="d-table">
          <caption className="d-sr">{t("redistribution.stores.caption")}</caption>
          <thead>
            <tr>
              <th>{t("redistribution.stores.col.store")}</th>
              <th>{t("redistribution.stores.col.readAt")}</th>
              <th>{t("redistribution.stores.col.source")}</th>
            </tr>
          </thead>
          <tbody>
            {proposal.stores.map((st) => (
              <tr key={st.storeId}>
                <th scope="row">
                  <bdi dir="auto">{names.store(st.storeId)}</bdi>
                </th>
                <td>
                  <When iso={st.readAt} locale={locale} />
                </td>
                <td>
                  {st.exclusion ? (
                    <Pill kind="warn">{t(exclusionKey(st.exclusion))}</Pill>
                  ) : (
                    t(
                      st.eligibleAsSource
                        ? "redistribution.stores.eligible"
                        : "redistribution.stores.notEligible",
                    )
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
    </Panel>
  );
}

function Warnings({
  proposal,
  names,
}: Readonly<{ proposal: RedistributionProposal; names: LineNames }>) {
  const t = useT();
  return (
    <Panel id="d-redistribution-warnings-h" title={t("redistribution.warnings.title")}>
      {proposal.warnings.length === 0 ? (
        <p className="d-muted d-stock-pad">{t("redistribution.warnings.none")}</p>
      ) : (
        <ul className="d-transfer-remaining">
          {proposal.warnings.map((w, i) => (
            <li key={`${w.code}-${w.storeId ?? ""}-${w.productId ?? ""}-${i}`}>
              {[
                t(warningKey(w.code)),
                w.storeId ? names.store(w.storeId) : null,
                w.count ? t("redistribution.warnings.count", { count: w.count }) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Body({
  s,
  proposalId,
  locale,
}: Readonly<{ s: StockCopy; proposalId: string; locale: Locale }>) {
  const scope = useOverviewSession();
  const read = useRedistributionProposal(scope.tenantId, proposalId, true);
  // Held by the page: a resend after an unclear answer, or after Back, reuses the held key.
  const writes = useRedistributionWrites(scope.tenantId);
  const stores = useStoreNames(scope.tenantId);
  const ids = [...new Set((read.proposal?.lines ?? []).map((l) => l.productId))].slice(
    0,
    NAME_LOOKUP_LIMIT,
  );
  const products = useProductNames(scope, ids);
  if (read.isLoading) return <Loading c={s} height={200} />;
  // A 404 hides a proposal cached from an earlier read, with its decision controls.
  const gone = read.error?.kind === "notAvailable";
  if (!read.proposal || gone) {
    return (
      <section className="d-panel d-stock-pad">
        {read.error ? (
          <ProposalReadError
            error={read.error}
            retry={read.reload}
            retryLabel={s.retry}
            notAvailable="redistribution.error.notAvailable"
          />
        ) : null}
      </section>
    );
  }
  const names: LineNames = {
    store: (id) => stores.get(id) ?? id,
    product: (id) => products.get(id) ?? id,
  };
  return (
    <>
      {read.error ? (
        <div className="d-stock-pad">
          <ProposalReadError
            error={read.error}
            retry={read.reload}
            retryLabel={s.retry}
            generic="redistribution.error.refreshFailed"
          />
        </div>
      ) : null}
      <Facts proposal={read.proposal} locale={locale} />
      <Decisions key={read.proposal.id} proposal={read.proposal} names={names} writes={writes} />
      <Stores proposal={read.proposal} names={names} locale={locale} />
      <Warnings proposal={read.proposal} names={names} />
    </>
  );
}

export function RedistributionView({
  s,
  proposalId,
  locale,
}: Readonly<{ s: StockCopy; proposalId: string; locale: Locale }>): React.JSX.Element {
  const t = useT();
  return (
    <>
      <div className="d-count-head">
        <Link className="d-btn d-btn--text d-btn--sm" to={redistributionPath()}>
          <Ic name="arrow" size="sm" className="d-count-backic" />
          {t("redistribution.back")}
        </Link>
        <h2 className="d-count-title">{t("redistribution.detail.title")}</h2>
      </div>
      {isUuid(proposalId) ? (
        <Body s={s} proposalId={proposalId} locale={locale} />
      ) : (
        <section className="d-panel">
          <div className="d-empty">
            <h3>{t("redistribution.error.notAvailable")}</h3>
          </div>
        </section>
      )}
    </>
  );
}
