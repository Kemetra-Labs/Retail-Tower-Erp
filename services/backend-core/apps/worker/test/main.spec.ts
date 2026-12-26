/**
 * T090 — main.ts bootstrap spec.
 *
 * Smoke-tests the bootstrap function. Injects:
 *   - a fake Nest application context (so we never spin up real DI),
 *   - a fake `process` that captures signal handlers and `exit()` calls
 *     (so Jest itself never exits),
 *   - a fake stderr sink (so we can assert the structured log line).
 *
 * No Redis. No BullMQ. No real `process.exit`.
 */
import {
  bootstrap,
  type ProcessLike,
  type StderrLike,
} from "../src/main";
import type { INestApplicationContext } from "@nestjs/common";
import { assertPricingAuthoritySupported } from "@data-pulse-2/db";
import { EmailWorker } from "../src/email/email.worker";
import { AuditWorker } from "../src/audit/audit.worker";
import { SaleWorker } from "../src/sales/sale.worker";
import { AuditRetentionWorker } from "../src/audit/audit-retention.worker";
import { OutboxRetentionWorker } from "../src/outbox/retention.worker";
import { StockRunSweepWorker } from "../src/erp-sync/erpnext-reconciliation/stock-run-sweep.worker";
import { ReservationSweepWorker } from "../src/ai-usage/reservation-sweep.worker";
import { ReplayPurgeWorker } from "../src/pos-cashier-admissions/replay-purge.worker";
import { SaleRedriveWorker } from "../src/sales/sale-redrive.worker";
import { ProvisioningSweepWorker } from "../src/erp-provisioning/provisioning-sweep.worker";
import { ImportRetentionWorker } from "../src/catalog/catalog-import/import-retention.worker";
import { SupportNoticeWorker } from "../src/platform-support-sessions/support-notice.worker";
import { MorningBriefingWorker } from "../src/morning-briefing/morning-briefing.worker";
import { SyncFailureAlertWorker } from "../src/sync-failure-alert/sync-failure-alert.worker";
import { RepeatableWorker } from "../src/common/repeatable-worker";
import { WorkerModule } from "../src/worker.module";

jest.mock("@data-pulse-2/db", () => {
  const actual = jest.requireActual("@data-pulse-2/db");
  return { ...actual, assertPricingAuthoritySupported: jest.fn(actual.assertPricingAuthoritySupported) };
});

class FakeEmailWorker {
  starts = 0;
  start(): void {
    this.starts += 1;
  }
  async close(): Promise<void> {
    // app.close() invokes onModuleDestroy on the real worker; the fake
    // context calls this directly via its `close` member.
  }
  async onModuleDestroy(): Promise<void> {
    // not exercised in these tests
  }
}

class FakeAuditWorker {
  starts = 0;
  start(): void {
    this.starts += 1;
  }
  async close(): Promise<void> {
    // see FakeEmailWorker
  }
  async onModuleDestroy(): Promise<void> {
    // not exercised in these tests
  }
}

class FakeSaleWorker {
  starts = 0;
  start(): void {
    this.starts += 1;
  }
  async close(): Promise<void> {
    // see FakeEmailWorker
  }
  async onModuleDestroy(): Promise<void> {
    // not exercised in these tests
  }
}

/** RT-123: both retention workers share this start/close shape. */
class FakeRetentionWorker {
  starts = 0;
  start(): void {
    this.starts += 1;
  }
  async close(): Promise<void> {
    // see FakeEmailWorker
  }
}

class FakeAppContext implements Partial<INestApplicationContext> {
  closed = 0;
  closeReject?: Error;
  readonly auditRetentionWorker = new FakeRetentionWorker();
  readonly outboxRetentionWorker = new FakeRetentionWorker();
  readonly stockRunSweepWorker = new FakeRetentionWorker();
  readonly replayPurgeWorker = new FakeRetentionWorker();
  readonly saleRedriveWorker = new FakeRetentionWorker();
  readonly reservationSweepWorker = new FakeRetentionWorker();
  readonly provisioningSweepWorker = new FakeRetentionWorker();
  readonly importRetentionWorker = new FakeRetentionWorker();
  readonly syncFailureAlertWorker = new FakeRetentionWorker();
  readonly supportNoticeWorker = new FakeRetentionWorker();
  readonly morningBriefingWorker = new FakeRetentionWorker();
  /** Every token `bootstrap` resolved, with the fake it got back (RT-1358 guard). */
  readonly resolved = new Map<unknown, { starts: number }>();
  constructor(
    private readonly emailWorker: FakeEmailWorker,
    private readonly auditWorker: FakeAuditWorker,
    private readonly saleWorker: FakeSaleWorker,
  ) {}

  // Only `get` and `close` are used by `bootstrap`. `get` dispatches by
  // token: `EmailWorker` → fake email; `AuditWorker` → fake audit;
  // `SaleWorker` → fake sale. Anything else throws so a future bootstrap
  // addition surfaces here instead of silently returning the wrong fake.
  get<TInput = unknown, TResult = TInput>(token: TInput): TResult {
    const fake = this.lookup<TInput, TResult>(token);
    this.resolved.set(token, fake as unknown as { starts: number });
    return fake;
  }
  private lookup<TInput, TResult>(token: TInput): TResult {
    if ((token as unknown) === ProvisioningSweepWorker) {
      return this.provisioningSweepWorker as unknown as TResult;
    }
    if ((token as unknown) === SyncFailureAlertWorker) {
      return this.syncFailureAlertWorker as unknown as TResult;
    }
    if ((token as unknown) === MorningBriefingWorker) {
      return this.morningBriefingWorker as unknown as TResult;
    }
    if ((token as unknown) === SupportNoticeWorker) {
      return this.supportNoticeWorker as unknown as TResult;
    }
    if ((token as unknown) === ImportRetentionWorker) {
      return this.importRetentionWorker as unknown as TResult;
    }
    if ((token as unknown) === EmailWorker) {
      return this.emailWorker as unknown as TResult;
    }
    if ((token as unknown) === AuditWorker) {
      return this.auditWorker as unknown as TResult;
    }
    if ((token as unknown) === SaleWorker) {
      return this.saleWorker as unknown as TResult;
    }
    if ((token as unknown) === AuditRetentionWorker) {
      return this.auditRetentionWorker as unknown as TResult;
    }
    if ((token as unknown) === OutboxRetentionWorker) {
      return this.outboxRetentionWorker as unknown as TResult;
    }
    if ((token as unknown) === StockRunSweepWorker) {
      return this.stockRunSweepWorker as unknown as TResult;
    }
    if ((token as unknown) === ReplayPurgeWorker) {
      return this.replayPurgeWorker as unknown as TResult;
    }
    if ((token as unknown) === SaleRedriveWorker) {
      return this.saleRedriveWorker as unknown as TResult;
    }
    if ((token as unknown) === ReservationSweepWorker) {
      return this.reservationSweepWorker as unknown as TResult;
    }
    throw new Error(
      `FakeAppContext.get: unknown token ${String(token)} — extend the fake.`,
    );
  }
  async close(): Promise<void> {
    this.closed += 1;
    if (this.closeReject) throw this.closeReject;
  }
}

class FakeProcess implements ProcessLike {
  handlers: Partial<
    Record<"SIGTERM" | "SIGINT", Array<(s: "SIGTERM" | "SIGINT") => void>>
  > = {};
  exits: number[] = [];

  on(
    event: "SIGTERM" | "SIGINT",
    listener: (signal: "SIGTERM" | "SIGINT") => void,
  ): unknown {
    (this.handlers[event] ??= []).push(listener);
    return this;
  }
  exit(code: number): void {
    this.exits.push(code);
  }
  fire(event: "SIGTERM" | "SIGINT"): Promise<void> {
    const handlers = this.handlers[event] ?? [];
    for (const h of handlers) h(event);
    // Allow the queued microtasks (the `void shutdown(...)` chain) to settle.
    return new Promise((resolve) => setImmediate(resolve));
  }
}

class FakeStderr implements StderrLike {
  lines: string[] = [];
  write(line: string): boolean {
    this.lines.push(line);
    return true;
  }
}

async function setup(): Promise<{
  emailWorker: FakeEmailWorker;
  auditWorker: FakeAuditWorker;
  saleWorker: FakeSaleWorker;
  ctx: FakeAppContext;
  proc: FakeProcess;
  stderr: FakeStderr;
  triggerShutdown: (s: "SIGTERM" | "SIGINT") => Promise<void>;
}> {
  const emailWorker = new FakeEmailWorker();
  const auditWorker = new FakeAuditWorker();
  const saleWorker = new FakeSaleWorker();
  const ctx = new FakeAppContext(emailWorker, auditWorker, saleWorker);
  const proc = new FakeProcess();
  const stderr = new FakeStderr();
  const result = await bootstrap({
    checkPricingAuthority: async () => undefined,
    createContext: async () =>
      ctx as unknown as INestApplicationContext,
    process: proc,
    stderr,
  });
  return {
    emailWorker,
    auditWorker,
    saleWorker,
    ctx,
    proc,
    stderr,
    triggerShutdown: result.triggerShutdown,
  };
}

describe("bootstrap — pricing startup guard (RTV-21)", () => {
  it("never creates the context when the guard refuses", async () => {
    const createContext = jest.fn();
    await expect(
      bootstrap({
        checkPricingAuthority: async () => {
          throw new Error("pricing startup guard: refused");
        },
        createContext,
        process: new FakeProcess(),
        stderr: new FakeStderr(),
      }),
    ).rejects.toThrow("pricing startup guard: refused");
    expect(createContext).not.toHaveBeenCalled();
  });

  it("runs the real check on DATABASE_URL by default, and its refusal stops the start", async () => {
    const original = process.env["DATABASE_URL"];
    process.env["DATABASE_URL"] = "postgres://nobody@127.0.0.1:1/none";
    const createContext = jest.fn();
    // This build declares pricing support, so the real guard passes without a query
    // (packages/db covers what it does when it does not).
    jest.mocked(assertPricingAuthoritySupported).mockRejectedValueOnce(new Error("pricing startup guard: refused"));
    try {
      await expect(
        bootstrap({ createContext, process: new FakeProcess(), stderr: new FakeStderr() }),
      ).rejects.toThrow("pricing startup guard: refused");
      expect(assertPricingAuthoritySupported).toHaveBeenLastCalledWith("postgres://nobody@127.0.0.1:1/none");
    } finally {
      if (original === undefined) delete process.env["DATABASE_URL"];
      else process.env["DATABASE_URL"] = original;
    }
    expect(createContext).not.toHaveBeenCalled();
  });
});

describe("bootstrap — happy path", () => {
  it("creates the context, resolves EmailWorker, calls start()", async () => {
    const { emailWorker } = await setup();
    expect(emailWorker.starts).toBe(1);
  });

  it("creates the context, resolves AuditWorker, calls start()", async () => {
    const { auditWorker } = await setup();
    expect(auditWorker.starts).toBe(1);
  });

  it("creates the context, resolves SaleWorker, calls start()", async () => {
    const { saleWorker } = await setup();
    expect(saleWorker.starts).toBe(1);
  });

  it("starts all three workers exactly once each", async () => {
    const { emailWorker, auditWorker, saleWorker } = await setup();
    expect(emailWorker.starts).toBe(1);
    expect(auditWorker.starts).toBe(1);
    expect(saleWorker.starts).toBe(1);
  });

  it("RT-123: starts the audit and outbox retention workers exactly once each", async () => {
    const { ctx } = await setup();
    expect(ctx.auditRetentionWorker.starts).toBe(1);
    expect(ctx.outboxRetentionWorker.starts).toBe(1);
  });

  it("RT-179: starts the stock reconciliation sweep worker exactly once", async () => {
    const { ctx } = await setup();
    expect(ctx.stockRunSweepWorker.starts).toBe(1);
  });

  it("RT-209: starts the cashier-admission replay purge worker exactly once", async () => {
    const { ctx } = await setup();
    expect(ctx.replayPurgeWorker.starts).toBe(1);
  });

  it("RT-457: starts the sale re-drive worker exactly once", async () => {
    const { ctx } = await setup();
    expect(ctx.saleRedriveWorker.starts).toBe(1);
    expect(ctx.reservationSweepWorker.starts).toBe(1);
  });

  it("RT-1358: starts the ERP provisioning sweep worker exactly once", async () => {
    const { ctx } = await setup();
    expect(ctx.provisioningSweepWorker.starts).toBe(1);
  });

  it("RT-1503: starts the catalog import retention worker exactly once", async () => {
    const { ctx } = await setup();
    expect(ctx.importRetentionWorker.starts).toBe(1);
  });

  it("RT-1034: starts the sync-failure alert worker exactly once", async () => {
    const { ctx } = await setup();
    expect(ctx.syncFailureAlertWorker.starts).toBe(1);
  });

  it("RT-1358: starts every RepeatableWorker that WorkerModule registers", async () => {
    // A repeatable scheduler registers its job at module init, but the worker
    // only consumes the queue after an explicit start(). A worker registered
    // in WorkerModule and missing from bootstrap leaves its queue unconsumed
    // (RT-1400: erp-provisioning-sweep lag grew 1 s per second on the lab).
    // Scope: direct class providers of WorkerModule only; object-form
    // providers, imported modules and the non-repeatable email/audit/sale
    // workers keep their own tests above.
    const providers = (Reflect.getMetadata("providers", WorkerModule) ?? []) as unknown[];
    const repeatable = providers.filter(
      (p): p is abstract new (...args: never[]) => RepeatableWorker =>
        typeof p === "function" && p.prototype instanceof RepeatableWorker,
    );
    expect(repeatable.length).toBeGreaterThan(0);
    const { ctx } = await setup();
    const notStarted = repeatable
      .filter((w) => (ctx.resolved.get(w)?.starts ?? 0) !== 1)
      .map((w) => w.name);
    expect(notStarted).toEqual([]);
  });

  it("registers SIGTERM and SIGINT handlers exactly once", async () => {
    const { proc } = await setup();
    expect(proc.handlers["SIGTERM"]).toHaveLength(1);
    expect(proc.handlers["SIGINT"]).toHaveLength(1);
  });

  it("writes a structured 'started' line to stderr", async () => {
    const { stderr } = await setup();
    const startLine = stderr.lines.find((l) => l.includes("\"message\":\"started\""));
    expect(startLine).toBeDefined();
    const parsed = JSON.parse(startLine!.trim()) as Record<string, string>;
    expect(parsed["level"]).toBe("info");
    expect(parsed["component"]).toBe("worker.bootstrap");
  });

  it("returns all three worker references for callers", async () => {
    const emailWorker = new FakeEmailWorker();
    const auditWorker = new FakeAuditWorker();
    const saleWorker = new FakeSaleWorker();
    const ctx = new FakeAppContext(emailWorker, auditWorker, saleWorker);
    const proc = new FakeProcess();
    const stderr = new FakeStderr();
    const result = await bootstrap({
      checkPricingAuthority: async () => undefined,
      createContext: async () =>
        ctx as unknown as INestApplicationContext,
      process: proc,
      stderr,
    });
    expect(result.emailWorker).toBe(
      emailWorker as unknown as EmailWorker,
    );
    expect(result.auditWorker).toBe(
      auditWorker as unknown as AuditWorker,
    );
    expect(result.saleWorker).toBe(
      saleWorker as unknown as SaleWorker,
    );
    expect(result.auditRetentionWorker).toBe(
      ctx.auditRetentionWorker as unknown as AuditRetentionWorker,
    );
    expect(result.outboxRetentionWorker).toBe(
      ctx.outboxRetentionWorker as unknown as OutboxRetentionWorker,
    );
    expect(result.stockRunSweepWorker).toBe(
      ctx.stockRunSweepWorker as unknown as StockRunSweepWorker,
    );
    expect(result.replayPurgeWorker).toBe(
      ctx.replayPurgeWorker as unknown as ReplayPurgeWorker,
    );
    expect(result.saleRedriveWorker).toBe(
      ctx.saleRedriveWorker as unknown as SaleRedriveWorker,
    );
    expect(result.reservationSweepWorker).toBe(
      ctx.reservationSweepWorker as unknown as ReservationSweepWorker,
    );
    expect(result.provisioningSweepWorker).toBe(
      ctx.provisioningSweepWorker as unknown as ProvisioningSweepWorker,
    );
    expect(result.importRetentionWorker).toBe(
      ctx.importRetentionWorker as unknown as ImportRetentionWorker,
    );
    expect(result.syncFailureAlertWorker).toBe(
      ctx.syncFailureAlertWorker as unknown as SyncFailureAlertWorker,
    );
    expect(result.supportNoticeWorker).toBe(ctx.supportNoticeWorker as unknown as SupportNoticeWorker);
  });
});

describe("bootstrap — shutdown sequence", () => {
  it("on SIGTERM, awaits app.close() then exits with code 0", async () => {
    const { ctx, proc, stderr } = await setup();
    await proc.fire("SIGTERM");
    expect(ctx.closed).toBe(1);
    expect(proc.exits).toEqual([0]);
    const shutdownLine = stderr.lines.find((l) =>
      l.includes("\"message\":\"shutdown\""),
    );
    expect(shutdownLine).toBeDefined();
    const parsed = JSON.parse(shutdownLine!.trim()) as Record<string, string>;
    expect(parsed["signal"]).toBe("SIGTERM");
  });

  it("on SIGINT, awaits app.close() then exits with code 0", async () => {
    const { ctx, proc } = await setup();
    await proc.fire("SIGINT");
    expect(ctx.closed).toBe(1);
    expect(proc.exits).toEqual([0]);
  });

  it("is idempotent — a second SIGTERM does not re-close the app", async () => {
    const { ctx, proc } = await setup();
    await proc.fire("SIGTERM");
    await proc.fire("SIGTERM");
    expect(ctx.closed).toBe(1);
    expect(proc.exits).toEqual([0]);
  });

  it("logs and still exits if app.close() throws", async () => {
    const emailWorker = new FakeEmailWorker();
    const auditWorker = new FakeAuditWorker();
    const saleWorker = new FakeSaleWorker();
    const ctx = new FakeAppContext(emailWorker, auditWorker, saleWorker);
    ctx.closeReject = new Error("redis disconnect failed");
    const proc = new FakeProcess();
    const stderr = new FakeStderr();
    await bootstrap({
      checkPricingAuthority: async () => undefined,
      createContext: async () =>
        ctx as unknown as INestApplicationContext,
      process: proc,
      stderr,
    });
    await proc.fire("SIGTERM");
    const failLine = stderr.lines.find((l) =>
      l.includes("\"message\":\"shutdown_failed\""),
    );
    expect(failLine).toBeDefined();
    expect(proc.exits).toEqual([0]);
  });

  it("triggerShutdown can be invoked directly (test hook)", async () => {
    const { ctx, proc, triggerShutdown } = await setup();
    await triggerShutdown("SIGTERM");
    expect(ctx.closed).toBe(1);
    expect(proc.exits).toEqual([0]);
  });

  it("shuts down both workers via a single app.close() call (Nest lifecycle)", async () => {
    // Both workers' onModuleDestroy hooks are owned by Nest. The
    // bootstrap shutdown path must NOT call worker.close() directly —
    // it calls app.close(), which fans out via Nest. We assert the
    // app-level close happens exactly once on signal.
    const { ctx, proc } = await setup();
    await proc.fire("SIGTERM");
    expect(ctx.closed).toBe(1);
  });
});
