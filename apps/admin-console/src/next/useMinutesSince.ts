import { useEffect, useState } from "react";

/** Whole minutes since `ms`, re-read every 30 s: it only decides whether to call figures old. */
export function useMinutesSince(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return Math.max(0, Math.floor((now - ms) / 60_000));
}
