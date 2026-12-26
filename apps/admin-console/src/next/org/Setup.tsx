import { Link } from "react-router";
import { Ic } from "../icons";
import { Button, Pill, type PillKind } from "../ui";
import { type SetupListCopy, useSetupListCopy } from "./setupCopy";
import {
  type Step,
  type StepState,
  countOf,
  neededSteps,
  nextStep,
  optionalSteps,
  stepLink,
} from "./setupLogic";
import { useSetupReads } from "./useSetupReads";

/**
 * RTV-151 Organization > Shop setup: the first-use guide. Each step's state comes from the reads its
 * own screen uses (`useSetupReads`), with a link to that screen; the page itself changes nothing and
 * stores nothing.
 */
const PILL: Readonly<Record<StepState, PillKind>> = {
  loading: "unknown",
  done: "ok",
  todo: "warn",
  optional: "info",
  unchecked: "unknown",
};

interface Viewer {
  allowed: ReadonlySet<string>;
  limited: boolean;
}

function noteOf(c: SetupListCopy, step: Step): string | null {
  // Nothing is claimed about a step before its read answers.
  if (step.note === "loading") return null;
  if (step.note === "done" || step.note === "todo" || step.note === "optional") {
    return c.why[step.id];
  }
  // Isolated, so a Latin store name keeps its place inside an Arabic line.
  const names = (step.names ?? []).map((name) => `\u2068${name}\u2069`).join(c.listSep);
  return c.note[step.note]({ names, n: step.n ?? 0 });
}

function StepRow({
  c,
  step,
  isNext,
  viewer,
}: Readonly<{ c: SetupListCopy; step: Step; isNext: boolean; viewer: Viewer }>) {
  const to = stepLink(step, viewer.allowed, viewer.limited);
  const note = noteOf(c, step);
  return (
    <li className="d-org-step" aria-current={isNext ? "step" : undefined}>
      <div className="d-org-step__what">
        <h3 className="d-org-askname">{c.title[step.id]}</h3>
        {note ? <p className="d-muted">{note}</p> : null}
      </div>
      <Pill kind={PILL[step.state]}>{c.state[step.state]}</Pill>
      {to && step.id !== "activation" ? (
        <Link className="d-btn d-btn--sm" to={to}>
          {c.go[step.id]}
          <Ic name="arrow" size="sm" flip />
        </Link>
      ) : null}
    </li>
  );
}

function Steps({
  c,
  id,
  title,
  steps,
  next,
  viewer,
  children,
}: Readonly<{
  c: SetupListCopy;
  id: string;
  title: string;
  steps: readonly Step[];
  next?: Step;
  viewer: Viewer;
  children?: React.ReactNode;
}>) {
  return (
    <section className="d-panel d-org-setting" aria-labelledby={id}>
      <div className="d-panel__h">
        <h2 id={id}>{title}</h2>
      </div>
      <div className="d-org-setting__body">
        {children}
        <ol className="d-org-steps">
          {steps.map((step) => (
            <StepRow key={step.id} c={c} step={step} isNext={step === next} viewer={viewer} />
          ))}
        </ol>
      </div>
    </section>
  );
}

/** How far the shop is, and the one thing to do next. */
function Progress({
  c,
  steps,
  next,
}: Readonly<{ c: SetupListCopy; steps: readonly Step[]; next: Step | undefined }>) {
  if (countOf(steps, "loading") > 0) return <output aria-busy="true">{c.checking}</output>;
  const unchecked = countOf(steps, "unchecked");
  return (
    <output className="d-org-progress">
      <span>
        {c.done(countOf(steps, "done"), steps.length)}
        {unchecked > 0 ? ` · ${c.unchecked(unchecked)}` : ""}
      </span>
      <strong>{next ? `${c.next}: ${c.title[next.id]}` : c.noneLeft}</strong>
    </output>
  );
}

export function Setup({
  tenantId,
  limited,
  allowed,
}: Readonly<{
  tenantId: string;
  limited: boolean;
  allowed: ReadonlySet<string>;
}>): React.JSX.Element {
  const c = useSetupListCopy();
  const { reads, again } = useSetupReads(tenantId);
  const needed = neededSteps(reads, limited);
  const next = nextStep(needed);
  const viewer = { allowed, limited };
  return (
    <div className="d-stack">
      <div className="d-org-band">
        <p className="d-muted">{c.lead}</p>
        <Button onClick={again}>{c.refresh}</Button>
      </div>
      <Steps c={c} id="d-org-setup-h" title={c.needed} steps={needed} next={next} viewer={viewer}>
        <Progress c={c} steps={needed} next={next} />
      </Steps>
      <Steps
        c={c}
        id="d-org-setup-opt-h"
        title={c.optional}
        steps={optionalSteps(reads)}
        viewer={viewer}
      />
    </div>
  );
}
