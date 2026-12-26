/**
 * RTV-166 (`0088_store_receipt_details_cache`, [GATED: migration]) — one new table, shipped empty, at most
 * one row, never holding a blank field.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import {
  cloneMigratedDb,
  initMigratedDbTemplate,
} from '../../db/__tests__/__helpers__/migrated-db.js';

beforeAll(async () => {
  await initMigratedDbTemplate();
});

const INSERT = `INSERT INTO store_receipt_details_cache (id, tenant_id, branch_id, revision_id,
  branch_name, branch_address, tax_registration_id, etag, fetched_at)
  VALUES (?, 't', 'b', '0190f5a2-7b3c-7d4e-8f90-a1b2c3d4e5f6', ?, 'address', 'trn', NULL, 'now')`;

describe('0088 store receipt details cache', () => {
  it('ships empty and holds one row with no blank name', () => {
    const db = cloneMigratedDb();
    expect(db.exec('SELECT COUNT(*) FROM store_receipt_details_cache')[0]?.values).toEqual([[0]]);
    db.run(INSERT, [1, 'name']);
    expect(() => db.run(INSERT, [2, 'name'])).toThrow(/CHECK/);
    expect(() => db.run('UPDATE store_receipt_details_cache SET branch_name = ?', [''])).toThrow(
      /CHECK/,
    );
    db.close();
  });
});
