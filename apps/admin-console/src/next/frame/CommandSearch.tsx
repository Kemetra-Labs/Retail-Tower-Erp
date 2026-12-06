import { Fragment, useMemo, useRef, useState } from "react";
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
 *
 * RT-1726 (RT-1725 C1): the list has three groups, Quick actions, Workspaces, Screens (frozen d05
 * layout), then the "Go to: search" row while typing. The quick actions are the four of the legacy
 * Overview side column; each is offered only if it is among the destinations this role can already
 * open, so the group adds no permission and no gate. A screen shown as a quick action is not
 * repeated under Screens.
 */
type Group = "quick" | "spaces" | "screens";

interface Hit {
  key: string;
  label: string;
  to: string;
  kind: "workspace" | "screen" | "search";
  group?: Group;
}

/** The legacy Overview quick actions (O8), in their legacy order. */
export const QUICK_ACTION_PATHS = [
  "/sales-daily",
  "/sales-needing-repair",
  "/catalog/products",
  "/operators",
] as const;

function groupHeading(g: Group, c: ReturnType<typeof useCopy>): string {
  return g === "quick" ? c.cmdQuick : g === "spaces" ? c.cmdSpaces : c.cmdScreens;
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
    const quick: Hit[] = QUICK_ACTION_PATHS.flatMap((to) => {
      const d = adapter.destinations.find((x) => x.to === to);
      return d
        ? [{ key: `q:${to}`, label: d.label, to, kind: "screen" as const, group: "quick" as const }]
        : [];
    });
    const spaces: Hit[] = workspaces.map((w) => ({
      key: `w:${w.id}`,
      label: c[w.label],
      to: workspacePath(w.id),
      kind: "workspace",
      group: "spaces",
    }));
    const screens: Hit[] = adapter.destinations
      .filter((d) => !quick.some((h) => h.to === d.to))
      .map((d) => ({
        key: `s:${d.to}`,
        label: d.label,
        to: d.to,
        kind: "screen",
        group: "screens",
      }));
    const out = [...quick, ...spaces, ...screens]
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
          {hits.map((h, i) => (
            <Fragment key={h.key}>
              {h.group && h.group !== hits[i - 1]?.group ? (
                <div className="d-pop__h">{groupHeading(h.group, c)}</div>
              ) : null}
              <button type="button" className="d-opt" onClick={() => go(h)}>
                <Ic
                  name={h.kind === "workspace" ? "grid" : h.kind === "search" ? "search" : "arrow"}
                  flip={h.kind === "screen"}
                />
                <span className="nm">
                  <bdi>{h.label}</bdi>
                </span>
                <span />
              </button>
            </Fragment>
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
