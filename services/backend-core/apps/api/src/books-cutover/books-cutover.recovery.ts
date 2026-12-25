/**
 * RTV-90: what may happen to a failed opening batch, judged from its parts and from what ERPNext holds (the "look",
 * `erpnext-connector/supplier-balance-feed.yaml` 1.2.0-draft). Pure.
 *
 * A posted stock part whose document is still live is kept by the next batch; everything else is sent again under new
 * references. That is safe only when nothing else of ours is live or half-written in ERPNext, so without a look that
 * counts nothing may be replaced.
 */
import type { CutoverPartState, OpeningDocument, OpeningDocumentsReport } from "../erp-sync";
import { failureCodeOf, isDone, isRejected } from "./books-cutover.status";

/** Contract `BooksCutoverRecovery.blockedBy`. */
type RecoveryBlock = "parts_waiting" | "connector_not_single" | "look_needed" | "documents_unsettled";

interface UnsettledDocument {
  readonly doctype: OpeningDocument["doctype"];
  readonly name: string;
  readonly state: OpeningDocument["state"];
  readonly storeId: string | null;
  /** The part of this batch the document belongs to; null for a leftover of an older batch, which can only be cancelled. */
  readonly workItemRef: string | null;
}

interface FailedPart {
  readonly workItemRef: string;
  readonly kind: CutoverPartState["kind"];
  readonly storeId: string | null;
  readonly failureCode: string | null;
}

/** Contract `BooksCutoverRecovery`: at most `MAX_LISTED` documents and parts are listed. */
export interface RecoveryView {
  readonly blockedBy: RecoveryBlock | null;
  readonly lookedAt: string | null;
  readonly lastChangedAt: string;
  readonly keptPartCount: number;
  readonly gonePartCount: number;
  readonly documentCount: number;
  readonly documents: UnsettledDocument[];
  readonly failedPartCount: number;
  readonly failedParts: FailedPart[];
}

interface Recovery {
  readonly view: RecoveryView;
  /** The posted stock parts a replacement keeps, by id. Meaningful only while nothing blocks. */
  readonly keptPartIds: string[];
}

export const MAX_LISTED = 50;

/** The part a document belongs to: its reference up to the ledger's own `#row` suffix. */
const partKey = (externalId: string): string => externalId.split("#")[0]!.toLowerCase();

/** The look counts when it is recent and was asked for after the last change to any part. */
function counts(look: OpeningDocumentsReport | null, parts: readonly CutoverPartState[]): look is OpeningDocumentsReport {
  return look !== null && look.fresh && parts.every((p) => look.requestedAt.getTime() > p.updatedAt.getTime());
}

/** A ledger held back by a failed stock part does not wait for the Connector; anything else that is still open does. */
function partsWaiting(parts: readonly CutoverPartState[]): boolean {
  const open = parts.filter((p) => !isDone(p) && !isRejected(p));
  const stockFailed = parts.some((p) => p.kind === "opening_stock" && isRejected(p));
  return open.some((p) => p.kind === "opening_stock" || !stockFailed);
}

function blockOf(waiting: boolean, single: boolean, looked: boolean, unsettled: number): RecoveryBlock | null {
  if (waiting) return "parts_waiting";
  if (!single) return "connector_not_single";
  if (!looked) return "look_needed";
  return unsettled > 0 ? "documents_unsettled" : null;
}

/** For a batch whose ledger has not posted and of which at least one part failed. */
export function judgeRecovery(
  parts: readonly CutoverPartState[],
  look: OpeningDocumentsReport | null,
  connectorSingle: boolean,
): Recovery {
  const looked = counts(look, parts);
  const documents = looked ? look.documents : [];
  const byKey = new Map(parts.map((p) => [p.externalId.toLowerCase(), p] as const));
  const kept = new Set<string>();
  const unsettled: UnsettledDocument[] = [];
  for (const d of documents) {
    const part = byKey.get(partKey(d.externalId));
    if (part?.kind === "opening_stock" && isDone(part) && d.state === "submitted" && !kept.has(part.id)) {
      kept.add(part.id);
      continue;
    }
    unsettled.push({
      doctype: d.doctype,
      name: d.name,
      state: d.state,
      storeId: part?.storeId ?? null,
      workItemRef: part?.workItemRef ?? null,
    });
  }
  const failed = parts.filter(isRejected);
  const posted = parts.filter((p) => p.kind === "opening_stock" && isDone(p));
  return {
    keptPartIds: [...kept],
    view: {
      blockedBy: blockOf(partsWaiting(parts), connectorSingle, looked, unsettled.length),
      lookedAt: looked ? look.requestedAt.toISOString() : null,
      lastChangedAt: new Date(Math.max(...parts.map((p) => p.updatedAt.getTime()))).toISOString(),
      keptPartCount: kept.size,
      gonePartCount: looked ? posted.length - kept.size : 0,
      documentCount: unsettled.length,
      documents: unsettled.slice(0, MAX_LISTED),
      failedPartCount: failed.length,
      failedParts: failed.slice(0, MAX_LISTED).map((p) => ({
        workItemRef: p.workItemRef,
        kind: p.kind,
        storeId: p.storeId,
        failureCode: failureCodeOf(p),
      })),
    },
  };
}
