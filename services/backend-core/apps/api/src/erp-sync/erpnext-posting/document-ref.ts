/** An ERPNext document as a posting row stores it (`document_ref`, `reconciliation_document_ref`). */
export interface StoredDocumentRef {
  readonly doctype: string;
  readonly name: string;
}

/** Parse a stored document_ref back to the structured wire shape (null-safe). */
export function parseDocRef(stored: string | null): StoredDocumentRef | null {
  if (stored === null) return null;
  try {
    const v = JSON.parse(stored) as Partial<StoredDocumentRef>;
    if (typeof v.doctype === "string" && typeof v.name === "string") {
      return { doctype: v.doctype, name: v.name };
    }
  } catch {
    // Legacy / non-JSON stored value (e.g. a bare fixture string) — wrap it so
    // the echo still surfaces a structured ref rather than throwing.
    return { doctype: "Sales Invoice", name: stored };
  }
  return { doctype: "Sales Invoice", name: stored };
}
