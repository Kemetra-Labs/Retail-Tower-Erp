import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  RTV_101_VOID_CASH_REPIN_BRANCH,
  RTV_101_VOID_CASH_REPIN_EXEMPT_FILES,
  isRtv101VoidCashRepinExemptFile,
} from './source-scope-guard.const';

/**
 * RTV-101 — the exemption that lets the repin to `closeShift` 1.8 regenerate
 * `src/shared/api-types.ts` is narrow: one file, one branch.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRANCH = 'claude/project-thread-j5f2pr';
const FILE = 'src/shared/api-types.ts';

describe('source-scope guard — RTV-101 repin exemption is narrow', () => {
  it('exempts exactly one file on exactly one branch', () => {
    expect([...RTV_101_VOID_CASH_REPIN_EXEMPT_FILES]).toEqual([FILE]);
    expect(RTV_101_VOID_CASH_REPIN_BRANCH).toBe(BRANCH);
    expect(isRtv101VoidCashRepinExemptFile(BRANCH, FILE)).toBe(true);
  });

  it.each([
    'scripts/codegen-api.ts',
    'scripts/openapi-snapshot.json',
    'src/shared/api-types.ts.orig',
    'src/main/pairing/service.ts',
    'src/main/secrets/store.ts',
    '.github/workflows/ci.yml',
  ])('does not allow %s on the repin branch', (file) => {
    expect(isRtv101VoidCashRepinExemptFile(BRANCH, file)).toBe(false);
  });

  it.each([
    'main',
    'claude/project-thread-j5f2pr-preflight',
    'claude/project-thread-j5f2pr/extra',
    'claude/project-thread-qxm052',
    'claude/project-thread-fm6n5m',
    'claude/project-thread',
    'rt-1622-pos-admission-ended',
    'claude/pos-pricing-stream',
    '',
  ])('does not allow the file on branch %j', (branch) => {
    expect(isRtv101VoidCashRepinExemptFile(branch, FILE)).toBe(false);
  });

  it('the guard consults the exemption exactly once, as a filter on the violations', () => {
    const guard = readFileSync(path.join(HERE, 'source-scope-guard.test.ts'), 'utf8');
    expect(guard.match(/isRtv101VoidCashRepinExemptFile/g)).toHaveLength(2); // import + use
    expect(guard).toMatch(
      /!isRtv20PricingRepinExemptFile\(currentBranch, file\) &&\s*!isRtv101VoidCashRepinExemptFile\(currentBranch, file\)/,
    );
  });
});
