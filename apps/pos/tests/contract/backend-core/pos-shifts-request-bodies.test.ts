/**
 * RT-17 slice 3 — the stored shift bodies against the PINNED Backend-Core
 * contract (`contracts/backend-core/openapi/pos-shifts.openapi.yaml`,
 * 1.4.0-draft at the commit in `contracts/backend-core/PIN`; refresh with `npm run contracts:repin`).
 *
 * The POS has no JSON-Schema validator on its dependency tree (adding one is a
 * gated package change), so this reads the vendored YAML with the RT-217
 * outline reader and checks, for each request schema the POS builds:
 *   • the schema is strict (`additionalProperties: false`);
 *   • every key the POS sends is a declared property (no mass-assignment);
 *   • every required property is sent;
 *   • every string value matches its declared `pattern` (amounts, currency),
 *     `enum`, `format: uuid` (lower case) or `format: date-time`.
 * A re-pin that adds a required field, drops a property or tightens a pattern
 * fails here.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { buildTree, child, type YamlNode } from './yaml-tree.js';
import {
  CASH_VOID_EXCEPTION_REASONS,
  buildCashMovementRequest,
  buildCloseShiftRequest,
  buildEnvelopeRepairRequest,
  buildOpenShiftRequest,
} from '../../../src/main/shift-cashup/shift-wire.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CONTRACT = path.join(REPO_ROOT, 'contracts/backend-core/openapi/pos-shifts.openapi.yaml');
const ROOT = buildTree({ name: 'pos-shifts', text: readFileSync(CONTRACT, 'utf-8') });

function at(node: YamlNode | undefined, key: string): YamlNode {
  const found = node === undefined ? undefined : child(node, key);
  if (found === undefined) throw new Error(`pos-shifts contract: missing "${key}"`);
  return found;
}

const SCHEMAS = at(at(ROOT, 'components'), 'schemas');

/** A flow list `[a, b]` or a block list `- a` as strings. */
function listOf(node: YamlNode): string[] {
  if (node.value.startsWith('[')) return node.value.match(/[^\s,[\]]+/g) ?? [];
  return node.children.filter((c) => c.item).map((c) => c.value);
}

/** Resolve a property node through one `$ref` (or an `allOf` of refs) to its constraints. */
function constraintsOf(prop: YamlNode): YamlNode[] {
  const ref = child(prop, '$ref');
  if (ref !== undefined) return constraintsOf(at(SCHEMAS, ref.value.split('/').pop() ?? ''));
  const allOf = child(prop, 'allOf');
  if (allOf === undefined) return [prop];
  return allOf.children.flatMap((item) => {
    const itemRef = item.key === '$ref' ? item.value : child(item, '$ref')?.value;
    if (itemRef !== undefined) return constraintsOf(at(SCHEMAS, itemRef.split('/').pop() ?? ''));
    return [item];
  });
}

const UUID_LOWER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** A schema node and the value sent for it. */
interface Sent {
  node: YamlNode;
  value: unknown;
}

function checkScalar({ node: constraint, value }: Sent): void {
  const pattern = child(constraint, 'pattern');
  if (pattern !== undefined) expect(String(value)).toMatch(new RegExp(pattern.value));
  const format = child(constraint, 'format')?.value;
  if (format === 'uuid') expect(String(value)).toMatch(UUID_LOWER);
  if (format === 'date-time') expect(String(value)).toMatch(DATE_TIME);
  const enumNode = child(constraint, 'enum');
  if (enumNode !== undefined) expect(listOf(enumNode)).toContain(value);
}

/** RTV-101: a list item that is a strict object: exactly the declared keys (all are required). */
function checkItem({ node: items, value }: Sent): void {
  if (typeof value !== 'object' || value === null) {
    checkScalar({ node: items, value });
    return;
  }
  const schema = at(SCHEMAS, at(items, '$ref').value.split('/').pop() ?? '');
  expect(at(schema, 'additionalProperties').value).toBe('false');
  const properties = at(schema, 'properties');
  expect(Object.keys(value).sort()).toEqual(properties.children.map((c) => c.key).sort());
  for (const [key, inner] of Object.entries(value)) {
    checkValue({ node: at(properties, key), value: inner });
  }
}

function checkValue({ node: prop, value }: Sent): void {
  for (const constraint of constraintsOf(prop)) {
    const items = child(constraint, 'items');
    if (items !== undefined && Array.isArray(value)) {
      for (const item of value) checkItem({ node: items, value: item });
    } else {
      checkScalar({ node: constraint, value });
    }
  }
}

function conformsTo(request: { schema: string; body: string }): void {
  const { body } = request;
  const schema = at(SCHEMAS, request.schema);
  expect(at(schema, 'additionalProperties').value).toBe('false');
  const properties = at(schema, 'properties');
  const sent = JSON.parse(body) as Record<string, unknown>;
  const declared = properties.children.map((c) => c.key);
  expect(declared).toEqual(expect.arrayContaining(Object.keys(sent)));
  expect(Object.keys(sent)).toEqual(expect.arrayContaining(listOf(at(schema, 'required'))));
  for (const [key, value] of Object.entries(sent)) checkValue({ node: at(properties, key), value });
}

const SHIFT = '0192F5A2-3B4C-7D8E-9F01-23456789AB01';
const USER = '0190F5A2-3B4C-7D8E-9F01-23456789ABCD';

describe('stored shift bodies conform to the pinned pos-shifts contract', () => {
  // RT-1051 repin pulled 1.5.0-draft (RT-811, descriptions only; request bodies unchanged); RT-592 repin
  // pulled 1.6.0-draft (the response `PolicyFlag` gains `policy_revision_stale_at_receipt`; request bodies unchanged);
  // RT-1635 repin pulled 1.7.0-draft (RT-1624, description text only; request bodies unchanged);
  // RTV-101 repin pulled 1.8.0-draft (the close's `cashVoidPayouts` and `cashVoidExceptions`).
  it('pins pos-shifts 1.8.0-draft', () => {
    expect(at(at(ROOT, 'info'), 'version').value).toBe('1.8.0-draft');
  });

  it('openShift body → OpenShiftRequest', () => {
    const { request } = buildOpenShiftRequest({
      shiftId: SHIFT,
      openedAt: '2026-10-05T08:00:00.000Z',
      openingUserId: USER,
      currencyCode: 'EGP',
      openingFloatMinor: 50_000,
    });
    conformsTo({ schema: 'OpenShiftRequest', body: request.body });
  });

  // RT-388: the open freezes the shift variance policy (`frozenPolicy`, accepted since 1.2.0-draft).
  it.each([
    [
      'a tenant limit',
      {
        source: 'tenant',
        revisionId: '0190f5a2-3b4c-7d8e-9f01-23456789abc1',
        mode: 'limit',
        limitAmount: '100.00',
        currencyCode: 'EGP',
      },
    ],
    ['the system default', { source: 'system', revisionId: null, mode: 'none' }],
    [
      'the fail-closed fallback',
      {
        source: 'fallback',
        revisionId: null,
        mode: 'limit',
        limitAmount: '0.00',
        currencyCode: 'EGP',
      },
    ],
  ] as const)('openShift body with frozenPolicy (%s) → OpenShiftRequest', (_name, policy) => {
    const { request } = buildOpenShiftRequest({
      shiftId: SHIFT,
      openedAt: '2026-10-05T08:00:00.000Z',
      openingUserId: USER,
      currencyCode: 'EGP',
      openingFloatMinor: 50_000,
      frozenPolicy: policy,
    });
    conformsTo({ schema: 'OpenShiftRequest', body: request.body });
    const sent = (JSON.parse(request.body) as { frozenPolicy: Record<string, unknown> })
      .frozenPolicy;
    const frozen = at(SCHEMAS, 'FrozenPolicy');
    expect(at(frozen, 'additionalProperties').value).toBe('false');
    const declared = at(frozen, 'properties').children.map((c) => c.key);
    expect(declared).toEqual(expect.arrayContaining(Object.keys(sent)));
    expect(Object.keys(sent)).toEqual(expect.arrayContaining(listOf(at(frozen, 'required'))));
    checkValue({ node: at(at(frozen, 'properties'), 'policySource'), value: sent['policySource'] });
    const valueSchema = at(SCHEMAS, 'CashVariancePolicyValue');
    const valueDeclared = at(valueSchema, 'properties').children.map((c) => c.key);
    expect(valueDeclared).toEqual(
      expect.arrayContaining(Object.keys(sent['policyValue'] as Record<string, unknown>)),
    );
    for (const [key, value] of Object.entries(sent['policyValue'] as Record<string, unknown>)) {
      checkValue({ node: at(at(valueSchema, 'properties'), key), value });
    }
  });

  it('recordCashMovement body → RecordCashMovementRequest', () => {
    const { request } = buildCashMovementRequest({
      fact: {
        movementId: '0192F5A2-3B4C-7D8E-9F01-23456789AB02',
        shiftId: SHIFT,
        kind: 'pay_in',
        amountMinor: 5,
        reasonCode: 'float_top_up',
        note: 'Coins',
        occurredAt: '2026-10-05T09:00:00.000Z',
        operatorUserId: USER,
      },
      currencyCode: 'EGP',
    });
    conformsTo({ schema: 'RecordCashMovementRequest', body: request.body });
  });

  it('closeShift body → CloseShiftRequest', () => {
    const { request } = buildCloseShiftRequest({
      fact: {
        shiftId: SHIFT,
        closedAt: '2026-10-05T16:00:00.000Z',
        closingUserId: USER,
        openingFloatMinor: 50_000,
        cashSalesTotalMinor: 245_000,
        cashRefundsTotalMinor: 7_500,
        payInTotalMinor: 5,
        payOutTotalMinor: 12_000,
        expectedCashMinor: 275_505,
        countedCashMinor: 275_000,
        varianceMinor: -505,
        saleCount: 37,
        cashRefundReturnRefs: ['0192F5A2-3B4C-7D8E-9F01-23456789AB03'],
        cashVoidPayouts: [{ voidRef: '0192F5A2-3B4C-7D8E-9F01-23456789AB04', amountMinor: 1_500 }],
        cashVoidExceptions: CASH_VOID_EXCEPTION_REASONS.map((reason) => ({
          saleExternalId: 'pos-pulse:0192f5a2-3b4c-7d8e-9f01-23456789ab05',
          amountMinor: 500,
          reason,
          paidAt: '2026-10-05T12:00:00.000Z',
          approvalId: '0192F5A2-3B4C-7D8E-9F01-23456789AB06',
          approvedByUserId: USER,
          requestedByUserId: SHIFT,
        })),
        varianceApprovedByUserId: '0190F5A2-3B4C-7D8E-9F01-23456789ABCE',
      },
      currencyCode: 'EGP',
    });
    conformsTo({ schema: 'CloseShiftRequest', body: request.body });
  });

  it('an envelope repair body → OpenShiftRequest, without operatorUserId', () => {
    const { fact, request } = buildOpenShiftRequest({
      shiftId: SHIFT,
      openedAt: '2026-10-05T08:00:00.000Z',
      openingUserId: USER,
      currencyCode: 'EGP',
      openingFloatMinor: 50_000,
    });
    const repair = buildEnvelopeRepairRequest({
      factKind: 'open',
      factId: fact.shiftId,
      supersededSeq: 12_345,
      deviceBody: request.body,
    });
    conformsTo({ schema: 'OpenShiftRequest', body: repair.body });
    expect(JSON.parse(repair.body)).not.toHaveProperty('operatorUserId');
    expect(repair.idempotencyKey).toMatch(/^[\x21-\x7E]{16,128}$/);
  });

  it('the Idempotency-Key matches the contract header grammar', () => {
    const header = at(at(at(at(ROOT, 'components'), 'parameters'), 'IdempotencyKey'), 'schema');
    const { request } = buildOpenShiftRequest({
      shiftId: SHIFT,
      openedAt: '2026-10-05T08:00:00.000Z',
      openingUserId: USER,
      currencyCode: 'EGP',
      openingFloatMinor: 0,
    });
    // The pattern is a double-quoted YAML scalar: `\\x21` is the regex `\x21`.
    const pattern = at(header, 'pattern').value.replace(/\\\\/g, '\\');
    expect(request.idempotencyKey).toMatch(new RegExp(pattern));
    expect(request.idempotencyKey).toMatch(/^[\x21-\x7E]{16,128}$/);
  });
});
