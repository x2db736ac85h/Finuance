// The old backup wizard stays English until it goes with the backup import in Phase 31 (task 30.15):
// its own plural, so that lib/format has none a translated screen could pick up by mistake.

import { fmtInt } from '../lib/format';

/** "1 transaction" / "312 transactions", in English only. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}
