/**
 * RTV-58 — writes the sign of life that `@data-pulse-2/shared` describes (support-notices.ts).
 *
 * Its own small connection, opened on the first beat: BullMQ's belongs to its queues. A beat gives up
 * quickly instead of queueing while Redis is away; the next tick tries again.
 */
import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import Redis from "ioredis";

import { requireRedisUrl, SUPPORT_NOTICES_ALIVE_KEY, SUPPORT_NOTICES_ALIVE_TTL_MS } from "@data-pulse-2/shared";

import type { SupportNoticeHeartbeat } from "./support-notice.processor";

const REDIS_TIMEOUT_MS = 2000;

@Injectable()
export class RedisSupportNoticeHeartbeat implements SupportNoticeHeartbeat, OnModuleDestroy {
  private redis: Redis | null = null;

  async beat(): Promise<void> {
    const redis = (this.redis ??= this.open());
    await redis?.set(SUPPORT_NOTICES_ALIVE_KEY, "1", "PX", SUPPORT_NOTICES_ALIVE_TTL_MS);
  }

  onModuleDestroy(): void {
    this.redis?.disconnect();
    this.redis = null;
  }

  private open(): Redis | null {
    const url = requireRedisUrl({ component: "RedisSupportNoticeHeartbeat", reason: "cannot show that support notices are sent" });
    if (url === null) return null;
    const redis = new Redis(url, { connectTimeout: REDIS_TIMEOUT_MS, commandTimeout: REDIS_TIMEOUT_MS, maxRetriesPerRequest: 1 });
    // Without a listener ioredis prints the error, which can name the host; `beat` reports the failure.
    redis.on("error", () => undefined);
    return redis;
  }
}
