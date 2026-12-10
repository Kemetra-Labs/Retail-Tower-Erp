import { Ic } from "../icons";

/** The quiet x of a panel's head (inspector, sheet). */
export function CloseButton({
  label,
  onClose,
  ...rest
}: Readonly<{ label: string; onClose: () => void } & Record<`data-${string}`, string>>) {
  return (
    <button
      type="button"
      className="d-btn d-btn--quiet d-btn--icon d-btn--sm"
      aria-label={label}
      onClick={onClose}
      {...rest}
    >
      <Ic name="x" size="sm" />
    </button>
  );
}
