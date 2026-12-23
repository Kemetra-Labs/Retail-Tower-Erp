import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  RTV_20_PRICING_REPIN_BRANCH,
  RTV_20_PRICING_REPIN_EXEMPT_FILES,
  isRtv20PricingRepinExemptFile,
} from './source-scope-guard.const';

/**
 * RTV-20 B4 — the exemption that lets the repin to 73bfd9765 (adds `pricing/pos-pricing.yaml`)
 * regenerate `src/shared/api-types.ts` is narrow: one file, one branch.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRANCH = 'claude/pos-pricing-stream';
const FILE = 'src/shared/api-types.ts';

describe('source-scope guard — RTV-20 repin exemption is narrow', () => {
  it('exempts exactly one file on exactly one branch', () => {
    expect([...RTV_20_PRICING_REPIN_EXEMPT_FILES]).toEqual([FILE]);
    expect(RTV_20_PRICING_REPIN_BRANCH).toBe(BRANCH);
    expect(isRtv20PricingRepinExemptFile(BRANCH, FILE)).toBe(true);
  });

  it.each([
    'scripts/codegen-api.ts',
    'scripts/openapi-snapshot.json',
    'src/shared/api-types.ts.orig',
    'src/main/pairing/service.ts',
    'src/main/secrets/store.ts',
    '.github/workflows/ci.yml',
  ])('does not allow %s on the repin branch', (file) => {
    expect(isRtv20PricingRepinExemptFile(BRANCH, file)).toBe(false);
  });

  it.each([
    'main',
    'claude/pos-pricing-stream-preflight',
    'claude/pos-pricing-stream/extra',
    'claude/project-thread-qxm052',
    'claude/project-thread-fm6n5m',
    'claude/project-thread',
    'rt-1622-pos-admission-ended',
    'claude/pos-pricing-clock-store',
    '',
  ])('does not allow the file on branch %j', (branch) => {
    expect(isRtv20PricingRepinExemptFile(branch, FILE)).toBe(false);
  });

  it('the guard consults the exemption exactly once, as a filter on the violations', () => {
    const guard = readFileSync(path.join(HERE, 'source-scope-guard.test.ts'), 'utf8');
    expect(guard.match(/isRtv20PricingRepinExemptFile/g)).toHaveLength(2); // import + use
    expect(guard).toMatch(
      /!isRt1836LostDemandRepinExemptFile\(currentBranch, file\) &&\s*!isRtv20PricingRepinExemptFile\(currentBranch, file\)/,
    );
  });
});
