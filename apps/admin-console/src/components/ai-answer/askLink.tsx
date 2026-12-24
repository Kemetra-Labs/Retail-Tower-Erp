/**
 * RTV-78: what connects an Ask panel to the sheet that holds several of them ("Ask from anywhere").
 *
 * A panel on its own screen has no link (null) and behaves alone. In the sheet, the link hands over
 * the words a person chose to ask again under another area, and says what to offer when this area
 * could not read them. The words live in memory only: never stored, logged or put in the URL.
 */
import { type ReactNode, createContext, useContext, useEffect, useRef } from "react";

export interface AskLink {
  /** The question the person carried to this area, handed over once; null when there is none. */
  take: () => string | null;
  /** Shown under a typed question this area does not support. */
  elsewhere: (question: string) => ReactNode;
}

const Link = createContext<AskLink | null>(null);
export const AskLinkProvider = Link.Provider;
export const useAskLink = (): AskLink | null => useContext(Link);

type Typed = { kind: "question"; question: string };

/**
 * Asks a chosen question through the panel's own form, so its scope, its checks and its busy guard
 * all apply: the choice is set first, and the form is submitted once it is the choice on screen.
 * Focus goes to the Ask button, because the button that was pressed leaves with the old answer, and
 * the new answer is brought into view when it arrives: the person did not press Ask beside it.
 */
export function useAskNow<C extends object>(
  choice: C | Typed | null,
  onChoice: (choice: C | Typed) => void,
  done: boolean,
): {
  formRef: React.RefObject<HTMLFormElement | null>;
  resultRef: React.RefObject<HTMLDivElement | null>;
  askNow: (choice: C | Typed) => void;
} {
  const formRef = useRef<HTMLFormElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const reveal = useRef(false);
  const waiting = useRef<C | Typed | null>(null);
  const link = useAskLink();
  const askNow = (next: C | Typed) => {
    waiting.current = next;
    onChoice(next);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: a carried question is asked on arrival only; `take` hands it over once.
  useEffect(() => {
    const question = link?.take() ?? null;
    if (question !== null) askNow({ kind: "question", question });
  }, []);

  useEffect(() => {
    if (choice === null || waiting.current !== choice) return;
    waiting.current = null;
    reveal.current = true;
    formRef.current?.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus();
    formRef.current?.requestSubmit();
  }, [choice]);

  useEffect(() => {
    if (!done || !reveal.current) return;
    reveal.current = false;
    resultRef.current?.scrollIntoView?.({ block: "start" });
  }, [done]);

  return { formRef, resultRef, askNow };
}
