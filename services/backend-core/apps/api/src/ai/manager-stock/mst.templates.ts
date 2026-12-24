/**
 * RTV-64 — the template catalogue `mst-templates/1` (ST-01 .. ST-05), run over the pack alone.
 *
 * A template SELECTS, ORDERS and FORMATS pack facts into blocks; it never adds, subtracts, counts or
 * compares. A state cell carries the label of its enum value, or `unknown_state`; a product name and a unit
 * are marked `untrusted`, so the client fences and `<bdi>`-isolates them. Column and statement keys are the
 * client's copy keys (no server copy).
 *
 * A statement slot is a REFERENCE only: the figure it names also stands in a table cell, which carries the value.
 *
 * A list that found nothing says which nothing it is: none at all, or none among the rows that were read and
 * something can be said of.
 */
import type { EvidencePack } from "../ports/model-provider.port";
import { cellOfFact, type Tier0Block } from "../tier0/answer";
import { PackFacts, presentBlocks, statementBlock, tableBlock } from "../tier0/blocks";
import type { MstTemplateId } from "./mst.constants";
import { factIndexOf, parseMeta, stateLabel, type Fact } from "./mst.pack";
import { refOf, TENANT, type MstNs } from "./mst.refs";

type Cell = ReturnType<typeof cellOfFact>;
type Block = Tier0Block<Cell>;
type Facts = PackFacts<Fact, Cell>;
/** A column: its copy key and the field path of its cells. */
type Column = readonly [key: string, path: string];

const cellOf = (ref: string, fact: Fact): Cell => cellOfFact(ref, fact, stateLabel, "text");

/** One row per entry of `rowPrefixes`; null when there is none. */
function table(f: Facts, columns: readonly Column[], rowPrefixes: readonly string[]): Block | null {
  if (rowPrefixes.length === 0) return null;
  return tableBlock(columns.map(([key]) => key), rowPrefixes.map((prefix) => columns.map(([, path]) => f.cell(`${prefix}${path}`))));
}

const PRODUCT: Column = ["product", "productName"];
const UNIT: Column = ["unit", "stockingUnit"];
const STORE: Column = ["store", "storeId"];
const ON_HAND: Column = ["on_hand", "sellableOnHand"];
const INBOUND: Column = ["inbound", "inboundInTransit"];
const PER_DAY: Column = ["sold_per_day", "velocityPerDay"];
const DAYS_LEFT: Column = ["days_left", "daysOfCover"];
const REASON: Column = ["reason", "trust.reason"];
const LAST_COUNTED: Column = ["last_counted_at", "trust.lastCountedAt"];

/** The row prefixes (`<ns>:<store>:<product>:`) of the listed products that hold `path`, in pack order. */
const rowsWith = (f: Facts, ns: MstNs, path: string): string[] => f.keys(new RegExp(`^(${ns}:[^:]+:[^:]+:)${path.replaceAll(".", "\\.")}$`));

/** ST-01: can the figure be trusted, how long it lasts, and what the records show. */
function st01(f: Facts): Block[] {
  const [row] = rowsWith(f, "rex", "productName");
  if (row === undefined) throw new Error("ST-01 has no product");
  const at = (path: string): Cell => f.cell(`${row}${path}`);
  const entries = (list: string): string[] => f.keys(new RegExp(`^(${row}${list}:\\d+:)[^:]+$`));
  const cover = at("coverState").value;
  const isTrusted = at("trust.state").value === "trusted";
  const headline =
    !isTrusted
      ? statementBlock("mst.st01.not_trusted", { reason: at("trust.reason") })
      : cover === "ok"
        ? statementBlock("mst.st01.days_left", { days_left: at("daysOfCover"), on_hand: at("sellableOnHand") })
        : statementBlock(cover === "no_recent_sales" ? "mst.st01.no_recent_sales" : "mst.st01.stock_unknown", { on_hand: at("sellableOnHand") });
  const pace: Column[] = [["units_sold", "unitsSold"], PER_DAY];
  return presentBlocks<Block>([
    headline,
    table(f, [PRODUCT, ...(isTrusted ? [] : [REASON]), UNIT, ON_HAND, INBOUND, ["units_sold", "unitsSold"], PER_DAY, DAYS_LEFT, LAST_COUNTED, ["from", "window.from"], ["to", "window.to"]], [row]),
    entries("causes").length === 0 ? statementBlock<Cell>("mst.st01.no_cause_recorded") : null,
    table(f, [["cause", "code"], ["quantity", "quantity"]], entries("causes")),
    f.has(`${row}paceChange.last7Days.unitsSold`)
      ? table(f, pace.map(([key, path]): Column => [`last_7_days.${key}`, `last7Days.${path}`]).concat(pace.map(([key, path]): Column => [`previous_21_days.${key}`, `previous21Days.${path}`])), [`${row}paceChange.`])
      : null,
    f.has(`${row}lastDelivery.at`) ? table(f, [["last_delivery_at", "at"], ["quantity", "quantity"], ["delivery_source", "source"]], [`${row}lastDelivery.`]) : null,
    table(f, [["movement", "kind"], ["quantity", "quantity"], ["count", "count"]], entries("movements")),
    table(f, [["asked_but_unavailable", "events"], ["quantity", "quantityRequested"]], [`${row}askedButUnavailable.`]),
  ]);
}

const UNTRUSTED_COLUMNS = [PRODUCT, STORE, ON_HAND, REASON, LAST_COUNTED];

/** The listed products of the reorder list whose figure cannot be trusted. */
function untrustedRows(f: Facts): string[] {
  return rowsWith(f, "rsl", "trust.state").filter((row) => f.cell(`${row}trust.state`).value !== "trusted");
}

/** The trusted products of the reorder list whose pace is not known: written without a suggested quantity. */
function paceUnknownRows(f: Facts): string[] {
  return rowsWith(f, "rsl", "coveredDays").filter((row) => !f.has(`${row}suggestedQuantity`));
}

/** `none` only when every row was read and something can be said of each. */
const nothing = (key: string, isWhole: boolean): Block => statementBlock(isWhole ? `${key}.none` : `${key}.none_in_rows_read`, {});

function st02(f: Facts, isCut: boolean): Block[] {
  const untrusted = untrustedRows(f);
  const paceUnknown = paceUnknownRows(f);
  const toReorder = rowsWith(f, "rsl", "suggestedQuantity");
  return presentBlocks<Block>([
    toReorder.length > 0 ? statementBlock<Cell>("mst.st02.to_reorder") : nothing("mst.st02", !isCut && untrusted.length === 0 && paceUnknown.length === 0),
    table(f, [PRODUCT, STORE, UNIT, ON_HAND, INBOUND, PER_DAY, DAYS_LEFT, ["suggested", "suggestedQuantity"]], toReorder),
    untrusted.length > 0 ? statementBlock<Cell>("mst.st02.cannot_say") : null,
    table(f, UNTRUSTED_COLUMNS, untrusted),
    paceUnknown.length > 0 ? statementBlock<Cell>("mst.st02.pace_unknown") : null,
    table(f, [PRODUCT, STORE, UNIT, ON_HAND, PER_DAY, ["covered_days", "coveredDays"]], paceUnknown),
    toReorder.length > 0 ? table(f, [["target_days", "targetCoverDays"]], [refOf("rsl", TENANT, "")]) : null,
  ]);
}

/**
 * ST-03: below the reorder level by the recorded figures. The counts are the read's own. The read lists neither a
 * product recorded below zero nor one with no record, so with any of them "none is below" is not said.
 */
function st03(f: Facts): Block[] {
  const at = (path: string): Cell => f.cell(refOf("lsl", TENANT, path));
  if (at("evaluatedCount").value === 0) return [statementBlock("mst.st03.no_levels_set")];
  const rows = rowsWith(f, "lsl", "reorderLevel");
  const counts: Column[] = [
    ["evaluated", "evaluatedCount"],
    ["below_level", "belowReorderCount"],
    ["critical", "criticalCount"],
    ["never_recorded", "unknownOnHandCount"],
    ["below_zero", "negativeOnHandCount"],
  ];
  const isWhole = at("unknownOnHandCount").value === 0 && at("negativeOnHandCount").value === 0;
  return presentBlocks<Block>([
    rows.length > 0 ? statementBlock<Cell>("mst.st03.below_level") : null,
    rows.length === 0 && isWhole ? statementBlock<Cell>("mst.st03.none_recorded_below") : null,
    isWhole ? null : statementBlock<Cell>("mst.st03.some_not_listed"),
    table(f, counts, [refOf("lsl", TENANT, "")]),
    table(f, [PRODUCT, STORE, UNIT, ON_HAND, ["reorder_level", "reorderLevel"], ["critical_level", "criticalLevel"], ["band", "band"], ["trust", "trust.state"], REASON], rows),
  ]);
}

function st04(f: Facts, isCut: boolean): Block[] {
  const untrusted = untrustedRows(f);
  return presentBlocks<Block>([untrusted.length > 0 ? statementBlock<Cell>("mst.st04.cannot_trust") : nothing("mst.st04", !isCut), table(f, UNTRUSTED_COLUMNS, untrusted)]);
}

/** The blocks of the template over the pack. A missing fact throws: nothing is ever invented. */
export function renderBlocks(templateId: MstTemplateId, pack: EvidencePack): Block[] {
  const f: Facts = new PackFacts(pack, factIndexOf, cellOf);
  const isCut = parseMeta(pack).notices.includes("truncated_list");
  switch (templateId) {
    case "ST-01":
      return st01(f);
    case "ST-02":
      return st02(f, isCut);
    case "ST-03":
      return st03(f);
    case "ST-04":
      return st04(f, isCut);
    case "ST-05":
      return [statementBlock("mst.st05.freshness")];
  }
}
