/**
 * RTV-92 — a posting row closed without having failed (`closed_reason`, migration 0178), on a real PostgreSQL:
 *   - it is in no failure count and no repair list, and a real failure beside it still is;
 *   - a repair answers `still_failing` and changes nothing;
 *   - a late answer of the Connector never opens it and never changes why it was refused. A document the answer names is
 *     kept, and an answer that names another one is a contradiction;
 *   - the sale's posting state says it is from before the books started.
 *
 * Docker policy as posting-ack.spec: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { runWithTenantContext } from "@data-pulse-2/db";

import { MembershipRepository } from "../../../../src/context/membership.repository";
import {
  AckConflictError,
  ErpnextPostingService,
  type AckOutcomeInput,
} from "../../../../src/erp-sync/erpnext-posting/erpnext-posting.service";
import { PostingFeedReporter } from "../../../../src/erp-sync/erpnext-posting/posting-feed-reporter";
import { saleErpAdapter } from "../../../../src/erp-sync/erpnext-posting/sale-erp.adapter";
import { ErpnextReconciliationService } from "../../../../src/erp-sync/erpnext-reconciliation/erpnext-reconciliation.service";
import { ErpnextSyncOpsReadModelService } from "../../../../src/erp-sync/erpnext-sync-ops/erpnext-sync-ops.read-model.service";
import { usePostingStatusEnv } from "../__support__/posting-status-env";
import { POST_A_PENDING, POST_A_REVERSAL, POSTING_STATUS_FIXTURE_IDS } from "../__support__/seed-posting-status";

const pg = usePostingStatusEnv("posting-closed-rows.db.spec");
const TENANT = POSTING_STATUS_FIXTURE_IDS.tenantA;
const ACTOR = "0a000000-0000-7000-8000-0000009200a1";
const DOC = { doctype: "Sales Invoice", name: "ACC-SINV-0092" };

const context = {
  userId: ACTOR,
  tenantId: TENANT,
  storeId: null,
  isPlatformAdmin: false,
  source: "session" as const,
  storeAccess: { kind: "all" as const },
};
const scope = { tenantId: TENANT, context };

const COLUMNS = `status, rejection_category, rejection_message, closed_reason, reconciliation_document_ref, retry_count,
                 sequence::text AS sequence, updated_at`;

async function stored(id = POST_A_PENDING): Promise<Record<string, unknown>> {
  return (await pg.env().admin.query(`SELECT ${COLUMNS} FROM erpnext_posting_status WHERE id = $1`, [id])).rows[0]!;
}

beforeAll(async () => {
  if (pg.skipped()) return;
  await pg.env().admin.query(`INSERT INTO users (id, email, display_name) VALUES ($1, 'rtv92@example.test', 'Owner')`, [ACTOR]);
}, 30_000);

/** The sale's row closed as history, the reversal's row a real failure. */
beforeEach(async () => {
  if (pg.skipped()) return;
  warned.length = 0;
  await pg.env().admin.query(
    `UPDATE erpnext_posting_status
        SET status = 'permanently_rejected', document_ref = NULL, posted_at = NULL, rejection_category = 'validation',
            rejection_message = 'the item is disabled', reconciliation_document_ref = NULL,
            closed_reason = CASE WHEN id = $1 THEN 'before_books_start' END
      WHERE id IN ($1, $2)`,
    [POST_A_PENDING, POST_A_REVERSAL],
  );
});

const maybe = (name: string, fn: () => Promise<void>): void => {
  it(name, async () => {
    if (!pg.skipped()) await fn();
  });
};

const warned: unknown[] = [];
const reporter = new PostingFeedReporter({ warn: (fields: unknown) => void warned.push(fields) } as never);

const ack = (extra: Partial<AckOutcomeInput> & Pick<AckOutcomeInput, "outcome">) =>
  new ErpnextPostingService(pg.env().app, reporter).ackOutcome({ tenantId: TENANT, workItemRef: POST_A_PENDING, ...extra });

describe("failure lists", () => {
  maybe("the summary and both backlogs hold the real failure only", async () => {
    const memberships = new MembershipRepository(pg.env().app);
    const ops = new ErpnextSyncOpsReadModelService(pg.env().app, memberships);
    const summary = await ops.getSummary(scope);
    expect(summary.domains.find((d) => d.domain === "posting")).toMatchObject({ status: "attention", headlineCount: 1 });
    const listed = await ops.listPostingBacklog({ ...scope, cursor: null, limit: 50 });
    expect(listed.items.map((i) => i.postingStatusId)).toEqual([POST_A_REVERSAL]);
    const backlog = await new ErpnextReconciliationService(pg.env().app, memberships).listPostingBacklog({ ...scope, cursor: null, limit: 50 });
    expect(backlog.items.map((i) => i.workItemRef)).toEqual([POST_A_REVERSAL]);
  });

  maybe("a repair answers still_failing and changes nothing", async () => {
    const before = await stored();
    const svc = new ErpnextReconciliationService(pg.env().app, new MembershipRepository(pg.env().app));
    const r = await svc.repairPosting({ ...scope, actorUserId: ACTOR, workItemRef: POST_A_PENDING });
    expect(r.repair.outcome).toBe("still_failing");
    expect(await stored()).toEqual(before);
  });

  maybe("the sale's posting state is marked closed, a real failure's is not", async () => {
    const source = async (id: string) =>
      (await pg.env().admin.query<{ s: string }>(`SELECT source_ref_id::text AS s FROM erpnext_posting_status WHERE id = $1`, [id])).rows[0]!.s;
    const [sale, reversal] = [await source(POST_A_PENDING), await source(POST_A_REVERSAL)];
    await runWithTenantContext(pg.env().app, { tenantId: TENANT, isPlatformAdmin: false }, async (c) => {
      expect((await saleErpAdapter.postingStatesBySource(c, TENANT, "sale_post", [sale])).get(sale)?.closed).toBe(true);
      expect((await saleErpAdapter.postingStatesBySource(c, TENANT, "reversal", [reversal])).get(reversal)?.closed).toBe(false);
    });
  });
});

describe("a late answer about a closed row", () => {
  it.each([
    ["try later", { outcome: "failed_transient" as const }],
    ["refused", { outcome: "permanently_rejected" as const, reason: { category: "closed_period" as const, message: "late" } }],
    ["reconciliation required, without a document", { outcome: "reconciliation_required" as const, reason: { category: "other" as const, message: "late" } }],
  ])("%s: the recorded refusal comes back and nothing changes", async (_name, late) => {
    if (pg.skipped()) return;
    const before = await stored();
    const r = await ack(late);
    expect(r).toMatchObject({ replayed: true, outcome: { outcome: "permanently_rejected", documentRef: null, dlqueued: true } });
    expect(await stored()).toEqual(before);
    expect(warned).toEqual([]);
  });

  it.each([
    ["posted", { outcome: "posted" as const, documentRef: DOC }],
    ["reconciliation required", { outcome: "reconciliation_required" as const, documentRef: DOC, reason: { category: "other" as const, message: "late" } }],
  ])("%s with a document: only the document is kept, and it is reported", async (_name, late) => {
    if (pg.skipped()) return;
    const before = await stored();
    expect(await ack(late)).toMatchObject({ replayed: false, outcome: { outcome: "permanently_rejected", documentRef: null } });
    const kept = { ...before, reconciliation_document_ref: JSON.stringify(DOC) };
    expect(await stored()).toEqual(kept);
    // Said again: the same answer, once. Another document: a contradiction, and the first one stays.
    expect((await ack(late)).replayed).toBe(true);
    await expect(ack({ ...late, documentRef: { ...DOC, name: "ACC-SINV-0093" } })).rejects.toBeInstanceOf(AckConflictError);
    expect(await stored()).toEqual(kept);
    // Nobody sees the row in a failure list, so the document is reported once, by reference only.
    expect(warned).toEqual([{ work_item_ref: POST_A_PENDING, kind: "sale_post" }]);
  });
});
