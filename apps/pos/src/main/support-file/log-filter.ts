/**
 * RTV-168 — the second filter between the till's logs and the support file.
 *
 * The logger already hides known secret keys. This filter does not rely on that:
 * each line is REBUILT from a fixed list of fields, and each value must have the
 * shape of its kind (an event name, a machine code, an id, a count). Anything
 * else is left out, whatever its key. Free text (error messages, stack traces,
 * request and response bodies) never passes.
 */

const MAX_VALUE_LENGTH = 80;

/** `sale.drawer.failed`, `db:unsent-copy:low_disk`, `disk_full`. */
const LOWER_CODE = /^[a-z]+(?:[_.:-][a-z0-9]+)*$/;
/** `SQLITE_FULL`, `ENOSPC`. A digit is allowed only after an underscore. */
const UPPER_CODE = /^[A-Z]+(?:_[A-Z0-9]+)*$/;
/** `TypeError`, `SqliteError`. */
const ERROR_NAME = /^(?:[A-Z][a-z]+)*Error$/;
/** A fixed log sentence: lower-case words only, so no number, id or name in capitals. */
const SENTENCE = /^[a-z]+(?:[ .;_:-]+[a-z]+)*$/;
const LONG_DIGITS = /\d{4}/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/i;
const LEVELS: ReadonlySet<string> = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
const PROCESSES: ReadonlySet<string> = new Set(['main', 'renderer']);

/** Fields that hold an event name or a machine code. */
const CODE_KEYS = [
  'event',
  'reason',
  'outcome',
  'state',
  'status',
  'step',
  'op',
  'code',
  'kind',
  'error',
  'error_name',
  'flag',
  'trigger',
  'mode',
  'category',
  'failure_reason',
  'suppression_reason',
  'from',
  'to',
] as const;
/** Fields that hold a record or device id (never a person). */
const ID_KEYS = [
  'sale_id',
  'return_id',
  'void_id',
  'tenant_id',
  'branch_id',
  'terminal_id',
  'request_id',
] as const;
/** Fields that hold a small whole number. */
const NUMBER_KEYS = ['status', 'count', 'attempt', 'rows'] as const;

function codeOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_VALUE_LENGTH) return undefined;
  if (LONG_DIGITS.test(value)) return undefined;
  const shaped = LOWER_CODE.test(value) || UPPER_CODE.test(value) || ERROR_NAME.test(value);
  return shaped ? value : undefined;
}

function messageOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_VALUE_LENGTH) return undefined;
  return codeOf(value) ?? (SENTENCE.test(value) ? value : undefined);
}

function matching(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === 'string' && value.length <= MAX_VALUE_LENGTH && pattern.test(value)
    ? value
    : undefined;
}

function oneOf(value: unknown, allowed: ReadonlySet<string>): string | undefined {
  return typeof value === 'string' && allowed.has(value) ? value : undefined;
}

function smallNumber(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < 1_000_000
    ? (value as number)
    : undefined;
}

function put(out: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) out[key] = value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An error object keeps its type and code; its message and stack are free text. */
function errorOf(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, unknown> = {};
  put(out, 'type', codeOf(value['type']));
  put(out, 'code', codeOf(value['code']));
  return Object.keys(out).length === 0 ? undefined : (out as Record<string, string>);
}

function parse(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** One safe log line, or null when the line is not a log record. */
export function filterLogLine(line: string): string | null {
  const record = parse(line);
  if (record === null) return null;
  const out: Record<string, unknown> = {};
  put(out, 'time', matching(record['time'], ISO_TIME));
  put(out, 'level', oneOf(record['level'], LEVELS));
  put(out, 'process', oneOf(record['process'], PROCESSES));
  put(out, 'app_version', matching(record['app_version'], VERSION));
  put(out, 'msg', messageOf(record['msg']));
  for (const key of CODE_KEYS) put(out, key, codeOf(record[key]));
  for (const key of ID_KEYS) put(out, key, matching(record[key], UUID));
  for (const key of NUMBER_KEYS) put(out, key, smallNumber(record[key]));
  put(out, 'err', errorOf(record['err']));
  return Object.keys(out).length === 0 ? null : JSON.stringify(out);
}
