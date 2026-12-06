import type { PostingSplit as Split } from "@/attention/glanceLogic";
import { Link, useSearchParams } from "react-router";
import type { TodayCopy } from "./copy";
import { fmtInt } from "./format";
import { Panel } from "./parts";

/**
 * RT-1721 Posting today: one bar, four words (posted, waiting, failed, not confirmed yet). It reads
 * today's day only; the "Needs you" posting row reads the 30-day window, and both are labelled.
 * `unknown` is never "not posted". Owners and tenant admins only (system detail).
 */
export function PostingSplit({
  c,
  split,
  seeFailed,
  byStore,
}: Readonly<{
  c: TodayCopy;
  split: Split;
  /** The posting row exists in Needs you, so "See failed" can open its panel. */
  seeFailed: boolean;
  byStore: { id: string; name: string; failed: number }[];
}>): React.JSX.Element {
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.set("sel", "posting");
  const total = split.posted + split.pending + split.failed + split.unknown;
  const pct = (n: number, min = 0): string => `${n > 0 ? Math.max(min, (n / total) * 100) : 0}%`;
  const items: [string, number, string | undefined][] = [
    [c.postedWord, split.posted, "var(--d-ok)"],
    [c.waiting, split.pending, "var(--d-warn)"],
    [c.failed, split.failed, "var(--d-crit-solid)"],
    [c.unconfirmed, split.unknown, undefined],
  ];
  return (
    <Panel
      id="d-today-posting"
      title={c.postingToday}
      aside={
        split.failed > 0 && seeFailed ? (
          <Link
            className="d-btn d-btn--text d-btn--sm"
            to={{ search: `?${next.toString()}` }}
            replace
          >
            {c.seeFailed}
          </Link>
        ) : null
      }
    >
      {total > 0 ? (
        <div className="d-today-split-bar" role="img" aria-label={c.postingToday}>
          <i className="ok" style={{ inlineSize: pct(split.posted) }} />
          <i className="pend" style={{ inlineSize: pct(split.pending) }} />
          <i className="bad" style={{ inlineSize: pct(split.failed, 1.5) }} />
          <i className="unk" style={{ inlineSize: pct(split.unknown, 0.6) }} />
        </div>
      ) : null}
      <dl className="d-today-posting">
        {items.map(([label, n, color]) => (
          <div key={label} style={color ? ({ "--c": color } as React.CSSProperties) : undefined}>
            <dt>{label}</dt>
            <dd>
              <span className="d-num">{fmtInt(n)}</span>
            </dd>
          </div>
        ))}
      </dl>
      {byStore.length > 0 ? (
        <div className="d-today-bystore">
          <h3 className="d-h3">{c.notPostedByStore}</h3>
          <ul className="d-lines">
            {byStore.map((s) => (
              <li key={s.id}>
                <span>{s.name}</span>
                <span className="d-num m">{fmtInt(s.failed)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Panel>
  );
}
