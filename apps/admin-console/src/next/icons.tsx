import type { SVGProps } from "react";

/**
 * RT-1717: the Concept D v2 icon set (24 grid, 1.7 stroke, round caps). Drawn as JSX so no HTML string
 * is injected. Decorative by default: pass `label` to expose an icon on its own.
 */
const GLYPHS = {
  today: (
    <>
      <path d="M3 18h18M6.5 18a5.5 5.5 0 0 1 11 0" />
      <path d="M12 5v3M5.2 9.2l1.6 1.6M18.8 9.2l-1.6 1.6M3 21h18" />
    </>
  ),
  receipt: (
    <>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
      <path d="M9 8h6M9 12h6M9 16h3" />
    </>
  ),
  tag: (
    <>
      <path d="M3 12V4h8l10 10-8 8z" />
      <circle cx="7.5" cy="8.5" r="1.5" />
    </>
  ),
  box: (
    <>
      <path d="M3 7.5l9-4.5 9 4.5-9 4.5z" />
      <path d="M3 7.5v9l9 4.5 9-4.5v-9M12 12v9" />
    </>
  ),
  ledger: (
    <>
      <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z" />
      <path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3M9 8h6M9 11.5h4" />
    </>
  ),
  store: (
    <>
      <path d="M4 9l1.5-5h13L20 9" />
      <path d="M4 9h16v1.5a2.7 2.7 0 0 1-5.3.7 2.7 2.7 0 0 1-5.4 0A2.7 2.7 0 0 1 4 10.5z" />
      <path d="M5 13v8h14v-8M10 21v-5h4v5" />
    </>
  ),
  chart: (
    <>
      <path d="M4 20V11M10 20V5M16 20v-7M3 20h18" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6" />
    </>
  ),
  ask: (
    <>
      <path d="M4 5h16v11h-8l-4.5 4V16H4z" />
      <path d="M10 8.9a2 2 0 1 1 2.8 1.8c-.5.2-.8.5-.8 1M12 13.6v.1" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M20 20l-4.2-4.2" />
    </>
  ),
  chevd: (
    <>
      <path d="M6 9l6 6 6-6" />
    </>
  ),
  chev: (
    <>
      <path d="M9 6l6 6-6 6" />
    </>
  ),
  chevs: (
    <>
      <path d="M8 9l4-4 4 4M8 15l4 4 4-4" />
    </>
  ),
  x: (
    <>
      <path d="M6 6l12 12M18 6L6 18" />
    </>
  ),
  check: (
    <>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3.5l9.5 16.5h-19z" />
      <path d="M12 10v4.5M12 17.2v.3" />
    </>
  ),
  stop: (
    <>
      <path d="M8.2 3h7.6L21 8.2v7.6L15.8 21H8.2L3 15.8V8.2z" />
      <path d="M12 7.5v5.5M12 16.2v.3" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.8v.3" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  filter: (
    <>
      <path d="M4 5h16l-6 7.5V19l-4-2v-4.5z" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14M5 12h14" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
    </>
  ),
  dots: (
    <>
      <circle cx="5" cy="12" r="1.3" />
      <circle cx="12" cy="12" r="1.3" />
      <circle cx="19" cy="12" r="1.3" />
    </>
  ),
  panel: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18" />
    </>
  ),
  moon: (
    <>
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
    </>
  ),
  key: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2" />
      <path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.1-2.5 3.6M12 17v.3" />
    </>
  ),
  out: (
    <>
      <path d="M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="1.5" />
      <rect x="13" y="4" width="7" height="7" rx="1.5" />
      <rect x="4" y="13" width="7" height="7" rx="1.5" />
      <rect x="13" y="13" width="7" height="7" rx="1.5" />
    </>
  ),
  arrow: (
    <>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </>
  ),
  mark: (
    <>
      <path d="M6 20V8l6-4 6 4v12" />
      <path d="M10 20v-6h4v6M6 12h12" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
    </>
  ),
  sort: (
    <>
      <path d="M8 4v16M4 16l4 4 4-4M16 20V4M12 8l4-4 4 4" />
    </>
  ),
  up: (
    <>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </>
  ),
  retry: (
    <>
      <path d="M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5" />
    </>
  ),
  person: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>
  ),
  scale: (
    <>
      <path d="M12 4v16M6 20h12M5 7h14" />
      <path d="M5 7l-2.5 6a3 3 0 0 0 5 0zM19 7l-2.5 6a3 3 0 0 0 5 0z" />
    </>
  ),
  wifi: (
    <>
      <path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.8 16a5 5 0 0 1 6.4 0M12 19.5v.3" />
    </>
  ),
} as const;

export type IconName = keyof typeof GLYPHS;

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "name"> {
  name: IconName;
  size?: "md" | "sm";
  /** Mirror in RTL (arrows, chevrons that point along the reading direction). */
  flip?: boolean;
  label?: string;
}

export function Ic({
  name,
  size = "md",
  flip,
  label,
  className,
  ...rest
}: Readonly<IconProps>): React.JSX.Element {
  const cls = ["d-ic", size === "sm" ? "d-ic--sm" : "", flip ? "d-flip" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  return (
    <svg
      viewBox="0 0 24 24"
      className={cls}
      aria-hidden={label ? undefined : true}
      role={label ? "img" : undefined}
      aria-label={label}
      focusable="false"
      {...rest}
    >
      {GLYPHS[name]}
    </svg>
  );
}
