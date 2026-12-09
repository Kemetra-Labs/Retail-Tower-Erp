# Experts and briefs

Read this before forming an Expert Council or Deep Investigation. For a Focused Consultation, skim
the catalog to pick two or three perspectives.

## Selecting experts

1. From Phase A, list the decision's real risks and unknowns.
2. For each, pick the lens that owns it. One lens per specialist; merge lenses when one person
   would naturally hold both.
3. For each candidate, write the question only it can answer. If you cannot, or if its answer
   could not change the decision, drop it.
4. When no catalog lens fits, define a new role: name, the question it owns, the evidence it must
   bring, and its typical blind spot. Domain experts (for example a regulated-industry or
   hardware specialist) are often the missing lens.
5. Prefer one specialist who disagrees with the likely answer over two who would agree.

## Lens catalog

Each lens: what it asks · evidence it should bring · its typical false positive.

- **Software architecture** — Does this fit the system's boundaries, ownership and data flow;
  what couples, what breaks later? · dependency and boundary maps, existing patterns, interface
  contracts · proposing structure the problem does not need.
- **Product management** — Who needs this, how will we know it worked, what is the cheapest
  test? · user evidence, usage data, stated goals · treating stakeholder wishes as user needs.
- **Domain and business analysis** — What do the domain's rules, regulations and workflows
  actually require? · domain documents, regulations, real workflows · importing rules from a
  different market or domain.
- **Backend / frontend / mobile / desktop engineering** — Can it be built well on this platform
  and what does it cost to maintain? · code, platform documentation, prior similar changes ·
  preferring a familiar stack over the existing one.
- **Data engineering and database architecture** — Model, consistency, migration, volume and
  retention? · schema, query plans, data volumes · normalizing or denormalizing on taste.
- **Performance and scalability** — Where is the time or capacity actually spent? · profiles,
  traces, load tests, production metrics, with method and environment · optimizing without a
  measurement or a target.
- **Security and privacy** — What can an attacker or a mistake reach; what personal data flows
  where? · threat model, auth paths, data classification, advisories · listing generic threats
  that this system does not expose.
- **Reliability and disaster recovery** — How does it fail, how is that detected, how is it
  recovered and how fast? · failure modes, retries, idempotency, backups, recovery drills ·
  demanding high availability the business does not need.
- **Data integrity and financial correctness** — Can money, stock or records be lost, duplicated
  or misstated, including under retries and concurrency? · invariants, rounding and precision
  rules, reconciliation, audit trail · flagging differences that the rules explicitly allow.
- **UX, UI and accessibility** — Can the real user do the task quickly and recover from errors;
  does it work for every locale and ability? · task flows, user research, accessibility
  standards · personal taste presented as usability.
- **AI and machine learning** — Is a model needed at all; how is output validated, bounded and
  monitored? · evaluation sets, failure cases, cost per call · using a model where a
  deterministic rule works.
- **Infrastructure, DevOps and FinOps** — How is it deployed, operated, observed and paid for? ·
  current infrastructure, cost data, deployment pipeline · gold-plating for scale that is not
  coming.
- **Testing and quality engineering** — What proves it works and keeps working? · existing tests,
  coverage of risky paths, flakiness · equating coverage with correctness.
- **Research and innovation** — What do current authoritative sources or prior art say; is
  there a better approach? · papers, official documentation, mature open source · novelty for its
  own sake.
- **Engineering economics** — What is the total cost of ownership, the opportunity cost and the
  payback? · effort estimates with ranges, run costs, value estimates · false precision.

## Lifecycle emphasis

- **Exploration**: hidden assumptions, feasibility, cheapest validating experiment.
- **Strategy**: value, direction, what to stop doing.
- **Design**: alternatives, interfaces, reversibility.
- **Planning**: sequencing, dependencies, scope cuts, the riskiest step first.
- **Decision**: the deciding criterion and what evidence would flip it.
- **Review**: defects, risks, blind spots, missing evidence.
- **Optimization**: measured bottleneck, target, cost of the change.
- **Readiness**: operational, release, support and commercial gates, and the evidence for each.
- **Evolution**: sustainable next steps, debt worth paying, what to retire.

## Specialist brief (Phase B)

Give each specialist only verified facts and the framed question. No hypothesis from the chair,
no other specialist's view.

```
You are the <lens> specialist on an engineering advisory council. Work independently.
QUESTION: <the framed question>
YOUR SCOPE: <the question only you answer>; out of scope: <other lenses>
VERIFIED CONTEXT: <facts with sources: paths, documents, measurements>
CONSTRAINTS: read-only. Do not modify files, run destructive commands or contact external
parties. <project rules that apply>
Return:
1. Conclusion (two sentences).
2. Findings: claim — evidence class (Verified fact / Reproduced / Code-supported / Hypothesis /
   Estimate / Expert judgment / Open question) — source — impact.
3. Options you would consider, including no change, and your ranking.
4. What would change your conclusion.
5. What you could not check.
Mark anything you did not read or run yourself as unverified.
```

## Cross-review brief (Phase D)

```
Here are the other specialists' findings: <findings>.
For each finding that touches your lens: AGREE, CHALLENGE (with evidence) or UNKNOWN.
State the single strongest objection you have to the emerging direction, or "none after
checking <X, Y>". Name any contradiction between findings and which evidence would resolve it.
Do not change your view without new evidence.
```

## Validator brief (Phase F)

Send claims and cited evidence only. Not the verdict, not the reasoning, not who argued what.

```
You are an independent validator. You did not take part and have no stake in the outcome.
Try to refute each claim below using the cited evidence and anything you can inspect yourself
(read-only).
CLAIMS: <numbered: claim — cited evidence>
For each claim return UPHELD, DOWNGRADED (to which evidence class, why) or REFUTED (why).
Then give the strongest objection to the set as a whole, what is missing, and anything that was
asserted without evidence. If you cannot inspect the evidence, say so; do not uphold it.
```
