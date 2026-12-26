import { readFilteredLogs } from './read-logs.js';

/** The whole file never exceeds this. */
const SUPPORT_FILE_MAX_BYTES = 2 * 1024 * 1024;
const MAX_PRINTER_NAME = 256;

/**
 * The fixed list of facts. Every reader is optional and may fail: a fact that
 * cannot be read is `null`, so a damaged till still gives a file.
 */
export interface SupportFacts {
  readonly app_version: () => string | null;
  readonly windows_version: () => string;
  readonly free_disk_bytes: () => number;
  readonly tenant_id?: () => string | null;
  readonly branch_id?: () => string | null;
  readonly terminal_id?: () => string | null;
  /** The newest applied database migration. */
  readonly database_version?: () => string | null;
  readonly sales_waiting?: () => number | null;
  readonly sales_refused?: () => number | null;
  readonly sales_held_previous_pairing?: () => number | null;
  readonly oldest_waiting_sale_at?: () => string | null;
  /** Since the app started; null when the server has not answered since then. */
  readonly last_server_contact_at?: () => string | null;
  /** The chosen printer's Windows queue name, or `windows_default`. */
  readonly printer?: () => string;
  /** Only on the start-failure screen. */
  readonly startup_failure?: () => string | null;
}

const FACT_NAMES: readonly (keyof SupportFacts)[] = [
  'app_version',
  'windows_version',
  'tenant_id',
  'branch_id',
  'terminal_id',
  'database_version',
  'free_disk_bytes',
  'sales_waiting',
  'sales_refused',
  'sales_held_previous_pairing',
  'oldest_waiting_sale_at',
  'last_server_contact_at',
  'printer',
  'startup_failure',
];

function readFact(facts: SupportFacts, name: keyof SupportFacts): string | number | null {
  try {
    const value = facts[name]?.() ?? null;
    return typeof value === 'string' ? value.slice(0, MAX_PRINTER_NAME) : value;
  } catch {
    return null;
  }
}

function ageMinutes(since: unknown, now: Date): number | null {
  if (typeof since !== 'string') return null;
  const at = Date.parse(since);
  return Number.isNaN(at) ? null : Math.max(0, Math.round((now.getTime() - at) / 60_000));
}

export interface BuildSupportFileInput {
  readonly facts: SupportFacts;
  readonly logsDir: string;
  readonly now: Date;
  readonly maxBytes?: number;
}

/** A short header of facts, then the newest filtered log lines. */
export async function buildSupportFile(input: BuildSupportFileInput): Promise<string> {
  const { facts, logsDir, now } = input;
  const summary: Record<string, unknown> = { generated_at: now.toISOString() };
  for (const name of FACT_NAMES) summary[name] = readFact(facts, name);
  summary['oldest_waiting_sale_age_minutes'] = ageMinutes(summary['oldest_waiting_sale_at'], now);

  const header = [
    'Retail Tower POS support file',
    JSON.stringify(summary, null, 2),
    '',
    '--- logs (filtered) ---',
    '',
  ].join('\n');
  const room = (input.maxBytes ?? SUPPORT_FILE_MAX_BYTES) - Buffer.byteLength(header);
  const lines = await readFilteredLogs(logsDir, room);
  return header + lines.map((line) => `${line}\n`).join('');
}
