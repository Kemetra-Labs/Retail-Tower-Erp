/**
 * RTV-94 — the till's copy of the official help corpus (RT-1529, `docs/help-corpus/`).
 *
 * `bundle/` is written by `.github/scripts/help_corpus.py bundle` and holds `published`
 * entries only. Nothing here is edited by hand: the manifest hash is pinned below, and a
 * bundle that does not match it is not shown (fail closed).
 */
import type { Role } from '../../shared/operator/role';

export const PINNED_MANIFEST_SHA256 =
  '68354b5e03b9b23b2498d2902ac80fa5f2dca0e30ac77c2b3bac0aa820b5efd7';

export type HelpLocale = 'ar' | 'en';

export type HelpStep = string | { readonly text: string; readonly gate: 'approval' };

interface HelpText {
  readonly title: string;
  readonly summary?: string;
  readonly permissionNote?: string;
  readonly steps: ReadonlyArray<HelpStep>;
}

export interface HelpEntry {
  readonly entryId: string;
  readonly status: string;
  readonly class: 'ordinary' | 'critical';
  readonly surface: string;
  readonly audience: ReadonlyArray<string>;
  readonly reviewBy: string;
  readonly expiresAt?: string;
  readonly locales: Readonly<Record<HelpLocale, HelpText>>;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const fields = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${fields.join(',')}}`;
  }
  return JSON.stringify(value);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The bundle's entries, or none when any hash does not match (RT-1529 S-11). */
export async function readHelpBundle(
  manifestText: string,
  entriesText: string,
  pinnedSha256: string,
): Promise<ReadonlyArray<HelpEntry>> {
  try {
    const { manifestSha256, ...body } = JSON.parse(manifestText) as Record<string, unknown>;
    if (manifestSha256 !== pinnedSha256) return [];
    // The Python writer hashes canonical JSON with a trailing line feed.
    if ((await sha256Hex(`${canonicalJson(body)}\n`)) !== pinnedSha256) return [];
    if ((await sha256Hex(entriesText)) !== body['entriesSha256']) return [];
    return (JSON.parse(entriesText) as { entries: HelpEntry[] }).entries;
  } catch {
    return [];
  }
}

/** A manager or admin also works the till, so they read the cashier's texts too. */
const AUDIENCES: Readonly<Record<Role, ReadonlyArray<string>>> = {
  cashier: ['cashier'],
  manager: ['cashier', 'store_manager'],
  admin: ['cashier', 'tenant_admin', 'owner'],
};

/** The local calendar date as `YYYY-MM-DD`, comparable with the corpus dates. */
export function isoDate(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${String(now.getFullYear())}-${month}-${day}`;
}

/**
 * What this operator may read today: published POS texts for the role. A critical text
 * past `expiresAt` is withheld (RT-1529 §8.2).
 */
export function helpFor(
  entries: ReadonlyArray<HelpEntry>,
  role: Role | undefined,
  today: string,
): ReadonlyArray<HelpEntry> {
  if (role === undefined) return [];
  return entries.filter(
    (entry) =>
      entry.status === 'published' &&
      entry.surface === 'pos' &&
      entry.audience.some((audience) => AUDIENCES[role].includes(audience)) &&
      (entry.class !== 'critical' || (entry.expiresAt !== undefined && today <= entry.expiresAt)),
  );
}

export function stepText(step: HelpStep): string {
  return typeof step === 'string' ? step : step.text;
}

/** Folds what a cashier does not type exactly: case, harakat, tatweel, alef, ya and ta marbuta. */
export function normalizeSearch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
}

/** Every word of the query appears somewhere in the entry, in either language. */
export function searchHelp(
  entries: ReadonlyArray<HelpEntry>,
  query: string,
): ReadonlyArray<HelpEntry> {
  const words = normalizeSearch(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries;
  return entries.filter((entry) => {
    const haystack = normalizeSearch(
      [entry.locales.ar, entry.locales.en]
        .flatMap((text) => [text.title, text.summary ?? '', ...text.steps.map(stepText)])
        .join(' '),
    );
    return words.every((word) => haystack.includes(word));
  });
}
