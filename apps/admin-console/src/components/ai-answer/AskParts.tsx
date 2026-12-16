/**
 * RT-1849: the form and result parts every Tier-0 Ask panel shares (extracted from the Manager
 * Sales panel, RT-1541, with no change to what it renders): the store checklist, the suggested
 * question chips, the polite live region with the result area, and the citation focus. Each panel keeps its own copy keys.
 */
import { type MessageKey, useT } from "@/i18n";
import { type ReactNode, useRef } from "react";
import { plainName } from "./answerRefs";

/** Opening a citation number opens the source list and focuses that entry. */
export function useCitationFocus() {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const entries = useRef(new Map<number, HTMLLIElement>());
  const open = (n: number) => {
    if (detailsRef.current) detailsRef.current.open = true;
    entries.current.get(n)?.focus();
  };
  return { detailsRef, entries, open };
}

interface PickStore {
  id: string;
  name?: string;
}

export function StoreChecklist({
  stores,
  picked,
  onChange,
}: Readonly<{
  stores: readonly PickStore[];
  picked: readonly string[];
  onChange: (next: string[]) => void;
}>): React.JSX.Element {
  const toggle = (id: string, on: boolean) =>
    onChange(on ? [...picked, id] : picked.filter((p) => p !== id));
  return (
    <div className="ams-stores__list">
      {stores.map((store) => (
        <label key={store.id} className="ams-check">
          <input
            type="checkbox"
            checked={picked.includes(store.id)}
            onChange={(e) => toggle(store.id, e.target.checked)}
          />
          <bdi>{plainName(store.name ?? store.id)}</bdi>
        </label>
      ))}
    </div>
  );
}

export interface Chip<Id extends string> {
  id: Id;
  labelKey: MessageKey;
}

/** A pressed chip is the chosen template; pressing it again clears the choice. */
export function TemplateChips<Id extends string>({
  chips,
  chosen,
  onChoose,
}: Readonly<{
  chips: readonly Chip<Id>[];
  chosen: Id | null;
  onChoose: (id: Id | null) => void;
}>): React.JSX.Element {
  const t = useT();
  return (
    <div className="ams-chips">
      {chips.map((chip) => {
        const on = chosen === chip.id;
        return (
          <button
            key={chip.id}
            type="button"
            className={on ? "ams-chip ams-chip--on" : "ams-chip"}
            aria-pressed={on}
            onClick={() => onChoose(on ? null : chip.id)}
          >
            {t(chip.labelKey)}
          </button>
        );
      })}
    </div>
  );
}

/** The polite live region (a short fact, never the figures) and the result area. */
export function AskResult({
  busy,
  announceKey,
  loadingKey,
  children,
}: Readonly<{
  busy: boolean;
  announceKey: MessageKey | null;
  loadingKey: MessageKey;
  children: ReactNode;
}>): React.JSX.Element {
  const t = useT();
  return (
    <>
      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {announceKey ? t(announceKey) : ""}
      </output>
      <div className="ams-result">
        {busy ? (
          <div className="list-state list-state--loading" aria-busy="true">
            <span className="spinner" aria-hidden="true" />
            <span className="list-state__msg">{t(loadingKey)}</span>
          </div>
        ) : null}
        {children}
      </div>
    </>
  );
}
