import { code128Modules } from "@/lib/code128";
import { barPath } from "./pairingWriteLogic";

/**
 * RT-1798 (N5a) the pairing code as a Code 128 barcode, drawn as plain SVG like the classic
 * `Code128Barcode` (no package). Bars are data, not an icon. Dark bars on a white field in every
 * theme (`--d-scan-*`), so a scanner reads it. The value is a prop; nothing stores or logs it.
 */
const QUIET = 10;
const BAR_HEIGHT = 60;

export function Barcode({ value, label }: Readonly<{ value: string; label: string }>) {
  const modules = code128Modules(value);
  if (!modules) return null;
  return (
    <svg
      className="d-net-barcode"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${modules.length + QUIET * 2} ${BAR_HEIGHT}`}
      shapeRendering="crispEdges"
    >
      <path d={barPath(modules, QUIET, BAR_HEIGHT)} />
    </svg>
  );
}
