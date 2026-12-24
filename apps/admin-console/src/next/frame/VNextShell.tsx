import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router";
import { useCopy } from "../copy";
import { Ic } from "../icons";
import { Sheet } from "../panel/Sheet";
import type { VNextAdapter } from "../types";
import { OverlayRootProvider } from "../ui";
import { visibleWorkspaces } from "../workspaces";
import "../vnext.css";
import { BottomBar } from "./BottomBar";
import { CommandSearch } from "./CommandSearch";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import { ShellProvider, type ShellValue } from "./context";
import { useShellPrefs } from "./prefs";
import { allScopeLabel, scopeLabel } from "./scopeLabel";

/** The workspace the URL names: /next is Today, /next/<id> is that workspace. */
function currentWorkspaceId(pathname: string): string {
  const seg = pathname.split("/").filter(Boolean);
  return seg[0] === "next" && seg[1] ? seg[1] : "today";
}

function isTyping(el: EventTarget | null): boolean {
  return (
    el instanceof HTMLElement && el.closest("input,textarea,select,[contenteditable=true]") !== null
  );
}

/** The shell's keyboard shortcuts, by physical key; none fires while someone is typing. */
function shortcutOf(e: KeyboardEvent): "search" | "nav" | null {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey && !e.shiftKey && e.code === "KeyK") return "search";
  if (mod || e.altKey || isTyping(e.target)) return null;
  if (e.code === "Slash") return "search";
  return e.code === "BracketLeft" ? "nav" : null;
}

/**
 * RT-1717: the VNext frame (Concept D v2). Everything it draws sits under `[data-ui=vnext]`, the
 * only scope its CSS applies to. It receives the person's context, scope, destinations and actions
 * from composition (`VNextAdapter`) and never reads the network or the router state of the legacy
 * shell. The routed surface renders in `<Outlet/>`; composition keys that outlet by scope so a scope
 * change drops what belonged to the old scope, as the legacy shell does.
 */
export function VNextShell({
  adapter,
  scopeKey,
}: Readonly<{ adapter: VNextAdapter; scopeKey: string }>): React.JSX.Element {
  const c = useCopy();
  const { pathname, key: visit } = useLocation();
  const prefs = useShellPrefs();
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  // The visit the Ask sheet was opened on: following a link in an answer leaves it behind.
  // Coming back to that visit does not open it again.
  const [askOn, setAskOn] = useState<string | null>(null);
  if (askOn !== null && askOn !== visit) setAskOn(null);
  const [toast, setToast] = useState<{
    name: string;
    back: string | null;
    backName: string | null;
    failed?: boolean;
  } | null>(null);
  const [announce, setAnnounce] = useState("");
  const workspaces = useMemo(() => visibleWorkspaces(adapter.allowedPaths), [adapter.allowedPaths]);
  const current = currentWorkspaceId(pathname);

  // A navigation inside VNext moves focus to the content (keyboard and screen-reader users); the first
  // load does not, so the skip link stays first in the tab order.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    const main = document.getElementById("d-main");
    if (main && main !== document.activeElement) main.focus({ preventScroll: true });
  }, [pathname]);
  // A workspace picks a scope through the same path as the switcher; the handler is assigned below,
  // after the toast helpers it uses, and read through a ref so the context value stays stable.
  const pickRef = useRef<ShellValue["pickScope"]>(async () => false);
  const pickBusy = useRef(false);
  const pickScope = useCallback<ShellValue["pickScope"]>(
    (id, name) => pickRef.current(id, name),
    [],
  );
  const value = useMemo(
    () => ({ adapter, workspaces, pickScope }),
    [adapter, workspaces, pickScope],
  );

  const openSearch = useCallback(() => {
    // A dialog that is already open keeps the keyboard.
    if (document.querySelector('[aria-modal="true"]')) return;
    setSearchOpen(true);
  }, []);

  // Ctrl/⌘ K and "/" by the physical key, so an Arabic layout works; "[" folds the sidebar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const action = shortcutOf(e);
      if (!action) return;
      if (action === "search") {
        e.preventDefault();
        openSearch();
      } else {
        prefs.setNav(prefs.nav === "rail" ? "full" : "rail");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [openSearch, prefs.nav, prefs.setNav]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(id);
  }, [toast]);

  function onScopeChanged(name: string | null, back: string | null, backName: string | null): void {
    // "No active store" is "All stores", or "My stores" for a store-limited member (RT-1726).
    const nowName = name ?? allScopeLabel(adapter.scope, c).name;
    setAnnounce(`${c.scopeNow}: ${nowName}`);
    setToast({ name: nowName, back, backName });
  }

  function onScopeFailed(): void {
    setAnnounce(c.scopeChangeFailed);
    setToast({ name: "", back: null, backName: null, failed: true });
  }

  pickRef.current = async (id, name) => {
    // One switch at a time: a second pick while one is pending would read the same "back" scope.
    if (pickBusy.current) return false;
    pickBusy.current = true;
    const back = adapter.scope.storeId;
    const backName = adapter.scope.kind === "store" ? scopeLabel(adapter.scope, c).name : null;
    try {
      const changed = await adapter.changeScope(id);
      if (changed) onScopeChanged(name, back, backName);
      return changed;
    } catch {
      onScopeFailed();
      return false;
    } finally {
      pickBusy.current = false;
    }
  };

  async function undoScope(to: { back: string | null; backName: string | null }): Promise<void> {
    setToast(null);
    try {
      if (await adapter.changeScope(to.back)) {
        setAnnounce(`${c.scopeNow}: ${to.backName ?? allScopeLabel(adapter.scope, c).name}`);
      }
    } catch {
      onScopeFailed();
    }
  }

  return (
    <ShellProvider value={value}>
      <div
        ref={setRoot}
        data-ui="vnext"
        data-density={prefs.density === "compact" ? "compact" : undefined}
      >
        <OverlayRootProvider value={root}>
          <a className="d-skip" href="#d-main">
            {c.skip}
          </a>
          <div className="d-app" data-nav={prefs.nav}>
            <TopBar
              density={prefs.density}
              onDensity={prefs.setDensity}
              onSearch={openSearch}
              onAsk={adapter.askAnywhere ? () => setAskOn(visit) : undefined}
              onScopeChanged={onScopeChanged}
              onScopeFailed={onScopeFailed}
              accountOpen={accountOpen}
              onAccountOpen={setAccountOpen}
            />
            <div className="d-band">{adapter.supportBar}</div>
            <Sidebar current={current} nav={prefs.nav} onNav={prefs.setNav} />
            <main className="d-main" id="d-main" tabIndex={-1} data-dirty-scope="">
              <div className="d-ws">
                {adapter.banners}
                {adapter.renderSurface(<Outlet key={scopeKey} />)}
              </div>
            </main>
          </div>
          <BottomBar current={current} onAccount={() => setAccountOpen(true)} />
          {searchOpen ? <CommandSearch onClose={() => setSearchOpen(false)} /> : null}
          {adapter.askAnywhere && askOn === visit ? (
            <Sheet
              title={c.askQuestion}
              closeLabel={c.close}
              onClose={() => setAskOn(null)}
              footer={null}
            >
              {adapter.askAnywhere(current)}
            </Sheet>
          ) : null}
          {toast?.failed ? (
            <div className="d-toast" role="alert">
              <Ic name="alert" />
              <span>{c.scopeChangeFailed}</span>
            </div>
          ) : toast ? (
            <button type="button" className="d-toast" onClick={() => void undoScope(toast)}>
              <Ic name="store" />
              <span>
                {c.scopeNow}: <bdi>{toast.name}</bdi>
              </span>
              <span className="u">{c.undo}</span>
            </button>
          ) : null}
          <output className="d-sr" aria-live="polite">
            {announce}
          </output>
        </OverlayRootProvider>
      </div>
    </ShellProvider>
  );
}
