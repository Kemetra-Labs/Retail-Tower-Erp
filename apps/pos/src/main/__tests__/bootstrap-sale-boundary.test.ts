import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

/**
 * RT-113 P2 (Codex P1, PR #535 comment 4179617256) — the composition root
 * wires the ONE sale-boundary choke point.
 *
 * `sale-boundary-guard.test.ts` proves the wrapper re-checks after every sale
 * call; this static guard proves `src/main/index.ts` actually uses it: the IPC
 * surface every sale handler registers on is wrapped, and the re-check is bound
 * to the cashier admission keeper. (Importing `index.ts` needs the Electron
 * globals, so this is a source check, like `bootstrap-wires-operator.test.ts`.)
 */

const INDEX_PATH = resolve(__dirname, '../index.ts');
// RT-1219: the cart and payments registrations moved to `bootstrap/payments-cart.ts`.
const PAYMENTS_CART_PATH = resolve(__dirname, '../bootstrap/payments-cart.ts');
// RT-309 (RT-893): the keeper composition moved to `bootstrap/cashier-admission-keeper.ts`.
const KEEPER_PATH = resolve(__dirname, '../bootstrap/cashier-admission-keeper.ts');

describe('main/index.ts wires the sale-boundary choke point (RT-113 P2)', () => {
  const source = readFileSync(INDEX_PATH, 'utf-8');

  it('imports createSaleBoundaryIpcMain', () => {
    expect(source).toMatch(
      /import\s+\{\s*createSaleBoundaryIpcMain\s*\}\s+from\s+'\.\/ipc\/sale-boundary-guard\.js'/,
    );
  });

  it('the guarded IPC surface is wrapped by the choke point', () => {
    expect(source).toMatch(/const guardedIpcMain = createSaleBoundaryIpcMain\(/);
  });

  it('the choke point re-checks through the cashier admission keeper', () => {
    // index.ts hands its probe to the keeper's bootstrap module, which binds it.
    expect(source).toMatch(
      /const cashierAdmissionKeeper = registerCashierAdmissionKeeper\(\{[^}]*\bsaleBoundaryProbe,/,
    );
    const keeper = readFileSync(KEEPER_PATH, 'utf-8');
    expect(keeper).toMatch(
      /deps\.saleBoundaryProbe\.recheck = \(\) => \{\s*keeper\.recheckSafePoint\(\);\s*\}/,
    );
  });

  it('review (024f07c) item 2 — the keeper ends a latched session on the REAL safe-point probe', () => {
    const keeper = readFileSync(KEEPER_PATH, 'utf-8');
    expect(keeper).toMatch(
      /import\s+\{[^}]*\bcreateSafePointProbe\b[^}]*\}\s+from\s+'\.\.\/operator\/lock-state-reader\.js'/,
    );
    expect(keeper).toMatch(/isAtSafePoint: createSafePointProbe\(\{/);
  });

  it('the cart and payments/tender handlers register on the guarded surface', () => {
    const moved = readFileSync(PAYMENTS_CART_PATH, 'utf-8');
    expect(moved).toMatch(/registerCartHandlers\(guardedIpcMain,/);
    expect(moved).toMatch(/registerPaymentsHandlers\(guardedIpcMain,/);
    // The module's `guardedIpcMain` is the one index.ts hands it.
    const deps = /const paymentsCartDeps = \{[^}]*\};/.exec(source)?.[0] ?? '';
    expect(deps).toMatch(/^\s*guardedIpcMain,$/m);
    expect(source).toMatch(/registerCart\(paymentsCartDeps\)/);
    expect(source).toMatch(
      /registerPayments\(\{ \.\.\.paymentsCartDeps, workerRegistry \}, paymentsCore\)/,
    );
  });
});
