import { useT } from "@/i18n";
import { Link } from "react-router";
import { Ic } from "../icons";
import { CARD_GROUPS, type CardGroup, type CardWhere, cardsFor } from "./catalog";
import type { InsightsCopy } from "./copy";

/**
 * RT-1781 the Insights home: the reports and review screens this member may open, grouped, each with
 * the question it answers and where it opens, in words. No figures, so no read (as the classic index).
 */
function groupTitle(c: InsightsCopy, group: CardGroup): string {
  return { sales: c.gSales, books: c.gBooks, review: c.gReview }[group];
}

function whereLabel(c: InsightsCopy, where: CardWhere): string {
  return { insights: c.inInsights, stock: c.inStock, books: c.inBooks, classic: c.inClassic }[
    where
  ];
}

export function InsightsHome({
  c,
  allowed,
}: Readonly<{ c: InsightsCopy; allowed: ReadonlySet<string> }>): React.JSX.Element {
  const t = useT();
  const cards = cardsFor(allowed);
  return (
    <div className="d-stack">
      <p className="d-muted d-ins-intro">{c.homeIntro}</p>
      {CARD_GROUPS.map((group) => {
        const mine = cards.filter((card) => card.group === group);
        if (mine.length === 0) return null;
        const headingId = `d-ins-g-${group}`;
        return (
          <section key={group} className="d-ins-group" aria-labelledby={headingId}>
            <h2 id={headingId}>{groupTitle(c, group)}</h2>
            <ul className="d-ins-cards">
              {mine.map((card) => (
                <li key={card.id} className="d-panel d-ins-card" data-card={card.id}>
                  <h3>
                    <Link to={card.to}>{t(card.title)}</Link>
                  </h3>
                  <p>{t(card.question)}</p>
                  <span className="d-ins-where">
                    <Ic name="arrow" size="sm" flip />
                    {whereLabel(c, card.where)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
