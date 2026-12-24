/**
 * RTV-78: "Ask from anywhere", the body of the Ask sheet the new Console opens from its top bar.
 *
 * It holds the existing Ask panels, one at a time: the area of the screen that is open first, the
 * others one press away. It adds no answer logic and no classifier: each area's own word lists
 * decide whether they can read a question, and only a person's press sends one. When an area could
 * not read a typed question, the areas not tried yet are offered, and choosing one asks the same
 * words there, once.
 */
import "@/components/ai-answer/ai-answer.css";
import { ManagerSalesMount } from "@/ai-manager-sales/ManagerSalesMount";
import { AskBoundary } from "@/components/ai-answer/AnswerLists";
import { type AskLink, AskLinkProvider } from "@/components/ai-answer/askLink";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { useT } from "@/i18n";
import { OpsAskMount } from "@/sale-sync/ask/OpsAskMount";
import { ShiftAskMount } from "@/shift-closes/ask/ShiftAskMount";
import { useId, useMemo, useRef, useState } from "react";
import { CatalogAsk } from "./CatalogAsk";
import { StockAsk } from "./StockAsk";
import { LINES, type LineId } from "./briefing/briefingLines";

/** The panel of each area, on the scope at the top of the page. Its availability is already read. */
const PANELS: Readonly<Record<LineId, (activeStoreId: string | null) => React.JSX.Element>> = {
  sales: () => <ManagerSalesMount enabled />,
  shifts: () => <ShiftAskMount enabled />,
  sync: (store) => (
    <OpsAskMount page={{ kind: "sync", storeId: store ?? "", valid: true }} enabled />
  ),
  stock: () => <StockAsk page={{ storeId: null, productId: null }} collapsed={false} enabled />,
  catalog: () => <CatalogAsk page={{ kind: "products" }} enabled />,
};

/** The area a workspace of the new Console is about; the others start on the first area. */
const AREA_OF: Readonly<Record<string, LineId>> = {
  sales: "sales",
  stock: "stock",
  products: "catalog",
  books: "sync",
};

const titleOf = (id: LineId) => LINES.find((line) => line.id === id)?.titleKey;

function Areas({
  areas,
  current,
  onPick,
}: Readonly<{
  areas: readonly LineId[];
  current: LineId;
  onPick: (id: LineId) => void;
}>): React.JSX.Element | null {
  const t = useT();
  const titleId = useId();
  if (areas.length < 2) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons, not form fields.
    <div className="ams-areas" role="group" aria-labelledby={titleId}>
      <p id={titleId} className="ams-legend">
        {t("askAnywhere.areas")}
      </p>
      <div className="ams-chips">
        {LINES.filter((line) => areas.includes(line.id)).map((line) => (
          <button
            key={line.id}
            type="button"
            className={line.id === current ? "ams-chip ams-chip--on" : "ams-chip"}
            aria-pressed={line.id === current}
            onClick={() => onPick(line.id)}
          >
            {t(line.titleKey)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Under a question this area could not read: the same words, asked in another one. */
function Elsewhere({
  areas,
  onAsk,
}: Readonly<{ areas: readonly LineId[]; onAsk: (id: LineId) => void }>): React.JSX.Element | null {
  const t = useT();
  const titleId = useId();
  if (areas.length === 0) return null;
  return (
    <section className="ams-next" aria-labelledby={titleId}>
      <h3 id={titleId} className="ams-legend">
        {t("askAnywhere.elsewhere")}
      </h3>
      <div className="ams-chips">
        {areas.map((id) => {
          const title = titleOf(id);
          return title ? (
            <button key={id} type="button" className="ams-chip" onClick={() => onAsk(id)}>
              {t("askAnywhere.askIn", { area: t(title) })}
            </button>
          ) : null;
        })}
      </div>
    </section>
  );
}

function AskSheetBody({
  areas,
  start,
  activeStoreId,
}: Readonly<{
  areas: readonly LineId[];
  start: LineId;
  activeStoreId: string | null;
}>): React.JSX.Element {
  const [picked, setPicked] = useState<LineId>(start);
  const area = areas.includes(picked) ? picked : start;
  /** The words on their way to the area the person pressed, until its panel takes them. */
  const carried = useRef<{ question: string; to: LineId } | null>(null);
  /** The areas that could not read these words. */
  const tried = useRef<{ question: string; areas: readonly LineId[] } | null>(null);

  const link = useMemo<AskLink>(() => {
    const triedFor = (question: string): readonly LineId[] =>
      tried.current?.question === question ? tried.current.areas : [];
    return {
      take: () => {
        const words = carried.current;
        carried.current = null;
        // That area may have gone meanwhile: the panel shown in its place asks nothing.
        return words?.to === area ? words.question : null;
      },
      elsewhere: (question) => (
        <Elsewhere
          areas={areas.filter((id) => id !== area && !triedFor(question).includes(id))}
          onAsk={(id) => {
            tried.current = { question, areas: [...triedFor(question), area] };
            carried.current = { question, to: id };
            setPicked(id);
          }}
        />
      ),
    };
  }, [areas, area]);

  return (
    <>
      <Areas
        areas={areas}
        current={area}
        onPick={(id) => {
          carried.current = null;
          setPicked(id);
        }}
      />
      <AskLinkProvider value={link}>{PANELS[area](activeStoreId)}</AskLinkProvider>
    </>
  );
}

export function AskAnywhere({
  areas,
  workspace,
}: Readonly<{ areas: readonly LineId[]; workspace: string }>): React.JSX.Element | null {
  const { context } = useActiveContextValue();
  const first = areas[0];
  if (first === undefined) return null;
  const own = AREA_OF[workspace];
  const activeStoreId = context?.active_store?.id ?? null;
  return (
    <AskBoundary crashedKey="askAnywhere.crashed">
      <AskSheetBody
        // A changed tenant or store drops the answers, and the words, of the old one.
        key={`${context?.active_tenant?.id}:${activeStoreId}`}
        areas={areas}
        start={own !== undefined && areas.includes(own) ? own : first}
        activeStoreId={activeStoreId}
      />
    </AskBoundary>
  );
}
