/**
 * RTV-166 — the wire rules of the store receipt details
 * (`store-receipt-details.openapi.yaml`, `posGetStoreReceiptDetails`).
 *
 * The body is read strictly: `{ details: null }` (the store has none saved) or
 * the four fields, each non-blank and within the contract's bounds. Anything
 * else is `null`, and the caller keeps what it had, so an empty or damaged
 * answer can never blank a receipt.
 */

export interface ReceiptDetails {
  readonly revisionId: string;
  readonly branchName: string;
  readonly branchAddress: string;
  readonly taxRegistrationId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEYS = ['revisionId', 'branchName', 'branchAddress', 'taxRegistrationId'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === '[object Object]';
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/** A printable field: a string with something in it, at most `max` characters. */
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\u0000')) return null;
  return value.length <= max ? value : null;
}

/** One set of details, or null when any field is missing, blank or too long. */
export function readDetails(value: unknown): ReceiptDetails | null {
  if (!isPlainObject(value) || !hasExactKeys(value, KEYS)) return null;
  const revisionId = value['revisionId'];
  const branchName = text(value['branchName'], 256);
  const branchAddress = text(value['branchAddress'], 512);
  const taxRegistrationId = text(value['taxRegistrationId'], 64);
  if (typeof revisionId !== 'string' || !UUID.test(revisionId)) return null;
  if (branchName === null || branchAddress === null || taxRegistrationId === null) return null;
  return { revisionId, branchName, branchAddress, taxRegistrationId };
}

/** The device read's body, or null when it is not exactly the contract's. */
export function readDetailsBody(json: unknown): { details: ReceiptDetails | null } | null {
  if (!isPlainObject(json) || !hasExactKeys(json, ['details'])) return null;
  if (json['details'] === null) return { details: null };
  const details = readDetails(json['details']);
  return details === null ? null : { details };
}
