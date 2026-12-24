// RTV-94: the till ships the published POS help entries, never a draft. This check reads both
// the corpus and the POS bundle, so it is repo-wide and lives here, not inside apps/pos.
// Regenerate with: python .github/scripts/help_corpus.py bundle --repo .
//   --out apps/pos/src/renderer/help/bundle, then update the pinned hash in help-bundle.ts.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);
const corpus = new URL('docs/help-corpus/entries/pos/', root);
const bundle = new URL('apps/pos/src/renderer/help/bundle/entries.json', root);

test('the till help bundle holds exactly the published POS entries', () => {
  const published = readdirSync(corpus)
    .map((file) => readFileSync(new URL(file, corpus), 'utf8'))
    .filter((yaml) => /^status: *published\b/m.test(yaml))
    .map((yaml) => /^contentSha256: *"?([0-9a-f]{64})/m.exec(yaml)?.[1])
    .sort();
  const bundled = JSON.parse(readFileSync(bundle, 'utf8')).entries.filter((e) => e.surface === 'pos');

  assert.ok(bundled.every((e) => e.status === 'published'));
  assert.deepEqual(bundled.map((e) => e.contentSha256).sort(), published);
});
