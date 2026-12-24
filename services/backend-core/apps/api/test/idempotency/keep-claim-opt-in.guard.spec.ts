/**
 * RTV-76 guard: the routes that keep their idempotency claim when the outcome of COMMIT is unknown
 * (`keepClaimOnUnknownCommit`). Each one records stock or money and cannot recognise its own first run, so a second run
 * would apply twice; a resend answers 425 instead. A route that finds its own first run must stay out: there a resend
 * answers with the first result. Adding or removing a route changes this list, on purpose.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { Reflector } from '@nestjs/core';

import { IDEMPOTENT_OPTIONS_KEY, type IdempotentOptions } from '../../src/idempotency/idempotent.decorator';
import { InventoryController } from '../../src/inventory/inventory.controller';
import { WriteOffApprovalsController } from '../../src/inventory/write-off-approvals/write-off-approvals.controller';
import { PurchasingController } from '../../src/purchasing/purchasing.controller';

const SRC = resolve(__dirname, '..', '..', 'src');

const KEEPING: ReadonlyArray<readonly [string, object]> = [
  ['manual movement', InventoryController.prototype.createStockMovement],
  ['immediate count', InventoryController.prototype.recordStockCount],
  ['write-off request', WriteOffApprovalsController.prototype.createWriteOffRequest],
  ['goods receipt', PurchasingController.prototype.consoleCreateGoodsReceipt],
  ['supplier payment', PurchasingController.prototype.consoleCreateSupplierPayment],
  ['supplier return', PurchasingController.prototype.consoleCreateSupplierReturn],
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

describe('RTV-76 — the routes that keep the claim when the outcome of COMMIT is unknown', () => {
  it.each(KEEPING)('%s keeps it', (_name, handler) => {
    const options = new Reflector().get<IdempotentOptions | undefined>(IDEMPOTENT_OPTIONS_KEY, handler as () => unknown);
    expect(options?.keepClaimOnUnknownCommit).toBe(true);
  });

  it('no other route does', () => {
    // Every mention outside the idempotency module itself, however it is written.
    const outside = sourceFiles(SRC).filter((path) => !path.startsWith(join(SRC, 'idempotency')));
    const uses = outside.flatMap((path) => readFileSync(path, 'utf8').match(/keepClaimOnUnknownCommit/g) ?? []);
    expect(uses).toHaveLength(KEEPING.length);
  });
});
