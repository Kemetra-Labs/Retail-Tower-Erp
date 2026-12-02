/**
 * RT-1474 — the read-only lab read-back helper (scripts/lab/lab-readback.cjs).
 * The checks drive the real collection and rendering logic with a fake AWS
 * runner, so no AWS call, SSM command or network is involved.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const repoRoot = resolve(__dirname, '..', '..', '..', '..');
const scriptPath = resolve(repoRoot, 'scripts/lab/lab-readback.cjs');

type Report = {
  identity?: string;
  refusals: string[];
  hosts: {
    host: string;
    status: string | null;
    commandId: string | null;
    sections: Record<string, string[]>;
  }[];
  migrations?: {
    count: string | null;
    latest: string | null;
    present: string[];
    missing: string[];
  };
};
type Helper = {
  DEFAULT_MIGRATIONS: string[];
  collect: (opts: unknown, deps: unknown) => Promise<Report>;
  hostScript: (host: string, migrations: string[]) => string;
  main: (argv: string[], deps?: unknown) => Promise<number>;
  migrationVerdict: (lines: string[], expected: string[]) => Report['migrations'];
  parseArgs: (argv: string[]) => Record<string, unknown>;
  parseSections: (stdout: string) => Record<string, string[]>;
  wrapForSsm: (script: string) => string;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const helper = require(scriptPath) as Helper;

const STDOUT: Record<string, string> = {
  'mi-00000000000000001': [
    '### containers',
    'dp2-api\tUp 2 days (healthy)\tghcr.io/kemetra-labs/dp2-api@sha256:aa',
    '### revisions',
    'dp2-api\tbe0c51836fde07f5bee98729b84b6af5a2f934fb created=2026-11-25T14:11:00Z',
    '### console',
    'current=/opt/dp2-console/releases/v0.16.0',
    '### switches',
    'POS_SALE_VOUCHER_TENDER_ENABLED=false',
  ].join('\n'),
  'mi-00000000000000002': [
    '### migrations',
    'count|143',
    'latest|0143_cashier_authorization_loss',
    'applied|0120_rls_phase2 2026-11-20 10:00:00+00',
    'applied|0142_cashier_admission_end 2026-11-30 10:00:00+00',
  ].join('\n'),
};

function fakeAws(arn = 'arn:aws:iam::111111111111:user/Test-1') {
  const calls: string[][] = [];
  const aws = (args: string[]): string => {
    calls.push(args);
    const [svc, op] = args;
    if (svc === 'sts') return JSON.stringify({ Arn: arn });
    if (op === 'get-parameter')
      return JSON.stringify({ Parameter: { Value: '{"version":"lab-2026.11.13"}' } });
    if (op === 'describe-instance-information') {
      const host = (args[args.length - 1] ?? '').replace('Key=tag:Host,Values=', '');
      return JSON.stringify({
        InstanceInformationList: [{ InstanceId: `mi-0000000000000000${host.slice(-1)}` }],
      });
    }
    if (op === 'send-command') {
      const id = args[args.indexOf('--instance-ids') + 1];
      return JSON.stringify({ Command: { CommandId: `cmd-${id}` } });
    }
    if (op === 'get-command-invocation') {
      const id = args[args.indexOf('--instance-id') + 1] ?? '';
      return JSON.stringify({ Status: 'Success', StandardOutputContent: STDOUT[id] ?? '' });
    }
    throw new Error(`unexpected call ${args.join(' ')}`);
  };
  return { aws, calls };
}

const deps = (aws: (a: string[]) => string, stdout?: (t: string) => void) => ({
  aws,
  wait: async () => undefined,
  now: () => new Date('2026-12-02T10:00:00Z'),
  stdout: stdout ?? (() => undefined),
  stderr: () => undefined,
});

describe('lab-readback', () => {
  it('refuses the AWS root user before sending anything to a host', async () => {
    const { aws, calls } = fakeAws('arn:aws:iam::111111111111:root');
    const code = await helper.main(['--hosts', 'lab-01'], deps(aws));
    expect(code).toBe(1);
    expect(calls.map((c) => c[1])).toEqual(['get-caller-identity']);
  });

  it('dry run sends nothing and shows every host script', async () => {
    const { aws, calls } = fakeAws();
    const out: string[] = [];
    expect(
      await helper.main(
        ['--dry-run'],
        deps(aws, (t) => out.push(t)),
      ),
    ).toBe(0);
    expect(calls).toHaveLength(0);
    expect(out.join('\n')).toContain('--- lab-02');
    expect(out.join('\n')).toContain('_drizzle_migrations');
  });

  it('collects revisions and reports applied and missing migrations', async () => {
    const { aws } = fakeAws();
    const out: string[] = [];
    const code = await helper.main(
      ['--expect-migrations', '0120,0142,0143'],
      deps(aws, (t) => out.push(t)),
    );
    const text = out.join('\n');
    expect(text).toContain('be0c51836fde07f5bee98729b84b6af5a2f934fb');
    expect(text).toContain('applied: `0142_cashier_admission_end');
    expect(text).toContain('not applied: `0143`');
    expect(text).toContain('POS_SALE_VOUCHER_TENDER_ENABLED=false');
    // lab-03 returned no sections but Success, so every read completed
    expect(code).toBe(0);
  });

  it('host scripts only read: no secret file, no write verb, read-only SQL', () => {
    const all = ['lab-01', 'lab-02', 'lab-03']
      .map((h) => helper.hostScript(h, helper.DEFAULT_MIGRATIONS))
      .join('\n');
    expect(all).not.toMatch(/site_config|backend\.env|grants\.env|\bcat\b/);
    expect(all).not.toMatch(
      /\b(rm|mv|tee|docker (rm|stop|restart|exec)|INSERT|UPDATE|DELETE|DROP|ALTER)\b/,
    );
    expect(helper.hostScript('lab-02', ['0142'])).toContain('default_transaction_read_only=on');
    expect(helper.hostScript('lab-01', [])).toContain('<redacted: not a boolean>');
    // a Docker daemon failure fails the host instead of reading as an empty result
    for (const h of ['lab-01', 'lab-03'])
      expect(helper.hostScript(h, [])).toContain('docker info >/dev/null 2>&1 || {');
    expect(helper.hostScript('lab-01', [])).toContain('readlink -e /opt/dp2-console/current');
  });

  it('the switch filter redacts any value that is not a boolean', () => {
    const filter = /\| (awk .*) \| sort$/m.exec(helper.hostScript('lab-01', []))?.[1];
    expect(filter).toBeDefined();
    const output = execFileSync('bash', ['-c', filter as string], {
      input: 'A_ENABLED=true\nSECRET_TOKEN=abc\nB_ENABLED=sk-live-123\nC_ENABLED=0\n',
      encoding: 'utf8',
    });
    expect(output).toBe('A_ENABLED=true\nB_ENABLED=<redacted: not a boolean>\nC_ENABLED=0\n');
  });

  it('wraps scripts in base64 so no quoting reaches SSM', () => {
    const wrapped = helper.wrapForSsm('echo \'a "b"\'');
    expect(wrapped).toMatch(/^echo [A-Za-z0-9+/=]+ \| base64 -d \| bash$/);
  });

  it('rejects unsafe arguments', () => {
    expect(() => helper.parseArgs(['--expect-migrations', "0142'; DROP"])).toThrow(/4 digits/);
    expect(() => helper.parseArgs(['--expect-migrations', ','])).toThrow(/at least one/);
    expect(() => helper.parseArgs(['--hosts', 'lab-09'])).toThrow(/unknown host/);
    expect(() => helper.parseArgs(['--instance', 'lab-01=$(id)'])).toThrow(/--instance/);
  });

  it('retries only a not-yet-existing invocation and reports any other failure', async () => {
    const awsError = (stderr: string) =>
      Object.assign(new Error('Command failed: aws ssm get-command-invocation'), { stderr });
    const { aws: base } = fakeAws();
    let first = true;
    const aws = (args: string[]): string => {
      if (args[1] !== 'get-command-invocation') return base(args);
      if (args.includes('mi-00000000000000001') && first) {
        first = false;
        throw awsError(
          'An error occurred (InvocationDoesNotExist) when calling GetCommandInvocation',
        );
      }
      if (args.includes('mi-00000000000000003'))
        throw awsError(
          'An error occurred (AccessDeniedException) when calling GetCommandInvocation',
        );
      return base(args);
    };
    const report = await helper.collect(
      { hosts: ['lab-01', 'lab-03'], expectMigrations: [], timeoutSeconds: 60, instances: {} },
      deps(aws),
    );
    expect(report.hosts[0]?.status).toBe('Success');
    expect(report.hosts[1]?.status).toBe(
      'error: An error occurred (AccessDeniedException) when calling GetCommandInvocation',
    );
  });

  it('parses sections and ignores blank lines', () => {
    expect(helper.parseSections('noise\n### a\nx\n\n### b\ny\nz\n')).toEqual({
      a: ['x'],
      b: ['y', 'z'],
    });
    expect(helper.migrationVerdict(['count|2', 'applied|0001_init t'], ['0001', '0002'])).toEqual({
      count: '2',
      latest: null,
      present: ['0001_init t'],
      missing: ['0002'],
    });
  });
});
