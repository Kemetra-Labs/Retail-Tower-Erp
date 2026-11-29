import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  RT_1622_ADMISSION_ENDED_REPIN_BRANCH,
  RT_1622_ADMISSION_ENDED_REPIN_EXEMPT_FILES,
  isRt1622AdmissionEndedRepinExemptFile,
} from './source-scope-guard.const';

/**
 * RT-1622 — the exemption that lets the repin to ecf050d59 (RT-1619, `error.admission_ended`)
 * regenerate `src/shared/api-types.ts` is narrow: one file, one branch.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRANCH = 'rt-1622-pos-admission-ended';
const FILE = 'src/shared/api-types.ts';

describe('source-scope guard — RT-1622 repin exemption is narrow', () => {
  it('exempts exactly one file on exactly one branch', () => {
    expect([...RT_1622_ADMISSION_ENDED_REPIN_EXEMPT_FILES]).toEqual([FILE]);
    expect(RT_1622_ADMISSION_ENDED_REPIN_BRANCH).toBe(BRANCH);
    expect(isRt1622AdmissionEndedRepinExemptFile(BRANCH, FILE)).toBe(true);
  });

  it.each([
    'scripts/codegen-api.ts',
    'scripts/openapi-snapshot.json',
    'src/shared/api-types.ts.orig',
    'src/main/pairing/service.ts',
    'src/main/secrets/store.ts',
    '.github/workflows/ci.yml',
  ])('does not allow %s on the repin branch', (file) => {
    expect(isRt1622AdmissionEndedRepinExemptFile(BRANCH, file)).toBe(false);
  });

  it.each([
    'main',
    'rt-1622-pos-admission-ended-preflight',
    'rt-1622-pos-admission-ended/extra',
    'rt-1622-pos-admission',
    'rt-1498-close-unknown-return',
    '',
  ])('does not allow the file on branch %j', (branch) => {
    expect(isRt1622AdmissionEndedRepinExemptFile(branch, FILE)).toBe(false);
  });

  it('the guard consults the exemption exactly once, as a filter on the violations', () => {
    const guard = readFileSync(path.join(HERE, 'source-scope-guard.test.ts'), 'utf8');
    expect(guard.match(/isRt1622AdmissionEndedRepinExemptFile/g)).toHaveLength(2); // import + use
    expect(guard).toMatch(
      /!isRt388VariancePolicyRepinExemptFile\(currentBranch, file\) &&\s*!isRt1622AdmissionEndedRepinExemptFile\(currentBranch, file\)/,
    );
  });
});
