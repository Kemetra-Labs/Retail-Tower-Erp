import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  RT_454_TRACKED_SELLING_REPIN_BRANCH,
  RT_454_TRACKED_SELLING_REPIN_EXEMPT_FILES,
  isRt454TrackedSellingRepinExemptFile,
} from './source-scope-guard.const';

/**
 * RT-454 S1 — the exemption that lets the repin to 1a4c3e4f5 (#965, adds tracked-lines and the
 * inventory-safety feed) regenerate `src/shared/api-types.ts` is narrow: one file, one branch.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRANCH = 'claude/project-thread-qxm052';
const FILE = 'src/shared/api-types.ts';

describe('source-scope guard — RT-454 repin exemption is narrow', () => {
  it('exempts exactly one file on exactly one branch', () => {
    expect([...RT_454_TRACKED_SELLING_REPIN_EXEMPT_FILES]).toEqual([FILE]);
    expect(RT_454_TRACKED_SELLING_REPIN_BRANCH).toBe(BRANCH);
    expect(isRt454TrackedSellingRepinExemptFile(BRANCH, FILE)).toBe(true);
  });

  it.each([
    'scripts/codegen-api.ts',
    'scripts/openapi-snapshot.json',
    'src/shared/api-types.ts.orig',
    'src/main/pairing/service.ts',
    'src/main/secrets/store.ts',
    '.github/workflows/ci.yml',
  ])('does not allow %s on the repin branch', (file) => {
    expect(isRt454TrackedSellingRepinExemptFile(BRANCH, file)).toBe(false);
  });

  it.each([
    'main',
    'claude/project-thread-qxm052-preflight',
    'claude/project-thread-qxm052/extra',
    'claude/project-thread-fm6n5m',
    'claude/project-thread',
    'rt-1622-pos-admission-ended',
    'claude/project-thread-h07umo',
    '',
  ])('does not allow the file on branch %j', (branch) => {
    expect(isRt454TrackedSellingRepinExemptFile(branch, FILE)).toBe(false);
  });

  it('the guard consults the exemption exactly once, as a filter on the violations', () => {
    const guard = readFileSync(path.join(HERE, 'source-scope-guard.test.ts'), 'utf8');
    expect(guard.match(/isRt454TrackedSellingRepinExemptFile/g)).toHaveLength(2); // import + use
    expect(guard).toMatch(
      /!isRt1636DeviceSeqRepinExemptFile\(currentBranch, file\) &&\s*!isRt454TrackedSellingRepinExemptFile\(currentBranch, file\)/,
    );
  });
});
