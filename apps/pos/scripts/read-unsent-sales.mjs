#!/usr/bin/env node
// RTV-158: list the sales a till has not sent, from copies of its database or from a damaged one.
//
// For a support PC, not the till (the packaged till cannot run scripts). Needs Node 24.
// Runbook: docs/runbook/unsent-sales-copy.md
//
// Usage: node read-unsent-sales.mjs [--json] <database file> [<more files> ...]
//
// It writes nothing to the files given: each is copied (with its -wal file, if present) to a
// temporary folder, read there with Node's built-in SQLite, and the temporary folder is removed.
// Several files are merged: a sale that any of them records as sent is not listed.
// Exit codes: 0 all files read in full, 1 something could not be read (the list may be short),
// 2 usage error or no file could be read at all.

import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const TABLES = ['sales', 'sale_sync_state', 'sale_quarantine_upload', 'sale_void_journal'];
/** A damaged table with no readable highest row is probed up to this many rows past a hit. */
const PROBE_GAP = 10_000;

/** The highest rowid SQLite can still tell us, else null. */
function highestRow(db, table) {
  for (const sql of [
    `SELECT MAX(rowid) AS n FROM ${table}`,
    `SELECT rowid AS n FROM ${table} ORDER BY rowid DESC LIMIT 1`,
    `SELECT seq AS n FROM sqlite_sequence WHERE name = '${table}'`,
  ]) {
    try {
      const n = db.prepare(sql).get()?.n;
      if (typeof n === 'number') return n;
    } catch {
      // Try the next way.
    }
  }
  return null;
}

/** Every row that can still be read; `complete` is false when some could not be. */
function readTable(db, table) {
  let one;
  try {
    const exists = db
      .prepare("SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);
    // A copy from an older build does not have the newer tables; that is not damage.
    if (!exists) return { rows: [], complete: true, present: false };
    return { rows: db.prepare(`SELECT * FROM ${table}`).all(), complete: true, present: true };
  } catch {
    // Damaged: go row by row.
  }
  try {
    one = db.prepare(`SELECT * FROM ${table} WHERE rowid = ?`);
  } catch {
    return { rows: [], complete: false, present: true };
  }
  const rows = [];
  const highest = highestRow(db, table);
  let lastHit = 0;
  for (let rowid = 1; highest === null ? rowid <= lastHit + PROBE_GAP : rowid <= highest; rowid++) {
    try {
      const row = one.get(rowid);
      if (row) {
        rows.push(row);
        lastHit = rowid;
      }
    } catch {
      // This row is on a damaged page.
    }
  }
  return { rows, complete: false, present: true };
}

function readFile(file) {
  const dir = mkdtempSync(path.join(tmpdir(), 'unsent-sales-'));
  try {
    const copy = path.join(dir, 'copy.db');
    copyFileSync(file, copy);
    if (existsSync(`${file}-wal`)) copyFileSync(`${file}-wal`, `${copy}-wal`);
    const db = new DatabaseSync(copy);
    try {
      const tables = Object.fromEntries(TABLES.map((t) => [t, readTable(db, t)]));
      return { file, tables };
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Merge what the files say into the sales that no file records as sent. */
export function findUnsentSales(files) {
  const problems = [];
  const read = [];
  for (const file of files) {
    let result;
    try {
      result = readFile(file);
    } catch (err) {
      problems.push(`${file}: could not be opened (${err.code ?? 'error'})`);
      continue;
    }
    const { sales } = result.tables;
    if (!sales.present || (!sales.complete && sales.rows.length === 0)) {
      problems.push(`${file}: no sale could be read`);
      continue;
    }
    for (const table of TABLES) {
      if (!result.tables[table].complete) problems.push(`${file}: ${table} only partly readable`);
    }
    read.push(result);
  }

  const sales = new Map();
  const sent = new Set();
  const refused = new Set();
  const voids = new Map();
  for (const { file, tables } of read) {
    for (const row of tables.sales.rows) {
      if (!sales.has(row.sale_id)) sales.set(row.sale_id, { row, file });
    }
    for (const row of tables.sale_sync_state.rows) {
      if (row.sync_status === 'synced') sent.add(row.sale_id);
      if (row.sync_status === 'dead_letter') refused.add(row.sale_id);
    }
    for (const row of tables.sale_quarantine_upload.rows) {
      if (row.state === 'uploaded') sent.add(row.sale_id);
    }
    for (const row of tables.sale_void_journal.rows) {
      // A confirmed void in any file wins over an older "requested".
      if (row.state === 'confirmed') voids.set(row.sale_id, 'confirmed');
      else if (row.state !== 'refused' && !voids.has(row.sale_id)) {
        voids.set(row.sale_id, 'requested, not confirmed');
      }
    }
  }
  // If any file's send records are damaged, "not sent" cannot be claimed for any sale.
  const stateKnown = read.every(
    ({ tables }) => tables.sale_sync_state.complete && tables.sale_quarantine_upload.complete,
  );

  const unsent = [...sales.values()]
    .filter(({ row }) => !sent.has(row.sale_id))
    .map(({ row, file }) => ({
      saleNumber: row.sale_number,
      saleId: row.sale_id,
      time: row.settled_at,
      cashier: row.selling_operator_display_name,
      subtotalMinor: row.subtotal_minor,
      taxMinor: row.total_tax_minor,
      changeMinor: row.total_change_due_minor,
      lines: parseJson(row.lines_json),
      payments: parseJson(row.tender_lines_summary_json),
      status: refused.has(row.sale_id)
        ? 'refused by the server'
        : stateKnown
          ? 'not sent'
          : 'send state unreadable',
      void: voids.get(row.sale_id) ?? null,
      from: file,
    }))
    .sort((a, b) => String(a.time).localeCompare(String(b.time)));

  return { unsent, problems, filesRead: read.length };
}

const money = (minor) => (typeof minor === 'number' ? (minor / 100).toFixed(2) : '?');

function describe(sale) {
  const out = [
    `${sale.saleNumber}  ${sale.time}  ${sale.status}` +
      (sale.void ? `  VOID ${sale.void.toUpperCase()}` : ''),
    `  cashier ${sale.cashier}  subtotal ${money(sale.subtotalMinor)}  tax ${money(sale.taxMinor)}`,
  ];
  if (Array.isArray(sale.lines)) {
    for (const line of sale.lines) {
      const discount = line.discount ? `  discount ${JSON.stringify(line.discount)}` : '';
      const offer = line.promotion ? `  offer ${JSON.stringify(line.promotion)}` : '';
      out.push(
        `  ${line.quantity} x ${line.display_name} @ ${money(line.unit_price_minor)}` +
          ` = ${money(line.line_subtotal_minor)}${discount}${offer}`,
      );
    }
  } else {
    out.push('  lines unreadable');
  }
  if (Array.isArray(sale.payments)) {
    for (const payment of sale.payments) {
      const change = payment.change_due_minor ? `  change ${money(payment.change_due_minor)}` : '';
      out.push(
        `  paid ${money(payment.amount_applied_minor)} by ${payment.external_method ?? payment.tender_type}${change}`,
      );
    }
  } else {
    out.push('  payment unreadable');
  }
  return out.join('\n');
}

function main(argv) {
  const json = argv.includes('--json');
  const files = argv.filter((arg) => arg !== '--json');
  if (files.length === 0) {
    console.error('Usage: node read-unsent-sales.mjs [--json] <database file> [<more files> ...]');
    return 2;
  }
  const { unsent, problems, filesRead } = findUnsentSales(files);
  if (json) {
    console.log(JSON.stringify({ unsent, problems }, null, 2));
  } else {
    for (const sale of unsent) console.log(`${describe(sale)}\n`);
    console.log(`${unsent.length} sale(s) not recorded as sent, from ${filesRead} file(s).`);
    console.log('Before entering any sale, check the server as the runbook says.');
    for (const problem of problems) console.error(`WARNING ${problem}`);
  }
  if (filesRead === 0) return 2;
  return problems.length > 0 ? 1 : 0;
}

// The real path, so a run through a linked folder does not silently do nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
