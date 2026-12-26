import { code128Modules } from "@/lib/code128";
import { barPath } from "./pairingWriteLogic";

/**
 * RT-1798 (N5a) the pairing code as a Code 128 barcode, drawn as plain SVG like the classic
 * `Code128Barcode` (no package). Bars are data, not an icon. Dark bars on a white field in every
 * theme (`--d-scan-*`), so a scanner reads it. The value is a prop; nothing stores or logs it.
 * RTV-160: `Bars` is the drawing itself, which the shelf labels use too.
 */
const QUIET = 10;
const BAR_HEIGHT = 60;

/**
 * Code 128 modules as bars with their quiet zones. The bars may be stretched down (`stretch`),
 * never drawn without a name unless the number is written beside them.
 */
export function Bars({
  modules,
  className,
  label,
  stretch,
}: Readonly<{ modules: string; className: string; label?: string; stretch?: boolean }>) {
  return (
    <svg
      className={className}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      viewBox={`0 0 ${modules.length + QUIET * 2} ${BAR_HEIGHT}`}
      preserveAspectRatio={stretch ? "none" : undefined}
      shapeRendering="crispEdges"
    >
      <path d={barPath(modules, QUIET, BAR_HEIGHT)} />
    </svg>
  );
}

export function Barcode({ value, label }: Readonly<{ value: string; label: string }>) {
  const modules = code128Modules(value);
  if (!modules) return null;
  return <Bars className="d-net-barcode" modules={modules} label={label} />;
}
