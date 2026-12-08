import { type MutableRefObject, useEffect, useRef, useState } from "react";

/**
 * RT-1741 an open form on the product page (the edit sheet, a store's values, a new code), kept by
 * the page so it outlives its panel: Back while it holds changes closes the panel for a moment, the
 * page goes forward again and the panel comes back with what was typed and the discard question.
 * The shell's unsaved-work guard does not reach a panel (it sits outside `<main>`), and VNext may
 * not import the shell, so the page keeps it. Null when no form is open or it was saved or dropped.
 */
export interface PanelDraft<T = unknown> {
  panel: string;
  data: T;
  dirty: boolean;
  ask: boolean;
}

export type DraftRef = MutableRefObject<PanelDraft | null>;

/**
 * One form's side of the draft: what to start from (a draft the page brought back), whether the
 * discard question is showing, and `settle` for a save or a discard (the draft is dropped and never
 * brought back). `sync` records the form after each render.
 */
export function useDraftForm<T>(
  ref: DraftRef,
  panel: string,
): {
  restored: T | undefined;
  ask: boolean;
  setAsk: (ask: boolean) => void;
  sync: (data: T, dirty: boolean) => void;
  settle: () => void;
} {
  const [restored] = useState<PanelDraft<T> | undefined>(() =>
    ref.current?.panel === panel ? (ref.current as PanelDraft<T>) : undefined,
  );
  const [ask, setAsk] = useState(false);
  // A brought-back question opens one commit after its panel, so its dialog is stacked (and takes
  // focus) after the panel's own overlay, never under it.
  useEffect(() => {
    if (restored?.ask) setAsk(true);
  }, [restored]);
  const settled = useRef(false);
  const latest = useRef<{ data: T; dirty: boolean } | null>(null);
  useEffect(() => {
    if (!settled.current && latest.current) {
      ref.current = { panel, ...latest.current, ask: false };
    }
  });
  return {
    restored: restored?.data,
    ask,
    setAsk,
    sync: (data, dirty) => {
      latest.current = { data, dirty };
    },
    settle: () => {
      settled.current = true;
      ref.current = null;
    },
  };
}
