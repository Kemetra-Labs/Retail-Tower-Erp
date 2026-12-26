# Backups and restores of the shop's servers

RTV-128. How the shop's two databases are copied off their servers, how a copy is restored, and how the lab's servers become the shop's.

**State on 2026-12-24:** these files were built and tested on local throwaway databases only. Nothing here has run on the lab or the shop's servers, and the connection to a real S3 bucket has not been tested. The first `pgbackrest check` and the first `restic snapshots` on the servers prove it.

| | PostgreSQL (sales, stock, users) | ERPNext (the books) |
| --- | --- | --- |
| Files | [`deploy/shop/postgres/`](../../deploy/shop/postgres/) | [`deploy/shop/` of the Connector](../../../../integrations/erpnext-connector/deploy/shop/README.md) |
| Tool | pgBackRest | `bench backup`, then restic |
| Copies | every night, and every change within 5 minutes | every hour, with the attached files |
| Kept | any moment of the last 35 days; one copy a month for 12 months | hourly for 2 days, daily for 35, monthly for 12 months |
| Most that can be lost | about 5 minutes | about an hour of ERPNext work; the sales are offered again from PostgreSQL |
| Alerts | copy older than 26 hours; no monthly copy for 32 days; changes waiting over 15 minutes; no report | copy older than 3 hours; no report |

The PostgreSQL copy also holds the server's own settings (`/etc/postgresql/16/main`), as `rt-etc` in the data directory. A certificate kept elsewhere is not in it.

Both are encrypted before they leave the server. **The encryption passwords must also be in the password manager.** If only the server has them, losing the server loses every copy.

The record-keeping period the shop needs by law is not decided here. If it is longer than 12 months, raise `repo2-retention-full` and `--keep-within-monthly` before the first copy is retired.

## The store

Buying the storage, and choosing its country, is the owner's decision. `deploy/shop/backup-storage.yaml` describes it for AWS:

- one private bucket per server, used for nothing else, with **versioning on**, public access blocked, and a lifecycle rule that removes old versions after 90 days;
- one key holder per server, limited to that server's bucket: list, read, write and delete objects. **Not** `DeleteObjectVersion`, and nothing that changes the bucket's settings. Then whoever breaks into a server can hide copies, but the old versions stay for 90 days.

To make it, signed in to the AWS console as an administrator who is **not** root:

1. Choose the region at the top right. The copies are kept in that country.
2. CloudFormation → Create stack → With new resources → Upload a template file: `backup-storage.yaml`. Name the stack `shop-backup`, accept that it makes IAM users, and create it.
3. The stack's **Outputs** name the two buckets and the two users.
4. For each user: IAM → Users → the user → Security credentials → Create access key. Put it straight into the password manager, and from there into that server's file: `pgbackrest.conf` or `backup.env`. Never into a chat, a ticket or this repository.

Keep a second sign-in to the storage account that is not on any server. Deleting the stack keeps the buckets and their copies.

## Switching the PostgreSQL backups on

On the database server, as root. Turning `archive_mode` on **restarts PostgreSQL**, so do it outside shop hours.

1. Install pgBackRest **2.59.3 or newer** from `apt.postgresql.org`; older ones encrypt with weaker keys, and Ubuntu 24.04 ships 2.50. Check with `pgbackrest version`.
2. Copy the files:

   | From `deploy/shop/postgres/` | To | Mode |
   | --- | --- | --- |
   | `pgbackrest.conf.example` | `/etc/pgbackrest/pgbackrest.conf`, every `CHANGE_ME` filled in | 0640, `root:postgres` |
   | `90-rt-backup.conf` | `/etc/postgresql/16/main/conf.d/` | 0644 |
   | `backup_check.py`, `restore-drill.sh`, `rows.sql`, `wipe.sh` | `/opt/rt-shop/` | 0755, owner root |
   | `systemd/*` | `/etc/systemd/system/` | 0644 |

3. Make the store and prove it, in this order:

   ```bash
   sudo -u postgres pgbackrest --stanza=shop stanza-create
   systemctl restart postgresql@16-main
   sudo -u postgres pgbackrest --stanza=shop check        # one change must arrive in both copies
   systemctl daemon-reload
   systemctl start rt-pg-backup@1 rt-pg-backup@2
   systemctl enable --now rt-pg-backup-daily.timer rt-pg-backup-monthly.timer rt-pg-backup-check.timer
   ```

4. Do a restore drill (below), then apply the [alerts](../../deploy/datadog/README.md).

If the store cannot be reached for long, changes pile up on the server's own disk. That is what the alert on waiting changes is for: answer it the same day.

Switching the ERPNext backups on: [README](../../../../integrations/erpnext-connector/deploy/shop/README.md#switching-the-backups-on).

## The monthly drill

A backup that was never restored is not proven. Once a month, outside shop hours, and after every change to these files:

```bash
sudo -u postgres /opt/rt-shop/restore-drill.sh --to /var/lib/postgresql/drill    # on the database server
/opt/rt-erp/restore.sh --drill                                                   # on the ERPNext server
```

Each restores the newest copy beside the running server, reads it, prints counts and the time it took, and removes it. The first must also print `settings=saved`. Neither touches the real data, and neither copy can reach the network. Compare the counts with the Admin Console and ERPNext. Both need free disk for one more copy: check first.

`restore-drill.sh --time "2027-01-10 07:55:00+02"` restores one moment, and `--repo 2` reads the monthly copies.

## The database server is lost, or its data is damaged

The tills keep selling and hold their sales until Backend-Core answers again.

1. Stop the api and the worker. On a damaged server, stop PostgreSQL and move its data directory aside; do not delete it.
2. On the server that takes over, install PostgreSQL 16, pgBackRest and the files above, with **the same `pgbackrest.conf`** from the password manager. Do not switch the timers on yet. Ubuntu's package makes and starts an empty database server; move it out of the way:

   ```bash
   systemctl stop postgresql@16-main
   mv /var/lib/postgresql/16/main /var/lib/postgresql/16/main.empty
   install -d -o postgres -g postgres -m 700 /var/lib/postgresql/16/main
   ```

3. Restore into the empty data directory. Leave out the second line to take everything; give the moment before a mistake to undo it. Then put the old server's settings back:

   ```bash
   sudo -u postgres pgbackrest --stanza=shop --repo=1 restore \
     --type=time --target="2027-01-10 07:55:00+02" --target-action=promote
   cp -r /var/lib/postgresql/16/main/rt-etc/. /etc/postgresql/16/main/
   chown -R postgres:postgres /etc/postgresql/16/main
   ```

   If this server has another address or certificate, change `listen_addresses`, `pg_hba.conf` and the `ssl_*` lines before the start, and the database addresses in `deploy/prod.env`. Then `systemctl start postgresql@16-main`.
4. Look before you open the shop: `sudo -u postgres psql -d rtlab -c "SELECT count(*), max(occurred_at) FROM sales"`.
5. Empty Redis, while the api and the worker are still stopped: `docker exec -it dp2-redis redis-cli --askpass FLUSHALL` asks for the password. It holds answers and jobs of the lost hours. With them, a till that sends a sale again would be told it is saved although the restored database does not have it. What is lost with it: emails still waiting to be sent. The jobs for sales come back from the database.
6. Start the api and the worker. The roles and their passwords come back with the copy.
7. **Make the Connector read from the start again**, or new sales never reach ERPNext and no error says so: [README](../../../../integrations/erpnext-connector/deploy/shop/README.md#after-backend-cores-database-was-restored).
8. Run `systemctl start rt-pg-backup@1` at once: the restored database starts a new history. Then switch the timers on.
9. Switch every till on the same day. A till sees that the server went back in time and loads its products again; one that stays off for days may not notice.

Sales that reached Backend-Core after the restored moment are missing in it, and a till does not send them a second time by itself. To find them, compare ERPNext's log with Backend-Core: export it as in the next section and run `list --erp-log`. It names every document that ERPNext has and Backend-Core does not know. Then decide sale by sale; no command repairs that yet.

## After an ERPNext restore

Backend-Core counts the sales and returns made after the restored copy as posted, so it does not offer them again by itself. Their invoices are missing in the restored books until this is done. `restore.sh --live` stops at the point where these steps begin. **Do them before the scheduler and the workers start.**

1. **Items first.** A sale of a product whose Item is gone is refused. On the ERPNext server, with only `backend`, MariaDB and Redis running, list the Items the restored site holds:

   ```bash
   cd /opt/rt-erp
   docker exec -i -w /home/frappe/frappe-bench/sites "$(./dc ps -q backend)" \
     /home/frappe/frappe-bench/env/bin/python - <site> items < site_report.py > /root/items.tsv
   ```

2. Copy that file to the Backend-Core server and list the linked Items that are missing:

   ```bash
   docker exec -i dp2-api node dist/cli/erp-restore-reoffer.js items \
     --tenant <company uuid> --erp-items - < items.tsv
   ```

   It changes nothing. When it says every linked Item is in ERPNext, go to step 4.
3. An Item marked `CREATE BY HAND` is one Retail Tower cannot make again: a person linked it, or it was not made under the product's own code with a known unit, or the product is retired or changed its batch or expiry setting since. Create it in ERPNext with the same code, unit and tracking. The others can be made again:

   ```bash
   docker exec -i dp2-api node dist/cli/erp-restore-reoffer.js items \
     --tenant <company uuid> --erp-items - --ask --actor <user uuid> < items.tsv
   ```

   Then, on the ERPNext server, run the Connector's item setup job by hand. One run takes up to 100 products, and other products that wait for a look take runs too, so plan on several:

   ```bash
   docker exec -w /home/frappe/frappe-bench "$(./dc ps -q backend)" \
     bench --site <site> execute retail_tower_erpnext_connector.connector.item_setup.poller.run_item_setup_poll
   ```

   Do steps 1 and 2 again, and run the job again for as long as the number missing falls. **No linked Item may be missing before you go on.** If one still is:
   - the command says creating is not approved: the platform admin approves it, or create the Items by hand;
   - the Admin Console's Books page shows the product as ready: run the job again;
   - it shows the product as needing a decision: the reason says what is wrong. Settle it in ERPNext, or change the link on the Links page, then ask again with `--ask`. Choosing another unit does not help: the Item is made with the unit it had;
   - neither: see `sites/<site>/logs/retail_tower_item_setup.log`. After a failed run Backend-Core waits 15 minutes.

4. On the ERPNext server, list what the restored books hold:

   ```bash
   cd /opt/rt-erp
   docker exec -i -w /home/frappe/frappe-bench/sites "$(./dc ps -q backend)" \
     /home/frappe/frappe-bench/env/bin/python - <site> posting-log < site_report.py > /root/posting-log.tsv
   ```

5. Copy that file to the Backend-Core server and list what is missing. `--since` is the time of the copy that was restored, one hour earlier to be safe (`restic snapshots`):

   ```bash
   docker exec -i dp2-api node dist/cli/erp-restore-reoffer.js list \
     --tenant <company uuid> --since 2027-01-10T07:00:00+02:00 --erp-log - < posting-log.tsv
   ```

   It changes nothing. It prints each sale and return posted since then, and marks those ERPNext lost. `not covered by this command` counts other documents posted in that time, such as a purchase or a stock count: check each in ERPNext, and enter a missing one there by hand.
6. Offer them again, with the count it printed and the operator's own user id:

   ```bash
   docker exec -i dp2-api node dist/cli/erp-restore-reoffer.js apply \
     --tenant <company uuid> --since 2027-01-10T07:00:00+02:00 \
     --actor <user uuid> --expect <count> --reason "ERPNext restored from the 08:15 copy"
   ```

   Add `--others-done` once the documents it does not cover were checked; without it, `apply` refuses while there are any. An invoice that survived is kept, and a missing one is made once: the Connector looks for the sale's own number first. Every line is in the audit log.
7. On the ERPNext server: `./dc up -d`. Wait until the Admin Console shows nothing pending, then run step 4 and step 5 again: nothing may be `MISSING`.

## From the lab to the shop

Once, before the shop opens. **Each step that wipes, deploys or costs money needs the owner's own yes.** Every lab check that stops a server, restores or rolls back must be finished first: afterwards there is no lab.

1. Both backups run, both drills pass, and the alerts arrive.
2. Unpair the test tills. Stop the scheduler and the workers of ERPNext, then the api and the worker, then the Datadog agent of the database server if it reads the database.
3. Take a last copy of the test data and read it back:

   ```bash
   systemctl start rt-pg-backup@1 && sudo -u postgres /opt/rt-shop/restore-drill.sh --to /var/lib/postgresql/drill
   systemctl start rt-erp-backup  && /opt/rt-erp/restore.sh --drill
   ```

4. Dry run, on both servers. It prints what is there and what is still missing, and changes nothing:

   ```bash
   sudo -u postgres /opt/rt-shop/wipe.sh
   /opt/rt-erp/wipe.sh --site <new site name>
   ```

5. The same two commands with `--apply`. Each asks for a typed sentence. **Neither deletes anything:** the old database is renamed and closed, the old ERPNext volumes stay, and each prints the command that undoes it.
6. Empty Redis on the Backend-Core server: its queues and saved answers belong to the old data. `docker exec -it dp2-redis redis-cli --askpass FLUSHALL` asks for the password.
7. Build the empty database with **the same release as before**: `migrate`, then the rights file that `wipe.sh` named, then step 2 of the [deploy](../../deploy/README.md#deploy). The rights file is needed: the oldest rights of the api's database role are in no script of this repository.
8. New passwords and keys for everything the test period used: the database roles, Redis, the api's own keys, ERPNext's database password and the store's keys. Keep the old `RESTIC_PASSWORD` and pgBackRest passwords: they open the last copy of the test data.
9. Change the label from `staging` to `pilot` everywhere in one go, before anything starts on the empty database:
   - `DEPLOYMENT_ENVIRONMENT` in `deploy/prod.env` and in ERPNext's `erp.env`;
   - `env` in the Datadog agent of each server;
   - the alerts: `node deploy/datadog/apply.mjs --env pilot`.
10. Switch the lab tools off: no `RT_LAB_FIXTURES` on the server, and no load tests. The database keeps the name `rtlab`, because the deploy documents name it, so the check of the database's name in the lab tools no longer protects anything.
11. Start the api and the worker. Then make the company, its store and its owner: the database is empty. `packages/db/src/cli/bootstrap-pilot.ts` makes the company, the store and a store manager; it runs as the migration owner. **It makes no owner or tenant admin, and step 13 needs one.** The invitation of a shop's first owner by platform staff is RTV-58: check before this day that it is live.
12. New ERPNext site: [README](../../../../integrations/erpnext-connector/deploy/shop/README.md#a-new-server-or-a-new-site), from step 2.
13. One new Connector registration for `pilot`, and its credential, as the last step of that README says. Backend-Core refuses a `staging` one from now on.
14. Take both backups, and do both drills again: now they prove the shop's copies. The ERPNext backup works only after step 13, because a new site has no encryption key before its first saved password.
15. Remove the old data only when the owner says so, after the practice day: `dropdb <old database>`, and `docker volume rm` for the volumes named in `erp.env.before-wipe-*`.

After opening there is no lab. An update is tried first on a temporary copy, restored as in the drill on another machine, never on the shop's servers.
