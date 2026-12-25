/**
 * RTV-92: what a recorded books start date means for the tenant's opening balances, for `GET books-cutover` (contract
 * `BooksOpeningWait`): since when nothing goes to ERPNext, how much waits, what was closed as history, and what still
 * stands in the way of an opening.
 */
import { readBooksWait } from "@data-pulse-2/db";
import type { PoolClient } from "pg";

import { bookHistoryFigures, type DocumentBeforeStart } from "../erp-sync";
import { transfersOnTheWayAt, type TransferOnTheWay } from "../inventory";
import { MAX_LISTED } from "./books-cutover.recovery";
import { inOrder, MAX_TRANSFERS, openingConditions, type OpeningUnmetCode } from "./books-opening.conditions";
import { databaseNow } from "./books-start.conditions";
import type { BooksStartErpReader } from "./books-start.settings";

/** Contract `BooksOpeningWait`. */
export interface OpeningWaitView {
  readonly startDate: string;
  readonly since: string;
  readonly waiting: boolean;
  readonly waitingCount: number;
  readonly closedCount: number;
  readonly returnsOfOlderSalesCount: number;
  readonly unmet: OpeningUnmetCode[];
  readonly transfersOnTheWay: readonly TransferOnTheWay[];
  readonly documentsBeforeStartCount: number;
  readonly documentsBeforeStart: readonly DocumentBeforeStart[];
}

/** `open`: a batch can be sent now, a first one or a replacement of a failed one. Null without a start date. */
export async function openingWaitView(
  client: PoolClient,
  tenantId: string,
  open: "first" | "replacement" | null,
  erpReader: BooksStartErpReader,
): Promise<OpeningWaitView | null> {
  const wait = await readBooksWait(client, tenantId);
  if (wait === null) return null;
  const { startDate } = wait;
  const figures = await bookHistoryFigures(client, tenantId, MAX_LISTED);
  const input = { startDate, days: [startDate], first: open === "first", now: await databaseNow(client) };
  return {
    startDate,
    since: wait.since.toISOString(),
    waiting: wait.waiting,
    waitingCount: wait.waiting ? figures.waitingCount : 0,
    closedCount: figures.closedCount,
    returnsOfOlderSalesCount: figures.returnsOfOlderSalesCount,
    unmet: open === null ? [] : inOrder((await openingConditions(client, tenantId, input, erpReader)).unmet),
    transfersOnTheWay: open === null ? [] : (await transfersOnTheWayAt(client, tenantId, startDate)).slice(0, MAX_TRANSFERS),
    documentsBeforeStartCount: figures.documentsBeforeStartCount,
    documentsBeforeStart: figures.documentsBeforeStart,
  };
}
