import { useRef, useState } from "react";
import { Link } from "react-router";
import { useCopy } from "../copy";
import { Ic } from "../icons";
import { Overlay, Scrim, useOverlayFocus } from "../ui";
import { BOTTOM_IDS, type Workspace, workspacePath } from "../workspaces";
import { useShell } from "./context";

/** The phone frame: four pinned workspaces and More, which opens the rest and the account. */
function MoreSheet({
  rest,
  onClose,
  onAccount,
}: Readonly<{ rest: Workspace[]; onClose: () => void; onAccount: () => void }>): React.JSX.Element {
  const c = useCopy();
  const ref = useRef<HTMLDivElement | null>(null);
  useOverlayFocus(ref, onClose);
  return (
    <Overlay>
      <Scrim onClose={onClose} />
      <div
        ref={ref}
        className="d-pop"
        // biome-ignore lint/a11y/useSemanticElements: a sheet is a positioned panel, not a <dialog>; focus is trapped and restored by useOverlayFocus.
        role="dialog"
        aria-modal="true"
        aria-label={c.more}
        style={{ position: "fixed", insetBlockEnd: 64, insetInline: 8 }}
      >
        <div className="d-pop__h">
          <span>{c.more}</span>
        </div>
        {rest.map((w) => (
          <Link key={w.id} className="d-opt" to={workspacePath(w.id)} onClick={onClose}>
            <Ic name={w.icon} />
            <span className="nm">{c[w.label]}</span>
            <span />
          </Link>
        ))}
        <button type="button" className="d-opt" onClick={onAccount}>
          <Ic name="person" />
          <span className="nm">{c.account}</span>
          <span />
        </button>
      </div>
    </Overlay>
  );
}

export function BottomBar({
  current,
  onAccount,
}: Readonly<{ current: string; onAccount: () => void }>): React.JSX.Element {
  const c = useCopy();
  const { workspaces } = useShell();
  const [more, setMore] = useState(false);
  const pinned = workspaces.filter((w) => BOTTOM_IDS.includes(w.id));
  const rest = workspaces.filter((w) => !BOTTOM_IDS.includes(w.id));
  return (
    <>
      <nav className="d-bottom" aria-label={c.navigation}>
        {pinned.map((w) => (
          <Link
            key={w.id}
            to={workspacePath(w.id)}
            aria-current={current === w.id ? "page" : undefined}
          >
            <span className="ti">
              <Ic name={w.icon} />
            </span>
            <span>{c[w.label].split(" ")[0]}</span>
          </Link>
        ))}
        <button
          type="button"
          className="d-bottom__more"
          aria-haspopup="dialog"
          aria-expanded={more}
          aria-current={!pinned.some((w) => w.id === current) ? "page" : undefined}
          onClick={() => setMore(true)}
        >
          <span className="ti">
            <Ic name="grid" />
          </span>
          <span>{c.more}</span>
        </button>
      </nav>
      {more ? (
        <MoreSheet
          rest={rest}
          onClose={() => setMore(false)}
          onAccount={() => {
            setMore(false);
            onAccount();
          }}
        />
      ) : null}
    </>
  );
}
