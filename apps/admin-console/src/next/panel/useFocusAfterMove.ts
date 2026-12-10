import { useEffect, useRef } from "react";

/**
 * A step that succeeded moves the record's state and unmounts its own button, so focus would fall
 * to the page body: it goes to the first heading of `ids` that is on the page. Focus the user
 * already moved elsewhere is left alone.
 */
export function useFocusAfterMove(state: string, ...ids: readonly string[]): void {
  const was = useRef(state);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a state change moves focus.
  useEffect(() => {
    const moved = was.current !== state;
    was.current = state;
    if (!moved || (document.activeElement && document.activeElement !== document.body)) return;
    const target = ids.map((id) => document.getElementById(id)).find((el) => el !== null);
    target?.setAttribute("tabindex", "-1");
    target?.focus({ preventScroll: true });
  }, [state]);
}
