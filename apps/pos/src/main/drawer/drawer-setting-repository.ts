/**
 * RTV-154 — "this till has a cash drawer" (migration 0086). One row at most; no row means no.
 * It belongs to this computer, not to a pairing or an operator.
 */
import type { DatabaseHandle } from '../db/client.js';

export interface DrawerSettingRepository {
  hasDrawer(): boolean;
  set(hasDrawer: boolean, meta: { updatedAt: string; operatorId: string }): void;
}

export function bindDrawerSettingRepository(db: DatabaseHandle): DrawerSettingRepository {
  return {
    hasDrawer() {
      const row = (
        db.prepare(`SELECT has_drawer FROM terminal_drawer_setting WHERE id = 1`) as {
          get(): { has_drawer: number } | undefined;
        }
      ).get();
      return row?.has_drawer === 1;
    },
    set(hasDrawer, meta) {
      (
        db.prepare(
          `INSERT INTO terminal_drawer_setting (id, has_drawer, updated_at, updated_by_operator_id)
           VALUES (1, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET
             has_drawer = excluded.has_drawer,
             updated_at = excluded.updated_at,
             updated_by_operator_id = excluded.updated_by_operator_id`,
        ) as { run(...params: unknown[]): unknown }
      ).run(hasDrawer ? 1 : 0, meta.updatedAt, meta.operatorId);
    },
  };
}
