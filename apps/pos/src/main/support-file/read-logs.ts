import { open, readdir } from 'node:fs/promises';
import path from 'node:path';

import { compareCodeUnits } from '../../shared/compare-code-units.js';
import { filterLogLine } from './log-filter.js';

/** `main-.20261226.1.log`: the names pino-roll gives the `main-` prefix (logging/logger.ts). */
const LOG_FILE = /^(main|renderer)-\.?(\d{8})(?:\.(\d+))?\.log$/;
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

/** The log files of each day, newest day first. */
async function logFilesByDay(logsDir: string): Promise<string[][]> {
  const days = new Map<string, string[]>();
  for (const name of await readdir(logsDir)) {
    const day = LOG_FILE.exec(name)?.[2];
    if (day !== undefined) days.set(day, [...(days.get(day) ?? []), name]);
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([, names]) => names);
}

const nextTurn = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/**
 * One day's filtered lines from both processes, in time order: a filtered line
 * starts with its `time`, so sorting the text sorts by time.
 */
async function readDay(logsDir: string, names: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  let seen = 0;
  for (const name of names) {
    let text: string;
    try {
      text = await readTail(path.join(logsDir, name));
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      seen += 1;
      if (seen % LINES_PER_TURN === 0) await nextTurn();
      const safe = filterLogLine(line);
      if (safe !== null) out.push(safe);
    }
  }
  return out.sort(compareCodeUnits);
}

/**
 * The newest filtered log lines that fit in `maxBytes`, oldest first. A missing
 * folder or an unreadable file gives fewer lines, never an error.
 */
export async function readFilteredLogs(logsDir: string, maxBytes: number): Promise<string[]> {
  let days: string[][];
  try {
    days = await logFilesByDay(logsDir);
  } catch {
    return [];
  }
  const newestFirst: string[] = [];
  let used = 0;
  for (const names of days) {
    const lines = await readDay(logsDir, names);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i] ?? '';
      used += Buffer.byteLength(line) + 1;
      if (used > maxBytes) return newestFirst.reverse();
      newestFirst.push(line);
    }
  }
  return newestFirst.reverse();
}
