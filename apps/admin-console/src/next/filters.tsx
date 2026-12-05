import { type ReactNode, useRef, useState } from "react";
import { Ic } from "./icons";
import { Popover, useArrowNav } from "./ui";

/**
 * RT-1717: search and filters of Concept D v2. An unset filter is a dashed chip with a plus; a set
 * filter is a solid chip with its value and a separate clear button; the store scope is a Nile chip
 * that cannot be removed here. The option list shows a count per option when the caller has one.
 * Presentational: values and counts are the caller's.
 */

export function FilterBar({
  label,
  children,
}: Readonly<{ label: string; children: ReactNode }>): React.JSX.Element {
  return (
    <fieldset className="d-filters" aria-label={label}>
      {children}
    </fieldset>
  );
}

export function SearchBox({
  label,
  value,
  onChange,
  placeholder,
}: Readonly<{
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}>): React.JSX.Element {
  return (
    <label className="d-input d-input--search">
      <Ic name="search" size="sm" />
      <span className="d-sr">{label}</span>
      <input
        type="search"
        value={value}
        placeholder={placeholder ?? label}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** The scope the list is in. Changed from the top bar, never from here. */
export function ScopeChip({
  label,
  children,
}: Readonly<{ label: string; children: ReactNode }>): React.JSX.Element {
  return (
    <span className="d-chip d-chip--scope">
      <Ic name="store" size="sm" />
      <span className="d-sr">{label}: </span>
      <bdi>{children}</bdi>
    </span>
  );
}

export interface FilterOption {
  value: string;
  label: string;
  count?: number;
}

export function FilterChip({
  label,
  options,
  value,
  onChange,
  clearLabel,
}: Readonly<{
  label: string;
  options: readonly FilterOption[];
  value: string | null;
  onChange: (value: string | null) => void;
  /** Accessible name prefix of the clear button: "Clear" + label. */
  clearLabel: string;
}>): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement | null>(null);
  const pop = useRef<HTMLDivElement | null>(null);
  const onKey = useArrowNav(pop);
  const selected = options.find((o) => o.value === value) ?? null;
  const pick = (v: string): void => {
    setOpen(false);
    onChange(v === value ? null : v);
  };
  return (
    <>
      <span className={selected ? "d-chipx" : undefined}>
        <button
          ref={btn}
          type="button"
          className="d-chip"
          data-on={selected ? "" : undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          {selected ? (
            <>
              <span className="d-muted">{label}:</span>
              <b>{selected.label}</b>
              <Ic name="chevd" size="sm" />
            </>
          ) : (
            <>
              <Ic name="plus" size="sm" />
              {label}
            </>
          )}
        </button>
        {selected ? (
          <button
            type="button"
            className="x"
            aria-label={`${clearLabel} ${label}`}
            onClick={() => {
              onChange(null);
              // The clear button leaves with the selection: focus goes to the chip that stays.
              btn.current?.focus();
            }}
          >
            <Ic name="x" size="sm" />
          </button>
        ) : null}
      </span>
      {open ? (
        <Popover
          label={label}
          anchor={btn}
          popRef={pop}
          width={260}
          initialFocus={selected ? ".d-opt[aria-current='true']" : ".d-opt"}
          onClose={() => setOpen(false)}
          onKeyDown={onKey}
        >
          <fieldset className="d-group" aria-label={label}>
            {options.map((o) => (
              <button
                key={o.value}
                type="button"
                className="d-opt"
                aria-current={o.value === value ? "true" : undefined}
                onClick={() => pick(o.value)}
              >
                {o.value === value ? <Ic name="check" size="sm" /> : <span />}
                <span>
                  <span className="nm">{o.label}</span>
                </span>
                {o.count === undefined ? <span /> : <span className="fig">{o.count}</span>}
              </button>
            ))}
          </fieldset>
        </Popover>
      ) : null}
    </>
  );
}
