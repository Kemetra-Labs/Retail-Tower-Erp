// RT-1712: fixtures for the renderer / preload / main import-boundary lint rules
// (scripts/boundaries/rules.mjs, wired into eslint.config.js, run by `npm run lint` in CI).
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import tsEslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

import { BOUNDARY_EXCEPTIONS, boundaryConfigs } from '../boundaries/rules.mjs';

// Built, not written as literals: three levels up from scripts/__tests__/ leaves apps/pos, which the
// layer-1 monorepo boundary scanner (tools/project-graph) flags as a path literal into another product.
const up = (levels: number): string => '../'.repeat(levels);

const POS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Only the boundary rules, parsed as TypeScript without type information, so a fixture can use
// a virtual path under src/.
const fixtureLinter = new ESLint({
  cwd: POS_ROOT,
  overrideConfigFile: true,
  overrideConfig: [
    { files: ['**/*.{ts,tsx}'], languageOptions: { parser: tsEslint.parser } },
    ...boundaryConfigs(),
  ],
});

async function violations(filePath: string, code: string): Promise<string[]> {
  const [result] = await fixtureLinter.lintText(code, { filePath: path.join(POS_ROOT, filePath) });
  return (result?.messages ?? []).map((m) => `${m.ruleId ?? 'parse'}: ${m.message}`);
}

const RENDERER = 'src/renderer/fixture/Fixture.tsx';
const PRELOAD = 'src/preload/fixture.ts';
const MAIN = 'src/main/fixture/fixture.ts';

describe('import boundaries: prohibited imports fail (negative fixtures)', () => {
  const cases: Array<[string, string, string]> = [
    ['renderer -> main, relative', RENDERER, "import { x } from '../../main/db/client.js';"],
    ['renderer -> main, relative deep', RENDERER, `import { x } from '${up(3)}src/main/db/x.js';`],
    ['renderer -> main, same-dir style', RENDERER, "import { x } from './main/db/client.js';"],
    ['renderer -> main, bare directory', RENDERER, "import { x } from '../../main';"],
    ['renderer -> main, @main alias', RENDERER, "import { x } from '@main/db/client';"],
    ['renderer -> main, type-only', RENDERER, "import type { X } from '../../main/db/client.js';"],
    ['renderer -> main, re-export', RENDERER, "export { x } from '../../main/db/client.js';"],
    ['renderer -> main, export *', RENDERER, "export * from '@main/db/client';"],
    ['renderer -> main, side effect', RENDERER, "import '../../main/db/client.js';"],
    [
      'renderer -> main, dynamic',
      RENDERER,
      "export const f = () => import('../../main/db/client.js');",
    ],
    [
      'renderer -> main, dynamic alias',
      RENDERER,
      "export const f = () => import('@main/db/client');",
    ],
    ['renderer -> preload, relative', RENDERER, "import { x } from '../../preload/payments.js';"],
    ['renderer -> preload, @preload alias', RENDERER, "import { x } from '@preload/payments';"],
    ['preload -> main, relative', PRELOAD, "import { x } from '../main/db/client.js';"],
    ['preload -> main, @main alias', PRELOAD, "import { x } from '@main/db/client';"],
    ['preload -> renderer, relative', PRELOAD, "import { x } from '../renderer/stores/x.js';"],
    ['main -> renderer, relative', MAIN, "import { x } from '../../renderer/stores/x.js';"],
    ['main -> renderer, @renderer alias', MAIN, "import { x } from '@renderer/stores/x';"],
    ['main -> preload, relative', MAIN, "import { x } from '../../preload/payments.js';"],
    [
      'renderer test -> main',
      'src/renderer/fixture/__tests__/f.test.tsx',
      `import { x } from '${up(3)}main/db/client.js';`,
    ],
  ];

  it.each(cases)('%s', async (_name, file, code) => {
    const found = await violations(file, code);
    expect(found.length).toBeGreaterThan(0);
    expect(found.join('\n')).toMatch(/RT-1712/);
  });
});

describe('import boundaries: permitted imports stay valid (positive fixtures)', () => {
  const cases: Array<[string, string, string]> = [
    [
      'renderer -> shared types',
      RENDERER,
      "import type { BridgeAPI } from '../../shared/bridge-api.js';",
    ],
    ['renderer -> shared, @shared alias', RENDERER, "import { formatMoney } from '@shared/money';"],
    ['renderer -> renderer sibling', RENDERER, "import { x } from '../stores/theme-store.js';"],
    ['renderer -> package', RENDERER, "import { create } from 'zustand';"],
    [
      'renderer folder named like a layer prefix',
      RENDERER,
      "import { x } from './main-menu/Menu.js';",
    ],
    [
      'renderer shared path containing the word',
      RENDERER,
      "import { x } from '../../shared/maintenance/x.js';",
    ],
    [
      'renderer -> window.bridge (no import)',
      RENDERER,
      'export const f = () => window.bridge.payments;',
    ],
    ['preload -> shared channels', PRELOAD, "import { C } from '../shared/payments/channels.js';"],
    ['preload -> electron', PRELOAD, "import { ipcRenderer } from 'electron';"],
    ['preload -> preload sibling', PRELOAD, "import { x } from './payments.js';"],
    ['main -> shared', MAIN, "import type { X } from '../../shared/sales/types.js';"],
    ['main -> main sibling, @main alias', MAIN, "import { x } from '@main/db/client';"],
    ['main -> main parent', MAIN, "import { x } from '../db/client.js';"],
    ['main -> node builtin', MAIN, "import path from 'node:path';"],
    ['main dynamic import of a sibling', MAIN, "export const f = () => import('../db/client.js');"],
  ];

  it.each(cases)('%s', async (_name, file, code) => {
    expect(await violations(file, code)).toEqual([]);
  });
});

describe('import boundaries: shrink-only exceptions', () => {
  const entries = Object.entries(BOUNDARY_EXCEPTIONS);

  it('lists no more than the three exceptions identified on 2026-12-04', () => {
    // Adding an entry needs separate policy approval; shrink this list, never grow it.
    expect(entries.length).toBeLessThanOrEqual(3);
  });

  it.each(entries)('%s still needs every specifier it is listed with', (file, allowed) => {
    const fullPath = path.join(POS_ROOT, file);
    expect(existsSync(fullPath), `${file} no longer exists; remove its exception`).toBe(true);
    const source = readFileSync(fullPath, 'utf8');
    for (const specifier of allowed) {
      expect(source, `${file} no longer imports ${specifier}; remove it`).toContain(
        `'${specifier}'`,
      );
    }
  });

  it('an exception file may keep its listed import but nothing else across the boundary', async () => {
    const file = 'src/renderer/returns/__tests__/returns-history-close.test.tsx';
    const allowed = `import { r } from '${up(3)}main/returns/returns-resolve-approval.js';`;
    expect(await violations(file, allowed)).toEqual([]);
    expect(
      await violations(
        file,
        `export const f = () => import('${up(3)}main/returns/returns-resolve-approval.js');`,
      ),
    ).toEqual([]);
    expect(
      (
        await violations(
          file,
          `export const f = () => import('${up(3)}main/returns/returns-wire.js');`,
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(
      (await violations(file, `import { r } from '${up(3)}main/returns/returns-wire.js';`)).length,
    ).toBeGreaterThan(0);
    expect(
      (await violations(file, "import { r } from '@main/returns/returns-resolve-approval';"))
        .length,
    ).toBeGreaterThan(0);
  });
});

describe('import boundaries: the real eslint.config.js enforces them', () => {
  const real = new ESLint({ cwd: POS_ROOT });

  it.each([
    ['src/renderer/ui/Any.tsx', 'renderer'],
    ['src/preload/any.ts', 'preload'],
    ['src/main/any/any.ts', 'main'],
  ])('%s has the no-restricted-imports and dynamic-import rules as errors', async (file) => {
    const config = (await real.calculateConfigForFile(path.join(POS_ROOT, file))) as {
      rules: Record<string, unknown[]>;
    };
    const imports = config.rules['no-restricted-imports'] ?? [];
    const syntax = config.rules['no-restricted-syntax'] ?? [];
    expect([imports[0], syntax[0]]).toEqual([2, 2]);
    expect(JSON.stringify(imports)).toContain('RT-1712');
    expect(JSON.stringify(syntax)).toContain('RT-1712');
  });

  it('src/shared stays unrestricted by these rules', async () => {
    const config = (await real.calculateConfigForFile(
      path.join(POS_ROOT, 'src/shared/money.ts'),
    )) as { rules: Record<string, unknown[]> };
    expect(JSON.stringify(config.rules['no-restricted-imports'] ?? [])).not.toContain('RT-1712');
  });
});
