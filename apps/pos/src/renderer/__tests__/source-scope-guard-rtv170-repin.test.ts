import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  RTV_170_TRANSFER_TENDER_REPIN_BRANCH,
  RTV_170_TRANSFER_TENDER_REPIN_EXEMPT_FILES,
  isRtv170TransferTenderRepinExemptFile,
} from './source-scope-guard.const';

/**
 * RTV-170 — the exemption that lets the repin to the wallet and InstaPay tenders regenerate
 * `src/shared/api-types.ts` is narrow: one file, one branch.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRANCH = 'claude/project-thread-j0wy1u';
const FILE = 'src/shared/api-types.ts';

describe('source-scope guard — RTV-170 repin exemption is narrow', () => {
  it('exempts exactly one file on exactly one branch', () => {
    expect([...RTV_170_TRANSFER_TENDER_REPIN_EXEMPT_FILES]).toEqual([FILE]);
    expect(RTV_170_TRANSFER_TENDER_REPIN_BRANCH).toBe(BRANCH);
    expect(isRtv170TransferTenderRepinExemptFile(BRANCH, FILE)).toBe(true);
  });

  it.each([
    'scripts/codegen-api.ts',
    'scripts/openapi-snapshot.json',
    'src/shared/api-types.ts.orig',
    'src/main/pairing/service.ts',
    'src/main/secrets/store.ts',
    '.github/workflows/ci.yml',
  ])('does not allow %s on the repin branch', (file) => {
    expect(isRtv170TransferTenderRepinExemptFile(BRANCH, file)).toBe(false);
  });

  it.each([
    'main',
    'claude/project-thread-j0wy1u-preflight',
    'claude/project-thread-j0wy1u/extra',
    'claude/project-thread-j5f2pr',
    'claude/project-thread-fm6n5m',
    'claude/project-thread',
    'rt-1622-pos-admission-ended',
    'claude/pos-pricing-stream',
    '',
  ])('does not allow the file on branch %j', (branch) => {
    expect(isRtv170TransferTenderRepinExemptFile(branch, FILE)).toBe(false);
  });

  it('the guard consults the exemption exactly once, as a filter on the violations', () => {
    const guard = readFileSync(path.join(HERE, 'source-scope-guard.test.ts'), 'utf8');
    expect(guard.match(/isRtv170TransferTenderRepinExemptFile/g)).toHaveLength(2); // import + use
    expect(guard).toMatch(
      /!isRtv166ReceiptDetailsRepinExemptFile\(currentBranch, file\) &&\s*!isRtv170TransferTenderRepinExemptFile\(currentBranch, file\)/,
    );
  });
});
