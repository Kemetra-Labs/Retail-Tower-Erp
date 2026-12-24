import { Link } from "react-router";
import { useCopy } from "../copy";
import { Ic } from "../icons";
import { Keys } from "../ui";
import { AccountMenu } from "./AccountMenu";
import { ScopeSwitcher } from "./ScopeSwitcher";
import { useShell } from "./context";
import type { Density } from "./prefs";

/**
 * The ink top bar: brand and organization, the one scope pill, search, the account. The
 * "waiting for your decision" counter of the approved design is a slot the Today workspace fills
 * once it has a real source; this shell shows no number it cannot back.
 */
export function TopBar({
  density,
  onDensity,
  onSearch,
  onAsk,
  onScopeChanged,
  onScopeFailed,
  accountOpen,
  onAccountOpen,
}: Readonly<{
  density: Density;
  onDensity: (d: Density) => void;
  onSearch: () => void;
  /** Opens the Ask sheet; undefined when this member has no Ask, and then there is no button. */
  onAsk: (() => void) | undefined;
  onScopeChanged: (name: string | null, back: string | null, backName: string | null) => void;
  onScopeFailed: () => void;
  accountOpen: boolean;
  onAccountOpen: (open: boolean) => void;
}>): React.JSX.Element {
  const c = useCopy();
  const { adapter } = useShell();
  const canSwitchOrg = adapter.allowedPaths.has("/tenants");
  return (
    <header className="d-top">
      <div className="d-brand">
        <span className="d-mark" aria-hidden="true">
          <Ic name="mark" />
        </span>
        {canSwitchOrg ? (
          <Link className="d-orgbtn" to="/tenants" title={c.switchOrg}>
            <span>
              <bdi>{adapter.tenantName}</bdi>
            </span>
            <Ic name="chevs" size="sm" />
          </Link>
        ) : (
          <span className="d-orgbtn" style={{ cursor: "default" }}>
            <span>
              <bdi>{adapter.tenantName}</bdi>
            </span>
          </span>
        )}
      </div>
      <span className="d-slash d-hide-sm" aria-hidden="true">
        /
      </span>
      <ScopeSwitcher onChanged={onScopeChanged} onFailed={onScopeFailed} />
      <div className="d-search">
        <button type="button" onClick={onSearch} aria-label={c.search}>
          <Ic name="search" />
          <span className="t">{c.search}</span>
          <Keys keys={["Ctrl", "K"]} />
        </button>
      </div>
      <div className="d-topend">
        {onAsk ? (
          <button
            type="button"
            className="d-askbtn"
            aria-label={c.askQuestion}
            aria-haspopup="dialog"
            onClick={onAsk}
          >
            <Ic name="ask" />
            <span className="t">{c.ask}</span>
          </button>
        ) : null}
        <AccountMenu
          density={density}
          onDensity={onDensity}
          open={accountOpen}
          onOpenChange={onAccountOpen}
        />
      </div>
    </header>
  );
}
