/**
 * RTV-64 (extracted from the catalog panel, RTV-56): the cells that read the same in every panel with
 * store names. The value is the server's, as read; tenant text is isolated and never a link.
 */
import { DateTime, formatNumber, useT } from "@/i18n";
import { createContext, useContext } from "react";
import { plainName } from "./answerRefs";

/** What the answer view of a panel with store cells is given. */
export type StoreAnswerProps<A> = Readonly<{ answer: A; storeNames: ReadonlyMap<string, string> }>;

/** Store names by id; an unknown id stays as the server sent it. */
export const StoreNames = createContext<ReadonlyMap<string, string>>(new Map());

export function PlainFigure({
  kind,
  value,
}: Readonly<{ kind: string; value: string | number | null }>): React.JSX.Element {
  const t = useT();
  const storeNames = useContext(StoreNames);
  const text = String(value);
  switch (kind) {
    case "store":
      return <bdi>{plainName(storeNames.get(text) ?? text)}</bdi>;
    case "count":
      return <span className="ams-num">{formatNumber(value as number, t.locale)}</span>;
    case "instant":
      return <DateTime value={text} />;
    case "untrusted":
      return <bdi className="ams-untrusted">{plainName(text)}</bdi>;
    default:
      return <bdi>{plainName(text)}</bdi>;
  }
}
