import { open, readdir } from 'node:fs/promises';
import path from 'node:path';

import { filterLogLine } from './log-filter.js';

/** `main-20261226.1.log`, `renderer-20261226.1.log` (logging/logger.ts). */
const LOG_FILE = /^(main|renderer)-(\d{8})(?:\.(\d+))?\.log$/;
/** The most read from one log file: its end, the newest lines. */
const MAX_READ_PER_FILE = 1024 * 1024;
/** Lines filtered before the event loop gets a turn, so selling is never held. */
const LINES_PER_TURN = 500;

async function readTail(file: string): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, MAX_READ_PER_FILE);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, size - length);
    const text = buffer.toString('utf8', 0, bytesRead);
    // The first line of a cut read is partial.
    return length < size ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    await handle.close();
  }
}

/** Newest day first, then the higher roll number. */
async function logFiles(logsDir: string): Promise<string[]> {
  const names = await readdir(logsDir);
  return names
    .flatMap((name) => {
      const match = LOG_FILE.exec(name);
      return match === null ? [] : [{ name, day: match[2] ?? '', roll: Number(match[3] ?? 0) }];
    })
    .sort((a, b) => b.day.localeCompare(a.day) || b.roll - a.roll)
    .map((entry) => entry.name);
}

const nextTurn = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/**
 * The newest filtered log lines that fit in `maxBytes`, oldest first. A missing
 * folder or an unreadable file gives fewer lines, never an error.
 */
export async function readFilteredLogs(logsDir: string, maxBytes: number): Promise<string[]> {
  let names: string[];
  try {
    names = await logFiles(logsDir);
  } catch {
    return [];
  }
  const newestFirst: string[] = [];
  let used = 0;
  let seen = 0;
  for (const name of names) {
    let text: string;
    try {
      text = await readTail(path.join(logsDir, name));
    } catch {
      continue;
    }
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      seen += 1;
      if (seen % LINES_PER_TURN === 0) await nextTurn();
      const safe = filterLogLine(lines[i] ?? '');
      if (safe === null) continue;
      used += Buffer.byteLength(safe) + 1;
      if (used > maxBytes) return newestFirst.reverse();
      newestFirst.push(safe);
    }
  }
  return newestFirst.reverse();
}
