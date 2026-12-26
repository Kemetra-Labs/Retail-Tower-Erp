/**
 * 0199_sale_tender_transfer_methods (RTV-170): the four widened CHECKs. Each
 * keeps its name across up and down, so the probe reads the definitions.
 */
import type { MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0199_sale_tender_transfer_methods",
  probe: {
    measure: async (db) => [
      await db.count(
        `SELECT COUNT(*)::text AS count FROM pg_constraint
          WHERE conname IN ('sale_tenders_method_valid', 'sale_tenders_reference_card_only',
                            'sale_credit_reversal_tenders_method_valid',
                            'sale_credit_reversal_tenders_reference_card_only')
            AND pg_get_constraintdef(oid) LIKE '%''mobile_wallet''%''instapay''%'`,
      ),
    ],
    applied: ["4"],
    rolledBack: ["0"],
  },
};
