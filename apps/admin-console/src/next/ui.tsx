import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type RefObject,
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Ic, type IconName } from "./icons";

/**
 * RT-1717: foundational components of Concept D v2. Presentational only: no data, no routing, no
 * feature imports. Class names are the `d-` set in vnext.css, which applies only inside
 * `[data-ui=vnext]`.
 */

const cx = (...parts: Array<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(" ");

/* ---------- buttons ---------- */

type ButtonVariant = "secondary" | "primary" | "quiet" | "text" | "danger" | "destructive";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  icon?: IconName;
  /** Icon after the label (arrows that follow the reading direction). */
  iconEnd?: IconName;
  flipEnd?: boolean;
}

export function Button({
  variant = "secondary",
  size = "md",
  icon,
  iconEnd,
  flipEnd,
  className,
  type = "button",
  children,
  ...rest
}: Readonly<ButtonProps>): React.JSX.Element {
  return (
    <button
      type={type}
      className={cx(
        "d-btn",
        variant !== "secondary" && `d-btn--${variant}`,
        size !== "md" && `d-btn--${size}`,
        className,
      )}
      {...rest}
    >
      {icon ? <Ic name={icon} size={size === "sm" ? "sm" : "md"} /> : null}
      {children}
      {iconEnd ? <Ic name={iconEnd} size="sm" flip={flipEnd} /> : null}
    </button>
  );
}

/** An icon-only button must carry its name: `label` is required. */
export function IconButton({
  icon,
  label,
  variant = "quiet",
  size = "md",
  className,
  type = "button",
  ...rest
}: Readonly<
  Omit<ButtonProps, "children" | "icon" | "iconEnd"> & { icon: IconName; label: string }
>): React.JSX.Element {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cx(
        "d-btn d-btn--icon",
        variant !== "secondary" && `d-btn--${variant}`,
        size !== "md" && `d-btn--${size}`,
        className,
      )}
      {...rest}
    >
      <Ic name={icon} size={size === "sm" ? "sm" : "md"} />
    </button>
  );
}

/* ---------- small display parts ---------- */

export type PillKind = "ok" | "warn" | "crit" | "info" | "unknown";

/** A status is always a word and a shape, never colour alone. */
export function Pill({
  kind,
  children,
}: Readonly<{ kind: PillKind; children: ReactNode }>): React.JSX.Element {
  return <span className={`d-pill d-pill--${kind}`}>{children}</span>;
}

function Kbd({ children }: Readonly<{ children: ReactNode }>): React.JSX.Element {
  return <span className="d-kbd">{children}</span>;
}

export function Keys({ keys }: Readonly<{ keys: readonly string[] }>): React.JSX.Element {
  return (
    <span className="d-keys" aria-hidden="true">
      {keys.map((k) => (
        <Kbd key={k}>{k}</Kbd>
      ))}
    </span>
  );
}

/** Latin digits in both languages (owner decision 2026-12-05). */
export function Num({ children }: Readonly<{ children: ReactNode }>): React.JSX.Element {
  return <span className="d-num">{children}</span>;
}

export function Skeleton({ style }: Readonly<{ style?: CSSProperties }>): React.JSX.Element {
  return <span className="d-skel" aria-hidden="true" style={style} />;
}

export function Note({
  kind = "info",
  title,
  children,
}: Readonly<{
  kind?: "info" | "warn" | "crit";
  title?: string;
  children?: ReactNode;
}>): React.JSX.Element {
  const icon: IconName = kind === "crit" ? "stop" : kind === "warn" ? "alert" : "info";
  return (
    <div className={`d-note d-note--${kind}`} role={kind === "info" ? undefined : "alert"}>
      <Ic name={icon} />
      <div>
        {title ? <b>{title}</b> : null}
        {children}
      </div>
    </div>
  );
}

/** An empty or error state always says what happened and what to do next. */
export function EmptyState({
  title,
  children,
  action,
}: Readonly<{ title: string; children?: ReactNode; action?: ReactNode }>): React.JSX.Element {
  return (
    <div className="d-empty">
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}

/* ---------- form parts ---------- */

export interface FieldProps {
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  optionalLabel?: string;
  wide?: boolean;
  children: (ids: {
    id: string;
    describedBy: string | undefined;
    invalid: boolean;
    required: boolean;
  }) => ReactNode;
}

/** Label, hint and error wired to the control with ids (the control receives them). */
export function Field({
  label,
  hint,
  error,
  required,
  optionalLabel,
  wide,
  children,
}: Readonly<FieldProps>): React.JSX.Element {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const describedBy = [hintId, errId].filter(Boolean).join(" ") || undefined;
  return (
    <div className={cx("d-field", wide && "d-field--wide")}>
      <label htmlFor={id}>
        {label}
        {required ? (
          <span className="req" aria-hidden="true">
            *
          </span>
        ) : null}
        {!required && optionalLabel ? <span className="opt"> ({optionalLabel})</span> : null}
      </label>
      {children({ id, describedBy, invalid: Boolean(error), required: Boolean(required) })}
      {hint ? (
        <div className="hint" id={hintId}>
          {hint}
        </div>
      ) : null}
      {error ? (
        <div className="err" id={errId}>
          <Ic name="alert" size="sm" />
          <span>{error}</span>
        </div>
      ) : null}
    </div>
  );
}

export function TextInput({
  invalid,
  ...rest
}: Readonly<InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>): React.JSX.Element {
  return (
    <span className="d-input" style={invalid ? { borderColor: "var(--d-crit)" } : undefined}>
      <input aria-invalid={invalid || undefined} {...rest} />
    </span>
  );
}

export function Check({
  label,
  ...rest
}: Readonly<
  Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { label: string }
>): React.JSX.Element {
  return (
    <label className="d-check">
      <input type="checkbox" {...rest} />
      <span>{label}</span>
    </label>
  );
}

export function Switch({
  label,
  ...rest
}: Readonly<
  Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { label: string }
>): React.JSX.Element {
  return (
    <label className="d-switch">
      <input type="checkbox" {...rest} />
      <span>{label}</span>
    </label>
  );
}

/** A segmented single choice (language, theme, density). Pressed state, not colour, marks it. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: Readonly<{
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; lang?: string }>;
  onChange: (next: T) => void;
}>): React.JSX.Element {
  return (
    <fieldset className="d-seg d-group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          lang={o.lang}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </fieldset>
  );
}

/* ---------- overlays ---------- */

/**
 * Overlays render into the shell root, beside (not inside) the app frame, so the frame can be made
 * inert while one is open without making the overlay inert with it.
 */
const OverlayRootContext = createContext<HTMLElement | null>(null);
export const OverlayRootProvider = OverlayRootContext.Provider;

function Portal({ children }: Readonly<{ children: ReactNode }>): React.JSX.Element | null {
  const root = useContext(OverlayRootContext);
  return root ? createPortal(children, root) : null;
}

const FOCUSABLE =
  "a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex='0']";

/**
 * Focus is part of the pattern: opening moves focus in, closing returns it to the invoker, Tab
 * stays inside, Escape closes, and the page behind is inert while the overlay is open.
 */
export function Overlay({ children }: Readonly<{ children: ReactNode }>): React.JSX.Element | null {
  return <Portal>{children}</Portal>;
}

/** Tab stays inside the overlay: from the last control to the first, from the first to the last. */
export function trapTab(node: HTMLElement, e: KeyboardEvent): void {
  // A dialog opened over this overlay (a discard question over a sheet) keeps its own Tab.
  const owner = (document.activeElement as HTMLElement | null)?.closest('[aria-modal="true"]');
  if (owner && owner !== node) return;
  const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (x) => !x.hasAttribute("hidden"),
  );
  if (items.length === 0) return;
  const i = items.indexOf(document.activeElement as HTMLElement);
  const last = items.length - 1;
  if (e.shiftKey && i <= 0) {
    e.preventDefault();
    items[last]?.focus();
  } else if (!e.shiftKey && i === last) {
    e.preventDefault();
    items[0]?.focus();
  }
}

export function useOverlayFocus(
  ref: RefObject<HTMLElement | null>,
  onClose: () => void,
  initialFocus?: string,
): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const invoker = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = node.closest<HTMLElement>("[data-ui=vnext]");
    const behind = root
      ? Array.from(
          root.querySelectorAll<HTMLElement>(
            ":scope > .d-app, :scope > .d-bottom, :scope > .d-toast",
          ),
          // Only what this overlay makes inert is released on close: an inspector sheet below it
          // may already hold the bottom bar inert (RT-1786).
        ).filter((el) => !el.hasAttribute("inert"))
      : [];
    for (const el of behind) el.setAttribute("inert", "");
    const first =
      (initialFocus ? node.querySelector<HTMLElement>(initialFocus) : null) ??
      node.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        // Only the topmost overlay answers: a dialog over a sheet takes Escape for itself.
        const owner = (document.activeElement as HTMLElement | null)?.closest(
          '[aria-modal="true"]',
        );
        if (owner && owner !== node && !node.contains(owner)) return;
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
      } else if (e.key === "Tab") {
        trapTab(node, e);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      for (const el of behind) el.removeAttribute("inert");
      if (invoker?.isConnected) invoker.focus({ preventScroll: true });
    };
  }, [ref, initialFocus]);
}

/**
 * A click outside closes an overlay. Escape (above) is the keyboard path, so the scrim itself is
 * not a control: it is hidden from assistive technology and never takes focus.
 */
export function Scrim({
  onClose,
  transparent,
}: Readonly<{ onClose?: () => void; transparent?: boolean }>): React.JSX.Element {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the overlay (useOverlayFocus); the scrim is a pointer convenience, not a control.
    <div
      className="d-scrim"
      style={transparent ? { background: "transparent" } : undefined}
      onClick={onClose}
      aria-hidden="true"
    />
  );
}

/** Arrow keys move through the options of a list overlay (scope list, search results). */
export function useArrowNav(ref: RefObject<HTMLElement | null>): (e: React.KeyboardEvent) => void {
  return (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const opts = Array.from(ref.current?.querySelectorAll<HTMLElement>(".d-opt") ?? []).filter(
      (o) => !o.hasAttribute("hidden"),
    );
    if (opts.length === 0) return;
    e.preventDefault();
    const i = opts.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? Math.min(opts.length - 1, i + 1) : Math.max(0, i - 1);
    opts[next]?.focus();
  };
}

export interface PopoverProps {
  label: string;
  onClose: () => void;
  /** The control the popover hangs from; it is positioned under it. */
  anchor?: RefObject<HTMLElement | null>;
  /** Pin to the inline end of the anchor (account menu) instead of the start. */
  alignEnd?: boolean;
  width?: number;
  transparentScrim?: boolean;
  className?: string;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  initialFocus?: string;
  popRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}

/** Fixed position under the anchor, mirrored for RTL; on a phone the panel sits under the bar. */
function anchorPosition(a: HTMLElement | null | undefined, alignEnd?: boolean): CSSProperties {
  if (!a || window.innerWidth <= 760) return { position: "fixed", insetBlockStart: 60 };
  const r = a.getBoundingClientRect();
  const rtl = document.documentElement.dir === "rtl";
  // The panel never runs past the bottom of the viewport: it scrolls inside instead (a pointer user
  // near the bottom of the screen can still reach every option).
  const next: CSSProperties = {
    position: "fixed",
    top: r.bottom + 6,
    maxBlockSize: Math.max(160, window.innerHeight - (r.bottom + 6) - 12),
  };
  const edgeFromRight = window.innerWidth - r.right;
  if (alignEnd) {
    if (rtl) next.left = r.left;
    else next.right = edgeFromRight;
  } else if (rtl) {
    next.right = edgeFromRight;
  } else {
    next.left = r.left;
  }
  return next;
}

export function Popover({
  label,
  onClose,
  anchor,
  alignEnd,
  width,
  transparentScrim,
  className,
  onKeyDown,
  initialFocus,
  popRef,
  children,
}: Readonly<PopoverProps>): React.JSX.Element {
  const own = useRef<HTMLDivElement | null>(null);
  const ref = popRef ?? own;
  const [pos, setPos] = useState<CSSProperties>({});
  useOverlayFocus(ref, onClose, initialFocus);
  useLayoutEffect(() => {
    setPos(anchorPosition(anchor?.current, alignEnd));
  }, [anchor, alignEnd]);
  return (
    <Portal>
      <Scrim onClose={onClose} transparent={transparentScrim} />
      <div
        ref={ref}
        className={cx("d-pop", className)}
        // biome-ignore lint/a11y/useSemanticElements: a popover is a positioned panel, not a modal <dialog>; focus is trapped and restored by useOverlayFocus.
        role="dialog"
        aria-label={label}
        style={{ ...pos, inlineSize: width }}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </Portal>
  );
}

export interface DialogProps {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  busy?: boolean;
  /** The confirm is not available now (the shared rate-limit window runs). */
  confirmDisabled?: boolean;
  /**
   * Cancel does nothing now (a write is in flight whose answer decides what follows): shown as
   * disabled with aria-disabled, so focus stays on it; the caller's onCancel must ignore it too.
   */
  cancelDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** A confirm dialog: focus lands on the safe action (cancel), Escape cancels. */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  destructive,
  busy,
  confirmDisabled,
  cancelDisabled,
  onConfirm,
  onCancel,
}: Readonly<DialogProps>): React.JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  const hid = useId();
  const bid = useId();
  useOverlayFocus(ref, onCancel, "[data-cancel]");
  return (
    <Portal>
      <Scrim />
      <div
        ref={ref}
        className="d-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={hid}
        aria-describedby={bid}
      >
        <div className="d-dialog__b">
          <h2 id={hid}>{title}</h2>
          <div id={bid}>{body}</div>
        </div>
        <div className="d-dialog__f">
          <Button data-cancel="" aria-disabled={cancelDisabled || undefined} onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button
            variant={destructive ? "destructive" : "primary"}
            onClick={onConfirm}
            aria-busy={busy || undefined}
            disabled={busy || confirmDisabled}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Portal>
  );
}
