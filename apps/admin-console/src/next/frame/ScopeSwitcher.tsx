import { type RefObject, useRef, useState } from "react";
import { useCopy } from "../copy";
import { Ic } from "../icons";
import { Popover, useArrowNav } from "../ui";
import { useShell } from "./context";
import { allScopeLabel, allScopeRow, scopeLabel } from "./scopeLabel";

/**
 * The one scope control (owner decision: unified scope switcher). It shows the current scope in the
 * top bar and offers All stores plus the stores the server lets this person enter. A change goes
 * through `adapter.changeScope`, which asks about unsaved work first and switches on the server;
 * nothing here updates the scope optimistically.
 */
function ScopeList({
  onPick,
}: Readonly<{ onPick: (id: string | null, name: string) => void }>): React.JSX.Element {
  const c = useCopy();
  const { adapter } = useShell();
  const stores = adapter.useStores();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const rows = stores.rows.filter((s) => !q || (s.name ?? s.id).toLowerCase().includes(q));
  const current = adapter.scope.storeId;

  return (
    <>
      <div className="d-pop__s">
        <label className="d-input">
          <Ic name="search" size="sm" />
          <span className="d-sr">{c.scopeFind}</span>
          <input
            placeholder={c.scopeFind}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoComplete="off"
          />
        </label>
      </div>
      <fieldset className="d-group" aria-label={c.scopeTitle}>
        <button
          type="button"
          className="d-opt"
          aria-current={current === null ? "true" : undefined}
          onClick={() => onPick(null, allScopeLabel(adapter.scope, c).name)}
        >
          <Ic name="grid" />
          <span>
            <span className="nm">{allScopeRow(adapter.scope, c)}</span>
          </span>
          {current === null ? <Ic name="check" size="sm" /> : <span />}
        </button>
        {rows.map((s) => {
          const active = s.id === current;
          return (
            <button
              key={s.id}
              type="button"
              className="d-opt"
              aria-current={active ? "true" : undefined}
              onClick={() => onPick(s.id, s.name ?? s.id)}
            >
              <Ic name="store" />
              <span>
                <span className="nm">
                  <bdi>{s.name ?? s.id}</bdi>
                </span>
              </span>
              {active ? <Ic name="check" size="sm" /> : <span />}
            </button>
          );
        })}
        {stores.state === "loading" ? <div className="d-pop__h">{c.scopeLoading}</div> : null}
        {stores.state === "error" ? (
          <div className="d-pop__h" style={{ gap: 12 }}>
            <span>{c.scopeFailed}</span>
            <button type="button" className="d-btn d-btn--sm" onClick={stores.retry}>
              {c.scopeRetry}
            </button>
          </div>
        ) : null}
        {stores.state === "ready" && rows.length === 0 && !q ? (
          <div className="d-pop__h">{c.scopeNoStores}</div>
        ) : null}
      </fieldset>
      <div className="d-pop__f">
        <span>{c.scopeFoot}</span>
      </div>
    </>
  );
}

export function ScopeSwitcher({
  onChanged,
  onFailed,
}: Readonly<{
  onChanged: (name: string, back: string | null, backName: string | null) => void;
  onFailed: () => void;
}>): React.JSX.Element {
  const c = useCopy();
  const { adapter } = useShell();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement | null>(null);
  const pop = useRef<HTMLDivElement | null>(null);
  const onKey = useArrowNav(pop);
  const shown = scopeLabel(adapter.scope, c);

  // The popover closes first, so a Stay / Discard question about unsaved work is not hidden behind it.
  // One change at a time: a second pick while the first is pending would capture the same "back" scope
  // (the context still shows the old one) and Undo would restore the wrong store.
  const pending = useRef(false);
  async function pick(id: string | null, nm: string): Promise<void> {
    if (pending.current) return;
    const back = adapter.scope.storeId;
    const backName = adapter.scope.kind === "store" ? scopeLabel(adapter.scope, c).name : null;
    setOpen(false);
    pending.current = true;
    try {
      if (await adapter.changeScope(id)) onChanged(nm, back, backName);
    } catch {
      onFailed();
    } finally {
      pending.current = false;
    }
  }
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="d-scope"
        id="d-scope"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Ic name="store" />
        <span className="nm">
          <bdi>{shown.name}</bdi>
        </span>
        {/* The grant size of a store-limited member, «متاجري · N» (the frozen design wrote «فروعي»; RT-1777 uses the UX-12 store term). */}
        {shown.count === null ? null : (
          <span className="d-scope__n">
            · <span className="d-num">{shown.count}</span>
          </span>
        )}
        <Ic name="chevd" size="sm" />
      </button>
      {open ? (
        <Popover
          label={c.scopeTitle}
          anchor={btn as RefObject<HTMLElement | null>}
          popRef={pop}
          width={420}
          onClose={() => setOpen(false)}
          onKeyDown={onKey}
          initialFocus="input"
        >
          <ScopeList onPick={(id, nm) => void pick(id, nm)} />
        </Popover>
      ) : null}
    </>
  );
}
