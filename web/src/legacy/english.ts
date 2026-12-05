// The old backup wizard stays English until it goes with the backup import in Phase 31 (task 30.15):
// its own English helpers, so that lib/format has none a translated screen could pick up by mistake.

import { fmtInt } from '../lib/format';

/** "1 transaction" / "312 transactions", in English only. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}

/** A file's size, "1.2 MB", in English only. */
export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${fmtInt(bytes)} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}
