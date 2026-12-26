import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  RTV_166_RECEIPT_DETAILS_REPIN_BRANCH,
  RTV_166_RECEIPT_DETAILS_REPIN_EXEMPT_FILES,
  isRtv166ReceiptDetailsRepinExemptFile,
} from './source-scope-guard.const';

/**
 * RTV-166 — the exemption that lets the repin adding the receipt details contract regenerate
 * `src/shared/api-types.ts` is narrow: one file, one branch.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRANCH = 'claude/project-thread-9ez7e3';
const FILE = 'src/shared/api-types.ts';

describe('source-scope guard — RTV-166 repin exemption is narrow', () => {
  it('exempts exactly one file on exactly one branch', () => {
    expect([...RTV_166_RECEIPT_DETAILS_REPIN_EXEMPT_FILES]).toEqual([FILE]);
    expect(RTV_166_RECEIPT_DETAILS_REPIN_BRANCH).toBe(BRANCH);
    expect(isRtv166ReceiptDetailsRepinExemptFile(BRANCH, FILE)).toBe(true);
  });

  it.each([
    'scripts/codegen-api.ts',
    'scripts/openapi-snapshot.json',
    'src/shared/api-types.ts.orig',
    'src/main/pairing/service.ts',
    'src/main/secrets/store.ts',
    '.github/workflows/ci.yml',
  ])('does not allow %s on the repin branch', (file) => {
    expect(isRtv166ReceiptDetailsRepinExemptFile(BRANCH, file)).toBe(false);
  });

  it.each([
    'main',
    'claude/project-thread-9ez7e3-preflight',
    'claude/project-thread-9ez7e3/extra',
    'claude/project-thread-j5f2pr',
    'claude/project-thread-fm6n5m',
    'claude/project-thread',
    'rt-1622-pos-admission-ended',
    'claude/pos-pricing-stream',
    '',
  ])('does not allow the file on branch %j', (branch) => {
    expect(isRtv166ReceiptDetailsRepinExemptFile(branch, FILE)).toBe(false);
  });

  it('the guard consults the exemption exactly once, as a filter on the violations', () => {
    const guard = readFileSync(path.join(HERE, 'source-scope-guard.test.ts'), 'utf8');
    expect(guard.match(/isRtv166ReceiptDetailsRepinExemptFile/g)).toHaveLength(2); // import + use
    expect(guard).toMatch(
      /!isRtv101VoidCashRepinExemptFile\(currentBranch, file\) &&\s*!isRtv166ReceiptDetailsRepinExemptFile\(currentBranch, file\)/,
    );
  });
});
