import { Link } from "react-router";
import { useCopy } from "../copy";
import { Ic } from "../icons";
import { type Workspace, workspacePath } from "../workspaces";
import { useShell } from "./context";
import type { NavMode } from "./prefs";

/**
 * The sidebar: the workspaces this role is offered, in the approved groups. It collapses to an icon
 * rail (names move into the tooltip and the accessible name). Counters and badges are slots the
 * workspaces fill later; this shell carries no counts of its own.
 */
export function Sidebar({
  current,
  nav,
  onNav,
}: Readonly<{
  current: string;
  nav: NavMode;
  onNav: (next: NavMode) => void;
}>): React.JSX.Element {
  const c = useCopy();
  const { workspaces } = useShell();
  const rail = nav === "rail";
  const groups: Array<{ id: number; label: string | null; items: Workspace[] }> = [
    { id: 0, label: null, items: workspaces.filter((w) => w.group === 0) },
    { id: 1, label: c.groupDaily, items: workspaces.filter((w) => w.group === 1) },
    { id: 2, label: c.groupOversee, items: workspaces.filter((w) => w.group === 2) },
  ].filter((g) => g.items.length > 0);
  const foot = workspaces.filter((w) => w.group === 3);
  const item = (w: Workspace): React.JSX.Element => (
    <Link
      key={w.id}
      to={workspacePath(w.id)}
      className="d-tip"
      data-tip={c[w.label]}
      aria-label={rail ? c[w.label] : undefined}
      aria-current={current === w.id ? "page" : undefined}
    >
      <span className="ti">
        <Ic name={w.icon} />
      </span>
      <span className="l">{c[w.label]}</span>
    </Link>
  );
  return (
    <nav className="d-nav" aria-label={c.workspaces}>
      {groups.map((g) => (
        <div key={g.id} className="d-nav__grp">
          {g.label ? <div className="d-nav__lbl">{g.label}</div> : null}
          {g.items.map(item)}
        </div>
      ))}
      <div className="d-nav__foot">
        {foot.map(item)}
        <button
          type="button"
          className="d-collapse d-tip"
          data-tip={rail ? c.expand : c.collapse}
          aria-label={rail ? c.expand : c.collapse}
          aria-expanded={!rail}
          onClick={() => onNav(rail ? "full" : "rail")}
        >
          <span className="ti">
            <Ic name="panel" flip />
          </span>
          <span className="l">{rail ? c.expand : c.collapse}</span>
        </button>
      </div>
    </nav>
  );
}
