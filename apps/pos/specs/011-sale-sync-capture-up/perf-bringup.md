# RT-1773 — Perf bring-up: audit_events and sale-sync scans at 10k / 100k / 365k sales

**Issue:** RT-1773 (Wave 0 baseline for PERF-POS-01 / PERF-POS-03; perf audit 2026-12-09, baseline
`5822a6b55`). **Date measured:** 2026-12-10. **Code under test:** `origin/main` `9b1e00ec7`.
**Status:** numbers recorded. **No verdict and no index decision here:** the owner decides the Wave 2
index / watermark items from these numbers.

> **Headline (read first).** Every one of the nine reads costs time in proportion to the till's **whole
> history**, not to its pending work. All of them return a handful of rows (0 to 80) at every tier. From
> 10k to 365k sales (36.5× more rows) their p50 grows 42× to 86×. At 100k sales the finalize scan's
> p50 (199 ms) already reaches its own 200 ms tick. At 365k it is 754 ms p50 / 924 ms p95, and the
> other eight reads take 0.3 s to 1.4 s p50 each. The plans show why: the three `audit_events` reads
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
| `audit-sync.list` | `bindAuditSyncStoreDb(...).listUnsynced(100, [])` | `src/main/audit/audit-sync-store.ts` `LIST_SQL` | each audit-sync drain (batch limit 100) |
| `selling-user.cte x1` / `x32` | fresh `createSellingUserIdResolver({ db }).resolve(sales)` | `src/main/sales-sync/selling-user-id.ts` `LOOKUP_SQL` | sale drain, once per batch of sales not seen before |
| `sale-sync.eligible` | `stateRepo.eligible(scope, now)` | `sale-sync-state-repo.ts:284-304` | every sale-sync tick (5 s) |
| `status.readSyncStatus` | `stateRepo.readSyncStatus(scope)` (3 statements) | `sale-sync-state-repo.ts:386-424` | status reader, heartbeat facts, sale-sync engine |
| `status.countDiscountHeld` | `stateRepo.countDiscountHeld(scope, false)` | `sale-sync-state-repo.ts:426-440` | status reader |
| `status.readOldestPendingAt` | `stateRepo.readOldestPendingAt(scope)` | `sale-sync-state-repo.ts:442-455` | terminal status |
| `status.readOldestUnheldPendingAt` | `stateRepo.readOldestUnheldPendingAt(scope, false)` | `sale-sync-state-repo.ts:457-475` | heartbeat facts |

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
| Load | interactive session; total CPU 2–29 % just before each tier. Indicative, not a hermetic bench |

**This is not a low-end till.** Numbers on low-spec till hardware stay with RT-952. Expect a slower
CPU and storage there; the plans (§5) do not depend on the machine.

## 3. Seed model and how to run it

Harness: [`scripts/perf-seed-sale-sync.ts`](../../scripts/perf-seed-sale-sync.ts).

```bash
# from apps/pos, after `npm ci --ignore-scripts` and `npm rebuild better-sqlite3` (system Node ABI)
npx tsx scripts/perf-seed-sale-sync.ts --sales 10000  --samples 200
npx tsx scripts/perf-seed-sale-sync.ts --sales 100000 --samples 100 --warmup 10
npx tsx scripts/perf-seed-sale-sync.ts --sales 365000 --samples 50  --warmup 5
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
- The first 50 sales belong to an earlier pairing's terminal (RT-221 held).
- Every 20th sale has a manager-approved line discount (`lines_json`).
- Every audit event except the newest 20 sales' events has an `audit_events_sync_state` row.

Indexes are only those the migrations create. No `ANALYZE` was run (production does not run it).

## 4. Results — p50 / p95 per tier (ms)

Clean pass, 2026-12-10 around 20:30 Cairo time, on AC power. Total CPU was 2–29 % just before each
tier (other sessions idle). Samples per scenario: 200 at 10k (20 warm-up), 60 at 100k (5), 30 at 365k (3).

| Tier (sales) | `audit_events` | `audit_events_sync_state` | `sales` / `sale_sync_outbox` | `sale_sync_state` | Seed time |
|:--|--:|--:|--:|--:|--:|
| 10k | 40,000 | 39,920 | 10,000 | 9,980 | 1.4 s |
| 100k | 400,000 | 399,920 | 100,000 | 99,980 | 15.2 s |
| 365k | 1,460,000 | 1,459,920 | 365,000 | 364,980 | 59.9 s |

| Scenario | rows out | 10k p50 | 10k p95 | 100k p50 | 100k p95 | 365k p50 | 365k p95 |
|:--|--:|--:|--:|--:|--:|--:|--:|
| `finalize.scan` | 0 | 15.1 | 26.4 | 199.1 | 287.8 | 753.5 | 924.2 |
| `audit-sync.list` | 80 | 28.3 | 38.6 | 397.5 | 503.2 | 1,415.4 | 3,008.9 |
| `selling-user.cte x1` | 1 | 11.5 | 16.7 | 194.2 | 234.7 | 951.7 | 1,094.5 |
| `selling-user.cte x32` | 32 | 11.9 | 14.2 | 190.8 | 252.8 | 747.3 | 927.2 |
| `sale-sync.eligible` | 20 | 3.56 | 9.10 | 83.9 | 100.2 | 306.8 | 435.6 |
| `status.readSyncStatus` (3 statements) | 25 pending | 5.15 | 7.11 | 127.1 | 153.2 | 437.8 | 492.6 |
| `status.countDiscountHeld` | 1 | 17.5 | 31.5 | 254.7 | 309.7 | 888.6 | 1,440.9 |
| `status.readOldestPendingAt` | 1 | 3.52 | 5.05 | 79.0 | 108.8 | 278.5 | 328.2 |
| `status.readOldestUnheldPendingAt` | 1 | 21.7 | 26.4 | 274.6 | 327.9 | 910.1 | 1,040.2 |

All values in ms. Max per scenario (10k / 100k / 365k): finalize 36 / 311 / 965; audit-sync list
45 / 592 / 7,145; CTE x1 26 / 247 / 1,158; CTE x32 24 / 268 / 933; eligible 17 / 116 / 445;
readSyncStatus 13 / 168 / 513; countDiscountHeld 37 / 313 / 1,508; readOldestPendingAt 12 / 114 / 332;
readOldestUnheldPendingAt 42 / 346 / 1,074. With 30 samples at 365k, its p95 is close to the second
largest sample: read it as indicative.

**Variance note: a loaded first pass.** An earlier pass of the same harness ran on battery with the
machine at about 65 % CPU from other work. It came out 2× to 4× slower: finalize scan p50 49 ms at 10k
and 793 ms at 100k. At 100k it was slower than its own 365k tier, so it is not used here. The clean
pass above re-seeded every tier and also checkpointed the WAL after seeding (`wal_checkpoint(TRUNCATE)`,
as after a restart). Contention on a busy till moves these numbers in the same direction.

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

status.countDiscountHeld
  SEARCH o USING INDEX idx_sale_sync_outbox_tenant_branch_terminal_state_enqueued (tenant_id=? AND branch_id=? AND terminal_id=?)
  SEARCH sa USING INDEX sqlite_autoindex_sales_1 (sale_id=?)
  CORRELATED SCALAR SUBQUERY 1
    SCAN j VIRTUAL TABLE INDEX 1:
  SEARCH s USING INDEX sqlite_autoindex_sale_sync_state_1 (sale_id=?) LEFT-JOIN

status.readOldestPendingAt
  SEARCH o USING INDEX idx_sale_sync_outbox_tenant_branch_terminal_state_enqueued (tenant_id=? AND branch_id=? AND terminal_id=?)
  SEARCH s USING INDEX sqlite_autoindex_sale_sync_state_1 (sale_id=?) LEFT-JOIN

status.readOldestUnheldPendingAt
  SEARCH o USING INDEX idx_sale_sync_outbox_tenant_branch_terminal_state_enqueued (tenant_id=? AND branch_id=? AND terminal_id=?)
  SEARCH sa USING INDEX sqlite_autoindex_sales_1 (sale_id=?) LEFT-JOIN
  CORRELATED SCALAR SUBQUERY 1
    SCAN j VIRTUAL TABLE INDEX 1:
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
   (`bootstrap/finalize.ts:147`). Its p50 is 15 ms at 10k sales, 199 ms at 100k and 754 ms at 365k.
3. **The selling-user CTE costs the same for 1 sale as for 32** (12 / 12 ms at 10k, 952 / 747 ms at
   365k). The cost is the scan, as its own header comment says.
4. **The six sale-sync reads are index-served, but over the whole history.** The outbox index
   `(tenant_id, branch_id, terminal_id, state, enqueued_at)` matches every row, because `state` is
   always `'pending'` in that append-only table. Each read then probes `sale_sync_state` (and `sales`)
   once per lifetime sale, to keep the 25 unsent ones. `readSyncStatus` statement 1 uses only the
   `(tenant_id, branch_id)` prefix. The two discount-held reads add a `json_each` over each sale's
   `lines_json` and cost the most of the six (889 / 910 ms p50 at 365k).
5. **Growth is faster than linear past 10k.** Rows grow 36.5× from 10k to 365k, and p50 grows 42× to
   86×. Production sets no `cache_size` or `mmap_size` (no such pragma in `src/main`), so SQLite keeps
   its default page cache of about 2 MiB. The 100k database file was about 258 MB, so every scan
   reads its pages from the OS file cache.
6. **They share one thread.** These reads run on the one synchronous connection on the Electron main
   thread. Two or more of them in one window add up, and an IPC call (a barcode scan, a cart action)
   waits behind them.

## 7. Not covered

- Low-spec till hardware (RT-952).
- Contention: each scenario is timed alone. In production these share one synchronous connection on
  the Electron main thread, so their costs add up within a tick window.
- The shift cash-up `COUNT(*)` that reuses `UNFINALIZED_SETTLEMENT_FILTER`
  (`shift-cashup-sources.ts:206`): same filter and plan shape as the finalize scan, minus the sort.
