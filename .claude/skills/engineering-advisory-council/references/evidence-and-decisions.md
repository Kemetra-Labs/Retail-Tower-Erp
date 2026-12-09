# Evidence and decisions

Read when a finding is significant or contested, when a performance, financial or security claim
is made, or when comparing alternatives in detail.

## Evidence classes

Strongest first. Every material claim carries one.

| Class | Meaning | Example |
|---|---|---|
| Verified fact | Read or observed directly in an authoritative source this session | The config sets the timeout to 30 s (file and line) |
| Reproduced | Triggered or measured this session, with steps someone else can rerun | p95 rose from 120 ms to 900 ms under load profile X |
| Code-supported | Follows from reading code, not from running it | This path skips the idempotency check |
| Hypothesis | A plausible explanation not yet tested | The lock is probably the bottleneck |
| Estimate | A number reasoned from assumptions, with a range | 3–5 days; about 40% fewer calls |
| Expert judgment | Opinion from experience, without direct evidence | This pattern tends to be hard to operate |
| Open question | Unknown that matters | Real peak traffic is unknown |

Rules:
- A figure or fact the user states keeps its class (usually Hypothesis or Open question until
  checked) plus the qualifier "user-stated"; it is never a Verified fact on its own.
- A claim's class is the class of its weakest link. A conclusion built on a hypothesis is a
  hypothesis.
- Documentation states intent, not runtime behavior. Cite it as such.
- Another agent's or an earlier report's statement is a lead, not evidence, until checked.
- A material or one-way-door recommendation resting only on Hypothesis, Estimate or Expert
  judgment is labeled NEEDS EVIDENCE, and names the cheapest check that would settle it. For a
  small two-way-door decision, expert judgment is enough if it is labeled as such.

## Finding record

For significant findings, record:

```
Finding: <claim>
Class: <evidence class>     Confidence: <high | medium | low>
Source: <file and line, document, command and output, measurement, URL with date>
Impact: <who or what is affected, how badly, how often>
Alternative explanations: <what else could explain it, and why it was ruled out or not>
Risk if wrong: <consequence of acting on a false finding>
To validate: <the check that would confirm or refute it>
```

## Measurement rules

- No performance claim without a measurement: state metric, method, environment, data size,
  sample count and variance. A single run is anecdote.
- Measure before and after on the same setup. Compare against a target that matters to users or
  cost, not against zero.
- Find the bottleneck before optimizing; an optimization outside the measured hot path is
  rejected by default.
- For financial or inventory correctness, test the invariant (totals reconcile, nothing
  duplicated or lost) including retries, concurrency and partial failure, not only the happy path.
- For security claims, show the reachable path or say the exposure is theoretical.
- If a measurement cannot be taken here, say so, give an estimate labeled as one, and name how to
  measure it.

## Source quality

Prefer, in order: the system itself (code, data, runtime), the platform's official current
documentation for the version in use, primary standards and specifications, peer-reviewed or
widely reproduced results, then reputable secondary sources. Note the version and date. Flag
sources that are stale, vendor marketing or unverifiable.

## Decision matrix

Use when two or more real alternatives remain. Score only the criteria that differ between them;
write a reason, not just a score.

| Criterion | Option A | Option B | No change |
|---|---|---|---|
| Correctness | | | |
| Business and user value | | | |
| Evidence strength | | | |
| Security and reliability | | | |
| Architectural fit | | | |
| Implementation effort | | | |
| Operating and maintenance cost | | | |
| Scalability | | | |
| Reversibility | | | |
| Short- vs long-term consequences | | | |

Name the deciding criterion. Correctness, security and data integrity are gates, not weights: an
option that fails one is out unless the user knowingly accepts the risk.

## Reversibility

- Two-way doors (easy to undo): decide fast at the lowest adequate depth, prefer an experiment.
- One-way doors (data migrations, public contracts, money flows, deletions, vendor commitments):
  require stronger evidence, independent validation and an explicit rollback or exit plan.
- Prefer designs that turn a one-way door into a two-way door (flags, staged rollout, adapters).

## Dissent and uncertainty

- Keep a dissent when the evidence does not settle it. Record who holds it, the argument, and the
  evidence that would resolve it.
- When specialists conflict, look first for a factual disagreement (resolve it with evidence),
  then for a values or priority disagreement (surface it to the decision owner; do not decide it
  silently).
- Do not average opposing recommendations into a compromise that neither side would choose.
- When uncertainty is high and the door is two-way, recommend the smallest experiment that
  reduces it.
