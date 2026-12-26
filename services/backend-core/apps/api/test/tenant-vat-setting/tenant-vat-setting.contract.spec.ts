/**
 * RT-1694 (W10 I-9b) — structural conformance of the tenant "VAT registered" switch contract:
 * `tenant-vat-setting.openapi.yaml` 1.0.0-draft and its other half, `erpnext-connector/provisioning-feed.yaml`
 * 1.3.0-draft. No app boot, no HTTP.
 *
 * Pins what the contract slice promises:
 *  - three Console operations on the HUMAN `cookieAuth` session (served since RT-1694 slice 2), a publish that is
 *    idempotent, owner-only (`403 owner_required`), concurrency-checked and needs the accountant
 *    confirmation (`accountantConfirmed: const true`), and an apply status that names the site's state;
 *  - the provisioning feed RESERVES the `tenant.vat.apply` kind (`RequestKind` unchanged) and adds the optional `vatRegistered` /
 *    `vatRevisionId` request fields, with no new required field (the pinned Connector reads requests
 *    tolerantly, and a request without them stays valid).
 */
import 'reflect-metadata';

import { allContracts, contractDocument, operationIdsExcept } from '../_helpers/openapi-contract';

interface Operation {
  readonly operationId?: string;
  readonly description?: string;
  readonly security?: ReadonlyArray<Record<string, unknown>>;
  readonly parameters?: ReadonlyArray<{ $ref?: string }>;
  readonly requestBody?: unknown;
  readonly responses?: Record<string, { $ref?: string }>;
  readonly 'x-runtime-status'?: string;
  readonly 'x-runtime-note'?: string;
  readonly 'x-idempotency'?: string;
}

interface Schema {
  readonly type?: unknown;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly enum?: readonly unknown[];
  readonly const?: unknown;
  readonly properties?: Record<string, Schema & { $ref?: string; format?: string }>;
}

interface Doc {
  readonly info?: { version?: string; description?: string };
  readonly paths?: Record<string, Record<string, Operation>>;
  readonly components?: {
    readonly schemas?: Record<string, Schema>;
    readonly responses?: Record<string, { description?: string }>;
  };
}

const contracts = allContracts();
const setting = contractDocument(contracts, 'tenant-vat-setting.openapi') as unknown as Doc;
const feed = contractDocument(contracts, 'provisioning-feed') as unknown as Doc;

const SETTING = '/api/v1/tenants/{tenant_id}/vat-setting';
const REVISIONS = '/api/v1/tenants/{tenant_id}/vat-setting/revisions';

const op = (doc: Doc, route: string, method: string): Operation => {
  const found = doc.paths?.[route]?.[method];
  if (!found) throw new Error(`${method.toUpperCase()} ${route} is not in the contract`);
  return found;
};
const schema = (doc: Doc, name: string): Schema => {
  const found = doc.components?.schemas?.[name];
  if (!found) throw new Error(`schema ${name} is not in the contract`);
  return found;
};

describe('RT-1694 tenant-vat-setting.openapi.yaml', () => {
  const operations: ReadonlyArray<[string, string, string]> = [
    [SETTING, 'get', 'consoleGetTenantVatSetting'],
    [REVISIONS, 'get', 'consoleListTenantVatSettingRevisions'],
    [REVISIONS, 'post', 'consolePublishTenantVatSetting'],
  ];

  it('is 1.1.0-draft (RTV-133) with three new, unique, served cookieAuth operations', () => {
    expect(setting.info?.version).toBe('1.1.0-draft');
    const others = operationIdsExcept(contracts, 'tenant-vat-setting.openapi');
    for (const [route, method, id] of operations) {
      const o = op(setting, route, method);
      expect(o.operationId).toBe(id);
      expect(others.has(id)).toBe(false);
      expect(o.security).toEqual([{ cookieAuth: [] }]);
      // RT-1694 slice 2 serves every operation: no contract-only marker is left.
      expect(o['x-runtime-status']).toBeUndefined();
    }
    expect(Object.keys(setting.paths ?? {}).sort()).toEqual([SETTING, REVISIONS]);
  });

  it('publishes owner-only, idempotently, with the accountant confirmation and a concurrency token', () => {
    const publish = op(setting, REVISIONS, 'post');
    expect(publish['x-idempotency']).toBe('required');
    expect((publish.parameters ?? []).map((p) => p.$ref)).toEqual([
      '#/components/parameters/IdempotencyKey',
    ]);
    expect(Object.keys(publish.responses ?? {}).sort()).toEqual(
      ['201', '400', '401', '403', '404', '409', '422', '425', '429', '500'].sort(),
    );
    expect(publish.responses?.['403']?.$ref).toBe('#/components/responses/WriteForbidden');
    expect(setting.components?.responses?.['WriteForbidden']?.description).toMatch(
      /owner_required/,
    );
    expect(setting.components?.responses?.['Conflict']?.description).toMatch(
      /vat_setting_changed_concurrently/,
    );
    expect(setting.components?.responses?.['Unprocessable']?.description).toMatch(
      /vat_setting_unchanged/,
    );

    const body = schema(setting, 'PublishTenantVatSettingRequest');
    expect(body.additionalProperties).toBe(false);
    expect([...(body.required ?? [])].sort()).toEqual(
      ['accountantConfirmed', 'expectedRevisionId', 'reason', 'vatRegistered'].sort(),
    );
    expect(body.properties?.['accountantConfirmed']?.const).toBe(true);
    expect(body.properties?.['vatRegistered']?.type).toBe('boolean');
  });

  it('reads the value, the latest revision and the site apply status, closed', () => {
    const read = schema(setting, 'TenantVatSetting');
    expect(read.additionalProperties).toBe(false);
    expect([...(read.required ?? [])].sort()).toEqual(
      ['apply', 'latestRevision', 'latestRevisionId', 'tenantId', 'vatRegistered'].sort(),
    );
    expect(schema(setting, 'VatApplyStatus').enum).toEqual([
      'not_provisioned',
      'pending',
      'applied',
      'failed',
    ]);
    const apply = schema(setting, 'VatApply');
    expect(apply.additionalProperties).toBe(false);
    expect([...(apply.required ?? [])].sort()).toEqual(['appliedAt', 'failureCode', 'status']);
    expect(schema(setting, 'TenantVatSettingRevision').additionalProperties).toBe(false);
  });

  it('documents the default off, the audit row and that nothing is re-posted', () => {
    const text = setting.info?.description ?? '';
    expect(text).toMatch(/default is\s+`false`/);
    expect(text).toMatch(/tenant_vat_setting\.changed/);
    expect(text).toMatch(/never re-posted/);
  });
});

describe('RT-1694 provisioning-feed.yaml 1.3.0-draft', () => {
  it('adds tenant.vat.apply to RequestKind (the reserved schema is gone) behind the deployment switch', () => {
    expect(feed.info?.version).toBe('1.3.0-draft');
    expect(schema(feed, 'RequestKind').enum).toEqual([
      'tenant.provision',
      'store.provision',
      'credential.rotate',
      'tenant.vat.apply',
    ]);
    expect(feed.components?.schemas?.['ReservedRequestKind']).toBeUndefined();
    const info = (feed.info?.description ?? '').replace(/\s+/g, ' ');
    expect(info).toContain('`RT_VAT_APPLY_ENABLED=true`; off when unset');
    expect(info).toContain('a `claimed` acknowledgement from another host is the non-disclosing `404`');
  });

  it('adds vatRegistered and vatRevisionId as optional request fields', () => {
    const request = schema(feed, 'ProvisioningRequest');
    expect(request.properties?.['vatRegistered']?.type).toBe('boolean');
    expect(request.properties?.['vatRevisionId']?.type).toEqual(['string', 'null']);
    expect(request.properties?.['vatRevisionId']?.format).toBe('uuid');
    expect(request.required).not.toContain('vatRegistered');
    expect(request.required).not.toContain('vatRevisionId');
  });

  it('documents the sequence, the supersede rule and the activation gate', () => {
    const text = feed.info?.description ?? '';
    expect(text).toMatch(
      /\*\*VAT switch \(`vatRegistered`, `tenant\.vat\.apply`\), version 1\.3\.0-draft\.\*\*/,
    );
    expect(text).toMatch(/No `succeeded` outcome is sent for this kind/);
    expect(text).toMatch(/latest revision wins/);
    expect(text).toMatch(
      /creates `tenant\.vat\.apply` requests only on a\s+deployment where the VAT apply is switched on/,
    );
  });
});
