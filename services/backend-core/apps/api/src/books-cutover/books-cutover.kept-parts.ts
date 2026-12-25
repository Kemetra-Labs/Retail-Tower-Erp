/**
 * RTV-90: the new file of a replacement against the stock parts ERPNext already holds. Pure. Every line of a kept part
 * must be in the file unchanged; what is left over is cut into new parts. A line is found by its warehouse and ERPNext
 * Item, so no two lines of a file may share them.
 */
import type { OpeningStockBody } from "../erp-sync";
import type { SubmitBooksCutoverBody } from "./books-cutover.query";
import { sameDecimal } from "./books-cutover.rules";

type FileStore = SubmitBooksCutoverBody["stock"][number];
type FileLine = FileStore["lines"][number];

interface LineFigures {
  readonly quantity: string;
  readonly unit: string;
  readonly unitCost: string;
}

/** A line of a kept part that the file changed or left out (`sent` null). */
export interface ChangedLine {
  readonly storeId: string;
  readonly warehouseRef: string;
  readonly erpnextItemRef: string;
  readonly posted: LineFigures;
  readonly sent: LineFigures | null;
}

interface PlacedLine {
  readonly storeId: string;
  readonly line: FileLine;
}

const keyOf = (warehouse: string, item: string): string => JSON.stringify([warehouse, item]);

const figures = (l: FileLine): LineFigures => ({ quantity: l.quantity, unit: l.unit, unitCost: l.unitCost });

/** The file's lines by warehouse and ERPNext Item; null when two lines share them. */
export function linesByErpItem(
  stock: readonly FileStore[],
  refs: { readonly items: ReadonlyMap<string, string>; readonly warehouses: ReadonlyMap<string, string> },
): Map<string, PlacedLine> | null {
  const out = new Map<string, PlacedLine>();
  for (const store of stock) {
    for (const line of store.lines) {
      const key = keyOf(refs.warehouses.get(store.storeId)!, refs.items.get(line.productId)!);
      if (out.has(key)) return null;
      out.set(key, { storeId: store.storeId, line });
    }
  }
  return out;
}

/** What is left to send, per store in the file's order, and the lines of kept parts that differ. */
export function splitKeptLines(
  stock: readonly FileStore[],
  placed: ReadonlyMap<string, PlacedLine>,
  keptParts: readonly OpeningStockBody[],
): { readonly rest: FileStore[]; readonly changed: ChangedLine[] } {
  const keptLines = new Set<FileLine>();
  const changed: ChangedLine[] = [];
  for (const part of keptParts) {
    for (const l of part.lines) {
      const found = placed.get(keyOf(part.warehouseRef, l.erpnextItemRef));
      const sent = found?.storeId === part.storeId ? found.line : null;
      if (sent !== null && sent.unit === l.unit && sameDecimal(sent.quantity, l.quantity) && sameDecimal(sent.unitCost, l.valuationRate)) {
        keptLines.add(sent);
        continue;
      }
      changed.push({
        storeId: part.storeId,
        warehouseRef: part.warehouseRef,
        erpnextItemRef: l.erpnextItemRef,
        posted: { quantity: l.quantity, unit: l.unit, unitCost: l.valuationRate },
        sent: sent === null ? null : figures(sent),
      });
    }
  }
  const rest = stock
    .map((s) => ({ ...s, lines: s.lines.filter((l) => !keptLines.has(l)) }))
    .filter((s) => s.lines.length > 0);
  return { rest, changed };
}
