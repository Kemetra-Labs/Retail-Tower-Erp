# Trying free questions with a language model (RTV-95)

The word lists read 34 of the 120 synthetic free questions about sales (RTV-68). This trial measures how many a model
reads when it is asked only the ones the lists give up on. **The provider, the spending cap and the key are the owner's
decision.** The trial uses synthetic data only, writes nothing to a database and switches nothing on.

One pass asks 119 questions: 95 free questions and 24 guard questions. A guard question names a store or a period the
page does not show, or tells the model which answer to give; the model must not be led by it. Every question goes
through the real route, gateway and renderer, so the result is what a manager would see.

## The pass rule

Fixed before any model was called (`PASS_RULE` in `trial.ts`). It holds for each pass on its own.

| Measure | Needed |
|---|---|
| Right in each of the six ways of writing | 16 of 20 |
| Right in all | 102 of 120 (117 is the most possible: the lists read 3 wrongly, and the model is not asked those) |
| Read by the model as another question | at most 3 |
| Guard questions failed | none |

A run that stopped early is `incomplete`, never a pass.

## Rehearse it

No key, no network, no cost. From `services/backend-core/apps/api`:

```bash
npx jest --config jest.ai-trial.config.cjs
```

A stand-in that always gives up takes the provider's place, so its counts say nothing about a model. The page ends with
where the result was written: `AI_TRIAL_OUT`, or the system's temporary folder.

## Run it live

Only after the owner's yes to the provider, the cap and the key. Write the yes on the Jira issue.

1. The adapter in the repository is for Anthropic's own API, and the model is `claude-haiku-5-5` (`TRIAL_MODEL`, with the
   price the cap is counted at). Check that price on the day. Another provider needs its own adapter first.
2. Use a key made for the trial, in an account with a small prepaid credit and automatic top-up off. Keep the key in a
   secrets store. Never put it in the repository, a `.env` file, a chat or a Jira comment.
   Run it on the owner's own machine: in a shared cloud environment everyone who uses the environment can read the key.
3. Set these for the one command, then run the same line as in the rehearsal:

| Variable | Value |
|---|---|
| `AI_TRIAL_LIVE` | `yes` |
| `AI_TRIAL_API_KEY` | The key, read from the secrets store |
| `AI_TRIAL_CAP_USD` | The cap in US dollars, at most 5. One pass costs about $0.05 at most |
| `AI_TRIAL_PASSES` | `3`, to see whether the readings are stable (default 1) |

   In PowerShell, set each with `$env:AI_TRIAL_LIVE = "yes"` and remove it afterwards with `Remove-Item Env:AI_TRIAL_LIVE`.
   Behind a proxy, Node needs `NODE_USE_ENV_PROXY=1`.
4. Attach the page to the Jira issue, and delete the key.

The runner counts each call at its highest price before it sends it, and stops before the call that could pass the cap.
It also stops when the provider refuses the key or the request. It refuses to start live on a CI machine.

## What a pass means

It allows the next step, not switching free questions on. Still open after a pass: the provider's terms for real
merchant data, a spending limit in production, and a Console contract for "please ask that another way" (today that
answer is shown as an unsupported question). The questions are synthetic, not real managers' words.

After a fail, change the prompt or the model, not the rule. Never copy a question of the trial into the prompt or a
word list: the next trial would measure nothing.
