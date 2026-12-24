/**
 * Worker / queue / Redis metric definitions — T472 / Track B / P4.
 *
 * Registers every worker-side signal from `docs/observability/signals.md` §3
 * with the OTel global Meter and exposes typed emission helpers.
 *
 * Label-policy enforcement (two layers, identical to api.metrics.ts /
 * db.metrics.ts):
 *   1. `assertMetricLabels` is called at module load for each signal.
 *      A forbidden or unregistered label throws immediately — it cannot
 *      reach a live SDK (FR-B-006, FR-B-012).
 *   2. Helper parameter types admit only the declared label keys. A call
 *      site cannot pass `tenant_id`, `store_id`, `user_id`, `actor_id`,
 *      `job_id`, `correlation_id`, or any forbidden key because the
 *      helpers' TypeScript signatures exclude them (compile-time
 *      enforcement of FR-B-006).
 *
 * Outbox signals (signals.md §3.4):
 *   - `outbox_dead_letter_total` and `outbox_drain_duration_seconds` are
 *     emitted from `DrainerProcessor.processRow` (T595 PR-B-1). Helpers
 *     `recordOutboxDeadLetter` / `recordOutboxDrainDuration` are exposed.
 *   - `outbox_pending_total` is emitted via `registerOutboxPendingGauge`
 *     (T595 PR-B-2): an ObservableGauge whose `addCallback` queries
 *     `outbox_events` GROUP BY `event_type` at SDK scrape time and
 *     observes one sample per event_type. `WorkerModule` wires the
 *     registrar against `AuditDbPool` on `onModuleInit`; the no-DB
 *     (dev / CI) path is a no-op.
 *
 * Emission wiring (per-processor call sites) is intentionally deferred —
 * this slice ships definitions + helpers + a presence test only. The
 * worker `/metrics` HTTP scrape endpoint (T483 worker subset) requires
 * `@opentelemetry/sdk-metrics` + `@opentelemetry/exporter-prometheus`,
 * which is a separate package-gated slice (plan §11).
 *
 * Instruments are no-op until a MetricReader is registered. Tests
 * exercise the helpers safely without a live SDK.
 *
 * No API or DB signals — those are T470 / T471 (apps/api).
 *
 * Constitution §VII / FR-B-003 / FR-B-006 / FR-B-012.
 */
import type { SaleEffectEvent, SkippedEffectReason } from "@data-pulse-2/db";
import type { Queue } from "bullmq";
import type { Pool } from "pg";

import {
  DB_POOL_IN_USE_DESCRIPTION,
  DB_POOL_WAITERS_DESCRIPTION,
  QUEUE_NAMES,
  assertMetricLabels,
  getMeter,
  registerPoolGauges,
  type DbPoolGauges,
  type Attributes,
  type Counter,
  type Histogram,
  type ObservableGauge,
} from "@data-pulse-2/shared";

// ---------------------------------------------------------------------------
// Bounded queue / job names (signals.md §3, plan §7)
// ---------------------------------------------------------------------------
// Bounded sets — adding a queue or job_name requires a cardinality review
// (FR-B-012) and a follow-on update here. The plan §7 enumerates the
// expected members; emission sites MUST stick to these values.
//
// These constants are exported so emission sites (deferred to a follow-on
// slice) and test fixtures consume a single source of truth.

/**
 * The BullMQ queues this worker actually CONSUMES (RT-125) — the
 * `queue_lag_seconds` gauge observes exactly these. Derived from the shared
 * `QUEUE_NAMES` so producers, consumers and the gauge cannot drift. (The
 * former set named a job — `audit-fanout` — and two queues with no live
 * worker — `session-revoke`, `soft-delete-sweep` — so the real `audit`,
 * `sale-processing` and `outbox-retention` backlogs were never observed.)
 */
export const WORKER_QUEUE_NAMES = [
  QUEUE_NAMES.email,
  QUEUE_NAMES.audit,
  QUEUE_NAMES.auditRetention,
  QUEUE_NAMES.saleProcessing,
  QUEUE_NAMES.outboxRetention,
  // RT-179: scheduled ERPNext stock reconciliation run sweep.
  QUEUE_NAMES.erpnextStockReconciliationSweep,
  // RT-209: periodic purge of expired cashier-admission replay rows.
  QUEUE_NAMES.cashierAdmissionReplayPurge,
  // RT-457: scheduled re-drive of sales stranded before their posting intent.
  QUEUE_NAMES.saleRedrive,
  // RT-664: TTL sweep of AI usage reservations.
  QUEUE_NAMES.aiUsageReservationSweep,
  // RT-1358: ERP provisioning sweep.
  QUEUE_NAMES.erpProvisioningSweep,
  // RT-1503: catalogue import expiry and retention.
  QUEUE_NAMES.catalogImportRetention,
  // RT-1034: sync-failure email alert sweep.
  QUEUE_NAMES.syncFailureAlertSweep,
  // RTV-58: support access notice emails.
  QUEUE_NAMES.supportNoticeSweep,
  // RTV-83: morning summary email.
  QUEUE_NAMES.morningBriefingSweep,
] as const satisfies readonly string[];
export type WorkerQueueName = (typeof WORKER_QUEUE_NAMES)[number];

/**
 * `queue` label values for the delivery counters (`queue_failed_total`,
 * `queue_retry_total`, `queue_dead_letter_total`): the consumed queues plus
 * the outbox drainer, which retries and dead-letters outbox rows but is not
 * a BullMQ queue (so it is never a lag-gauge target).
 */
export const OUTBOX_DRAINER_QUEUE_LABEL = "outbox-drainer" as const;
export const WORKER_DELIVERY_QUEUE_LABELS = [
  ...WORKER_QUEUE_NAMES,
  OUTBOX_DRAINER_QUEUE_LABEL,
] as const;
export type WorkerDeliveryQueueLabel = (typeof WORKER_DELIVERY_QUEUE_LABELS)[number];

/**
 * Bounded job_name label values. Unchanged by RT-125 (no job-label churn);
 * no longer tied to the queue set, since a queue and its job names differ
 * (the `audit` queue runs `audit-fanout` jobs).
 */
export const WORKER_JOB_NAMES = [
  "email",
  "audit-fanout",
  "audit-retention",
  "session-revoke",
  "soft-delete-sweep",
  // RT-457: sale-processing failures are counted (worker_processing_failure_total).
  "sale-processing",
] as const satisfies readonly string[];
export type WorkerJobName = (typeof WORKER_JOB_NAMES)[number];

// ---------------------------------------------------------------------------
// error_class allowlist (plan §7.1)
// ---------------------------------------------------------------------------
// Unbounded class names blow cardinality (FR-B-006). Error MESSAGES are
// PII-suspect (redaction matrix §4.1 rule 4). The class NAME is the safe
// substitute, but only via a closed allowlist — anything else maps to
// "UnknownError" before the metric is recorded. The log still carries the
// precise class + sanitized summary; the metric is intentionally coarse.

/** Closed allowlist of worker-side error class labels. */
export const WORKER_ERROR_CLASSES = [
  "TenantContextMissingError",
  "ZodValidationError",
  "PostgresUniqueViolation",
  "RedisConnectionError",
  "Timeout",
  // RT-207: the RT-173 reversal deferral (PostingRequestedConsumer). An
  // expected, retried outcome — counted under its own class so it does not
  // inflate UnknownError and skew failure alerts.
  "ReversalAwaitingSalePostError",
  // RT-1353: a posting request of a restricted tenant (PostingRequestedConsumer).
  // An expected, retried outcome, counted under its own class for the same reason.
  "TenantAccessRestrictedError",
  "UnknownError",
] as const satisfies readonly string[];
export type WorkerErrorClass = (typeof WORKER_ERROR_CLASSES)[number];

const WORKER_ERROR_CLASS_SET: ReadonlySet<string> = new Set(WORKER_ERROR_CLASSES);

// ---------------------------------------------------------------------------
// Bounded outbox event_type values (T595, signals.md §3.4)
// ---------------------------------------------------------------------------
// Closed allowlist of event_type values the outbox metrics may be labelled
// with. The single member today mirrors the only registered consumer
// (`AuditEventCreatedConsumer.eventType` and `retention.policy.AUDIT_EVENT_TYPE`).
// Adding an event_type requires registering a corresponding `OutboxConsumer`
// AND extending this constant — both are gated by cardinality review
// (FR-B-012). The runtime emission sites pass `row.event_type as string`
// because the drainer receives untyped strings from Postgres; values outside
// this set still emit (no coercion in this slice) — keeping the label
// uncoerced preserves operator visibility into unrouted event types until a
// stricter sanitizer is approved.
export const WORKER_OUTBOX_EVENT_TYPES = [
  "audit.event.created",
] as const satisfies readonly string[];
export type WorkerOutboxEventType = (typeof WORKER_OUTBOX_EVENT_TYPES)[number];

/**
 * Coerce an arbitrary error-class name to the closed allowlist. Unknown
 * class names map to `"UnknownError"`. This is the only sanctioned path
 * to derive an `error_class` label value at an emission site.
 *
 * Callers MUST NOT pass `err.message` here — only `err.constructor.name`
 * (plan §7.1). Messages are PII-suspect.
 */
export function sanitizeErrorClass(
  className: string | undefined | null,
): WorkerErrorClass {
  if (typeof className !== "string" || !WORKER_ERROR_CLASS_SET.has(className)) {
    return "UnknownError";
  }
  return className as WorkerErrorClass;
}

// ---------------------------------------------------------------------------
// Metric definitions (RT-1211): one table drives the label-policy assertion,
// the instrument creation and WORKER_METRIC_NAMES. Adding a signal is one row.
// ---------------------------------------------------------------------------

/**
 * Seconds-scale histogram buckets (RT-1765). Without explicit advice the SDK
 * uses millisecond-scale defaults (0, 5, 10, 25 … 10000), so every sub-second
 * value recorded in seconds falls in the first bucket and every quantile reads
 * "5". Short: Redis commands. Long: jobs and outbox drains, which may run for
 * tens of seconds (ERP posting, reconciliation runs).
 */
const SHORT_DURATION_SECONDS_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10,
] as const;
const LONG_DURATION_SECONDS_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60,
] as const;

interface WorkerMetricBase {
  readonly name: string;
  /** Closed label set, validated by `assertMetricLabels` at module load. */
  readonly labels: readonly string[];
  readonly description: string;
  readonly unit?: string;
}

/**
 * A histogram must declare its bucket boundaries (in the instrument's unit); the
 * union makes a histogram row without `buckets` a compile error (`satisfies` below).
 */
type WorkerMetricDef =
  | (WorkerMetricBase & { readonly kind: "histogram"; readonly buckets: readonly number[] })
  | (WorkerMetricBase & { readonly kind: "counter" | "observable_gauge"; readonly buckets?: never });

const WORKER_METRICS = [
  // DB pool (P4 W1): the worker observes its own pool on port 9091; the API observes its own
  // independently on port 9464 via db.metrics.ts. Both use the shared helpers (RT-1211).
  {
    name: "db_pool_in_use",
    kind: "observable_gauge",
    labels: [],
    description: DB_POOL_IN_USE_DESCRIPTION,
  },
  {
    name: "db_pool_waiters",
    kind: "observable_gauge",
    labels: [],
    description: DB_POOL_WAITERS_DESCRIPTION,
  },
  // P4 W5: emitted by InstrumentedPool.query (shared `withSlowQueryRecorder`).
  {
    name: "db_slow_query_total",
    kind: "counter",
    labels: ["query_class"],
    description:
      "Total DB queries exceeding the slow-query threshold (500 ms), labelled by " +
      "parameterized-statement class. query_class is a hash of the SQL template — NEVER the " +
      "rendered query text.",
  },
  // Redis.
  {
    name: "redis_command_duration_seconds",
    kind: "histogram",
    labels: ["command"],
    description:
      "Redis command duration in seconds, labelled by the command verb " +
      "(get/set/del/hget/hset/...). NEVER labelled by the Redis key.",
    unit: "s",
    buckets: SHORT_DURATION_SECONDS_BUCKETS,
  },
  // BullMQ / queues. queue_lag_seconds is an observable gauge sampled at the SDK collection
  // cadence (registerQueueLagGauge, wired by QueueLagGaugeRegistrar).
  {
    name: "queue_lag_seconds",
    kind: "observable_gauge",
    labels: ["queue"],
    description:
      "BullMQ queue lag in seconds, labelled by queue. Sampled by the metrics SDK; never " +
      "polled synchronously to avoid Redis pressure.",
    unit: "s",
  },
  {
    name: "queue_failed_total",
    kind: "counter",
    labels: ["error_class", "queue"],
    description: "Total failed jobs by queue and sanitized error_class.",
  },
  {
    name: "queue_dead_letter_total",
    kind: "counter",
    labels: ["queue"],
    description:
      "Total jobs that exhausted retries and landed in the BullMQ failed-jobs set (acts as " +
      "DLQ per shared queue.config), labelled by queue.",
  },
  {
    name: "queue_retry_total",
    kind: "counter",
    labels: ["queue"],
    description: "Total retry attempts (failed + attemptsMade < attemptsLimit) by queue.",
  },
  // Workers.
  {
    name: "worker_job_duration_seconds",
    kind: "histogram",
    labels: ["job_name"],
    description:
      "Worker job processing duration in seconds, labelled by job_name. Histogram — quantiles " +
      "(p50/p95/p99) recovered at the query layer.",
    unit: "s",
    buckets: LONG_DURATION_SECONDS_BUCKETS,
  },
  {
    name: "worker_processing_failure_total",
    kind: "counter",
    labels: ["error_class", "job_name"],
    description:
      "Total worker job processing failures by job_name and sanitized error_class (closed " +
      "allowlist; unknown classes coerced to UnknownError).",
  },
  // T595 (PR-B-1): emitted from DrainerProcessor.processRow.
  {
    name: "outbox_dead_letter_total",
    kind: "counter",
    labels: ["event_type"],
    description:
      "Outbox events that exhausted drain retries (row.attempts >= MAX_ATTEMPTS), labelled by " +
      "event_type.",
  },
  {
    name: "outbox_drain_duration_seconds",
    kind: "histogram",
    labels: ["event_type"],
    description:
      "Outbox per-row drain duration in seconds, labelled by event_type. Wall-clock from " +
      "claim-dispatch to consumer return (success or failure).",
    unit: "s",
    buckets: LONG_DURATION_SECONDS_BUCKETS,
  },
  // Track C outbox (T595). outbox_pending_total is an ObservableGauge whose callback is
  // registered by `registerOutboxPendingGauge` (PR-B-2) against the SAME instrument.
  {
    name: "outbox_pending_total",
    kind: "observable_gauge",
    labels: ["event_type"],
    description:
      "Pending outbox events by event_type. Sampled at OTel scrape time via SELECT COUNT(*) " +
      "GROUP BY event_type on rows whose delivery_state is in ('pending','claimed','failed'). " +
      "'delivered' and 'dead_lettered' are terminal and excluded.",
  },
  // ERPNext posting domain, 015-POLISH (spec section VII): same family name as the api side;
  // emitted by PostingRequestedConsumer on a creation-time rejection. Unlabeled.
  {
    name: "erpnext_posting_reconciliation_total",
    kind: "counter",
    labels: [],
    description:
      "ERPNext posting rows that became permanently_rejected at 015-RESOLVE creation time " +
      "(unmapped_item / unmapped_store). The reconciliation / dead-letter flag the 017 " +
      "surface drains. Unlabeled — the affected (tenant, store, sale, category) lives on the " +
      "erpnext_posting_status row.",
  },
  // RT-179: emitted by StockRunSweepProcessor once per (tenant, store) with an active stock map.
  {
    name: "erpnext_stock_reconciliation_sweep_total",
    kind: "counter",
    labels: ["outcome"],
    description:
      "Stores considered by the scheduled ERPNext stock reconciliation sweep, by outcome: " +
      "created (a scheduled run was created), skipped_running (the store already had a " +
      "running stock run), skipped_period (a scheduled run already exists for this period), " +
      "skipped_ineligible (the tenant was suspended or the store / stock map retired before " +
      "creation). The (tenant, store) is on the run row and the sweep log, never a label.",
  },
  // RT-688 (RT-187 D4/D5): the sweep samples the stranded counts once per tick
  // (`setStockRunStranded`); the gauge callback reports the latest sample.
  {
    name: "erpnext_stock_run_stranded",
    kind: "observable_gauge",
    labels: ["outcome"],
    description:
      "ERPNext stock reconciliation runs still running past the run TTL (2 h from " +
      "started_at), as of the last scheduled sweep, by outcome: report_incomplete (no " +
      "complete connector Bin report; the sweep expires these, so the series is zero after a " +
      "healthy sweep) or report_complete (the report completed but the reconciliation worker " +
      "has not processed the run; never expired). No tenant or store label.",
  },
  {
    name: "erpnext_stock_run_expired_total",
    kind: "counter",
    labels: [],
    description:
      "ERPNext stock reconciliation runs the scheduled sweep moved running → failed because " +
      "they passed the run TTL without a complete connector Bin report " +
      "(summary.failure.reason = bin_view_not_completed). The (tenant, store, run) is on the " +
      "run row, its audit row and the sweep log, never a label.",
  },
  // RT-207: emitted by PostingRequestedConsumer on the final outbox attempt of a reversal.
  {
    name: "erpnext_posting_reversal_deferred_dead_letter_total",
    kind: "counter",
    labels: [],
    description:
      "erpnext.posting.requested reversals dead-lettered in the outbox while still awaiting " +
      "their sale's sale_post posting row (the RT-173 deferral exhausted its attempts). No " +
      "erpnext_posting_status row exists for these; the dead-lettered outbox row is the " +
      "record. Unlabeled — the tenant, sale and outbox event are in the " +
      "posting.reversal.dead_lettered error log.",
  },
  // RT-457: emitted by SaleRedriveProcessor once per tick per reason.
  {
    name: "sale_redrive_total",
    kind: "counter",
    labels: ["reason"],
    description:
      "Items the scheduled sale re-drive sweep recovered, by reason: sale_processing (a " +
      "stranded unprocessed sale was processed), sale_post_intent / reversal_intent (a " +
      "missing erpnext.posting.requested event was re-emitted). The tenant and sale are in " +
      "the sweep log, never a label.",
  },
  // RT-427 (owner decision 2): emitted by SaleProcessingProcessor per skipped sale line.
  {
    name: "inventory_sale_effect_skipped_total",
    kind: "counter",
    labels: ["event_type", "reason"],
    description:
      "Sale / void / return lines whose Inventory Effect was skipped instead of stalling the " +
      "sale (RT-427): reason unit_mismatch (not the product's established stocking unit), " +
      "quantity_precision (more than 4 decimals) or tracked_product (needs a tracking " +
      "identity, RT-451). The tenant, sale and line are in the inventory.sale_effect.skipped " +
      "warn log, never labels.",
  },
  // RT-1034: emitted by SyncFailureAlertProcessor per (window, recipient) decision.
  {
    name: "sync_failure_alert_total",
    kind: "counter",
    labels: ["outcome"],
    description:
      "Sync-failure email alert decisions, by outcome: fired (a new alert window opened for a " +
      "failure condition), suppressed (a recipient already had this window's notification), " +
      "delivered (the email provider accepted the message), failed (the provider rejected it or " +
      "the recipient was no longer authorized), stale (a delivery claimed more than about two sweep " +
      "intervals ago was never completed: a worker died between the claim and the send). The tenant, " +
      "store and recipient are never labels.",
  },
  // RTV-58: emitted by SupportNoticeProcessor per notice handled.
  {
    name: "support_access_notice_total",
    kind: "counter",
    labels: ["outcome"],
    description:
      "Support access notice emails, by outcome: sent (the email provider accepted the message), " +
      "failed (it refused it; the notice is tried again later) or skipped (no longer needed, or the " +
      "recipient's account was deleted). The tenant and recipient are never labels.",
  },
] as const satisfies readonly WorkerMetricDef[];

export type WorkerMetricName = (typeof WORKER_METRICS)[number]["name"];

/**
 * Canonical names of all worker-side signals registered by this module.
 * Derived from `WORKER_METRICS`, so the T465 presence test cannot drift from
 * the instruments actually created below.
 */
export const WORKER_METRIC_NAMES: readonly WorkerMetricName[] = WORKER_METRICS.map((m) => m.name);

// ---------------------------------------------------------------------------
// Module-load label-policy validation + instruments
// ---------------------------------------------------------------------------
// assertMetricLabels throws if a label is forbidden or not in the closed
// allowlist (ALLOWED_METRIC_LABELS in packages/shared). Called once per signal
// at registration time; cannot be deferred to emit time.

const meter = getMeter("worker");

type WorkerInstrument = Counter | Histogram | ObservableGauge;
const instruments = new Map<string, { kind: WorkerMetricDef["kind"]; instrument: WorkerInstrument }>();
for (const def of WORKER_METRICS as readonly WorkerMetricDef[]) {
  assertMetricLabels(def.name, def.labels);
  const opts =
    def.unit === undefined
      ? { description: def.description }
      : { description: def.description, unit: def.unit };
  // RT-1765: SDK default buckets are millisecond-scale, so every histogram passes
  // its own seconds-scale boundaries (required by the WorkerMetricDef type).
  const instrument: WorkerInstrument =
    def.kind === "counter"
      ? meter.createCounter(def.name, opts)
      : def.kind === "histogram"
        ? meter.createHistogram(def.name, {
            ...opts,
            advice: { explicitBucketBoundaries: [...def.buckets] },
          })
        : meter.createObservableGauge(def.name, opts);
  instruments.set(def.name, { kind: def.kind, instrument });
}

/** The instrument registered for `name`; a wrong `kind` is a programming error at load. */
function instrumentOf<T extends WorkerInstrument>(
  name: WorkerMetricName,
  kind: WorkerMetricDef["kind"],
): T {
  const entry = instruments.get(name);
  if (entry === undefined || entry.kind !== kind) {
    throw new Error(`worker metric "${name}" is not a registered ${kind}`);
  }
  return entry.instrument as T;
}

const _dbSlowQuery = instrumentOf<Counter>("db_slow_query_total", "counter");
const _dbPoolGauges: DbPoolGauges = {
  inUse: instrumentOf<ObservableGauge>("db_pool_in_use", "observable_gauge"),
  waiters: instrumentOf<ObservableGauge>("db_pool_waiters", "observable_gauge"),
};
const _redisCommandDuration = instrumentOf<Histogram>("redis_command_duration_seconds", "histogram");
const _queueLag = instrumentOf<ObservableGauge>("queue_lag_seconds", "observable_gauge");
const _queueFailed = instrumentOf<Counter>("queue_failed_total", "counter");
const _queueDeadLetter = instrumentOf<Counter>("queue_dead_letter_total", "counter");
const _queueRetry = instrumentOf<Counter>("queue_retry_total", "counter");
const _workerJobDuration = instrumentOf<Histogram>("worker_job_duration_seconds", "histogram");
const _workerProcessingFailure = instrumentOf<Counter>("worker_processing_failure_total", "counter");
const _outboxPending = instrumentOf<ObservableGauge>("outbox_pending_total", "observable_gauge");
const _outboxDeadLetter = instrumentOf<Counter>("outbox_dead_letter_total", "counter");
const _outboxDrainDuration = instrumentOf<Histogram>("outbox_drain_duration_seconds", "histogram");
const _erpnextPostingReconciliation = instrumentOf<Counter>(
  "erpnext_posting_reconciliation_total",
  "counter",
);
const _erpnextStockReconciliationSweep = instrumentOf<Counter>(
  "erpnext_stock_reconciliation_sweep_total",
  "counter",
);
const _erpnextStockRunStranded = instrumentOf<ObservableGauge>(
  "erpnext_stock_run_stranded",
  "observable_gauge",
);
const _erpnextStockRunExpired = instrumentOf<Counter>("erpnext_stock_run_expired_total", "counter");
const _erpnextPostingReversalDeferredDeadLetter = instrumentOf<Counter>(
  "erpnext_posting_reversal_deferred_dead_letter_total",
  "counter",
);
const _saleRedrive = instrumentOf<Counter>("sale_redrive_total", "counter");
const _syncFailureAlert = instrumentOf<Counter>("sync_failure_alert_total", "counter");
const _supportAccessNotice = instrumentOf<Counter>("support_access_notice_total", "counter");
const _inventorySaleEffectSkipped = instrumentOf<Counter>(
  "inventory_sale_effect_skipped_total",
  "counter",
);

let stockRunStrandedSample: Readonly<Record<StockRunStrandedOutcome, number>> | null = null;
_erpnextStockRunStranded.addCallback((result) => {
  const sample = stockRunStrandedSample;
  if (sample === null) return;
  for (const outcome of STOCK_RUN_STRANDED_OUTCOMES) {
    result.observe(sample[outcome], { outcome });
  }
});

// ---------------------------------------------------------------------------
// Attribute types — TypeScript compile-time label enforcement (FR-B-006)
// ---------------------------------------------------------------------------
// Each type admits ONLY the allowed label keys for its signal. A call site
// that adds `tenant_id`, `store_id`, `user_id`, `actor_id`, `job_id`,
// `correlation_id`, or any other forbidden key won't compile.

export interface DbSlowQueryAttrs {
  query_class: string;
}

export interface RedisCommandDurationAttrs {
  command: string;
}

export interface QueueLagAttrs {
  queue: WorkerQueueName;
}

export interface QueueFailedAttrs {
  queue: WorkerDeliveryQueueLabel;
  error_class: WorkerErrorClass;
}

export interface QueueDeadLetterAttrs {
  queue: WorkerDeliveryQueueLabel;
}

export interface QueueRetryAttrs {
  queue: WorkerDeliveryQueueLabel;
}

export interface WorkerJobDurationAttrs {
  job_name: WorkerJobName;
}

export interface WorkerProcessingFailureAttrs {
  job_name: WorkerJobName;
  error_class: WorkerErrorClass;
}

/**
 * Label shape for `outbox_dead_letter_total` and `outbox_drain_duration_seconds`.
 *
 * The drainer receives `row.event_type` from Postgres as an untyped string —
 * the row may carry an event_type the worker has no consumer for (the
 * "UnroutableEventType" path in DrainerProcessor.processRow). Typing this as
 * `string` rather than `WorkerOutboxEventType` keeps that diagnostic
 * visibility intact. Operators can spot unexpected event_type labels on the
 * dashboard rather than seeing the metric silently coerce away the signal.
 *
 * Cardinality control comes from the consumer-registry invariant: only event
 * types with a registered consumer (or an explicit unroutable-test fixture)
 * ever reach this label. A separate cardinality review (FR-B-012) gates any
 * new registered event_type.
 */
export interface OutboxDeadLetterAttrs {
  event_type: string;
}

export interface OutboxDrainDurationAttrs {
  event_type: string;
}

// ---------------------------------------------------------------------------
// Emission helpers
// ---------------------------------------------------------------------------

/**
 * Increment db_slow_query_total for a parameterized-statement class.
 *
 * The `query_class` value MUST be a stable hash of the parameterized SQL
 * template (e.g. the first 8 hex digits of SHA-256 of the statement with
 * `$1`/`$2` placeholders). It MUST NOT be the rendered query text, a
 * parameter value, or any user-derived string (redaction matrix §3.3).
 *
 * Emission site: `InstrumentedPool.query` — fires when a `pg.Pool` query
 * exceeds `SLOW_QUERY_THRESHOLD_SECONDS` (500 ms).
 */
export function recordDbSlowQuery(attrs: DbSlowQueryAttrs): void {
  _dbSlowQuery.add(1, attrs as unknown as Attributes);
}

/**
 * Record a Redis command duration observation (seconds).
 *
 * Emission site (future): a node-redis / ioredis command hook, or derived
 * from the shared OTel `RedisInstrumentation` spans via the metrics view
 * API. Decision deferred to the wiring slice (plan §5.2).
 */
export function recordRedisCommandDuration(
  attrs: RedisCommandDurationAttrs,
  durationSeconds: number,
): void {
  _redisCommandDuration.record(durationSeconds, attrs as unknown as Attributes);
}

/**
 * Increment queue_failed_total for the given queue + sanitized error_class.
 *
 * Emission site (future): BullMQ `QueueEvents.on("failed", ...)` subscription
 * at worker bootstrap (plan §5.2). `error_class` MUST be sourced via
 * `sanitizeErrorClass(err.constructor.name)` — never `err.message`.
 */
export function recordQueueFailed(attrs: QueueFailedAttrs): void {
  _queueFailed.add(1, attrs as unknown as Attributes);
}

/**
 * Increment queue_dead_letter_total for the given queue.
 *
 * Emission site (future): BullMQ `QueueEvents.on("failed", ...)` where
 * `attemptsMade >= attemptsLimit` (the retry budget is exhausted; the
 * job is now in the BullMQ failed-jobs set, which acts as DLQ per
 * shared `queue.config`).
 */
export function recordQueueDeadLetter(attrs: QueueDeadLetterAttrs): void {
  _queueDeadLetter.add(1, attrs as unknown as Attributes);
}

/**
 * Increment queue_retry_total for the given queue.
 *
 * Emission site (future): BullMQ `QueueEvents.on("failed", ...)` where
 * `attemptsMade < attemptsLimit` (the job will be retried).
 */
export function recordQueueRetry(attrs: QueueRetryAttrs): void {
  _queueRetry.add(1, attrs as unknown as Attributes);
}

/**
 * Record a worker job duration observation (seconds).
 *
 * Emission site (future): a job-instrumentation interceptor that wraps
 * every processor's `process(job)` in a try/finally measuring wall-clock
 * duration (plan §5.2).
 */
export function recordWorkerJobDuration(
  attrs: WorkerJobDurationAttrs,
  durationSeconds: number,
): void {
  _workerJobDuration.record(durationSeconds, attrs as unknown as Attributes);
}

/**
 * Increment worker_processing_failure_total for the given job_name +
 * sanitized error_class.
 *
 * Emission site (future): the catch branch of the same job-instrumentation
 * interceptor. `error_class` MUST be sourced via
 * `sanitizeErrorClass(err.constructor.name)`.
 */
export function recordWorkerProcessingFailure(
  attrs: WorkerProcessingFailureAttrs,
): void {
  _workerProcessingFailure.add(1, attrs as unknown as Attributes);
}

/**
 * Increment outbox_dead_letter_total for the given event_type.
 *
 * Emission site: `DrainerProcessor.processRow` — the existing dead-letter
 * branch where `row.attempts >= MAX_ATTEMPTS` after a consumer throw.
 * Called BEFORE `safeMarkDeadLettered` (mirrors PR-A's D4 ordering) so the
 * metric reflects the drainer's decision regardless of persistence outcome.
 */
export function recordOutboxDeadLetter(attrs: OutboxDeadLetterAttrs): void {
  _outboxDeadLetter.add(1, attrs as unknown as Attributes);
}

/**
 * Record an outbox per-row drain duration observation (seconds).
 *
 * Emission site: `DrainerProcessor.processRow` finally — wall-clock from
 * the start of processing to the consumer's return (success path) or the
 * decision branch (failure / no-consumer paths). The histogram lets
 * operators recover p50/p95/p99 per event_type at the query layer.
 */
export function recordOutboxDrainDuration(
  attrs: OutboxDrainDurationAttrs,
  durationSeconds: number,
): void {
  _outboxDrainDuration.record(durationSeconds, attrs as unknown as Attributes);
}

/**
 * Increment erpnext_posting_reconciliation_total (015-POLISH, spec §VII).
 * Emission site: PostingRequestedConsumer.handle — once per posting row that
 * 015-RESOLVE rejects at creation (unmapped_item / unmapped_store →
 * permanently_rejected). Unlabeled — the affected (tenant, store, sale,
 * category) lives on the erpnext_posting_status row + audit, not metric labels.
 * A SIGNAL: emission MUST NOT alter the consumer's insert outcome.
 */
export function recordErpnextPostingReconciliation(): void {
  _erpnextPostingReconciliation.add(1);
}

/**
 * Increment erpnext_posting_reversal_deferred_dead_letter_total (RT-207).
 * Emission site: PostingRequestedConsumer — once, on the final outbox attempt
 * of a reversal still awaiting its sale_post row, just before it throws the
 * deferral the drainer then dead-letters (emit-before-persist, as the drainer's
 * own dead-letter counters). Takes no arguments: unlabeled by design.
 * A SIGNAL: emission MUST NOT alter the consumer's outcome.
 */
export function recordErpnextPostingReversalDeferredDeadLetter(): void {
  _erpnextPostingReversalDeferredDeadLetter.add(1);
}

/** Closed `reason` label set for sale_redrive_total. */
export const SALE_REDRIVE_REASONS = [
  "sale_processing",
  "sale_post_intent",
  "reversal_intent",
] as const satisfies readonly string[];
export type SaleRedriveReason = (typeof SALE_REDRIVE_REASONS)[number];

/**
 * Add `count` to sale_redrive_total{reason} (RT-457). Emission site:
 * SaleRedriveProcessor, once per tick per reason. A SIGNAL: never alters the sweep.
 */
export function recordSaleRedrive(reason: SaleRedriveReason, count: number): void {
  if (count > 0) _saleRedrive.add(count, { reason });
}

/**
 * Add one to inventory_sale_effect_skipped_total{event_type, reason} per
 * skipped line (RT-427). Emission site: SaleProcessingProcessor after its
 * transaction commits. A SIGNAL: never alters the sale.
 */
export function recordInventorySaleEffectSkipped(
  eventType: SaleEffectEvent,
  reason: SkippedEffectReason,
): void {
  _inventorySaleEffectSkipped.add(1, { event_type: eventType, reason });
}

/** Closed `outcome` label set for erpnext_stock_reconciliation_sweep_total. */
export const STOCK_RECONCILIATION_SWEEP_OUTCOMES = [
  "created",
  "skipped_running",
  "skipped_period",
  "skipped_ineligible",
] as const satisfies readonly string[];
export type StockReconciliationSweepOutcome =
  (typeof STOCK_RECONCILIATION_SWEEP_OUTCOMES)[number];

/**
 * Increment erpnext_stock_reconciliation_sweep_total (RT-179). Emission site:
 * StockRunSweepProcessor — once per (tenant, store) with an active stock map.
 * A SIGNAL: emission MUST NOT alter the sweep's outcome.
 */
export function recordStockReconciliationSweep(
  outcome: StockReconciliationSweepOutcome,
): void {
  _erpnextStockReconciliationSweep.add(1, { outcome });
}

/** Closed `outcome` label set for erpnext_stock_run_stranded (RT-688). */
export const STOCK_RUN_STRANDED_OUTCOMES = [
  "report_incomplete",
  "report_complete",
] as const satisfies readonly string[];
export type StockRunStrandedOutcome = (typeof STOCK_RUN_STRANDED_OUTCOMES)[number];

/**
 * Replace the erpnext_stock_run_stranded sample (RT-688). Emission site:
 * StockRunSweepProcessor, once per tick, after the expiry pass. A SIGNAL:
 * emission MUST NOT alter the sweep.
 */
export function setStockRunStranded(
  counts: Readonly<Record<StockRunStrandedOutcome, number>>,
): void {
  stockRunStrandedSample = { ...counts };
}

/**
 * Add `count` to erpnext_stock_run_expired_total (RT-688). Emission site:
 * StockRunSweepProcessor, once per tenant expiry pass. A SIGNAL.
 */
export function recordStockRunExpired(count: number): void {
  if (count > 0) _erpnextStockRunExpired.add(count);
}

// ---------------------------------------------------------------------------
// db_pool_in_use + db_pool_waiters — ObservableGauge addCallback registrar
// ---------------------------------------------------------------------------

/**
 * Register addCallbacks for `db_pool_in_use` and `db_pool_waiters` against
 * the worker's AuditDbPool.
 *
 * Mirrors the API-side `registerDbPoolGauges` in `db.metrics.ts` — each
 * process (API port 9464, worker port 9091) scrapes its own pool separately.
 *
 * Behavior:
 *   - `deps.pool === null` → no-op handle. Matches the no-DB / no-Redis safe
 *     path (both pool and factory are null; no jobs flow).
 *   - Otherwise → registers synchronous callbacks; reads are in-memory
 *     counters on the pool object, no DB round-trip.
 *
 * The returned `{ stop }` handle is called by `WorkerDbPoolGaugeRegistrar`
 * on `onModuleDestroy` so callbacks do not outlive the pool.
 */
export function registerDbPoolGauges(deps: {
  readonly pool: Pool | null;
}): { stop: () => void } {
  return registerPoolGauges(_dbPoolGauges, deps.pool);
}

// ---------------------------------------------------------------------------
// queue_lag_seconds — ObservableGauge addCallback registrar
// ---------------------------------------------------------------------------

/**
 * Dependencies for `registerQueueLagGauge`.
 *
 * `queues` is a map from queue name to a live BullMQ `Queue` reader instance.
 * `null` makes the registrar a no-op (no-Redis path).
 *
 * `getWaitingFn` is an optional injection seam for unit tests — production
 * callers omit it and the default `queue.getWaiting(0, 0)` is used.
 */
export interface QueueLagGaugeDeps {
  readonly queues: ReadonlyMap<string, Queue> | null;
  readonly getWaitingFn?: (
    queue: Queue,
  ) => Promise<ReadonlyArray<{ readonly timestamp: number }>>;
}

/** Observable result shape passed to OTel addCallback functions. */
export interface QueueLagObservableResult {
  observe(value: number, attributes: Attributes): void;
}

/**
 * Build the `queue_lag_seconds` callback function without registering it.
 *
 * Extracted so tests can obtain the real callback via this function and invoke
 * it directly with a mock `QueueLagObservableResult` — exercising the actual
 * production path without requiring a live OTel MetricReader.
 *
 * The returned callback:
 *   - Skips re-execution when a previous tick is still in-flight (re-entrancy
 *     guard; inFlight state is scoped to this closure).
 *   - For each queue in `WORKER_QUEUE_NAMES` present in `queues`: calls
 *     `getWaitingFn`, derives lag = `Math.max(0, (now - oldest.timestamp) / 1000)`,
 *     then calls `observableResult.observe(lag, { queue })`. Clamping to ≥ 0
 *     prevents negative values from producer/consumer clock drift.
 *   - On per-queue error: logs ONE structured stderr line (errorName only) and
 *     skips that queue's observation. Never throws.
 */
export function createQueueLagCallback(
  queues: ReadonlyMap<string, Queue>,
  getWaitingFn: (
    queue: Queue,
  ) => Promise<ReadonlyArray<{ readonly timestamp: number }>>,
): (observableResult: QueueLagObservableResult) => Promise<void> {
  let inFlight = false;

  return async (observableResult: QueueLagObservableResult): Promise<void> => {
    if (inFlight) return;
    inFlight = true;
    try {
      await Promise.all(
        WORKER_QUEUE_NAMES.map(async (queueName) => {
          const queue = queues.get(queueName);
          if (queue === undefined) return;
          try {
            const waiting = await getWaitingFn(queue);
            const first = waiting[0];
            const lag =
              first !== undefined
                ? Math.max(0, (Date.now() - first.timestamp) / 1000)
                : 0;
            observableResult.observe(lag, {
              queue: queueName,
            } as Attributes);
          } catch (err: unknown) {
            const errorName =
              err instanceof Error ? err.name || "Error" : "UnknownError";
            process.stderr.write(
              JSON.stringify({
                level: "error",
                component: "queue.lag.gauge",
                message: "queue_lag_seconds callback failed",
                queue: queueName,
                errorName,
              }) + "\n",
            );
          }
        }),
      );
    } finally {
      inFlight = false;
    }
  };
}

/**
 * Register the `queue_lag_seconds` ObservableGauge callback.
 *
 * Behavior:
 *   - `deps.queues === null` → no-op handle (no Redis).
 *   - Otherwise → builds the callback via `createQueueLagCallback` and
 *     registers it with the OTel `_queueLag` instrument. At each scrape,
 *     for each queue in `WORKER_QUEUE_NAMES`, the callback calls
 *     `queue.getWaiting(0, 0)` and observes lag in seconds (clamped ≥ 0).
 *
 * The returned `{ stop }` handle removes the callback. `QueueLagGaugeRegistrar`
 * calls it on `onModuleDestroy` so the callback does not outlive the Queue
 * reader connections.
 */
export function registerQueueLagGauge(
  deps: QueueLagGaugeDeps,
): { stop: () => void } {
  const queues = deps.queues;
  if (queues === null) {
    return { stop: () => undefined };
  }

  const getWaiting =
    deps.getWaitingFn ?? ((q: Queue) => q.getWaiting(0, 0));
  const callback = createQueueLagCallback(queues, getWaiting);

  _queueLag.addCallback(callback);
  return {
    stop: () => {
      _queueLag.removeCallback(callback);
    },
  };
}

// ---------------------------------------------------------------------------
// outbox_pending_total — ObservableGauge addCallback registrar (T595 PR-B-2)
// ---------------------------------------------------------------------------

/**
 * Shape of one row returned by the pending-events query. The pg driver
 * serialises bigint as string; the registrar casts to Number at the boundary
 * (safe because the outbox row count cannot realistically exceed 2^53).
 */
export interface OutboxPendingRow {
  readonly event_type: string;
  readonly count: number;
}

/**
 * Dependencies for `registerOutboxPendingGauge`.
 *
 * `pool` is the `AuditDbPool.pool` value — a real `pg.Pool` in production or
 * `null` on the safe non-prod / no-DB path. `null` makes the registrar a no-op
 * (no callback registered).
 *
 * `pendingRows` is the per-client read, owned by `outbox` (RT-1551:
 * `outbox/pending-by-event-type.ts`, bound by the worker root through the
 * `OUTBOX_PENDING_ROWS` token so observability never imports outbox). The
 * registrar runs it wrapped in `runWithTenantContext` with
 * `{ tenantId: null, isPlatformAdmin: true }`. The outbox RLS policy
 * permits the platform-admin context to SELECT rows from every tenant,
 * mirroring `claimBatch` (packages/db/src/outbox/repository.ts).
 *
 * `queryFn` is an OPTIONAL injection seam for unit tests that replaces the
 * whole pool-level query. With a real pool, one of the two is required.
 */
export interface OutboxPendingGaugeDeps {
  readonly pool: Pool | null;
  readonly pendingRows?: OutboxPendingRowsQuery;
  readonly queryFn?: (pool: Pool) => Promise<OutboxPendingRow[]>;
}

/** The per-client read of pending outbox rows (implemented by the `outbox` module, RT-1551). */
export type OutboxPendingRowsQuery = (client: {
  query(sql: string, values?: unknown[]): Promise<{ rows: Array<{ event_type: string; count: string }> }>;
}) => Promise<OutboxPendingRow[]>;

/**
 * Scrape-time query: `pendingRows` (outbox's read) under
 * `runWithTenantContext(pool, { tenantId: null, isPlatformAdmin: true }, ...)`
 * so the outbox_events RLS policy lets the SELECT aggregate across tenants.
 *
 * Imports are LAZY (require-style) inside the function body to keep
 * worker.metrics.ts free of a load-time dependency on @data-pulse-2/db.
 * The module's existing load-time imports are already package-graph
 * verified (PR #245); adding @data-pulse-2/db at module load would force
 * a behavioral re-test of the `production-import-order.spec.ts` regression
 * surface for no real benefit — the registrar's query path runs at scrape
 * time, well after Nest init.
 */
async function defaultPendingQuery(pool: Pool, pendingRows: OutboxPendingRowsQuery): Promise<OutboxPendingRow[]> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { runWithTenantContext } = require("@data-pulse-2/db") as {
    runWithTenantContext: <T>(
      pool: Pool,
      ctx: { tenantId: string | null; isPlatformAdmin: boolean },
      work: (client: {
        query: (
          sql: string,
          values?: unknown[],
        ) => Promise<{
          rows: Array<{ event_type: string; count: string }>;
        }>;
      }) => Promise<T>,
    ) => Promise<T>;
  };
  return await runWithTenantContext(
    pool,
    { tenantId: null, isPlatformAdmin: true },
    // RT-1551: the SQL is outbox's (`outbox/pending-by-event-type.ts`); the platform-admin context stays here.
    (client) => pendingRows(client),
  );
}

/**
 * Register the `outbox_pending_total` ObservableGauge callback.
 *
 * Behavior:
 *   - `deps.pool === null` (NoOp / dev path): returns immediately with a
 *     no-op `stop` handle. No callback is registered. Gauge stays unobserved;
 *     dashboards render "no data" for the missing scrape window, which is
 *     the truthful signal — there is no DB to count against.
 *   - Otherwise: registers an OTel `addCallback`. At each scrape the
 *     callback runs the (optionally injected) `queryFn`, then calls
 *     `observableResult.observe(count, { event_type })` for each row.
 *
 * Re-entrancy:
 *   The callback skips re-execution if a previous tick is still in-flight.
 *   OTel default scrape cadence is ~60s and the query (two GROUP BYs, each
 *   served by a partial index: `outbox_events_drainer_claim_idx` and
 *   `outbox_events_stale_claim_idx`; RT-1765) completes in milliseconds,
 *   so this is defense-in-depth rather than a hot path.
 *
 * Failure handling:
 *   The callback NEVER throws. A query error writes ONE structured
 *   stderr line (errorName only — no `err.message`, mirrors
 *   `DrainerProcessor.logError`) and returns without observing anything;
 *   the next scrape gets a fresh attempt.
 *
 * The returned `{ stop }` handle removes the callback. `WorkerModule`'s
 * `OutboxPendingGaugeRegistrar.onModuleDestroy` calls it during graceful
 * shutdown so a teardown does not leave a dangling callback that would
 * try to query a closed pool.
 */
export function registerOutboxPendingGauge(
  deps: OutboxPendingGaugeDeps,
): { stop: () => void } {
  const pool = deps.pool;
  if (pool === null) {
    // Safe no-DB path. No callback registered; nothing to stop.
    return { stop: () => undefined };
  }

  const pendingRows = deps.pendingRows;
  const queryFn =
    deps.queryFn ?? (pendingRows ? (p: Pool) => defaultPendingQuery(p, pendingRows) : undefined);
  if (queryFn === undefined) {
    // Fail closed at wiring time: a pool with no read would register a gauge that never observes.
    throw new Error("registerOutboxPendingGauge: pendingRows (the outbox read) is required when a pool is set (RT-1551)");
  }
  let inFlight = false;

  const callback = async (observableResult: {
    observe(value: number, attributes: Attributes): void;
  }): Promise<void> => {
    if (inFlight) return;
    inFlight = true;
    try {
      const rows = await queryFn(pool);
      for (const row of rows) {
        observableResult.observe(row.count, {
          event_type: row.event_type,
        } as Attributes);
      }
    } catch (err: unknown) {
      // OTel callbacks MUST NOT throw. Log a redacted single line and
      // return — the next scrape retries. `errorName` only, never
      // `err.message`: Postgres error messages can embed parameter values
      // and runtime data (matrix §3.3, drainer.processor.logError).
      const errorName =
        err instanceof Error ? err.name || "Error" : "UnknownError";
      process.stderr.write(
        JSON.stringify({
          level: "error",
          component: "outbox.pending.gauge",
          message: "outbox_pending_total callback failed",
          errorName,
        }) + "\n",
      );
    } finally {
      inFlight = false;
    }
  };

  _outboxPending.addCallback(callback);
  return {
    stop: () => {
      _outboxPending.removeCallback(callback);
    },
  };
}

/** Closed `outcome` label set for sync_failure_alert_total (RT-1034). */
export const SYNC_FAILURE_ALERT_OUTCOMES = [
  "fired",
  "suppressed",
  "delivered",
  "failed",
  "stale",
] as const satisfies readonly string[];
export type SyncFailureAlertOutcome = (typeof SYNC_FAILURE_ALERT_OUTCOMES)[number];

/**
 * Add one to sync_failure_alert_total{outcome} (RT-1034). Emission site:
 * SyncFailureAlertProcessor. A SIGNAL: emission MUST NOT alter the alert's outcome.
 */
export function recordSyncFailureAlert(outcome: SyncFailureAlertOutcome): void {
  _syncFailureAlert.add(1, { outcome });
}

/** Add one to support_access_notice_total{outcome} (RTV-58). A SIGNAL: it never changes the sweep. */
export function recordSupportAccessNotice(outcome: "sent" | "failed" | "skipped"): void {
  _supportAccessNotice.add(1, { outcome });
}
