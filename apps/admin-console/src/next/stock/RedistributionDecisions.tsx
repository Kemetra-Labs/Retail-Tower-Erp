import { type MessageKey, useT } from "@/i18n";
import type {
  RedistributionAcceptOutcome,
  RedistributionAcceptResult,
  RedistributionProposal,
  RedistributionProposalLine,
  RedistributionReviewDecisionValue,
} from "@/lib/redistribution-queries";
import {
  acceptableLineIds,
  dropReasonKey,
  isDecidable,
  lineActions,
  warningKey,
} from "@/lib/redistributionLogic";
import type { RedistributionOutcome } from "@/lib/redistributionOutcomes";
import type { RedistributionWrites } from "@/lib/useRedistribution";
import { useMemo, useRef, useState } from "react";
import { SavedToast, useToast } from "../panel/Toast";
import { usePanelDraft } from "../panel/draft";
import { useFocusAfterMove } from "../panel/useFocusAfterMove";
import { usePanel } from "../panel/usePanel";
import { fmtQty } from "../quantity";
import { ScrollRegion } from "../table";
import { Panel } from "../today/parts";
import { Button, Pill } from "../ui";
import {
  AcceptConfirm,
  AcceptResult,
  type LineNames,
  RejectSheet,
  TransferLink,
} from "./RedistributionDecide";
import { ProposalOutcome } from "./RedistributionParts";
import { Mono } from "./countParts";
import { REDISTRIBUTION_REJECT_PANEL } from "./redistributionPaths";

/**
 * RT-1758 (W5) a proposal's lines and the decisions on them, held by its record page: review
 * ("would accept" / "would reject", both phases), accept of the selected lines (live phase, confirmed
 * first) and reject (a Sheet at `?panel=redistribution-reject`). One command at a time.
 */

const ACTIONS_H = "d-redistribution-actions-h";
const REJECT_OPENER = "d-redistribution-reject";

const OUTCOME_KEYS: Readonly<Record<string, MessageKey>> = {
  created: "redistribution.outcome.created",
  reduced: "redistribution.outcome.reduced",
  dropped: "redistribution.outcome.dropped",
};

function OutcomeCell({ outcome }: Readonly<{ outcome: RedistributionAcceptOutcome | null }>) {
  const t = useT();
  if (!outcome) return <span className="d-muted">—</span>;
  return (
    <div className="d-count-positions">
      <Pill kind={outcome.outcome === "dropped" ? "warn" : "ok"}>
        {t(OUTCOME_KEYS[outcome.outcome] ?? "redistribution.outcome.unknown")}
      </Pill>
      {outcome.createdQuantity === null ? null : <Mono value={fmtQty(outcome.createdQuantity)} />}
      {outcome.reason === null ? null : <span>{t(dropReasonKey(outcome.reason))}</span>}
      {outcome.transferId === null ? null : <TransferLink id={outcome.transferId} />}
    </div>
  );
}

const DECISIONS = ["would_accept", "would_reject"] as const;
const DECISION_KEYS: Readonly<Record<RedistributionReviewDecisionValue, MessageKey>> = {
  would_accept: "redistribution.review.wouldAccept",
  would_reject: "redistribution.review.wouldReject",
};

interface LineProps {
  proposal: RedistributionProposal;
  names: LineNames;
  selected: ReadonlySet<string>;
  onToggle: (lineId: string) => void;
  /** A command is in flight: no review starts, so answers cannot race. */
  busy: boolean;
  onReview: (lineId: string, decision: RedistributionReviewDecisionValue) => void;
}

function ReviewCell({ line, p }: Readonly<{ line: RedistributionProposalLine; p: LineProps }>) {
  const t = useT();
  const current = line.reviewDecision?.decision ?? null;
  if (!lineActions(p.proposal, line).review) {
    return <span>{t(current ? DECISION_KEYS[current] : "redistribution.review.none")}</span>;
  }
  const product = p.names.product(line.productId);
  return (
    <fieldset
      className="d-transfer-actions"
      aria-label={t("redistribution.lines.rowLabel", { product })}
    >
      {DECISIONS.map((decision) => (
        <Button
          key={decision}
          size="sm"
          variant={current === decision ? "primary" : "secondary"}
          aria-pressed={current === decision}
          disabled={p.busy}
          onClick={() => p.onReview(line.id, decision)}
        >
          {t(DECISION_KEYS[decision])}
        </Button>
      ))}
    </fieldset>
  );
}

function SelectCell({ line, p }: Readonly<{ line: RedistributionProposalLine; p: LineProps }>) {
  const t = useT();
  if (!lineActions(p.proposal, line).accept) return null;
  return (
    <label className="d-check">
      <input
        type="checkbox"
        checked={p.selected.has(line.id)}
        disabled={p.busy}
        onChange={() => p.onToggle(line.id)}
      />
      <span className="d-sr">
        {t("redistribution.lines.select", { product: p.names.product(line.productId) })}
      </span>
    </label>
  );
}

function LineRow({ line, p }: Readonly<{ line: RedistributionProposalLine; p: LineProps }>) {
  const t = useT();
  return (
    <tr data-testid="redistribution-line">
      {p.proposal.acceptEnabled ? (
        <td>
          <SelectCell line={line} p={p} />
        </td>
      ) : null}
      <th scope="row">
        <bdi dir="auto">{p.names.product(line.productId)}</bdi>
        {line.warnings.length > 0 ? (
          <div className="d-count-positions">
            {line.warnings.map((w) => t(warningKey(w.code))).join(" · ")}
          </div>
        ) : null}
      </th>
      <td className="d-transfer-route">
        {t("redistribution.lines.route", {
          source: p.names.store(line.sourceStoreId),
          destination: p.names.store(line.destinationStoreId),
        })}
      </td>
      <td className="r">
        <Mono value={`${fmtQty(line.quantity)} ${line.stockingUnit}`} />
      </td>
      <td>
        <ReviewCell line={line} p={p} />
      </td>
      <td>
        <OutcomeCell outcome={line.acceptOutcome} />
      </td>
    </tr>
  );
}

function Lines(p: Readonly<LineProps>) {
  const t = useT();
  return (
    <ScrollRegion caption={t("redistribution.lines.caption")}>
      <table className="d-table">
        <caption className="d-sr">{t("redistribution.lines.caption")}</caption>
        <thead>
          <tr>
            {p.proposal.acceptEnabled ? (
              <th>
                <span className="d-sr">{t("redistribution.lines.col.select")}</span>
              </th>
            ) : null}
            <th>{t("redistribution.lines.col.product")}</th>
            <th>{t("redistribution.lines.col.route")}</th>
            <th className="r">{t("redistribution.lines.col.quantity")}</th>
            <th>{t("redistribution.lines.col.review")}</th>
            <th>{t("redistribution.lines.col.outcome")}</th>
          </tr>
        </thead>
        <tbody>
          {p.proposal.lines.map((line) => (
            <LineRow key={line.id} line={line} p={p} />
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

/**
 * The commands of one proposal, held by its page: one at a time (a second click lands before the
 * busy state re-renders), each keyed by `useRedistributionWrites`.
 */
function useDecisions(proposal: RedistributionProposal, writes: RedistributionWrites) {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [outcome, setOutcome] = useState<RedistributionOutcome<unknown> | null>(null);
  const [accepted, setAccepted] = useState<RedistributionAcceptResult | null>(null);
  const open = new Set(acceptableLineIds(proposal));
  const chosen = [...selected].filter((id) => open.has(id));
  async function once<T>(run: () => Promise<RedistributionOutcome<T>>) {
    if (running.current) return null;
    running.current = true;
    setBusy(true);
    try {
      const answer = await run();
      setOutcome(answer);
      return answer;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return {
    busy,
    selected,
    chosen,
    outcome,
    accepted,
    toggle: (lineId: string) =>
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(lineId)) next.delete(lineId);
        else next.add(lineId);
        return next;
      }),
    review: (lineId: string, decision: RedistributionReviewDecisionValue) =>
      once(() => writes.review(proposal.id, [{ lineId, decision }])),
    accept: async () => {
      const answer = await once(() => writes.accept(proposal.id, chosen));
      if (answer?.kind !== "ok") return false;
      setAccepted(answer.data);
      setSelected(new Set());
      return true;
    },
  };
}

export function Decisions({
  proposal,
  names,
  writes,
}: Readonly<{ proposal: RedistributionProposal; names: LineNames; writes: RedistributionWrites }>) {
  const t = useT();
  const decide = useDecisions(proposal, writes);
  const [asking, setAsking] = useState(false);
  // Each accept that closes its confirm counts a move: its opener is disabled or gone by then.
  const [moves, setMoves] = useState(0);
  useFocusAfterMove(`${proposal.state}:${moves}`, ACTIONS_H);
  const toast = useToast();
  const decidable = isDecidable(proposal.state);
  const shows = (v: string) => v === REDISTRIBUTION_REJECT_PANEL && decidable;
  const focus = useMemo(
    () => ({ [REDISTRIBUTION_REJECT_PANEL]: { opener: REJECT_OPENER, fallback: ACTIONS_H } }),
    [],
  );
  const panel = usePanel(focus, shows);
  const draft = usePanelDraft(panel, shows);
  const count = decide.chosen.length;
  return (
    <Panel id={ACTIONS_H} title={t("redistribution.lines.title")}>
      {decidable ? (
        <div className="d-transfer-actions d-stock-pad">
          {proposal.acceptEnabled ? (
            <Button
              id="d-redistribution-accept"
              variant="primary"
              disabled={count === 0 || decide.busy}
              onClick={() => setAsking(true)}
            >
              {count === 0
                ? t("redistribution.accept.openNone")
                : t("redistribution.accept.open", { count })}
            </Button>
          ) : null}
          <Button
            id={REJECT_OPENER}
            variant="danger"
            disabled={decide.busy}
            onClick={() => panel.open(REDISTRIBUTION_REJECT_PANEL)}
          >
            {t("redistribution.reject.open")}
          </Button>
        </div>
      ) : null}
      <div className="d-stock-pad">
        <ProposalOutcome outcome={decide.outcome} />
        {decide.accepted ? <AcceptResult result={decide.accepted} /> : null}
      </div>
      <Lines
        proposal={proposal}
        names={names}
        selected={decide.selected}
        onToggle={decide.toggle}
        busy={decide.busy}
        onReview={(id, decision) =>
          void decide.review(id, decision).then((a) => {
            if (a?.kind === "ok") toast.note(t("redistribution.review.done"));
          })
        }
      />
      {asking && decidable ? (
        <AcceptConfirm
          proposal={proposal}
          lineIds={decide.chosen}
          names={names}
          busy={decide.busy}
          onConfirm={() =>
            void decide.accept().then((ok) => {
              setAsking(false);
              if (!ok) return;
              setMoves((n) => n + 1);
              toast.note(t("redistribution.accept.done"));
            })
          }
          onCancel={() => {
            if (!decide.busy) setAsking(false);
          }}
        />
      ) : null}
      {panel.panel === REDISTRIBUTION_REJECT_PANEL && decidable ? (
        <RejectSheet
          proposal={proposal}
          writes={writes}
          draft={draft}
          panel={REDISTRIBUTION_REJECT_PANEL}
          onClose={panel.close}
          onDone={() => {
            toast.note(t("redistribution.reject.done"));
            panel.close();
          }}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </Panel>
  );
}
