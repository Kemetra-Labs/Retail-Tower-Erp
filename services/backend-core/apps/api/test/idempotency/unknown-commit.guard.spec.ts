/**
 * RTV-76 guard: the routes that keep their claim when the answer to COMMIT is lost. They record stock or money and cannot
 * recognise their own first run, so a second run would record it again.
 *
 * A new route that writes stock or money belongs here too, unless it finds its own first run (a state, a version, a unique
 * key). A route that does find it must stay out: there a retry answers with the first result, and a kept claim would answer
 * 425 for up to 72 hours instead. `unknown-commit.http.integration.spec.ts` proves each route of the list.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SRC = resolve(__dirname, '..', '..', 'src');

it('only the reviewed routes keep their claim', () => {
  const handlers = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.controller.ts'))
    .flatMap((path) => [...readFileSync(join(SRC, path), 'utf8').matchAll(/NO_SECOND_RUN\b[^;]*?\basync (\w+)\(/g)].map((match) => match[1]));
  expect(handlers.sort()).toEqual([
    'consoleCreateGoodsReceipt',
    'consoleCreateSupplierPayment',
    'consoleCreateSupplierReturn',
    'consoleRequestSupplierReturn',
    'createStockMovement',
    'createWriteOffRequest',
    'issue', // vouchers
    'recordShipmentTransferReceipt',
    'recordStockCount',
  ]);
});

it('no route sets the option by hand', () => {
  const byHand = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.controller.ts'))
    .filter((path) => readFileSync(join(SRC, path), 'utf8').includes('holdClaimOnUnknownCommit'));
  expect(byHand).toEqual([]);
});
