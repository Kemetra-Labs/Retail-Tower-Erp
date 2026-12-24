import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  helpFor,
  isoDate,
  normalizeSearch,
  PINNED_MANIFEST_SHA256,
  readHelpBundle,
  searchHelp,
  sha256Hex,
  canonicalJson,
} from '../help-bundle';
import { helpEntry } from './help-fixtures';

const bundleDir = resolve(__dirname, '../bundle');
const corpusDir = resolve(__dirname, '../../../../../../docs/help-corpus/entries/pos');
const manifestText = readFileSync(resolve(bundleDir, 'manifest.json'), 'utf8');
const entriesText = readFileSync(resolve(bundleDir, 'entries.json'), 'utf8');

describe('the committed bundle', () => {
  it('passes its own hash checks against the pinned manifest', async () => {
    const entries = await readHelpBundle(manifestText, entriesText, PINNED_MANIFEST_SHA256);
    const manifest = JSON.parse(manifestText) as { entryCount: number };

    expect(manifest).toMatchObject({ manifestSha256: PINNED_MANIFEST_SHA256 });
    expect(entries).toHaveLength(manifest.entryCount);
  });

  // Regenerate with: python .github/scripts/help_corpus.py bundle --repo .
  //   --out apps/pos/src/renderer/help/bundle, then update the pinned hash.
  it('holds exactly the published POS entries of docs/help-corpus, never a draft', () => {
    const published = readdirSync(corpusDir)
      .map((file) => readFileSync(resolve(corpusDir, file), 'utf8'))
      .filter((yaml) => /^status: *published\b/m.test(yaml))
      .map((yaml) => /^contentSha256: *"?([0-9a-f]{64})/m.exec(yaml)?.[1])
      .sort();
    const bundled = (
      JSON.parse(entriesText) as {
        entries: { surface: string; status: string; contentSha256: string }[];
      }
    ).entries.filter((entry) => entry.surface === 'pos');

    expect(bundled.every((entry) => entry.status === 'published')).toBe(true);
    expect(bundled.map((entry) => entry.contentSha256).sort()).toEqual(published);
  });
});

async function bundleOf(entries: unknown[]): Promise<[string, string, string]> {
  const entriesJson = `${canonicalJson({ entries })}\n`;
  const body = { entryCount: entries.length, entriesSha256: await sha256Hex(entriesJson) };
  const pin = await sha256Hex(`${canonicalJson(body)}\n`);
  return [canonicalJson({ ...body, manifestSha256: pin }), entriesJson, pin];
}

describe('readHelpBundle', () => {
  it('reads a bundle whose hashes match', async () => {
    const [manifest, entries, pin] = await bundleOf([helpEntry()]);

    await expect(readHelpBundle(manifest, entries, pin)).resolves.toHaveLength(1);
  });

  it('shows nothing when the entries, the manifest or the pin do not match', async () => {
    const [manifest, entries, pin] = await bundleOf([helpEntry()]);
    const editedManifest = manifest.replace('"entryCount":1', '"entryCount":2');

    await expect(readHelpBundle(manifest, `${entries} `, pin)).resolves.toEqual([]);
    await expect(readHelpBundle(editedManifest, entries, pin)).resolves.toEqual([]);
    await expect(readHelpBundle(manifest, entries, 'another-pin')).resolves.toEqual([]);
    await expect(readHelpBundle('not json', entries, pin)).resolves.toEqual([]);
  });
});

describe('helpFor', () => {
  const today = '2027-01-10';
  const read = (entry: ReturnType<typeof helpEntry>, role: 'cashier' | 'manager' | 'admin') =>
    helpFor([entry], role, today).length;

  it('serves published POS texts only', () => {
    expect(read(helpEntry(), 'cashier')).toBe(1);
    for (const status of ['draft', 'in_review', 'approved', 'superseded', 'withdrawn', 'sample']) {
      expect(read(helpEntry({ status }), 'cashier')).toBe(0);
    }
    expect(read(helpEntry({ surface: 'admin_console' }), 'cashier')).toBe(0);
  });

  it('filters by audience; managers and admins also read the cashier texts', () => {
    const forManagers = helpEntry({ audience: ['store_manager'] });

    expect(read(forManagers, 'cashier')).toBe(0);
    expect(read(forManagers, 'manager')).toBe(1);
    expect(read(helpEntry(), 'manager')).toBe(1);
    expect(read(helpEntry(), 'admin')).toBe(1);
    expect(helpFor([helpEntry()], undefined, today)).toEqual([]);
  });

  it('withholds a critical text after its expiry date, or without one', () => {
    const critical = (expiresAt?: string) =>
      helpEntry({ class: 'critical', ...(expiresAt === undefined ? {} : { expiresAt }) });

    expect(read(critical(today), 'cashier')).toBe(1);
    expect(read(critical('2027-01-09'), 'cashier')).toBe(0);
    expect(read(critical(), 'cashier')).toBe(0);
  });

  it('writes a local date as the corpus does', () => {
    expect(isoDate(new Date(2027, 0, 5, 23, 59))).toBe('2027-01-05');
  });
});

describe('searchHelp', () => {
  const entries = [helpEntry()];

  it.each(['', 'cash', 'CHANGE customer', 'النقدي', 'الاجمالي', 'الإِجْمَالي'])(
    'finds the entry for %j',
    (query) => {
      expect(searchHelp(entries, query)).toHaveLength(1);
    },
  );

  it('needs every word', () => {
    expect(searchHelp(entries, 'cash voucher')).toEqual([]);
  });

  it('folds ta marbuta and alef maqsura', () => {
    expect(normalizeSearch('فاتورة مستوى')).toBe('فاتوره مستوي');
  });
});
