/**
 * Worker test config.
 *
 * Test segmentation (CI):
 *   - `fast` job (no Docker): default — Testcontainers-backed outbox suites
 *     are excluded via `testPathIgnorePatterns`. Set in jest config rather
 *     than via CLI to avoid shell-escaping issues with regex backslashes
 *     across Linux/Windows/pnpm boundaries.
 *   - `db-integration` job (Docker available): set
 *     `WORKER_INCLUDE_DB_TESTS=1` in the environment to clear the exclusion
 *     so the integration outbox suites run.
 *
 * Locally:
 *   - Default behaviour matches the `fast` job (no Docker required).
 *   - To exercise the Testcontainers suites locally, run with
 *     `WORKER_INCLUDE_DB_TESTS=1`.
 */
const includeDbBackedTests =
  process.env.WORKER_INCLUDE_DB_TESTS === "1";

const dockerOutboxSuites = includeDbBackedTests
  ? []
  : [String.raw`/outbox/retry-budget\.spec\.ts$`,
     String.raw`/outbox/idempotent-consumer\.spec\.ts$`,
     String.raw`/outbox/tenant-context\.spec\.ts$`,
     // 008-WORKER Testcontainers suites — Docker-free fast job excludes them,
     // db-integration job clears the exclusion via WORKER_INCLUDE_DB_TESTS=1.
     String.raw`/sales/processing\.spec\.ts$`,
     String.raw`/sales/idempotent-processing\.spec\.ts$`,
     // DP-008-LIVELOOP Slice 2 end-to-end (capture → drain → consume → process).
     String.raw`/sales/dp-008-liveloop\.e2e\.spec\.ts$`,
     // 015-US1-FEED posting-requested consumer (resolve eligibility + insert).
     String.raw`/erpnext-posting/posting-requested-consumer\.spec\.ts$`,
     // 017-US3 reconciliation-run processor (009 on-hand vs ERPNext-Bin compare).
     String.raw`/erpnext-reconciliation/reconciliation-run\.spec\.ts$`,
     // RT-428 pending-aware 017 run (activated vs legacy tenant).
     String.raw`/erpnext-reconciliation/pending-aware-run\.spec\.ts$`,
     // RT-457 sale re-drive sweep against real Postgres.
     String.raw`/sales/sale-redrive\.integration\.spec\.ts$`,
     // RT-1768 EXPLAIN of the re-drive statements on a seeded tenant (prints plans, no timing gate).
     String.raw`/sales/sale-redrive\.explain\.integration\.spec\.ts$`,
     // RT-427 sale effects written with the intent and linked by the consumer.
     String.raw`/sales/sale-effects\.integration\.spec\.ts$`,
     // RT-451 S5 pre-bind voids / returns / reversals committed once by the bind.
     String.raw`/sales/tracking-resolution\.integration\.spec\.ts$`,
     // RT-451 S6 tracking frozen with the posting resolution (0095).
     String.raw`/erpnext-posting/posting-resolution-tracking\.integration\.spec\.ts$`,
     // RT-453 identity birth in the 017 run and tracking-grain reconciliation.
     String.raw`/erpnext-reconciliation/tracking-grain-run\.spec\.ts$`,
     // RT-1034 sync-failure email alert against real Postgres (RLS, dedup, least-privilege role).
     String.raw`/sync-failure-alert/sync-failure-alert\.integration\.spec\.ts$`,
     // RTV-153 waiting alerts against real Postgres (tills, postings, the alert role).
     String.raw`/sync-failure-alert/waiting-alerts\.integration\.spec\.ts$`,
     // RTV-58 support notice sweep against real Postgres (RLS, claims, two workers).
     String.raw`/platform-support-sessions/support-notice\.integration\.spec\.ts$`,
     // RT-1765 outbox pending gauge query against real Postgres (counts + partial-index plan).
     String.raw`/outbox/pending-gauge-query\.integration\.spec\.ts$`];

/** @type {import('jest').Config} */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  rootDir: ".",
  testMatch: ["**/test/**/*.spec.ts"],
  testPathIgnorePatterns: ["/node_modules/", ...dockerOutboxSuites],
  moduleFileExtensions: ["ts", "js", "json"],
  // Mirrors apps/api/jest.config.cjs — see that file for why ts-jest is
  // pinned to this exact tsconfig with `isolatedModules: true`.
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        tsconfig: "<rootDir>/tsconfig.json",
        isolatedModules: true,
      },
    ],
  },
  clearMocks: true,
  restoreMocks: true,
  testTimeout: 30000,
  verbose: false,
  collectCoverageFrom: [
    "src/**/*.ts",
    "!src/**/*.spec.ts",
    "!src/**/*.d.ts",
    "!src/main.ts",
  ],
  coverageThreshold: {
    global: {
      statements: 80,
      branches: 80,
      functions: 80,
      lines: 80,
    },
  },
};
