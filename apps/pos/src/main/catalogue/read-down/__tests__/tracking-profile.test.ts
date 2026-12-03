import { beforeAll, describe, expect, it } from 'vitest';

import {
  freshCatalogueDb,
  handleFor,
  initCatalogueSql,
  seedProduct,
} from '../../__tests__/__helpers__/catalogue-fixture.js';
import { createCatalogueSyncStateRepo } from '../../catalogue-sync-state-repo.js';
import { createProductRepo } from '../../product-repo.js';
import { mapSellableRow, type SellableCatalogRow } from '../map-sellable-row.js';
import { createReadDownWriter } from '../read-down-writer.js';

/**
 * RT-454 S1 (RT-50 G7-1) — the till stores each product's Tracking Profile from the
 * catalogue read-down (`SellableCatalogRow.tracking`) and reads it back.
 *
 * Inert until a later slice: nothing here changes how a line sells. The rules pinned:
 *   • absent `tracking` → `none` (catalog/read-down.yaml: absent means untracked);
 *   • `expiry_required` is kept only with `batch`;
 *   • an unknown mode is a malformed row, never guessed as untracked;
 *   • the read is tenant-scoped and an unknown product is `null` (unknown, not `none`).
 */

beforeAll(async () => {
  await initCatalogueSql();
});

const TENANT = 'tenant-1';

function row(overrides: Partial<SellableCatalogRow> = {}): SellableCatalogRow {
  return {
    product_id: 'p-1',
    sku: 'SKU-AMOX-500',
    name: 'أموكسيسيلين ٥٠٠',
    aliases: ['6221000000099'],
    price: { amount: '42.50', currency_code: 'EGP' },
    tax_category: 'standard',
    active: true,
    row_cursor: 'cur-1',
    ...overrides,
  };
}

describe('mapSellableRow — Tracking Profile', () => {
  it('maps an absent profile to untracked', () => {
    const r = mapSellableRow(row());
    expect(r.ok && r.value.product).toMatchObject({ tracking_mode: 'none', expiry_required: 0 });
  });

  it('keeps a batch profile with its expiry flag', () => {
    const r = mapSellableRow(row({ tracking: { mode: 'batch', expiry_required: true } }));
    expect(r.ok && r.value.product).toMatchObject({ tracking_mode: 'batch', expiry_required: 1 });
  });

  it('stores serial as serial (selling it stays refused in a later slice)', () => {
    const r = mapSellableRow(row({ tracking: { mode: 'serial', expiry_required: false } }));
    expect(r.ok && r.value.product).toMatchObject({ tracking_mode: 'serial', expiry_required: 0 });
  });

  it('drops expiry_required when the mode is not batch', () => {
    const r = mapSellableRow(row({ tracking: { mode: 'none', expiry_required: true } }));
    expect(r.ok && r.value.product.expiry_required).toBe(0);
  });

  it.each([
    { name: 'a missing mode', tracking: { expiry_required: false } },
    { name: 'a null mode', tracking: { mode: null, expiry_required: false } },
  ])('rejects $name instead of treating it as untracked', ({ tracking }) => {
    const r = mapSellableRow(
      row({ tracking: tracking as unknown as NonNullable<SellableCatalogRow['tracking']> }),
    );
    expect(r.ok).toBe(false);
  });

  it.each([
    { name: 'a null profile', tracking: null },
    { name: 'a string profile', tracking: 'batch' },
  ])('rejects $name as a malformed row instead of throwing', ({ tracking }) => {
    const r = mapSellableRow(
      row({ tracking: tracking as unknown as NonNullable<SellableCatalogRow['tracking']> }),
    );
    expect(r).toEqual({ ok: false, reason: 'tracking_profile_invalid' });
  });

  it('rejects a non-boolean expiry_required instead of defaulting it', () => {
    const tracking = {
      mode: 'batch',
      expiry_required: 'yes',
    } as unknown as NonNullable<SellableCatalogRow['tracking']>;
    expect(mapSellableRow(row({ tracking }))).toEqual({
      ok: false,
      reason: 'tracking_expiry_required_invalid',
    });
  });

  it('rejects an unknown mode as malformed instead of treating it as untracked', () => {
    const r = mapSellableRow(row({ tracking: { mode: 'lot', expiry_required: false } }));
    expect(r).toEqual({ ok: false, reason: 'tracking_mode_unknown: mode="lot"' });
  });
});

describe('read-down writer + productRepo.trackingProfile', () => {
  it('promotes the profile into the live read model', () => {
    const db = freshCatalogueDb();
    const handle = handleFor(db);
    const writer = createReadDownWriter({
      db: handle,
      syncStateRepo: createCatalogueSyncStateRepo(handle),
    });

    const result = writer.run({
      tenantId: TENANT,
      branchId: 'branch-1',
      sourceSnapshotId: 'snap-1',
      now: '2026-12-02T23:00:00.000Z',
      rows: [
        row({ tracking: { mode: 'batch', expiry_required: true } }),
        row({ product_id: 'p-2', sku: 'SKU-PLAIN', aliases: [] }),
        row({
          product_id: 'p-3',
          sku: 'SKU-BAD',
          aliases: [],
          tracking: { mode: 'x', expiry_required: false },
        }),
      ],
    });

    expect(result.productsWritten).toBe(2);
    expect(result.recordsRejected).toBe(1);
    const repo = createProductRepo(handle);
    expect(repo.trackingProfile(TENANT, 'p-1')).toEqual({ mode: 'batch', expiry_required: true });
    expect(repo.trackingProfile(TENANT, 'p-2')).toEqual({ mode: 'none', expiry_required: false });
    expect(repo.trackingProfile(TENANT, 'p-3')).toBeNull();
    db.close();
  });

  it('defaults an existing row to untracked and is tenant-scoped', () => {
    const db = freshCatalogueDb();
    seedProduct(db, { product_id: 'p-1', tenant_id: TENANT });
    seedProduct(db, { product_id: 'p-9', tenant_id: 'tenant-OTHER', sku: 'SKU-9' });
    db.run(`UPDATE products SET tracking_mode = 'batch' WHERE product_id = 'p-9'`);
    const repo = createProductRepo(handleFor(db));
    expect(repo.trackingProfile(TENANT, 'p-1')).toEqual({ mode: 'none', expiry_required: false });
    expect(repo.trackingProfile(TENANT, 'p-9')).toBeNull();
    expect(repo.trackingProfile('tenant-OTHER', 'p-9')).toEqual({
      mode: 'batch',
      expiry_required: false,
    });
    db.close();
  });

  it('the schema refuses a mode outside none, batch and serial', () => {
    const db = freshCatalogueDb();
    seedProduct(db, { product_id: 'p-1', tenant_id: TENANT });
    expect(() => db.run(`UPDATE products SET tracking_mode = 'lot'`)).toThrow(/CHECK/);
    db.close();
  });
});
