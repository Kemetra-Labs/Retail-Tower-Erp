import { rename, rm, writeFile } from 'node:fs/promises';

import type { SupportFileResult } from '../../shared/support-file/types.js';
import { machineCodeOf } from '../db/client.js';

const DISK_FULL: ReadonlySet<string> = new Set(['ENOSPC', 'EDQUOT']);
const NOT_WRITABLE: ReadonlySet<string> = new Set(['EACCES', 'EPERM', 'EROFS']);

export interface SaveSupportFileDeps {
  /** The Windows save window: the chosen path, or null when closed. */
  readonly choosePath: (defaultName: string) => Promise<string | null>;
  readonly build: (now: Date) => Promise<string>;
  readonly now: () => Date;
  /** Re-checked after the save window closes, which can be minutes later. */
  readonly stillAllowed?: () => boolean;
  readonly write?: (file: string, content: string) => Promise<void>;
}

/** `till-support-20261226-070420.txt` (UTC). */
function defaultName(now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-');
  return `till-support-${stamp}.txt`;
}

/** Write beside the target first, so a failure never leaves a half file in its place. */
async function writeWhole(file: string, content: string): Promise<void> {
  const partial = `${file}.partial`;
  try {
    await writeFile(partial, content, 'utf8');
    await rename(partial, file);
  } catch (err) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw err;
  }
}

function refused(err: unknown): SupportFileResult {
  const code = machineCodeOf(err) ?? '';
  if (DISK_FULL.has(code)) return { kind: 'refused', reason: 'disk_full' };
  if (NOT_WRITABLE.has(code)) return { kind: 'refused', reason: 'not_writable' };
  return { kind: 'refused', reason: 'failed' };
}

/** Ask where, build, write one file. Never rejects. */
export async function saveSupportFile(deps: SaveSupportFileDeps): Promise<SupportFileResult> {
  try {
    const now = deps.now();
    const file = await deps.choosePath(defaultName(now));
    if (file === null) return { kind: 'cancelled' };
    if (deps.stillAllowed?.() === false) return { kind: 'refused', reason: 'not_allowed' };
    await (deps.write ?? writeWhole)(file, await deps.build(now));
    return { kind: 'saved' };
  } catch (err) {
    return refused(err);
  }
}
