/**
 * The tenant's purchase posting switch — Jira RT-1691 (W10 I-10b, step 3 of the RT-1690 rollout order). The runtime of
 * the switch only: `console-purchasing.openapi.yaml` has no settings operation, so no HTTP surface is added here (the
 * shipment-transfer precedent, RT-1513). Stored as `tenant_purchasing_settings.posting_enabled` (migration 0154,
 * DEFAULT false) with `posting_changed_at` / `_by`; no row reads OFF. Each change writes the audit row
 * `purchasing.posting.update` in its transaction.
 *
 * While OFF, purchase documents are recorded and move stock with no posting intent. ON makes every new document write
 * its posting intent, which the ERP posting feed offers to the Connector. Off -> on FAILS CLOSED while any boundary is
 * unmet:
 *   - the Connector has a recent heartbeat, reports that it accepts all four purchase kinds (posting-feed.yaml
 *     1.19.0-draft: Backend-Core must not emit them before that), and a fresh verified back-dated stock role (a receipt
 *     is posted on its own business date);
 *   - there is a supplier balance reading at most 15 minutes old (RTV-42): it proves that the Connector release that reads
 *     balances is running, without which no invoice could be paid once posting is on;
 *   - no purchase document was recorded while posting was off (with a books start date, none dated from that day; older
 *     ones enter through the opening, RTV-127). Those documents have no intent and no frozen ERP
 *     references, and nothing back-fills them in this version, so switching on over them would leave ERPNext without
 *     documents its later invoices, payments and returns refer to.
 * On -> off is REFUSED while any purchase intent is still pending: switching off must never strand a document between
 * the two books.
 *
 * The write takes the tenant's purchasing settings lock exclusively; every purchase record reads the switch under the
 * same lock held shared (`postingEnabled`), so no document can be recorded under a switch state that changes before it
 * commits.
 */
import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';

import { countOpenPurchasePostings, supplierBalanceReadingState } from '../erp-sync';
import { latestConnectorEvidence } from '../connector-health';
import { readBooksDates } from './books-dates';
import { PurchasingBase, type PurchasingCaller } from './purchasing.base';
import { lockPurchasingSettings } from './purchasing.store';

const AUDIT_ACTION = 'purchasing.posting.update';
const REQUIRED_KINDS = [
  'purchase_receipt',
  'purchase_invoice',
  'supplier_payment',
  'purchase_return',
] as const;
/** The Connector heartbeat and back-dated role evidence must be this fresh (the count and transfer gates' window). */
const CONNECTOR_EVIDENCE_MAX_AGE_MS = 15 * 60 * 1000;

type PurchaseReadinessCode =
  | 'connector_not_seen'
  | 'connector_version_unlisted'
  | 'erp_back_dated_role_unverified'
  | 'supplier_balance_not_read'
  | 'documents_recorded_unposted';

interface UnmetPurchaseReadiness {
  readonly code: PurchaseReadinessCode;
  readonly message: string;
}

export interface PurchaseReadinessEvidence {
  readonly now: Date;
  /** Purchase documents recorded while posting was off (no posting intent). */
  readonly unpostedDocuments: number;
  /** Whether there is a recent supplier balance reading. */
  readonly supplierBalanceRead: boolean;
  readonly connector: {
    readonly lastSeenAt: Date | null;
    readonly acceptedKinds: readonly string[] | null;
    readonly backDatedRoleStatus: string | null;
    readonly backDatedRoleReportedAt: Date | null;
  };
}

export interface PurchasePostingState {
  readonly enabled: boolean;
  readonly changedAt: string | null;
  readonly changedBy: string | null;
  readonly unmetReadiness: UnmetPurchaseReadiness[];
}

const isFresh = (at: Date | null, now: Date): boolean =>
  at !== null && now.getTime() - at.getTime() <= CONNECTOR_EVIDENCE_MAX_AGE_MS;

/** Each boundary: whether the evidence meets it, and what is reported when it does not. */
const BOUNDARIES: readonly (readonly [
  PurchaseReadinessCode,
  (e: PurchaseReadinessEvidence) => boolean,
  string,
])[] = [
  [
    'connector_not_seen',
    (e) => isFresh(e.connector.lastSeenAt, e.now),
    'No recent Connector heartbeat.',
  ],
  [
    'connector_version_unlisted',
    ({ connector: { acceptedKinds } }) =>
      acceptedKinds !== null && REQUIRED_KINDS.every((k) => acceptedKinds.includes(k)),
    'The Connector has not reported that it accepts all four purchase work items.',
  ],
  [
    'erp_back_dated_role_unverified',
    ({ connector: c, now }) =>
      c.backDatedRoleStatus === 'verified' && isFresh(c.backDatedRoleReportedAt, now),
    'The Connector has not reported a fresh verification of the ERP back-dated stock role.',
  ],
  [
    'supplier_balance_not_read',
    (e) => e.supplierBalanceRead,
    'There is no recent reading of supplier balances from ERPNext.',
  ],
  [
    'documents_recorded_unposted',
    (e) => e.unpostedDocuments === 0,
    'Purchase documents were recorded while purchase posting was off; they cannot be posted in this version.',
  ],
];

/** Every unmet boundary, in order; empty means ready. Pure. */
function evaluatePurchaseReadiness(e: PurchaseReadinessEvidence): UnmetPurchaseReadiness[] {
  return BOUNDARIES.filter(([, met]) => !met(e)).map(([code, , message]) => ({ code, message }));
}

/**
 * RTV-81: the Connector boundaries alone, for the books start date. `documents_recorded_unposted` is left out on purpose:
 * a document recorded before the start is history, so it never needs an intent.
 */
export async function unmetPurchaseConnectorReadiness(client: PoolClient, tenantId: string, now: Date): Promise<PurchaseReadinessCode[]> {
  const evidence: PurchaseReadinessEvidence = {
    now,
    unpostedDocuments: 0,
    supplierBalanceRead: (await supplierBalanceReadingState(client)).usable,
    connector: await latestConnectorEvidence(client, tenantId),
  };
  return evaluatePurchaseReadiness(evidence).map((u) => u.code);
}

/**
 * RTV-127: while purchase posting is on, purchases dated before the books start were recorded without an intent. A start
 * date on or before one of them would leave it out of both the opening and ERPNext.
 */
export async function unpostedPurchasesFrom(client: PoolClient, start: string): Promise<number> {
  const on = (await readSwitch(client))?.posting_enabled ?? false;
  return on ? countUnpostedDocuments(client, start) : 0;
}

interface SwitchRow {
  readonly posting_enabled: boolean;
  readonly posting_changed_at: Date | null;
  readonly posting_changed_by: string | null;
}

const stateOf = (
  row: SwitchRow | undefined,
  unmet: UnmetPurchaseReadiness[],
): PurchasePostingState => ({
  enabled: row?.posting_enabled ?? false,
  changedAt: row?.posting_changed_at ? row.posting_changed_at.toISOString() : null,
  changedBy: row?.posting_changed_by ?? null,
  unmetReadiness: unmet,
});

async function readSwitch(client: PoolClient): Promise<SwitchRow | undefined> {
  const r = await client.query<SwitchRow>(
    `SELECT posting_enabled, posting_changed_at, posting_changed_by FROM tenant_purchasing_settings`,
  );
  return r.rows[0];
}

/**
 * Documents recorded with posting off: no posting intent on any of the four document tables. With a books start date
 * (RTV-127) only those dated from the start day count: older ones enter through the opening and never get an intent.
 */
async function countUnpostedDocuments(client: PoolClient, start: string | null): Promise<number> {
  const r = await client.query<{ n: string }>(
    `SELECT ((SELECT count(*) FROM goods_receipts WHERE posting_status_id IS NULL AND ($1::date IS NULL OR business_date >= $1::date))
           + (SELECT count(*) FROM supplier_invoices WHERE posting_status_id IS NULL AND ($1::date IS NULL OR invoice_date >= $1::date))
           + (SELECT count(*) FROM supplier_payments WHERE posting_status_id IS NULL AND ($1::date IS NULL OR business_date >= $1::date))
           + (SELECT count(*) FROM supplier_returns WHERE posting_status_id IS NULL AND ($1::date IS NULL OR business_date >= $1::date)))::text AS n`,
    [start],
  );
  return Number(r.rows[0]?.n ?? '0');
}

@Injectable()
export class PurchasePostingActivationService extends PurchasingBase {
  private async requireOwnerOrAdmin(client: PoolClient, caller: PurchasingCaller): Promise<void> {
    const { role } = await this.access(client, caller);
    if (role !== 'owner' && role !== 'tenant_admin') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Only an owner or tenant_admin can read or change this switch.',
      });
    }
  }

  private async evidence(
    client: PoolClient,
    tenantId: string,
    now: Date,
  ): Promise<PurchaseReadinessEvidence> {
    return {
      now,
      unpostedDocuments: await countUnpostedDocuments(client, (await readBooksDates(client, tenantId)).start),
      supplierBalanceRead: (await supplierBalanceReadingState(client)).usable,
      connector: await latestConnectorEvidence(client, tenantId),
    };
  }

  getState(caller: PurchasingCaller, now: Date = new Date()): Promise<PurchasePostingState> {
    return this.run(caller, async (client) => {
      await this.requireOwnerOrAdmin(client, caller);
      return stateOf(
        await readSwitch(client),
        evaluatePurchaseReadiness(await this.evidence(client, caller.tenantId, now)),
      );
    });
  }

  setEnabled(
    caller: PurchasingCaller,
    enabled: boolean,
    now: Date = new Date(),
  ): Promise<PurchasePostingState> {
    return this.run(caller, async (client) => {
      await this.requireOwnerOrAdmin(client, caller);
      await lockPurchasingSettings(client, caller.tenantId, 'exclusive');
      const existing = await readSwitch(client);
      const before = existing?.posting_enabled ?? false;
      const evidence = await this.evidence(client, caller.tenantId, now);
      if (before === enabled) return stateOf(existing, evaluatePurchaseReadiness(evidence));
      if (enabled) assertReady(evidence);
      else await assertNonePending(client);
      const r = await client.query<SwitchRow>(
        `INSERT INTO tenant_purchasing_settings (tenant_id, posting_enabled, posting_changed_at, posting_changed_by)
         VALUES ($1, $2, now(), $3)
         ON CONFLICT (tenant_id) DO UPDATE
           SET posting_enabled = EXCLUDED.posting_enabled,
               posting_changed_at = EXCLUDED.posting_changed_at,
               posting_changed_by = EXCLUDED.posting_changed_by
         RETURNING posting_enabled, posting_changed_at, posting_changed_by`,
        [caller.tenantId, enabled, caller.userId],
      );
      await this.audit(client, caller, {
        action: AUDIT_ACTION,
        targetType: 'tenant_purchasing_settings',
        targetId: caller.tenantId,
        storeId: null,
        metadata: { old: before, new: enabled },
      });
      return stateOf(r.rows[0], evaluatePurchaseReadiness(evidence));
    });
  }
}

function assertReady(evidence: PurchaseReadinessEvidence): void {
  const unmet = evaluatePurchaseReadiness(evidence);
  if (unmet.length === 0) return;
  throw new ConflictException({
    code: 'purchase_posting_readiness_unmet',
    message: `Purchase posting cannot be switched on: ${unmet[0]!.message}`,
    details: { boundary: unmet[0]!.code, unmet },
  });
}

async function assertNonePending(client: PoolClient): Promise<void> {
  if ((await countOpenPurchasePostings(client)) > 0) {
    throw new ConflictException({
      code: 'purchase_postings_pending',
      message:
        'Purchase posting cannot be switched off while a purchase document is still waiting to post.',
    });
  }
}
