#!/usr/bin/env node
// RT-1474: one read-only baseline of the AWS lab for a verification session.
//
// Every RT-1474 Phase 3 item (and the RT-951..955 / RT-1443 lab runs) starts by
// recording what the lab runs: the AWS identity, the /rt/lab/live-state record,
// the container revisions on lab-01 and lab-03, the Console release, the
// boolean feature switches the API container sees, and which named
// migrations the lab ledger holds. The skill `operating-rt-lab` describes those
// reads one by one; this script runs the same reads in one pass and prints one
// Markdown evidence block to paste into Jira.
//
// It only reads. It refuses to run as the AWS root user. The host scripts it
// sends through SSM Run Command (AWS-RunShellScript) are fixed text, shown in
// full by --dry-run before anything is sent, and they:
//   - never read a secret file or print an environment value other than a
//     boolean *_ENABLED switch (any other value is redacted on the host);
//   - query Postgres with default_transaction_read_only=on;
//   - change nothing on any host.
// Sending an SSM command is still an action on the host: run it only with the
// owner's yes (CLAUDE.md, skill operating-rt-lab "Rules for host access").
//
// Usage:
//   node scripts/lab/lab-readback.cjs --dry-run
//   node scripts/lab/lab-readback.cjs [--profile rt-readonly] [--region us-east-1]
//     [--hosts lab-01,lab-02,lab-03] [--expect-migrations 0120,0142,0143]
//     [--instance lab-01=mi-...] [--out readback.json]
//
// Exit 0: every read completed. Exit 1: a read failed or was refused (the
// report still prints what was read). Exit 2: usage error.
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

const HOSTS = ['lab-01', 'lab-02', 'lab-03'];
// Migrations named by open RT-1474 / In Review items (0073 RT-719, 0095 RT-451,
// 0111-0113 RT-1389, 0120 RT-1457, 0133 seller facts, 0142 RT-1619, 0143 RT-1621).
const DEFAULT_MIGRATIONS = ['0073', '0095', '0111', '0112', '0113', '0120', '0133', '0142', '0143'];
const TERMINAL = new Set(['Success', 'Failed', 'TimedOut', 'Cancelled', 'Cancelling']);

// ------------------------------------------------------------ host scripts

// Prints only NAME=true|false|0|1 for *_ENABLED names; any other value is
// replaced on the host, so a secret can never leave it.
const ENABLED_FILTER =
  'awk -F= \'/^[A-Z0-9_]+_ENABLED=/ { v=substr($0, index($0, "=") + 1); ' +
  'if (v ~ /^(true|false|0|1)$/) print $1 "=" v; else print $1 "=<redacted: not a boolean>" }\'';

// A Docker daemon failure must fail the host read, not look like an empty or
// absent result (the loops and sorts below would otherwise exit 0).
const DOCKER_GUARD =
  'docker info >/dev/null 2>&1 || { echo "docker unavailable on this host" >&2; exit 3; }';

function lab01Script() {
  return [
    'set -u',
    DOCKER_GUARD,
    'echo "### containers"',
    "docker ps --format '{{.Names}}\\t{{.Status}}\\t{{.Image}}' | head -40",
    'echo "### revisions"',
    'for c in dp2-api dp2-worker dp2-datadog-agent; do',
    '  r=$(docker inspect "$c" --format \'{{index .Config.Labels "org.opencontainers.image.revision"}} created={{.Created}}\' 2>/dev/null) || r=absent',
    '  printf "%s\\t%s\\n" "$c" "$r"',
    'done',
    'echo "### console"',
    'cur=$(readlink -e /opt/dp2-console/current 2>/dev/null) || cur=absent',
    'echo "current=$cur"',
    'if [ -f "$cur/version.json" ]; then head -c 2000 "$cur/version.json"; echo; fi',
    'echo "### switches"',
    `docker inspect dp2-api --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | ${ENABLED_FILTER} | sort`,
  ].join('\n');
}

function lab02Script(migrations) {
  const list = migrations.map((m) => `'${m}'`).join(',');
  const sql = [
    "SELECT 'count', count(*)::text FROM _drizzle_migrations",
    "UNION ALL SELECT 'latest', max(id) FROM _drizzle_migrations",
    `UNION ALL SELECT 'applied', id || ' ' || applied_at::text FROM _drizzle_migrations WHERE left(id, 4) IN (${list})`,
  ].join(' ');
  return [
    'set -u',
    'echo "### migrations"',
    `sudo -u postgres env PGOPTIONS='-c default_transaction_read_only=on' psql -d rtlab -XAtF '|' -c "${sql}"`,
  ].join('\n');
}

function lab03Script() {
  return [
    'set -u',
    DOCKER_GUARD,
    'echo "### containers"',
    "docker ps --format '{{.Names}}\\t{{.Status}}\\t{{.Image}}' | grep rt-erp | head -20",
    'echo "### revisions"',
    "for c in $(docker ps --format '{{.Names}}' | grep rt-erp | head -20); do",
    '  r=$(docker inspect "$c" --format \'{{index .Config.Labels "org.opencontainers.image.revision"}}\' 2>/dev/null) || r=absent',
    '  printf "%s\\t%s\\n" "$c" "$r"',
    'done',
  ].join('\n');
}

function hostScript(host, migrations) {
  if (host === 'lab-01') return lab01Script();
  if (host === 'lab-02') return lab02Script(migrations);
  if (host === 'lab-03') return lab03Script();
  throw new Error(`unknown host ${host}`);
}

// Base64 so no quoting survives to SSM (skill operating-rt-lab, lab-03 section).
function wrapForSsm(script) {
  return `echo ${Buffer.from(script, 'utf8').toString('base64')} | base64 -d | bash`;
}

// ------------------------------------------------------------ parsing

function parseArgs(argv) {
  const opts = {
    profile: 'rt-readonly',
    region: 'us-east-1',
    hosts: [...HOSTS],
    migrations: [...DEFAULT_MIGRATIONS],
    instances: {},
    out: null,
    dryRun: false,
    timeoutSeconds: 120,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--'))
        throw new UsageError(`${flag} needs a value`);
      i += 1;
      return value;
    };
    switch (flag) {
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--profile':
        opts.profile = next();
        break;
      case '--region':
        opts.region = next();
        break;
      case '--out':
        opts.out = next();
        break;
      case '--hosts': {
        const hosts = next()
          .split(',')
          .map((h) => h.trim())
          .filter(Boolean);
        for (const h of hosts) if (!HOSTS.includes(h)) throw new UsageError(`unknown host ${h}`);
        opts.hosts = hosts;
        break;
      }
      case '--expect-migrations': {
        const list = next()
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean);
        for (const m of list)
          if (!/^\d{4}$/.test(m)) throw new UsageError(`migration must be 4 digits: ${m}`);
        if (list.length === 0) throw new UsageError('--expect-migrations needs at least one id');
        opts.migrations = list;
        break;
      }
      case '--instance': {
        const match = /^(lab-0[123])=(mi-[0-9a-f]{17}|i-[0-9a-f]{8,17})$/.exec(next());
        if (!match) throw new UsageError('--instance takes lab-0N=mi-<17 hex>');
        opts.instances[match[1]] = match[2];
        break;
      }
      case '--timeout':
        opts.timeoutSeconds = Number(next());
        if (!Number.isInteger(opts.timeoutSeconds) || opts.timeoutSeconds < 10)
          throw new UsageError('--timeout >= 10');
        break;
      case '-h':
      case '--help':
        throw new UsageError('help');
      default:
        throw new UsageError(`unknown argument ${flag}`);
    }
  }
  return opts;
}

class UsageError extends Error {}

function parseSections(stdout) {
  const sections = {};
  let current = null;
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const header = /^### (\S+)$/.exec(line);
    if (header) {
      current = header[1];
      sections[current] = [];
    } else if (current && line.trim() !== '') {
      sections[current].push(line);
    }
  }
  return sections;
}

function migrationVerdict(lines, expected) {
  const applied = {};
  let count = null;
  let latest = null;
  for (const line of lines || []) {
    const [kind, value = ''] = line.split('|');
    if (kind === 'count') count = value;
    else if (kind === 'latest') latest = value;
    else if (kind === 'applied') applied[value.slice(0, 4)] = value;
  }
  return {
    count,
    latest,
    present: expected.filter((m) => applied[m]).map((m) => applied[m]),
    missing: expected.filter((m) => !applied[m]),
  };
}

// ------------------------------------------------------------ AWS calls

function awsRunner(opts) {
  return (args) =>
    execFileSync(
      'aws',
      [...args, '--profile', opts.profile, '--region', opts.region, '--output', 'json'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 16 * 1024 * 1024,
      },
    );
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readHost(host, opts, aws, wait) {
  const result = {
    host,
    instanceId: opts.instances[host] || null,
    commandId: null,
    status: null,
    sections: {},
  };
  if (!result.instanceId) {
    const info = JSON.parse(
      aws(['ssm', 'describe-instance-information', '--filters', `Key=tag:Host,Values=${host}`]),
    );
    const list = info.InstanceInformationList || [];
    if (list.length !== 1) {
      result.status = `refused: ${list.length} instances carry tag Host=${host} (use --instance)`;
      return result;
    }
    result.instanceId = list[0].InstanceId;
  }
  const parameters = JSON.stringify({ commands: [wrapForSsm(hostScript(host, opts.migrations))] });
  const sent = JSON.parse(
    aws([
      'ssm',
      'send-command',
      '--document-name',
      'AWS-RunShellScript',
      '--instance-ids',
      result.instanceId,
      '--comment',
      'RT-1474 read-only lab readback',
      '--parameters',
      parameters,
    ]),
  );
  result.commandId = sent.Command.CommandId;
  const deadline = Date.now() + opts.timeoutSeconds * 1000;
  for (;;) {
    await wait(3000);
    let inv;
    try {
      inv = JSON.parse(
        aws([
          'ssm',
          'get-command-invocation',
          '--command-id',
          result.commandId,
          '--instance-id',
          result.instanceId,
        ]),
      );
    } catch (err) {
      // Right after send-command the invocation may not exist yet; retry only that.
      // Anything else (AccessDenied, throttling, expired credentials) is rethrown so
      // the report shows the real cause instead of a timeout.
      const text = `${err && err.message} ${err && err.stderr}`;
      if (!/InvocationDoesNotExist/.test(text)) throw err;
      inv = { Status: 'Pending' };
    }
    if (TERMINAL.has(inv.Status)) {
      result.status = inv.Status;
      result.sections = parseSections(inv.StandardOutputContent);
      if (inv.Status !== 'Success')
        result.stderr = String(inv.StandardErrorContent || '').slice(0, 2000);
      return result;
    }
    if (Date.now() > deadline) {
      result.status = `timeout after ${opts.timeoutSeconds}s (last ${inv.Status})`;
      return result;
    }
  }
}

async function collect(opts, deps = {}) {
  const aws = deps.aws || awsRunner(opts);
  const wait = deps.wait || sleep;
  const report = {
    readAt: (deps.now || (() => new Date()))().toISOString(),
    refusals: [],
    hosts: [],
  };
  const identity = JSON.parse(aws(['sts', 'get-caller-identity']));
  report.identity = identity.Arn;
  if (/:root$/.test(String(identity.Arn))) {
    report.refusals.push(
      `identity ${identity.Arn} is the AWS root user; use the IAM profile rt-readonly`,
    );
    return report;
  }
  try {
    const param = JSON.parse(aws(['ssm', 'get-parameter', '--name', '/rt/lab/live-state']));
    report.liveState = param.Parameter.Value;
  } catch (error) {
    report.refusals.push(`live-state read failed: ${String(error.message).split('\n')[0]}`);
  }
  for (const host of opts.hosts) {
    try {
      report.hosts.push(await readHost(host, opts, aws, wait));
    } catch (error) {
      report.hosts.push({
        host,
        status: `error: ${
          String(error.stderr || error.message)
            .trim()
            .split('\n')[0]
        }`,
        sections: {},
      });
    }
  }
  const lab02 = report.hosts.find((h) => h.host === 'lab-02');
  if (lab02 && lab02.sections.migrations)
    report.migrations = migrationVerdict(lab02.sections.migrations, opts.migrations);
  return report;
}

// ------------------------------------------------------------ rendering

function renderMarkdown(report, opts) {
  const out = [];
  out.push(
    `**Lab read-back (read-only), ${report.readAt}** — \`scripts/lab/lab-readback.cjs\` (RT-1474).`,
  );
  out.push('');
  out.push(`* Identity: \`${report.identity || 'unknown'}\` (profile \`${opts.profile}\`).`);
  for (const r of report.refusals) out.push(`* **Refused:** ${r}`);
  if (report.liveState) {
    out.push('* `/rt/lab/live-state`:');
    out.push('');
    out.push('```json');
    out.push(String(report.liveState).slice(0, 3000));
    out.push('```');
  }
  for (const h of report.hosts) {
    out.push('');
    out.push(
      `**${h.host}** \`${h.instanceId || '?'}\`: Run Command \`${h.commandId || '-'}\`, ${h.status}`,
    );
    for (const [name, lines] of Object.entries(h.sections || {})) {
      if (name === 'migrations') continue;
      out.push('');
      out.push(`_${name}_`);
      out.push('```');
      out.push(lines.join('\n') || '(empty)');
      out.push('```');
    }
    if (h.stderr) out.push(`stderr (first line): ${h.stderr.split('\n')[0]}`);
  }
  if (report.migrations) {
    const m = report.migrations;
    out.push('');
    out.push(
      `**Migrations** (\`rtlab._drizzle_migrations\`): ${m.count} rows, latest \`${m.latest}\`.`,
    );
    for (const p of m.present) out.push(`* applied: \`${p}\``);
    out.push(
      `* not applied: ${m.missing.length ? m.missing.map((x) => `\`${x}\``).join(', ') : 'none'}`,
    );
  }
  out.push('');
  out.push('Nothing was written to any host. Evidence only: no box ticked, no status changed.');
  return out.join('\n');
}

function renderDryRun(opts) {
  const out = [`Dry run: nothing is sent. Profile ${opts.profile}, region ${opts.region}.`, ''];
  out.push('AWS reads: sts get-caller-identity; ssm get-parameter /rt/lab/live-state;');
  out.push(
    'ssm describe-instance-information (tag Host); ssm send-command AWS-RunShellScript; ssm get-command-invocation.',
  );
  for (const host of opts.hosts) {
    out.push(
      '',
      `--- ${host}: script sent through SSM (base64-wrapped) ---`,
      hostScript(host, opts.migrations),
    );
  }
  return out.join('\n');
}

const USAGE =
  'usage: node scripts/lab/lab-readback.cjs [--dry-run] [--profile P] [--region R] [--hosts lab-01,...]\n' +
  '  [--expect-migrations 0120,0142] [--instance lab-0N=mi-...] [--timeout S] [--out FILE]';

async function main(argv, deps = {}) {
  const log = deps.stdout || ((t) => process.stdout.write(`${t}\n`));
  const err = deps.stderr || ((t) => process.stderr.write(`${t}\n`));
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      err(error.message === 'help' ? USAGE : `${error.message}\n${USAGE}`);
      return 2;
    }
    throw error;
  }
  if (opts.dryRun) {
    log(renderDryRun(opts));
    return 0;
  }
  const report = await collect(opts, deps);
  log(renderMarkdown(report, opts));
  if (opts.out) fs.writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`);
  const failed = report.refusals.length > 0 || report.hosts.some((h) => h.status !== 'Success');
  return failed ? 1 : 0;
}

module.exports = {
  DEFAULT_MIGRATIONS,
  collect,
  hostScript,
  main,
  migrationVerdict,
  parseArgs,
  parseSections,
  renderMarkdown,
  wrapForSsm,
};

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`${error.stack || error}\n`);
      process.exit(1);
    },
  );
}
