import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  RT_1636_DEVICE_SEQ_REPIN_BRANCH,
  RT_1636_DEVICE_SEQ_REPIN_EXEMPT_FILES,
  isRt1636DeviceSeqRepinExemptFile,
} from './source-scope-guard.const';

/**
 * RT-1636 — the exemption that lets the repin to af6076348 (#963, `device_seq` / `deviceSeq`)
 * regenerate `src/shared/api-types.ts` is narrow: one file, one branch.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRANCH = 'claude/project-thread-fm6n5m';
const FILE = 'src/shared/api-types.ts';

describe('source-scope guard — RT-1636 repin exemption is narrow', () => {
  it('exempts exactly one file on exactly one branch', () => {
    expect([...RT_1636_DEVICE_SEQ_REPIN_EXEMPT_FILES]).toEqual([FILE]);
    expect(RT_1636_DEVICE_SEQ_REPIN_BRANCH).toBe(BRANCH);
    expect(isRt1636DeviceSeqRepinExemptFile(BRANCH, FILE)).toBe(true);
  });

  it.each([
    'scripts/codegen-api.ts',
    'scripts/openapi-snapshot.json',
    'src/shared/api-types.ts.orig',
    'src/main/pairing/service.ts',
    'src/main/secrets/store.ts',
    '.github/workflows/ci.yml',
  ])('does not allow %s on the repin branch', (file) => {
    expect(isRt1636DeviceSeqRepinExemptFile(BRANCH, file)).toBe(false);
  });

  it.each([
    'main',
    'claude/project-thread-fm6n5m-preflight',
    'claude/project-thread-fm6n5m/extra',
    'claude/project-thread',
    'rt-1622-pos-admission-ended',
    'claude/project-thread-h07umo',
    '',
  ])('does not allow the file on branch %j', (branch) => {
    expect(isRt1636DeviceSeqRepinExemptFile(branch, FILE)).toBe(false);
  });

  it('the guard consults the exemption exactly once, as a filter on the violations', () => {
    const guard = readFileSync(path.join(HERE, 'source-scope-guard.test.ts'), 'utf8');
    expect(guard.match(/isRt1636DeviceSeqRepinExemptFile/g)).toHaveLength(2); // import + use
    expect(guard).toMatch(
      /!isRt1635UnsettledQueuesRepinExemptFile\(currentBranch, file\) &&\s*!isRt1636DeviceSeqRepinExemptFile\(currentBranch, file\)/,
    );
  });
});
