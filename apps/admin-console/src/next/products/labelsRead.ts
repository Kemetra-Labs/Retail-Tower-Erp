import { dataOrThrow, requestIdOf } from "@/lib/backend-envelope";
import {
  type CatalogProduct,
  consoleGetCatalogProduct,
  consoleListCatalogProducts,
} from "@/lib/catalog-queries";
import {
  type Chosen,
  MAX_CODE_LENGTH,
  type Sheet,
  type SkipReason,
  sharesCode,
  shelfPrice,
  storeBarcode,
} from "./labelsLogic";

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

async function search(storeId: string, code: string): Promise<readonly CatalogProduct[]> {
  const res = await consoleListCatalogProducts({
    q: code,
    status: "any",
    store_id: storeId,
    limit: 50,
  });
  return dataOrThrow(res, failed).items ?? [];
}

interface Read {
  /** The product as it is now; null when it could not be read back. */
  product: CatalogProduct | null;
  barcode: string;
  found: readonly CatalogProduct[];
}

async function byCode(productId: string, storeId: string, barcode: string): Promise<Read> {
  const found = await search(storeId, barcode);
  return { product: found.find((p) => p.productId === productId) ?? null, barcode, found };
}

/** The product read with the barcode to print, or why its barcode cannot be read. */
async function readOne(chosen: CatalogProduct, storeId: string): Promise<Read | SkipReason> {
  const code = chosen.primaryBarcode;
  if (code && code.length <= MAX_CODE_LENGTH) {
    const read = await byCode(chosen.productId, storeId, code);
    if (read.product?.primaryBarcode === code) return read;
  }
  const detail = dataOrThrow(await consoleGetCatalogProduct(chosen.productId), failed);
  const barcode = storeBarcode(detail, storeId);
  if (barcode === null) return "noBarcode";
  if (barcode.length > MAX_CODE_LENGTH) return "longBarcode";
  return byCode(chosen.productId, storeId, barcode);
}

/** The price to print for one read, or why it gets no label. */
function outcome(read: Read, productId: string) {
  if (!read.product) return { reason: "unread" as const };
  const shelf = shelfPrice(read.product);
  if ("price" in shelf && sharesCode(read.found, productId, read.barcode)) {
    return { reason: "sharedBarcode" as const };
  }
  return shelf;
}

export async function readSheet(chosen: readonly Chosen[], storeId: string): Promise<Sheet> {
  const sheet: Sheet = { labels: [], skipped: [], readAt: Date.now() };
  for (const { product: picked, copies } of chosen) {
    const read = await readOne(picked, storeId);
    const { productId, name } = (typeof read === "string" ? null : read.product) ?? picked;
    if (typeof read === "string") {
      sheet.skipped.push({ productId, name, reason: read });
      continue;
    }
    const shelf = outcome(read, productId);
    if ("price" in shelf) {
      sheet.labels.push({ productId, name, price: shelf.price, barcode: read.barcode, copies });
    } else {
      sheet.skipped.push({ productId, name, reason: shelf.reason });
    }
  }
  return sheet;
}
