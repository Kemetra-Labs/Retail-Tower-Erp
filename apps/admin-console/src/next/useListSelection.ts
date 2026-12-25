import { useState } from "react";

export interface ListSelection {
  ids: ReadonlySet<string>;
  toggle: (id: string, on: boolean) => void;
  setAll: (on: boolean) => void;
  clear: () => void;
}

/**
 * The selected rows of a loaded list, under one `scopeKey` (tenant, store, filters). A change of the
 * key empties it, also when the same filters come back later; a row no longer listed stops counting.
 */
export function useListSelection(scopeKey: string, listedIds: readonly string[]): ListSelection {
  const [state, setState] = useState<{ key: string; ids: ReadonlySet<string> }>({
    key: scopeKey,
    ids: new Set(),
  });
  if (state.key !== scopeKey) setState({ key: scopeKey, ids: new Set() });
  const listed = new Set(listedIds);
  const ids = new Set(state.key === scopeKey ? [...state.ids].filter((id) => listed.has(id)) : []);
  const write = (next: Set<string>) => setState({ key: scopeKey, ids: next });
  return {
    ids,
    toggle: (id, on) => {
      const next = new Set(ids);
      if (on) next.add(id);
      else next.delete(id);
      write(next);
    },
    setAll: (on) => write(on ? new Set(listed) : new Set()),
    clear: () => write(new Set()),
  };
}
