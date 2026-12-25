# Switching the AI Asks on for a shop, and off again (RTV-62)

Nothing here runs by itself. **Switching AI on is the owner's decision for each shop and each environment.** A merge
or a deploy switches nothing on.

An Ask answers a shop only when all three are true:

| Switch | Scope | Default | Who changes it |
|---|---|---|---|
| `AI_GATEWAY_ENABLED` on the api | The whole environment | off | Owner, `deploy/prod.env` |
| A plan in force (`ai-plan grant`) | One shop, until its end date | none | A platform admin, on the owner's yes |
| The shop owner's opt-out | One Ask in one shop | not opted out | The shop's owner, in the Console: Organization > Features > AI plan |

The plan `ai_preview@3` holds the Sales, Shifts, Catalogue, Operations and Stock Asks, 500 answers each per shop per calendar
month. They use no language model, so they cost nothing per question. Store managers get Sales, Shifts, Catalogue and Stock;
Operations is for the owner and tenant admins.

## Before the first shop in an environment

1. The deployed release contains migration `0184`, and `migrate` has run.
2. The AI entitlement grants are applied. They are a separate owner decision per environment: see "AI entitlements"
   in [`database-roles.md`](database-roles.md). Without them the command fails and every Ask stays closed.
3. The owner has said yes to this shop, this environment and this end date. Write it on the Jira issue.

## Switch on

Run on the host of the api container. `--actor` is the user id of the platform admin doing this; the audit record names
that user. The command checks that the user is a platform admin, but not who is typing. Put no personal data in
`--reason`: it is kept in the audit record.

```bash
# 1. Check the shop name and the end date. Writes nothing.
docker exec dp2-api node dist/cli/ai-plan.js grant --tenant <shop uuid> --actor <admin uuid> \
  --until 2027-01-31T21:00:00Z --reason "<why, and the Jira key>" --dry-run
# 2. The same line without --dry-run.
```

`--until` is an instant with a zone (`Z` or `+02:00`), at most 92 days ahead. Running the same line again changes
nothing. A new `--until` moves the end date.

3. Only if the environment is still off: set `AI_GATEWAY_ENABLED="true"` in `deploy/prod.env` and recreate the api
   ([`deploy/README.md`](../../deploy/README.md)). Shops without a plan stay closed.
4. Check: `ai-plan.js show` prints `"inForce":true`. Then sign in to the Console as the shop's owner,
   not as a platform admin (platform admins never see the Asks), and ask one question in each of the five. The
   shop sees its plan and end date in Organization > Features > AI plan, once the environment runs a Console release
   that contains RTV-69. A shop without a plan sees no such panel.

## Switch off

| To stop | Do | Takes effect |
|---|---|---|
| One shop | `ai-plan.js revoke --tenant <uuid> --actor <uuid> --reason "<why>"` | The next question |
| One Ask in one shop | The shop's owner switches it off in the Console: Organization > Features > AI plan | The next question |
| Every shop | `AI_GATEWAY_ENABLED="false"`, recreate the api | When the api restarts |
| Nothing to do | The end date passes | At that instant |

A question already being answered finishes. A revoke also cancels a grant scheduled for later. The usage and audit
records stay.

## When the command refuses (exit 3)

| `reason` | Meaning |
|---|---|
| `end_date` | Not an instant with a zone, already past, or more than 92 days ahead |
| `unknown_tenant` | No such shop, or it is deleted |
| `tenant_not_active` | The shop is not active (suspended or still pending) |
| `other_plan_in_force` | The shop has another AI plan. Decide with the owner; `revoke` closes it first |
| `has_overrides` | The plan has settings for single Asks that a new grant would drop. Decide with the owner; `revoke` clears them |
| `scheduled_change` | A change is scheduled for later. Look with `show`; `revoke` cancels it |

Exit 1 with "only a platform admin may change AI entitlements" means `--actor` is not a platform admin. Exit 1 with
"the entitlement changed since it was read" means someone else changed it at the same moment: run `show`, then decide. After any other exit 1 the change may or
may not have been saved: run `show`, or run the same line again, which never applies it twice.

After a grant, migration `0184` can't be rolled back (its down refuses). To undo a grant, revoke it.
