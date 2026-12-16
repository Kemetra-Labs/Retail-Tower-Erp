/**
 * RT-1836 — the lost-demand body the POS sends, checked against the PINNED Backend-Core contract
 * (`contracts/backend-core/openapi/catalog/lost-demand.yaml`, `PosCaptureLostDemandRequest`).
 *
 * A 400 is refused for good, so every body `lostDemandBody` can produce must satisfy the schema. The POS has
 * no JSON-Schema validator on its dependency tree (a gated package change), so this checks the subset the
 * schema uses: `$ref`, `type` (incl. arrays), `enum`, `format` (uuid, date, date-time), `minLength` /
 * `maxLength`, `minimum` / `maximum`, `required`, `additionalProperties: false`. A keyword it does not know
 * fails the test, so a re-pin that tightens the schema cannot pass silently. It also checks the contract's
 * "exactly one subject field" rule, which the schema states in prose.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jsYaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

import { lostDemandBody } from '../../../src/main/lost-demand/event-client.js';
import type { PendingLostDemand } from '../../../src/main/lost-demand/event-store.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CONTRACT = path.join(REPO_ROOT, 'contracts/backend-core/openapi/catalog/lost-demand.yaml');
type Schema = Record<string, unknown>;
const DOC = (jsYaml as { load: (src: string) => unknown }).load(
  readFileSync(CONTRACT, 'utf-8'),
) as {
  components: { schemas: Record<string, Schema> };
};
const SCHEMAS = DOC.components.schemas;

const KNOWN = new Set([
  '$ref',
  'type',
  'enum',
  'format',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'default',
  'properties',
  'required',
  'additionalProperties',
  'description',
]);
const FORMATS: Record<string, RegExp> = {
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  date: /^\d{4}-\d{2}-\d{2}$/,
  'date-time': /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/,
};

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function violations(schema: Schema, value: unknown, at: string): string[] {
  const unknown = Object.keys(schema).filter((k) => !KNOWN.has(k));
  if (unknown.length > 0) return [`${at}: unsupported keyword(s) ${unknown.join(', ')}`];
  const ref = schema['$ref'];
  if (typeof ref === 'string') {
    const target = SCHEMAS[ref.split('/').pop() ?? ''];
    return target === undefined ? [`${at}: dangling ${ref}`] : violations(target, value, at);
  }
  const out: string[] = [];
  const types = [schema['type']].flat().filter((t) => t !== undefined) as string[];
  if (types.length > 0 && !types.includes(typeOf(value))) out.push(`${at}: type ${typeOf(value)}`);
  if (value === null) return out;
  const values = schema['enum'] as unknown[] | undefined;
  if (values !== undefined && !values.includes(value)) out.push(`${at}: not in enum`);
  const format = schema['format'] as string | undefined;
  if (format !== undefined) {
    const re = FORMATS[format];
    if (re === undefined) out.push(`${at}: unknown format ${format}`);
    else if (typeof value === 'string' && !re.test(value)) out.push(`${at}: not ${format}`);
  }
  if (typeof value === 'string') {
    const n = Array.from(value).length;
    if (typeof schema['minLength'] === 'number' && n < schema['minLength'])
      out.push(`${at}: short`);
    if (typeof schema['maxLength'] === 'number' && n > schema['maxLength']) out.push(`${at}: long`);
  }
  if (typeof value === 'number') {
    if (typeof schema['minimum'] === 'number' && value < schema['minimum']) out.push(`${at}: low`);
    if (typeof schema['maximum'] === 'number' && value > schema['maximum']) out.push(`${at}: high`);
  }
  if (typeof value === 'object') {
    const props = (schema['properties'] ?? {}) as Record<string, Schema>;
    const obj = value as Record<string, unknown>;
    for (const key of (schema['required'] ?? []) as string[]) {
      if (!(key in obj)) out.push(`${at}.${key}: required`);
    }
    for (const [key, v] of Object.entries(obj)) {
      const prop = props[key];
      if (prop === undefined) {
        if (schema['additionalProperties'] === false) out.push(`${at}.${key}: not allowed`);
      } else out.push(...violations(prop, v, `${at}.${key}`));
    }
  }
  return out;
}

const BASE: Omit<PendingLostDemand, 'subject'> = {
  client_event_id: '0192f5a2-3b4c-7d8e-9f01-000000000001',
  reason: 'out_of_stock',
  quantity: 99,
  business_day: '2026-12-15',
  captured_at: '2026-12-15T10:00:00.000Z',
  attempts: 3,
  cashier_user_id: null,
};

describe('RT-1836 — the lost-demand body conforms to PosCaptureLostDemandRequest', () => {
  const request = SCHEMAS['PosCaptureLostDemandRequest'] as Schema;

  it('RT-1845: the device-path body with operator_user_id has no violations', () => {
    const body = lostDemandBody(
      {
        ...BASE,
        cashier_user_id: '0192f5a2-3b4c-7d8e-9f01-0000000000c1',
        subject: { item_kind: 'barcode', barcode: '6221000000099' },
      },
      'device',
    );
    expect(body['operator_user_id']).toBe('0192f5a2-3b4c-7d8e-9f01-0000000000c1');
    expect(violations(request, body, 'body')).toEqual([]);
  });

  it.each([
    [{ item_kind: 'product', product_id: '0192f5a2-3b4c-7d8e-9f01-0000000000f1' }],
    [{ item_kind: 'barcode', barcode: '6221000000099' }],
    [{ item_kind: 'barcode', barcode: '9'.repeat(200) }],
    [{ item_kind: 'text', description: 'ab' }],
    [{ item_kind: 'text', description: 'x'.repeat(60) }],
  ] as const)('a %j body has no violations and exactly its own subject field', (subject) => {
    const body = lostDemandBody({ ...BASE, subject });
    expect(violations(request, body, 'body')).toEqual([]);
    const field = { product: 'product_id', barcode: 'barcode', text: 'description' }[
      subject.item_kind
    ];
    expect(['product_id', 'barcode', 'description'].filter((k) => k in body)).toEqual([field]);
  });

  it('the validator is not vacuous: a smuggled field and a bad quantity are caught', () => {
    const body = {
      ...lostDemandBody({ ...BASE, subject: { item_kind: 'barcode', barcode: '1' } }),
    };
    expect(violations(request, { ...body, tenant_id: 't' }, 'body')).toEqual([
      'body.tenant_id: not allowed',
    ]);
    expect(violations(request, { ...body, quantity_requested: 100 }, 'body')).toEqual([
      'body.quantity_requested: high',
    ]);
  });
});
