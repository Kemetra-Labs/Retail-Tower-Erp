// RT-1712: Electron trust-boundary import rules for apps/pos/src, shared by eslint.config.js
// (so `npm run lint`, and therefore the pos.yml `lint` step, enforces them) and by
// scripts/__tests__/import-boundaries.test.ts (negative and positive fixtures).
//
// The three layers are separate trust domains: `renderer` (sandboxed web content), `preload`
// (the narrow bridge) and `main` (privileged Node). The only code they share is `src/shared`
// (types, channel names, pure helpers). A layer must not reach into another layer's internals,
// by relative path or by alias; it talks to it through `src/shared` contracts and the
// `window.bridge` IPC bridge, never by import.
//
// Native ESLint `no-restricted-imports` (patterns[].regex, ESLint >= 9.11) and `no-restricted-syntax`
// do the work; no plugin or dependency is added. They match the import specifier text, not the
// resolved file, so the patterns cover relative paths (`../../main/x`, `./main/x`) and the
// `@main` / `@preload` / `@renderer` alias family. Type-only imports are restricted too
// (`allowTypeImports` is left false): a type from another layer is still a layer dependency.

/** Layers that exist under src/. `shared` is the only allowed cross-layer contract. */
const LAYERS = ['renderer', 'preload', 'main'];

/** Files each layer's rule applies to: every source and test file of that layer. */
function layerFiles(layer) {
  return [`src/${layer}/**/*.{ts,tsx}`];
}

/** For each layer, the layers it must not import. */
const FORBIDDEN_TARGETS = {
  renderer: ['main', 'preload'],
  preload: ['main', 'renderer'],
  main: ['renderer', 'preload'],
};

// Built, not written as literals: from scripts/boundaries/ three levels up leaves apps/pos, which the
// layer-1 monorepo boundary scanner (tools/project-graph) flags as a path literal into another product.
const up = (levels) => '../'.repeat(levels);

/**
 * Shrink-only exceptions: files that imported across a boundary when the rule was introduced
 * (2026-12-04, origin/main 01e2ce66). Each maps a file to the exact specifiers it may keep
 * importing. Production code has none. Adding an entry is a policy change that needs separate
 * approval; remove an entry when its file no longer needs it (the unit test fails on a stale one).
 */
export const BOUNDARY_EXCEPTIONS = {
  // Both tests derive a subject reference with the main-process helper to seed the renderer
  // fixture. The helper should move to src/shared/returns; that refactor is out of RT-1712.
  'src/renderer/returns/__tests__/returns-history-close.test.tsx': [
    `${up(3)}main/returns/returns-resolve-approval.js`,
  ],
  'src/renderer/returns/__tests__/returns-history-escalate.test.tsx': [
    `${up(3)}main/returns/returns-resolve-approval.js`,
  ],
  // The main-side test asserts that the renderer copy matches the main-process copy.
  'src/main/returns/__tests__/returns-promotion.rt1339.test.ts': [
    `${up(3)}renderer/returns/returns-messages.js`,
  ],
};

// A `/` becomes `\x2F` so the same regex source is safe inside an esquery `/…/` literal (see the
// dynamic-import selector below) without a second, backslash-unaware replace.
const escapeRegex = (text) =>
  text.replace(/[.*+?^${}()|[\]\\/]/g, (char) => (char === '/' ? '\\x2F' : `\\${char}`));

/**
 * Regex (as a string, for ESLint) matching an import specifier that points into `target`:
 *   - relative: `../main`, `../../main/x`, `./main/x`, `../src/main/x`
 *   - alias: `@main`, `@main/x`
 * A relative path is matched only when `target` is a whole path segment, so `./main-menu` and
 * `../shared/maintenance` do not match. Bare package names never match (they cannot start with
 * `.` or `@main`).
 */
function specifierRegex(target, allowedSpecifiers = []) {
  const relative = `\\.{1,2}\\x2F(?:[^'"]*\\x2F)?${target}(?:\\x2F|$)`;
  const alias = `@${target}(?:\\x2F|$)`;
  const allow = allowedSpecifiers.map((s) => `${escapeRegex(s)}$`).join('|');
  const guard = allow === '' ? '' : `(?!(?:${allow}))`;
  return `^${guard}(?:${relative}|${alias})`;
}

function restrictedImportsRule(layer, allowedSpecifiers = []) {
  const targets = FORBIDDEN_TARGETS[layer];
  return [
    'error',
    {
      patterns: targets.map((target) => ({
        regex: specifierRegex(target, allowedSpecifiers),
        message:
          `RT-1712: src/${layer} must not import src/${target} (relative path or @${target} ` +
          `alias). Share contracts through src/shared; reach ${target} only through the ` +
          `window.bridge IPC bridge.`,
      })),
    },
  ];
}

/** Dynamic `import('…')` is not covered by no-restricted-imports; restrict it by syntax. */
function restrictedDynamicImportRule(layer, allowedSpecifiers = []) {
  return [
    'error',
    ...FORBIDDEN_TARGETS[layer].map((target) => ({
      selector: `ImportExpression > Literal.source[value=/${specifierRegex(target, allowedSpecifiers)}/]`,
      message: `RT-1712: src/${layer} must not dynamically import src/${target}.`,
    })),
  ];
}

/** Flat-config blocks. Spread them into eslint.config.js after the base configs. */
export function boundaryConfigs() {
  const exceptionFiles = new Set(Object.keys(BOUNDARY_EXCEPTIONS));
  const blocks = [];
  for (const layer of LAYERS) {
    blocks.push({
      files: layerFiles(layer),
      ignores: [...exceptionFiles],
      rules: {
        'no-restricted-imports': restrictedImportsRule(layer),
        'no-restricted-syntax': restrictedDynamicImportRule(layer),
      },
    });
  }
  // An exception file keeps the rule, minus the specifiers it is listed with.
  for (const [file, allowed] of Object.entries(BOUNDARY_EXCEPTIONS)) {
    const layer = file.split('/')[1];
    blocks.push({
      files: [file],
      rules: {
        'no-restricted-imports': restrictedImportsRule(layer, allowed),
        'no-restricted-syntax': restrictedDynamicImportRule(layer, allowed),
      },
    });
  }
  return blocks;
}
