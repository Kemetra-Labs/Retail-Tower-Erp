# RT-1773 — Perf bring-up: audit_events and sale-sync scans at 10k / 100k / 365k sales

**Issue:** RT-1773 (Wave 0 baseline for PERF-POS-01 / PERF-POS-03; perf audit 2026-12-09, baseline
`5822a6b55`). **Date measured:** 2026-12-10. **Code under test:** `origin/main` `9b1e00ec7`.
**Status:** numbers recorded. **No verdict and no index decision here:** the owner decides the Wave 2
index / watermark items from these numbers.

> **Headline (read first).** Every one of the nine reads costs time in proportion to the till's **whole
> history**, not to its pending work. All of them return a handful of rows (0 to 80) at every tier. From
> 10k to 365k sales (36.5× more rows) their p50 grows 44× to 84×. At 100k sales the finalize scan
> takes 192 ms p50 / 216 ms p95, about its own 200 ms tick. At 365k it takes 713 ms p50 / 744 ms p95,
> and the other eight reads take 0.28 s to 1.35 s p50 each. The plans show why: the three `audit_events` reads
> are full scans (`SCAN audit_events`) with no usable index. The six sale-sync reads use the outbox
> index, but its range covers every sale the terminal ever made.

---

## 0. Why this is not a CI test

Same posture as 009 and 010 (`specs/009-…/perf-bringup.md` §0). Timing is a property of the production
`better-sqlite3` binding on real hardware, not of sql.js under the parallel Vitest runner, so there is
no timing assertion in CI and the harness is not wired into any job. It is a script you run by hand.

## 1. What is timed

Every scenario calls the **production function** on one on-disk connection opened with `openDatabase`
(WAL, `synchronous=FULL`, `foreign_keys=ON`) after the production migration runner applied
`apps/pos/migrations/`. No SQL is copied into the harness: a recording wrapper around the
`DatabaseHandle` captures each statement the production code prepares, with its bound parameters, and
the harness runs `EXPLAIN QUERY PLAN` on exactly that text.

| Scenario | Production call | Source | When it runs on the main thread |
|:--|:--|:--|:--|
| `finalize.scan` | `createFinalizeListener(...).runTickOnce()` | `src/main/sales/finalize-listener.ts:80-85, :169-175` (`UNFINALIZED_SETTLEMENT_FILTER`) | every 200 ms (`bootstrap/finalize.ts`) |
| `audit-sync.list` | `bindAuditSyncStoreDb(...).listUnsynced(100, [])` | `src/main/audit/audit-sync-store.ts` `LIST_SQL` | each audit-sync drain, every 15 s (`schedule-audit-sync.ts`), batch limit 100 |
| `selling-user.cte x1` / `x32` | fresh `createSellingUserIdResolver({ db }).resolve(sales)` | `src/main/sales-sync/selling-user-id.ts` `LOOKUP_SQL` | sale drain, once per batch of sales not seen before |
| `sale-sync.eligible` | `stateRepo.eligible(scope, now)` | `sale-sync-state-repo.ts:284-304` | every sale-sync tick (5 s) |
| `status.readSyncStatus` | `stateRepo.readSyncStatus(scope)` (3 statements) | `sale-sync-state-repo.ts:386-424` | status reader, heartbeat facts, sale-sync engine |
| `status.countDiscountHeld` | `stateRepo.countDiscountHeld(scope, SALE_DISCOUNT_CAPTURE_SUPPORTED)` (`true`, as production) | `sale-sync-state-repo.ts:426-440` | status reader |
| `status.readOldestPendingAt` | `stateRepo.readOldestPendingAt(scope)` | `sale-sync-state-repo.ts:442-455` | terminal status |
| `status.readOldestUnheldPendingAt` | `stateRepo.readOldestUnheldPendingAt(scope, SALE_DISCOUNT_CAPTURE_SUPPORTED)` (`true`) | `sale-sync-state-repo.ts:457-475` | heartbeat facts |

The timed boundary is the whole production call (prepare + execute + row mapping, and for the
resolver its in-memory judging), not IPC or render. A fresh resolver is built per sample because the
production one memoizes per sale; that measures the "new sale" cost, which is the scan.

## 2. Hardware and software

| Field | Value |
|:--|:--|
| Machine | LENOVO 82K2 (developer laptop, the same machine as the 009/010 runs) |
| CPU | AMD Ryzen 7 5800H, 16 logical cores (single-threaded workload) |
| RAM | 13.9 GiB |
| Disk | NVMe SSD (INTEL SSDPEKNW512GZL + Lexar NM620) |
| OS | Windows 11 Pro, build 26200, x64 |
| Node | v24.22.2 (system Node; the binding rebuilt for it, see §3) |
| `better-sqlite3` | 12.11.1 (lockfile) · SQLite 3.53.2 |
| Pragmas in effect | `journal_mode=wal`, `synchronous=2` (FULL) |
| Power | AC (Windows "Balanced" plan) for the recorded pass |
| Cache state | warm OS file cache: the database was seeded and checkpointed by the same process just before timing |
| Load | interactive session; total CPU 7–19 % just before each tier. Indicative, not a hermetic bench |

**This is not a low-end till.** Numbers on low-spec till hardware stay with RT-952. Expect a slower
CPU and storage there; the plans (§5) do not depend on the machine.

## 3. Seed model and how to run it

Harness: [`scripts/perf-seed-sale-sync.ts`](../../scripts/perf-seed-sale-sync.ts).

```bash
# from apps/pos, after `npm ci --ignore-scripts` and `npm rebuild better-sqlite3` (system Node ABI)
npx tsx scripts/perf-seed-sale-sync.ts --sales 10000  --samples 200 --warmup 20
npx tsx scripts/perf-seed-sale-sync.ts --sales 100000 --samples 60  --warmup 5
npx tsx scripts/perf-seed-sale-sync.ts --sales 365000 --samples 30  --warmup 3
# afterwards, in a checkout used for Electron: npx @electron/rebuild -f -w better-sqlite3
```

The database goes to the OS temp folder unless `--out` is given. No `package.json` script was added.

**Tiers.** `N` is the number of finalized sales: `sales` = `sale_sync_outbox` = `N`. 365k is about
1,000 sales a day for a year on one till.

- `audit_events` = `4 × N`: per sale `tender.applied`, `payment.settled`, `sale.finalized`,
  `sale.receipt.printed` (`--events-per-sale` 1–4 changes the ratio). Settled payloads carry the keys
  the queries read (`handoff_action_id`, `payment_attempt_id`, `attribution_operator_id`,
  `selling_user_id`).
- Steady state: every `payment.settled` row already has its sale, so the finalize scan returns 0 rows
  but still reads every audit row.
- `sale_sync_state`: the newest 20 sales have no state row (eligible, never sent); the 5 before them
  are `pending` with a future retry; every 1000th sale is `dead_letter`; the rest are `synced`.
- The first 50 sales belong to an earlier pairing's terminal and were never sent: no state row and no
  audit sync rows, so `readSyncStatus` counts them as `heldPreviousPairing` (RT-221).
- Every 20th sale has a line discount (`lines_json`): manager-approved, except in the never-sent
  sales, where it has a `placeholder_id`, no role and no resolution row, so the drain holds it. That
  makes `countDiscountHeld` = 1 on the current terminal.
- Every audit event has an `audit_events_sync_state` row except those of the never-sent sales.

Indexes are only those the migrations create. No `ANALYZE` was run (production does not run it).

## 4. Results — p50 / p95 per tier (ms)

Recorded pass, 2026-12-10 between 20:28 and 20:37 Cairo time, on AC power. Total CPU was 7–19 % just
before each tier. Samples per scenario: 200 at 10k (20 warm-up), 60 at 100k (5), 30 at 365k (3).

| Tier (sales) | `audit_events` | `audit_events_sync_state` | `sales` / `sale_sync_outbox` | `sale_sync_state` | Seed time |
|:--|--:|--:|--:|--:|--:|
| 10k | 40,000 | 39,720 | 10,000 | 9,930 | 1.3 s |
| 100k | 400,000 | 399,720 | 100,000 | 99,930 | 15.0 s |
| 365k | 1,460,000 | 1,459,720 | 365,000 | 364,930 | 53.0 s |

| Scenario | rows out | 10k p50 | 10k p95 | 100k p50 | 100k p95 | 365k p50 | 365k p95 |
|:--|--:|--:|--:|--:|--:|--:|--:|
| `finalize.scan` | 0 | 12.3 | 13.0 | 191.9 | 215.5 | 713.3 | 744.3 |
| `audit-sync.list` | 80 | 26.3 | 28.4 | 362.1 | 365.2 | 1,349.7 | 1,424.8 |
| `selling-user.cte x1` | 1 | 11.9 | 14.5 | 171.7 | 177.1 | 616.0 | 631.5 |
| `selling-user.cte x32` | 32 | 12.7 | 19.0 | 176.8 | 180.9 | 630.7 | 638.1 |
| `sale-sync.eligible` | 20 | 3.68 | 4.14 | 70.8 | 72.4 | 275.2 | 290.1 |
| `status.readSyncStatus` (3 statements) | 25 pending + 50 held | 5.67 | 6.39 | 108.3 | 120.0 | 400.0 | 545.5 |
| `status.countDiscountHeld` | 1 | 20.8 | 26.6 | 323.7 | 402.6 | 908.7 | 960.6 |
| `status.readOldestPendingAt` | 1 | 3.65 | 3.94 | 92.7 | 106.7 | 305.3 | 335.3 |
| `status.readOldestUnheldPendingAt` | 1 | 26.3 | 34.7 | 367.9 | 455.7 | 1,152.2 | 1,207.1 |

All values in ms; p50 and p95 are nearest-rank. Max per scenario (10k / 100k / 365k): finalize
16 / 229 / 771; audit-sync list 39 / 367 / 1,534; CTE x1 18 / 181 / 632; CTE x32 23 / 182 / 685;
eligible 4 / 77 / 291; readSyncStatus 15 / 146 / 561; countDiscountHeld 31 / 429 / 993;
readOldestPendingAt 4 / 110 / 336; readOldestUnheldPendingAt 64 / 468 / 1,213. With 30 samples at
365k, its p95 is the 29th of 30 sorted samples: read it as indicative.

**Variance note: earlier passes.** A first pass ran on battery with the machine at about 65 % CPU
from other work. It came out 2× to 4× slower (finalize scan p50 49 ms at 10k and 793 ms at 100k), and
its 100k tier was slower than its 365k tier, so it is not used. A second pass on AC, with the
discount reads in their non-production `false` setting, agreed with the recorded pass within about
25 % on the seven other reads, except `selling-user.cte x1` at 365k (952 ms p50 there, 616 ms here). The recorded pass re-seeded every tier and checkpointed the WAL after
seeding (`wal_checkpoint(TRUNCATE)`, as after a restart). Contention on a busy till moves these
numbers up.

## 5. Query plans (`EXPLAIN QUERY PLAN`, identical at every tier)

Captured from the statements the production code prepared, with their real bound parameters.
The plans are the same at 10k, 100k and 365k.

```text
finalize.scan (finalize-listener.ts scanStmt)
  SCAN audit_events
  CORRELATED SCALAR SUBQUERY 1
    SEARCH sales USING COVERING INDEX idx_sales_envelope_handoff_action_id (envelope_handoff_action_id=?)
  USE TEMP B-TREE FOR ORDER BY

audit-sync.list (audit-sync-store.ts LIST_SQL)
  SCAN ae USING INDEX idx_audit_events_pk
  LIST SUBQUERY 2
    SCAN json_each VIRTUAL TABLE INDEX 1:
    CREATE BLOOM FILTER
  CORRELATED SCALAR SUBQUERY 1
    SEARCH ss USING COVERING INDEX sqlite_autoindex_audit_events_sync_state_1 (tenant_id=? AND event_id=?)
  USE TEMP B-TREE FOR ORDER BY

selling-user.cte x1 and x32 (selling-user-id.ts LOOKUP_SQL)
  SCAN audit_events
  LIST SUBQUERY 2
    SCAN json_each VIRTUAL TABLE INDEX 1:
    CREATE BLOOM FILTER

sale-sync.eligible
  SEARCH o USING INDEX idx_sale_sync_outbox_tenant_branch_terminal_state_enqueued (tenant_id=? AND branch_id=? AND terminal_id=?)
  SEARCH s USING INDEX sqlite_autoindex_sale_sync_state_1 (sale_id=?) LEFT-JOIN
  USE TEMP B-TREE FOR ORDER BY

status.readSyncStatus, statement 1 (unsent / held)
  SEARCH o USING INDEX idx_sale_sync_outbox_tenant_branch_terminal_state_enqueued (tenant_id=? AND branch_id=?)
  SEARCH s USING INDEX sqlite_autoindex_sale_sync_state_1 (sale_id=?) LEFT-JOIN
status.readSyncStatus, statement 2 (dead letters)
  SEARCH sale_sync_state USING INDEX idx_sale_sync_state_tenant_status_retry (tenant_id=? AND sync_status=?)
status.readSyncStatus, statement 3 (last success)
  SEARCH sale_sync_state USING INDEX idx_sale_sync_state_tenant_status_retry (tenant_id=? AND sync_status=?)

status.countDiscountHeld (discount capture on)
  SEARCH o USING INDEX idx_sale_sync_outbox_tenant_branch_terminal_state_enqueued (tenant_id=? AND branch_id=? AND terminal_id=?)
  SEARCH sa USING INDEX sqlite_autoindex_sales_1 (sale_id=?)
  CORRELATED SCALAR SUBQUERY 2
    SCAN j VIRTUAL TABLE INDEX 1:
    CORRELATED SCALAR SUBQUERY 1
      SEARCH r USING INDEX sqlite_autoindex_sale_discount_role_resolutions_1 (sale_id=? AND placeholder_id=?)
  SEARCH s USING INDEX sqlite_autoindex_sale_sync_state_1 (sale_id=?) LEFT-JOIN

status.readOldestPendingAt
  SEARCH o USING INDEX idx_sale_sync_outbox_tenant_branch_terminal_state_enqueued (tenant_id=? AND branch_id=? AND terminal_id=?)
  SEARCH s USING INDEX sqlite_autoindex_sale_sync_state_1 (sale_id=?) LEFT-JOIN

status.readOldestUnheldPendingAt (discount capture on)
  SEARCH o USING INDEX idx_sale_sync_outbox_tenant_branch_terminal_state_enqueued (tenant_id=? AND branch_id=? AND terminal_id=?)
  SEARCH sa USING INDEX sqlite_autoindex_sales_1 (sale_id=?) LEFT-JOIN
  CORRELATED SCALAR SUBQUERY 2
    SCAN j VIRTUAL TABLE INDEX 1:
    CORRELATED SCALAR SUBQUERY 1
      SEARCH r USING INDEX sqlite_autoindex_sale_discount_role_resolutions_1 (sale_id=? AND placeholder_id=?)
  SEARCH s USING INDEX sqlite_autoindex_sale_sync_state_1 (sale_id=?) LEFT-JOIN
```

## 6. What the numbers say (facts, not a decision)

1. **The three `audit_events` reads scan the whole table.** `finalize.scan` and the selling-user CTE
   read every row (`SCAN audit_events`). For each `payment.settled` row the finalize scan also probes
   `sales` and then sorts (`TEMP B-TREE`). `audit-sync.list` walks the whole primary-key index, probes
   `audit_events_sync_state` for each row, and sorts. Only `(event_id, tenant_id)` is indexed
   (migration 0004), so none of their `WHERE` columns (`action_category`, `originating_terminal_id`,
   tenant/branch/terminal) can narrow the read.
2. **The finalize scan's cost reaches its tick.** It runs every 200 ms on the main thread
   (`bootstrap/finalize.ts:147`). Its p50 is 12 ms at 10k sales, 192 ms at 100k and 713 ms at 365k.
3. **The selling-user CTE costs the same for 1 sale as for 32** (12 / 13 ms at 10k, 616 / 631 ms at
   365k). The cost is the scan, as its own header comment says.
4. **The six sale-sync reads are index-served, but over the whole history.** The outbox index
   `(tenant_id, branch_id, terminal_id, state, enqueued_at)` matches every row, because `state` is
   always `'pending'` in that append-only table. Each read then probes `sale_sync_state` (and `sales`)
   once per lifetime sale, to keep the 25 unsent ones (and 50 held). `readSyncStatus` statement 1 uses only the
   `(tenant_id, branch_id)` prefix. The two discount-held reads add a `json_each` over each sale's
   `lines_json` (and a resolution lookup per discounted line) and cost the most of the six
   (909 / 1,152 ms p50 at 365k).
5. **Growth is faster than linear past 10k.** Rows grow 36.5× from 10k to 365k, and p50 grows 44× to
   84×. A likely cause, not measured here: production sets no `cache_size` or `mmap_size` (no such
   pragma in `src/main`), so SQLite keeps its default page cache of about 2 MiB, while the 100k
   database file is about 258 MB. Every scan then reads its pages from the OS file cache.
6. **They share one thread.** These reads run on the one synchronous connection on the Electron main
   thread. Two or more of them in one window add up, and an IPC call (a barcode scan, a cart action)
   waits behind them.

## 7. Not covered

- Low-spec till hardware (RT-952).
- Contention: each scenario is timed alone. In production these share one synchronous connection on
  the Electron main thread, so their costs add up within a tick window.
- The shift cash-up `COUNT(*)` that reuses `UNFINALIZED_SETTLEMENT_FILTER`
  (`shift-cashup-sources.ts:206`): same filter and plan shape as the finalize scan, minus the sort.
