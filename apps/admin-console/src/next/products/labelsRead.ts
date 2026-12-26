import { dataOrThrow, requestIdOf } from "@/lib/backend-envelope";
import {
  type CatalogProduct,
  consoleGetCatalogProduct,
  consoleListCatalogProducts,
} from "@/lib/catalog-queries";
import { type Chosen, type Sheet, shelfPrice, storeBarcode } from "./labelsLogic";

/**
 * RTV-160 the read behind the label preview. Every chosen product is read again for the store, so a
 * price changed since it was chosen is the one printed. One product at a time: a list walk of the
 * exact barcode carries the store's resolved price; only a product whose own barcode is missing or
 * changed also needs its detail.
 */

export class LabelsReadError extends Error {
  constructor(readonly requestId?: string) {
    super("labels");
  }
}

const failed = (r: { error?: unknown }) => new LabelsReadError(requestIdOf(r.error));

async function findByCode(
  productId: string,
  storeId: string,
  code: string,
): Promise<CatalogProduct | null> {
  const res = await consoleListCatalogProducts({
    q: code,
    status: "any",
    store_id: storeId,
    limit: 50,
  });
  const found = dataOrThrow(res, failed).items?.find((p) => p.productId === productId);
  return found ?? null;
}

/** The product as it is now, with the barcode to print; a null barcode means the store has none. */
async function readOne(
  chosen: CatalogProduct,
  storeId: string,
): Promise<{ product: CatalogProduct | null; barcode: string | null }> {
  const code = chosen.primaryBarcode;
  if (code) {
    const product = await findByCode(chosen.productId, storeId, code);
    if (product?.primaryBarcode === code) return { product, barcode: code };
  }
  const detail = dataOrThrow(await consoleGetCatalogProduct(chosen.productId), failed);
  const barcode = storeBarcode(detail, storeId);
  if (barcode === null) return { product: chosen, barcode };
  return { product: await findByCode(chosen.productId, storeId, barcode), barcode };
}

export async function readSheet(chosen: readonly Chosen[], storeId: string): Promise<Sheet> {
  const sheet: Sheet = { labels: [], skipped: [], readAt: Date.now() };
  for (const { product: picked, copies } of chosen) {
    const { product, barcode } = await readOne(picked, storeId);
    const { productId, name } = product ?? picked;
    if (barcode === null) {
      sheet.skipped.push({ productId, name, reason: "noBarcode" });
      continue;
    }
    const shelf = product ? shelfPrice(product) : ({ reason: "unread" } as const);
    if ("price" in shelf) {
      sheet.labels.push({ productId, name, price: shelf.price, barcode, copies });
    } else {
      sheet.skipped.push({ productId, name, reason: shelf.reason });
    }
  }
  return sheet;
}
