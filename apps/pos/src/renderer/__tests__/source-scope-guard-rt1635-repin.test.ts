import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  RT_1635_UNSETTLED_QUEUES_REPIN_BRANCH,
  RT_1635_UNSETTLED_QUEUES_REPIN_EXEMPT_FILES,
  isRt1635UnsettledQueuesRepinExemptFile,
} from './source-scope-guard.const';

/**
 * RT-1635 — the exemption that lets the repin to 5fc94e09f (#960, `void_queue` / `return_queue`)
 * regenerate `src/shared/api-types.ts` is narrow: one file, one branch.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRANCH = 'claude/project-thread-h07umo';
const FILE = 'src/shared/api-types.ts';

describe('source-scope guard — RT-1635 repin exemption is narrow', () => {
  it('exempts exactly one file on exactly one branch', () => {
    expect([...RT_1635_UNSETTLED_QUEUES_REPIN_EXEMPT_FILES]).toEqual([FILE]);
    expect(RT_1635_UNSETTLED_QUEUES_REPIN_BRANCH).toBe(BRANCH);
    expect(isRt1635UnsettledQueuesRepinExemptFile(BRANCH, FILE)).toBe(true);
  });

  it.each([
    'scripts/codegen-api.ts',
    'scripts/openapi-snapshot.json',
    'src/shared/api-types.ts.orig',
    'src/main/pairing/service.ts',
    'src/main/secrets/store.ts',
    '.github/workflows/ci.yml',
  ])('does not allow %s on the repin branch', (file) => {
    expect(isRt1635UnsettledQueuesRepinExemptFile(BRANCH, file)).toBe(false);
  });

  it.each([
    'main',
    'claude/project-thread-h07umo-preflight',
    'claude/project-thread-h07umo/extra',
    'claude/project-thread',
    'rt-1622-pos-admission-ended',
    '',
  ])('does not allow the file on branch %j', (branch) => {
    expect(isRt1635UnsettledQueuesRepinExemptFile(branch, FILE)).toBe(false);
  });

  it('the guard consults the exemption exactly once, as a filter on the violations', () => {
    const guard = readFileSync(path.join(HERE, 'source-scope-guard.test.ts'), 'utf8');
    expect(guard.match(/isRt1635UnsettledQueuesRepinExemptFile/g)).toHaveLength(2); // import + use
    expect(guard).toMatch(
      /!isRt1622AdmissionEndedRepinExemptFile\(currentBranch, file\) &&\s*!isRt1635UnsettledQueuesRepinExemptFile\(currentBranch, file\)/,
    );
  });
});
