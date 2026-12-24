/**
 * RTV-58 — `SupportNoticeProcessor`: sends the support access notices by email.
 *
 * Every minute, for every tenant: claim one due notice at a time, send it, mark it sent. A refused
 * address costs that notice one attempt and nothing else; it is tried again later, without an end.
 *
 * Sign of life: the API starts an emergency entry only while notices are being sent. A tick leaves
 * it only when the sweep is on, the mail transport is real, no database call failed, every tenant was
 * reached in time, and mail is not known to be down. Mail counts as down while a notice created
 * after the last send has failed, until any notice is sent or a day has passed. That is read from the
 * notices themselves, so quiet ticks, restarts and withdrawn requests change nothing. A failed notice
 * created before the last send counts as a wrong address: an outage that starts between two sends
 * therefore shows only with the next new notice.
 *
 * OFF unless `SUPPORT_NOTICES_ENABLED=true`. Logs carry counts and error classes, never an address,
 * a name or an error message.
 */
import { errorFields } from "../common/error-class-name";
import { SUPPORT_NOTICE_MAX_PER_TENANT, SUPPORT_NOTICE_TICK_BUDGET_MS } from "./support-notice.config";
import type { DueNotice, SupportNoticeRepository, SupportNoticeTimes } from "./support-notice.repository";
import { renderSupportNoticeEmail, type SupportNoticeEmail } from "./support-notice.template";

/** BullMQ job (and job-scheduler) name; the queue name itself. */
export const SUPPORT_NOTICE_JOB_NAME = "support-notice-sweep";

const COMPONENT = "support-notice.sweep";

/** The worker's `EmailAdapter`, and whether it reaches a real provider. */
interface SupportNoticeMail {
  readonly real: boolean;
  send(message: SupportNoticeEmail): Promise<void>;
}
export interface SupportNoticeHeartbeat {
  beat(): Promise<void>;
}
type SupportNoticeOutcome = "sent" | "failed" | "skipped";
export type SupportNoticeLog = (line: Readonly<Record<string, string | number | boolean>>) => void;

export interface SupportNoticeResult {
  readonly state: "off" | "unusable" | "swept";
  readonly sent: number;
  readonly failed: number;
  readonly skipped: number;
  readonly failedTenants: number;
}

class UnknownSupportNoticeJobError extends Error {
  constructor(name: string) {
    super(`Unknown support notice job name: '${name}'`);
    this.name = "UnknownSupportNoticeJobError";
  }
}

export class SupportNoticeIncompleteError extends Error {
  constructor(failedTenants: number) {
    super(`support notice sweep incomplete: ${failedTenants} tenant(s) failed`);
    this.name = "SupportNoticeIncompleteError";
  }
}

export interface SupportNoticeProcessorDeps {
  readonly repo: SupportNoticeRepository;
  readonly mail: SupportNoticeMail;
  readonly heartbeat: SupportNoticeHeartbeat;
  readonly enabled: boolean;
  readonly record?: (outcome: SupportNoticeOutcome) => void;
  readonly clock?: () => number;
  readonly log?: SupportNoticeLog;
}

type Tally = { -readonly [K in keyof Omit<SupportNoticeResult, "state">]: number };

/** Down when the newest failing notice is newer than the last send, over all tenants. */
function mailIsDown(times: readonly SupportNoticeTimes[]): boolean {
  const newest = (of: (t: SupportNoticeTimes) => Date | null): number => Math.max(0, ...times.map((t) => of(t)?.getTime() ?? 0));
  return newest((t) => t.failingSince) > newest((t) => t.lastSent);
}

export class SupportNoticeProcessor {
  private readonly clock: () => number;
  private readonly log: SupportNoticeLog;
  private stopping = false;

  constructor(private readonly deps: SupportNoticeProcessorDeps) {
    this.clock = deps.clock ?? Date.now;
    this.log = deps.log ?? ((line) => void process.stderr.write(JSON.stringify(line) + "\n"));
  }

  /** The worker is shutting down: finish the send in hand and claim nothing more. */
  stop(): void {
    this.stopping = true;
  }

  async process(jobName: string): Promise<SupportNoticeResult> {
    if (jobName !== SUPPORT_NOTICE_JOB_NAME) throw new UnknownSupportNoticeJobError(jobName);
    const tally: Tally = { sent: 0, failed: 0, skipped: 0, failedTenants: 0 };
    if (!this.deps.enabled) return { state: "off", ...tally };
    if (!(await this.deps.repo.isUsable())) {
      this.log({ level: "warn", component: COMPONENT, message: "sweep_skipped_table_not_usable" });
      return { state: "unusable", ...tally };
    }

    const stopAt = this.clock() + SUPPORT_NOTICE_TICK_BUDGET_MS;
    const times: SupportNoticeTimes[] = [];
    // sequential: one tenant at a time keeps the load bounded and isolates a tenant's failure.
    for (const tenantId of await this.deps.repo.listTenantIds()) {
      if (!this.mayGoOn(stopAt)) break;
      await this.sweepTenantSafely(tenantId, stopAt, tally, times);
    }
    const quiet = tally.failed === 0 && tally.failedTenants === 0;
    if (!quiet || tally.sent + tally.skipped > 0) {
      this.log({
        level: quiet ? "info" : "warn",
        component: COMPONENT,
        message: "sweep_complete",
        sent: tally.sent,
        failed: tally.failed,
        skipped: tally.skipped,
        failed_tenants: tally.failedTenants,
      });
    }
    if (tally.failedTenants > 0) throw new SupportNoticeIncompleteError(tally.failedTenants);
    const down = mailIsDown(times);
    if (down) this.log({ level: "warn", component: COMPONENT, message: "mail_down_no_sign_of_life" });
    if (this.deps.mail.real && !down && this.mayGoOn(stopAt)) await this.beat();
    return { state: "swept", ...tally };
  }

  private mayGoOn(stopAt: number): boolean {
    return !this.stopping && this.clock() < stopAt;
  }

  private async sweepTenantSafely(tenantId: string, stopAt: number, tally: Tally, times: SupportNoticeTimes[]): Promise<void> {
    try {
      for (let i = 0; i < SUPPORT_NOTICE_MAX_PER_TENANT && this.mayGoOn(stopAt); i += 1) {
        const claimed = await this.deps.repo.claimNext(tenantId);
        if (claimed === null) break;
        const outcome = claimed.kind === "skipped" ? "skipped" : await this.send(tenantId, claimed.notice);
        tally[outcome] += 1;
        this.deps.record?.(outcome);
      }
      times.push(await this.deps.repo.recentTimes(tenantId));
    } catch (err) {
      tally.failedTenants += 1;
      this.log({ level: "error", component: COMPONENT, message: "tenant_sweep_failed", tenant_id: tenantId, ...errorFields(err) });
    }
  }

  /** A refused send is this notice's own failure; a failed `markSent` is a database error and is thrown. */
  private async send(tenantId: string, notice: DueNotice): Promise<"sent" | "failed"> {
    try {
      await this.deps.mail.send(renderSupportNoticeEmail(notice));
    } catch (err) {
      this.log({ level: "warn", component: COMPONENT, message: "send_failed", tenant_id: tenantId, notice_id: notice.id, ...errorFields(err) });
      return "failed";
    }
    await this.deps.repo.markSent(tenantId, notice.id);
    return "sent";
  }

  /** Without it the API refuses emergency entries, so a failure here needs no retry of the sweep. */
  private async beat(): Promise<void> {
    try {
      await this.deps.heartbeat.beat();
    } catch (err) {
      this.log({ level: "warn", component: COMPONENT, message: "sign_of_life_failed", ...errorFields(err) });
    }
  }
}
