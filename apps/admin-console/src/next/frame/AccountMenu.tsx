import { useUserLocale } from "@/i18n/LocaleSwitch";
import { useTheme } from "@/theme/useTheme";
import { type RefObject, useRef } from "react";
import { Link } from "react-router";
import { useCopy } from "../copy";
import { Ic } from "../icons";
import { Popover, Segmented } from "../ui";
import { useShell } from "./context";
import type { Density } from "./prefs";

/**
 * The account menu: who is signed in, language, theme, density, the way back to the current console,
 * and sign out. Language and theme use the console's own stores (per-user, browser-local), so a
 * choice made here is the same choice the current console shows.
 */
export function AccountMenu({
  density,
  onDensity,
  open,
  onOpenChange,
}: Readonly<{
  density: Density;
  onDensity: (d: Density) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}>): React.JSX.Element {
  const c = useCopy();
  const { adapter } = useShell();
  const { locale, choose } = useUserLocale(adapter.userId);
  const { theme, toggle } = useTheme(adapter.userId);
  const setOpen = onOpenChange;
  const btn = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="d-avatar"
        id="d-avatar"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={c.account}
        onClick={() => setOpen(!open)}
      >
        {adapter.userInitial}
      </button>
      {open ? (
        <Popover
          label={c.account}
          anchor={btn as RefObject<HTMLElement | null>}
          alignEnd
          transparentScrim
          className="d-menu"
          onClose={() => setOpen(false)}
        >
          <div className="who">
            <b>
              <bdi>{adapter.userName}</bdi>
            </b>
            <span>
              {adapter.roleLabel} · <bdi>{adapter.tenantName}</bdi>
            </span>
          </div>
          <div className="row">
            <span>{c.language}</span>
            <Segmented
              label={c.language}
              value={locale}
              options={[
                { value: "ar", label: "عربي", lang: "ar" },
                { value: "en", label: "English", lang: "en" },
              ]}
              onChange={(next) => choose(next)}
            />
          </div>
          <div className="row">
            <span>{c.theme}</span>
            <Segmented
              label={c.theme}
              value={theme}
              options={[
                { value: "light", label: c.light },
                { value: "dark", label: c.dark },
              ]}
              onChange={(next) => {
                if (next !== theme) toggle();
              }}
            />
          </div>
          <div className="row">
            <span>{c.density}</span>
            <Segmented
              label={c.density}
              value={density}
              options={[
                { value: "comfy", label: c.comfy },
                { value: "compact", label: c.compact },
              ]}
              onChange={onDensity}
            />
          </div>
          <div style={{ borderBlockStart: "1px solid var(--d-line)", paddingBlock: 4 }}>
            <Link className="item" to="/account" onClick={() => setOpen(false)} style={itemStyle}>
              <Ic name="person" />
              {c.myAccount}
            </Link>
            <Link className="item" to="/classic" onClick={() => setOpen(false)} style={itemStyle}>
              <Ic name="arrow" flip />
              {c.openClassic}
            </Link>
          </div>
          <div style={{ borderBlockStart: "1px solid var(--d-line)", paddingBlock: 4 }}>
            <button
              type="button"
              className="item"
              onClick={() => {
                setOpen(false);
                void adapter.signOut();
              }}
            >
              <Ic name="out" flip />
              {c.signOut}
            </button>
          </div>
        </Popover>
      ) : null}
    </>
  );
}

/** `.d-menu .item` is styled for buttons; links share it, so give them the same box. */
const itemStyle = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  inlineSize: "100%",
  minBlockSize: 48,
  paddingInline: "var(--d-5)",
  color: "var(--d-ink)",
} as const;
