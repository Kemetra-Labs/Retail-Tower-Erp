import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useCopy } from "../copy";
import { Ic } from "../icons";
import { Keys, Overlay, Scrim, useArrowNav, useOverlayFocus } from "../ui";
import { workspacePath } from "../workspaces";
import { useShell } from "./context";

/**
 * Ctrl/⌘ K (and "/") search and jump. It finds the workspaces offered here and every console screen
 * this role can open, so a screen no VNext workspace has absorbed yet is never unreachable. It
 * navigates; it does not change scope or data. Shortcuts use the physical key (`e.code`), so they
 * work on an Arabic keyboard layout.
 */
interface Hit {
  key: string;
  label: string;
  to: string;
  kind: "workspace" | "screen" | "search";
}

export function CommandSearch({ onClose }: Readonly<{ onClose: () => void }>): React.JSX.Element {
  const c = useCopy();
  const { adapter, workspaces } = useShell();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const pop = useRef<HTMLDivElement | null>(null);
  useOverlayFocus(pop, onClose, "input");
  const onKey = useArrowNav(pop);
  const q = query.trim().toLowerCase();
  const hits = useMemo<Hit[]>(() => {
    const spaces: Hit[] = workspaces.map((w) => ({
      key: `w:${w.id}`,
      label: c[w.label],
      to: workspacePath(w.id),
      kind: "workspace",
    }));
    const screens: Hit[] = adapter.destinations.map((d) => ({
      key: `s:${d.to}`,
      label: d.label,
      to: d.to,
      kind: "screen",
    }));
    const out = [...spaces, ...screens]
      .filter((h) => !q || h.label.toLowerCase().includes(q))
      .slice(0, 40);
    if (q) {
      out.push({
        key: "q",
        label: `${c.searchGo}: ${query.trim()}`,
        to: `/search?q=${encodeURIComponent(query.trim())}`,
        kind: "search",
      });
    }
    return out;
  }, [adapter.destinations, workspaces, c, q, query]);

  function go(h: Hit): void {
    onClose();
    navigate(h.to);
  }

  return (
    <Overlay>
      <Scrim onClose={onClose} />
      <div
        ref={pop}
        className="d-cmd"
        // biome-ignore lint/a11y/useSemanticElements: a command palette is a positioned panel, not a <dialog>; focus is trapped and restored by useOverlayFocus.
        role="dialog"
        aria-modal="true"
        aria-label={c.search}
        onKeyDown={onKey}
      >
        <div className="d-cmd__in">
          <Ic name="search" />
          <input
            value={query}
            placeholder={c.searchPlaceholder}
            aria-label={c.search}
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && hits[0]) {
                e.preventDefault();
                go(hits[0]);
              }
            }}
          />
          <span className="d-kbd">Esc</span>
        </div>
        <div className="d-cmd__list">
          {hits.length === 0 ? <div className="d-pop__h">{c.searchEmpty}</div> : null}
          {hits.map((h) => (
            <button key={h.key} type="button" className="d-opt" onClick={() => go(h)}>
              <Ic
                name={h.kind === "workspace" ? "grid" : h.kind === "search" ? "search" : "arrow"}
                flip={h.kind === "screen"}
              />
              <span className="nm">
                <bdi>{h.label}</bdi>
              </span>
              <span />
            </button>
          ))}
        </div>
        <div className="d-pop__f">
          <span style={{ display: "inline-flex", gap: 14, flexWrap: "wrap" }}>
            <span>
              <Keys keys={["↑", "↓"]} /> {c.searchHint}
            </span>
            <span>
              <Keys keys={["Enter"]} /> {c.searchOpen}
            </span>
            <span>
              <Keys keys={["Esc"]} /> {c.searchEsc}
            </span>
          </span>
          <Keys keys={["Ctrl", "K"]} />
        </div>
      </div>
    </Overlay>
  );
}
