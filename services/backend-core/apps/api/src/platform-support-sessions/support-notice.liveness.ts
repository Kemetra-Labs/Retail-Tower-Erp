/**
 * Whether the worker is really sending support notices (RTV-58): it keeps a short-lived key in Redis,
 * described in `@data-pulse-2/shared` (support-notices.ts). No key, no Redis or a slow answer all mean no,
 * and so does this API's own switch: a key can outlive the sender by a few minutes.
 */
import { SUPPORT_NOTICES_ALIVE_KEY, supportNoticesEnabled } from "@data-pulse-2/shared";

export interface KeyReader {
  get(key: string): Promise<string | null>;
}

const READ_TIMEOUT_MS = 1000;

export class SupportNoticeLiveness {
  constructor(private readonly redis: KeyReader) {}

  async isAlive(): Promise<boolean> {
    if (!supportNoticesEnabled()) return false;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS);
    });
    try {
      return (await Promise.race([this.redis.get(SUPPORT_NOTICES_ALIVE_KEY), late])) !== null;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
