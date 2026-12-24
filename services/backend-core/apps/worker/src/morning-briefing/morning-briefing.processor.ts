/**
 * RTV-83 — `MorningBriefingProcessor`: the sweep that sends each subscribed member one summary in the
 * morning of their stores' time.
 *
 * OFF unless `MORNING_BRIEFING_EMAIL_ENABLED=true`. The reader's morning is that of the time zone most
 * of their stores are in; it is sent from `BRIEFING_FROM_HOUR` and no longer after
 * `BRIEFING_UNTIL_HOUR`, so a worker that was down does not mail at night. A provider failure marks the
 * delivery `failed`; a later tick of the same morning tries again. Logs carry ids and error classes,
 * never an address or a body.
 */
import { errorClassName, errorFields } from "../common/error-class-name";
import type { MorningBriefingRepository, Subscriber } from "./morning-briefing.repository";
import { renderMorningBriefingEmail, type BriefingEmail } from "./morning-briefing.template";

export const MORNING_BRIEFING_JOB_NAME = "morning-briefing-sweep";
export const BRIEFING_FROM_HOUR = 7;
const BRIEFING_UNTIL_HOUR = 12;

interface BriefingSender {
  send(message: BriefingEmail): Promise<void>;
}

class UnknownMorningBriefingJobError extends Error {
  constructor(name: string) {
    super(`Unknown morning-briefing job name: '${name}'`);
    this.name = "UnknownMorningBriefingJobError";
  }
}

export interface MorningBriefingResult {
  readonly enabled: boolean;
  readonly sent: number;
  readonly failed: number;
  readonly failedTenants: number;
}

export interface MorningBriefingDeps {
  readonly repo: MorningBriefingRepository;
  readonly sender: BriefingSender;
  readonly consoleUrl: string | null;
  readonly enabled: boolean;
  readonly clock?: () => Date;
  readonly log?: (line: Readonly<Record<string, string | number>>) => void;
}

const COMPONENT = "morning-briefing.sweep";

/** The zone most of the stores are in; the first by name on a tie (`zones` arrives sorted). */
export function readerZone(zones: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const zone of zones) counts.set(zone, (counts.get(zone) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

function localMoment(at: Date, zone: string): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const of = (type: string): string => parts.find((p) => p.type === type)!.value;
  return { date: `${of("year")}-${of("month")}-${of("day")}`, hour: Number(of("hour")) };
}

export class MorningBriefingProcessor {
  private stopped = false;
  private readonly clock: () => Date;
  private readonly log: (line: Readonly<Record<string, string | number>>) => void;

  constructor(private readonly deps: MorningBriefingDeps) {
    this.clock = deps.clock ?? (() => new Date());
    this.log = deps.log ?? ((line) => void process.stderr.write(JSON.stringify(line) + "\n"));
  }

  /** No new claim after this, so a send is not cut off from its `markSent`. */
  stop(): void {
    this.stopped = true;
  }

  async process(jobName: string): Promise<MorningBriefingResult> {
    if (jobName !== MORNING_BRIEFING_JOB_NAME) throw new UnknownMorningBriefingJobError(jobName);
    const tally = { sent: 0, failed: 0, failedTenants: 0 };
    if (!this.deps.enabled) return { enabled: false, ...tally };
    for (const tenantId of await this.deps.repo.listTenantIds()) {
      if (this.stopped) break;
      try {
        for (const subscriber of await this.deps.repo.listSubscribers(tenantId)) {
          const outcome = await this.deliver(tenantId, subscriber);
          if (outcome !== null) tally[outcome] += 1;
        }
      } catch (err) {
        tally.failedTenants += 1;
        this.log({ level: "error", component: COMPONENT, message: "tenant_sweep_failed", tenant_id: tenantId, ...errorFields(err) });
      }
    }
    this.log({
      level: tally.failed + tally.failedTenants > 0 ? "warn" : "info",
      component: COMPONENT,
      message: "sweep_complete",
      sent: tally.sent,
      failed: tally.failed,
      failed_tenants: tally.failedTenants,
    });
    return { enabled: true, ...tally };
  }

  private async deliver(tenantId: string, subscriber: Subscriber): Promise<"sent" | "failed" | null> {
    const at = this.clock();
    const zone = readerZone(await this.deps.repo.storeZones(tenantId, subscriber.userId));
    if (zone === null || this.stopped) return null;
    const now = localMoment(at, zone);
    if (now.hour < BRIEFING_FROM_HOUR || now.hour >= BRIEFING_UNTIL_HOUR) return null;
    const deliveryId = await this.deps.repo.claim(tenantId, subscriber.userId, now.date);
    if (deliveryId === null) return null;
    try {
      const source = await this.deps.repo.source(tenantId, subscriber.userId, at);
      if (source === null) {
        await this.deps.repo.markFailed(tenantId, deliveryId, "RecipientNotAuthorized");
        return null;
      }
      await this.deps.sender.send(
        renderMorningBriefingEmail({
          to: source.email,
          locale: subscriber.locale,
          tenantName: source.tenantName,
          date: now.date,
          days: source.days,
          consoleUrl: this.deps.consoleUrl,
        }),
      );
    } catch (err) {
      const errorClass = errorClassName(err);
      await this.deps.repo.markFailed(tenantId, deliveryId, /^[A-Za-z]\w{0,63}$/.test(errorClass) ? errorClass : "UnknownError");
      this.log({ level: "warn", component: COMPONENT, message: "delivery_failed", tenant_id: tenantId, delivery_id: deliveryId, ...errorFields(err) });
      return "failed";
    }
    await this.deps.repo.markSent(tenantId, deliveryId);
    return "sent";
  }
}
