/**
 * RT-1696 — the template catalogue `msh-templates/1` (T-S1 .. T-S8), run over the pack alone.
 *
 * A template SELECTS, ORDERS and FORMATS pack facts into blocks; it never adds, subtracts, counts,
 * takes an absolute value or compares a variance with a limit (amendment §6): every value is a pack
 * fact with its ref, and a variance is shown signed exactly as recorded, with its direction label read
 * by the pack builder from the sign. A state cell carries the label of its enum value, or
 * `unknown_state` (an `unknown` band is never shown as "no exception"). Column and statement keys are
 * the client's copy keys (no server copy). A list never has a total row.
 */
import type { EvidencePack } from "../ports/model-provider.port";
import { cellOfFact, type Tier0Block } from "../tier0/answer";
import { escapeRegExp as esc, PackFacts, presentBlocks as present, statementBlock, tableBlock } from "../tier0/blocks";
import type { MshTemplateId } from "./msh.constants";
import { factIndexOf, stateLabel, type Fact, type PackMeta } from "./msh.pack";
import { refOf, TENANT, type MshNs } from "./msh.refs";

interface Cell {
  readonly ref: string;
  readonly value: string | number | null;
  readonly label?: string;
}

type Block = Tier0Block<Cell>;

/** No pack fact is untrusted text (names and free text never enter the pack), so no cell is fenced. */
function cellOf(ref: string, fact: Fact): Cell {
  const { value, label } = cellOfFact(ref, fact, stateLabel, "untrusted_text");
  return label === undefined ? { ref, value } : { ref, value, label };
}

type Facts = PackFacts<Fact, Cell>;

/** The shifts of `<ns>:<store>:<shift>:closeKind` facts, in pack order (the read's order). */
const shiftsOf = (f: Facts, ns: MshNs, store: string): string[] => f.keys(new RegExp(`^${ns}:${esc(store)}:([^:]+):closeKind$`));

/** T-S1 close_explain: the cash-up as recorded, the band of the frozen policy, the movements. */
function ts1(f: Facts): Block[] {
  const found = f.keys(/^shd:([^:]+:[^:]+):closeKind$/)[0];
  if (found === undefined) throw new Error("T-S1 has no close in the pack");
  const at = (path: string): Cell => f.cell(`shd:${found}:${path}`);
  const opt = (path: string): Cell | null => (f.has(`shd:${found}:${path}`) ? at(path) : null);
  const direction = at("varianceDirection");
  const mode = opt("frozenPolicy.policyValue.mode");
  const limit = opt("frozenPolicy.policyValue.limitAmount");
  const movements = f.keys(new RegExp(`^shd:${esc(found)}:movement:(\\d+):kind$`));
  return present<Block>([
    statementBlock<Cell>(`msh.ts1.variance.${String(direction.value)}`, { variance: at("variance"), currency: at("currencyCode"), direction }),
    tableBlock<Cell>(
      ["opening_float", "cash_sales_total", "cash_refunds_total", "pay_in_total", "pay_out_total", "expected_cash", "counted_cash", "variance", "variance_direction", "currency"],
      [[at("openingFloat"), at("cashSalesTotal"), at("cashRefundsTotal"), at("payInTotal"), at("payOutTotal"), at("expectedCash"), at("countedCash"), at("variance"), direction, at("currencyCode")]],
    ),
    tableBlock<Cell>(
      ["close_kind", "forced_reason_recorded", "opened_at", "closed_at", "received_at", "sale_count"],
      [[at("closeKind"), at("forcedReasonRecorded"), at("openedAt"), at("closedAt"), at("receivedAt"), at("saleCount")]],
    ),
    tableBlock<Cell>(
      ["approval_required_by_policy", "approval_missing", "approver_check"],
      [[at("approvalRequiredByPolicy"), at("approvalMissing"), at("approverCheck.status")]],
    ),
    mode === null
      ? statementBlock<Cell>("msh.ts1.policy_unknown")
      : limit === null
        ? tableBlock<Cell>(["policy_mode"], [[mode]])
        : tableBlock<Cell>(["policy_mode", "limit_amount", "limit_currency"], [[mode, limit, at("frozenPolicy.policyValue.currencyCode")]]),
    movements.length === 0
      ? null
      : tableBlock<Cell>(["movement_kind", "reason_code", "amount"], movements.map((n) => [at(`movement:${n}:kind`), at(`movement:${n}:reasonCode`), at(`movement:${n}:amount`)])),
  ]);
}

const LIST_COLUMNS = [
  ["store", "storeId"],
  ["closed_at", "closedAt"],
  ["close_kind", "closeKind"],
  ["currency", "currencyCode"],
  ["expected_cash", "expectedCash"],
  ["counted_cash", "countedCash"],
  ["variance", "variance"],
  ["variance_direction", "varianceDirection"],
  ["approval_required_by_policy", "approvalRequiredByPolicy"],
  ["approval_missing", "approvalMissing"],
] as const;

/** T-S2 / T-S3 / T-S4: per selected store, its local day and one row per close as recorded. No total. */
function closesList(meta: PackMeta, f: Facts, template: string): Block[] {
  const blocks: Block[] = [];
  for (const store of meta.storeRefs) {
    const day = f.cell(refOf("shc", store, "window:localDate"));
    const shifts = shiftsOf(f, "shc", store);
    if (shifts.length === 0) {
      blocks.push(statementBlock<Cell>(`msh.${template}.none_received`, { local_date: day }));
      continue;
    }
    blocks.push(statementBlock<Cell>(`msh.${template}.closes_on`, { local_date: day }));
    blocks.push(tableBlock<Cell>(LIST_COLUMNS.map((c) => c[0]), shifts.map((s) => LIST_COLUMNS.map(([, path]) => f.cell(refOf("shc", store, `${s}:${path}`))))));
  }
  return blocks;
}

/** T-S5 open_summary: the tenant's counts as returned, and per store. */
function ts5(f: Facts): Block[] {
  const at = (path: string): Cell => f.cell(refOf("oss", TENANT, path));
  const stores = f.keys(/^oss:([^:]+):storeId$/);
  return present<Block>([
    statementBlock<Cell>("msh.ts5.as_of", { evaluated_at: at("evaluatedAt") }),
    tableBlock<Cell>(
      ["open_shift_count", "stale_shift_count", "eligible_shift_count", "stale_threshold_minutes", "truncated"],
      [[at("openShiftCount"), at("staleShiftCount"), at("eligibleShiftCount"), at("staleThresholdMinutes"), at("truncated")]],
    ),
    stores.length === 0
      ? null
      : tableBlock<Cell>(
          ["store", "open_shift_count", "stale_shift_count", "eligible_shift_count"],
          stores.map((s) => [f.cell(refOf("oss", s, "storeId")), f.cell(refOf("oss", s, "openShiftCount")), f.cell(refOf("oss", s, "staleShiftCount")), f.cell(refOf("oss", s, "eligibleShiftCount"))]),
        ),
  ]);
}

/** T-S6 open_store: the open shifts of the store, newest first as returned. No cashier, no terminal. */
function ts6(meta: PackMeta, f: Facts): Block[] {
  const store = meta.storeRefs[0];
  if (store === undefined) throw new Error("T-S6 has no store in pack.meta");
  const at = (path: string): Cell => f.cell(refOf("osl", store, path));
  const shifts = f.keys(new RegExp(`^osl:${esc(store)}:([^:]+):openedAt$`));
  const head = statementBlock<Cell>(shifts.length === 0 ? "msh.ts6.none_open" : "msh.ts6.open", { evaluated_at: at("evaluatedAt"), stale_threshold_minutes: at("staleThresholdMinutes") });
  if (shifts.length === 0) return [head];
  return [
    head,
    tableBlock<Cell>(
      ["opened_at", "age_minutes", "source", "stale", "eligible"],
      shifts.map((s) => [at(`${s}:openedAt`), at(`${s}:ageMinutes`), at(`${s}:source`), at(`${s}:verdict.stale`), at(`${s}:verdict.eligible`)]),
    ),
  ];
}

/** The blocks of the template over the pack. A missing fact throws: nothing is ever invented. */
export function renderBlocks(meta: PackMeta, pack: EvidencePack): Block[] {
  const f: Facts = new PackFacts(pack, factIndexOf, cellOf);
  const byTemplate: Readonly<Record<MshTemplateId, () => Block[]>> = {
    "T-S1": () => ts1(f),
    "T-S2": () => closesList(meta, f, "ts2"),
    "T-S3": () => closesList(meta, f, "ts3"),
    "T-S4": () => closesList(meta, f, "ts4"),
    "T-S5": () => ts5(f),
    "T-S6": () => ts6(meta, f),
    "T-S7": () => {
      throw new Error("T-S7 is disabled until D-W6-2");
    },
    "T-S8": () => [statementBlock<Cell>("msh.ts8.freshness")],
  };
  return byTemplate[meta.templateId]();
}
