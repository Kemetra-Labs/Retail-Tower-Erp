import { useCallback, useRef, useState } from "react";

/**
 * Reads a picked file without letting a slower earlier read win: only the
 * latest pick's result is applied, and a failed read is reported (RT-1704).
 */
export function useLatestRead<T>(apply: (value: T | undefined) => void) {
  const latest = useRef(0);
  const [failed, setFailed] = useState(false);
  const read = useCallback(
    (work: (() => Promise<T>) | undefined) => {
      latest.current += 1;
      const mine = latest.current;
      setFailed(false);
      apply(undefined);
      if (!work) return;
      work().then(
        (value) => {
          if (mine === latest.current) apply(value);
        },
        () => {
          if (mine === latest.current) setFailed(true);
        },
      );
    },
    [apply],
  );
  return { read, failed };
}
