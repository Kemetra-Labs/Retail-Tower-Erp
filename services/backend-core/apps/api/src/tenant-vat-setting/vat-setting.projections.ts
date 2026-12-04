/** RT-1694: the wire shapes of `tenant-vat-setting.openapi.yaml` 1.0.0-draft and its keyset cursor. */
import { z } from "zod";

import { decodeOpaque, encodeOpaque, InvalidCursorError, isCalendarInstant } from "../common/cursor/opaque-cursor";
import type { RevisionKeyset, StoredVatRevision } from "./vat-setting.repository";

export interface RevisionBody {
  readonly revisionId: string;
  readonly vatRegistered: boolean;
  readonly reason: string;
  readonly createdAt: string;
  readonly createdByUserId: string;
}

export function toRevisionBody(r: StoredVatRevision): RevisionBody {
  return {
    revisionId: r.id,
    vatRegistered: r.vatRegistered,
    reason: r.reason,
    createdAt: r.createdAt.toISOString(),
    createdByUserId: r.createdByUserId,
  };
}

/** A cursor this list did not issue (another tenant's, malformed, or not a real instant) → 400. */
export class InvalidVatCursorError extends InvalidCursorError {}

const CursorSchema = z
  .object({
    k: z.literal("tenant_vat_setting_revisions"),
    t: z.string().uuid(),
    c: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
    i: z.string().uuid(),
  })
  .strict();

export function encodeVatCursor(tenantId: string, keyset: RevisionKeyset): string {
  return encodeOpaque({ k: "tenant_vat_setting_revisions", t: tenantId.toLowerCase(), c: keyset.createdAtKey, i: keyset.id });
}

export function decodeVatCursor(tenantId: string, cursor: string): RevisionKeyset {
  const parsed = decodeOpaque(cursor, CursorSchema, () => new InvalidVatCursorError());
  if (parsed.t !== tenantId.toLowerCase() || !isCalendarInstant(parsed.c)) throw new InvalidVatCursorError();
  return { createdAtKey: parsed.c, id: parsed.i };
}
