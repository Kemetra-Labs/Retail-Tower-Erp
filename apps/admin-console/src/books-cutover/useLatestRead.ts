import { useCallback, useRef, useState } from "react";

/**
 * Reads a picked file without letting a slower earlier read win (RT-1704).
 * `apply` hears `(undefined, true)` as soon as a file is picked, so the old
 * content stops counting; then only the latest pick's result, as
 * `(value, false)`. A failed read stays unsettled and is reported; picking
 * nothing settles with no value.
 */
export function useLatestRead<T>(apply: (value: T | undefined, unsettled: boolean) => void) {
  const latest = useRef(0);
  const [failed, setFailed] = useState(false);
  const read = useCallback(
    (work: (() => Promise<T>) | undefined) => {
      latest.current += 1;
      const mine = latest.current;
      setFailed(false);
      apply(undefined, work !== undefined);
      if (!work) return;
      work().then(
        (value) => {
          if (mine === latest.current) apply(value, false);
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
