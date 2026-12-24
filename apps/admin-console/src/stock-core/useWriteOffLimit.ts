/**
 * RTV-30 the write-off limit's read and write. The PUT has no `Idempotency-Key` (it replaces the
 * whole value), so after an answer that does not say what happened the setting is read again: it is
 * saved only if the read shows exactly what was sent. Nothing is sent again on its own. Every read
 * gives up after the write timeout, so a dead connection cannot keep a dialog locked.
 */
import { requestIdStringOf } from "@/lib/backend-envelope";
import {
  type SetWriteOffLimitCommand,
  type WriteOffLimitSetting,
  getWriteOffLimit,
  setWriteOffLimit,
} from "@/lib/write-off-queries";
import { errorCodeOf } from "@/lib/write-outcome";
import { WRITE_TIMEOUT_MS, withTimeout } from "@/lib/writeTimeout";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { sameLimit } from "./writeOffLimitLogic";

const writeOffKeys = {
  all: ["write-offs"] as const,
  limit: (tenantId: string) => ["write-offs", "limit", tenantId] as const,
};

export type LimitRead =
  | { kind: "ok"; data: WriteOffLimitSetting }
  | { kind: "error"; status: number; requestId?: string };

/** Never trust external data: another shape is a failed read, not a limit. */
function isSetting(data: WriteOffLimitSetting | undefined): data is WriteOffLimitSetting {
  if (data?.mode === "none") return data.limitAmount === null;
  return data?.mode === "limit" && typeof data.limitAmount === "string";
}

async function readLimit(): Promise<LimitRead> {
  try {
    const res = await withTimeout(getWriteOffLimit, WRITE_TIMEOUT_MS);
    if (res.status >= 400) {
      return { kind: "error", status: res.status, requestId: requestIdStringOf(res.error) };
    }
    return isSetting(res.data) ? { kind: "ok", data: res.data } : { kind: "error", status: 0 };
  } catch {
    return { kind: "error", status: 0 };
  }
}

export function useWriteOffLimit(tenantId: string) {
  const query = useQuery({
    queryKey: writeOffKeys.limit(tenantId),
    queryFn: readLimit,
    retry: false,
  });
  return {
    result: query.data,
    isLoading: query.isLoading,
    refetch: async () => (await query.refetch()).data,
  };
}

export type LimitAnswer =
  | { kind: "saved" }
  /** The server wrote nothing: this rule was already saved, under another reason. */
  | { kind: "alreadySet"; setting: WriteOffLimitSetting }
  /** No answer, and the read shows something else than what was sent. */
  | { kind: "notSaved"; setting: WriteOffLimitSetting }
  /** No answer, and the setting could not be read either. */
  | { kind: "unknown" }
  | { kind: "ownerOnly" }
  | { kind: "sessionExpired" }
  | { kind: "rateLimited"; retryAfter?: number }
  | { kind: "rejected"; status: number; code?: string; requestId?: string };

type Raw = Awaited<ReturnType<typeof setWriteOffLimit>>;

/** A 4xx says what happened. Anything else without the setting does not. */
function refusalOf(res: Raw): LimitAnswer | null {
  if (res.status < 400 || res.status >= 500) return null;
  const code = errorCodeOf(res.error);
  if (code === "write_off_limit_owner_only") return { kind: "ownerOnly" };
  if (res.status === 401) return { kind: "sessionExpired" };
  if (res.status === 429) return { kind: "rateLimited", retryAfter: res.retryAfter };
  return { kind: "rejected", status: res.status, code, requestId: requestIdStringOf(res.error) };
}

export function useSetWriteOffLimit(tenantId: string) {
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  // A second click lands before `pending` re-renders: only one request leaves.
  const sending = useRef(false);
  const queryKey = writeOffKeys.limit(tenantId);

  /** After an answer that says nothing: is what was sent now the saved value? */
  async function readBack(command: SetWriteOffLimitCommand): Promise<LimitAnswer> {
    const now = await readLimit();
    // A failed read is kept too: the page must not show the old rule as the saved one.
    qc.setQueryData(queryKey, now);
    if (now.kind !== "ok") return { kind: "unknown" };
    const sent =
      command.mode === "none"
        ? { mode: "none" as const, limitAmount: null }
        : { mode: "limit" as const, limitAmount: command.limitAmount };
    const saved = sameLimit(now.data, sent) && now.data.reason === command.reason;
    return saved ? { kind: "saved" } : { kind: "notSaved", setting: now.data };
  }

  async function send(command: SetWriteOffLimitCommand): Promise<LimitAnswer> {
    let res: Raw;
    try {
      res = await withTimeout((signal) => setWriteOffLimit(command, signal), WRITE_TIMEOUT_MS);
    } catch {
      return readBack(command);
    }
    if (res.status === 200 && isSetting(res.data)) {
      qc.setQueryData(queryKey, { kind: "ok", data: res.data } satisfies LimitRead);
      return res.data.reason === command.reason
        ? { kind: "saved" }
        : { kind: "alreadySet", setting: res.data };
    }
    const refusal = refusalOf(res);
    if (!refusal) return readBack(command);
    if (refusal.kind === "ownerOnly") void qc.invalidateQueries({ queryKey });
    return refusal;
  }

  async function submit(command: SetWriteOffLimitCommand): Promise<LimitAnswer | undefined> {
    if (sending.current) return undefined;
    sending.current = true;
    setPending(true);
    try {
      return await send(command);
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return { submit, pending };
}
