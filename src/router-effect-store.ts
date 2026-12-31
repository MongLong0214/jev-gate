import { lstatSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { EFFECT_MAX_BYTES, parseEffectLedger, type EffectLedger } from './router-effect.js';

/** Beside the Claude trace directory a reader was given, where the Router Mod writes it; unlike the records there it is not pruned. */
export const effectLedgerPath = (traceDir: string): string => join(dirname(traceDir), 'router-effect.json');

/** Best-effort, like liveness: a missing, oversized, symlinked or corrupt file reads as no measurement. */
export const readEffectLedger = (traceDir: string | undefined): EffectLedger | null => {
  if (!traceDir) return null;
  try {
    const file = effectLedgerPath(traceDir);
    if (lstatSync(dirname(file)).isSymbolicLink() || lstatSync(file).isSymbolicLink()) return null;
    const st = statSync(file);
    if (!st.isFile() || st.size > EFFECT_MAX_BYTES) return null;
    return parseEffectLedger(JSON.parse(readFileSync(file, 'utf8')));
  } catch { return null; }
};
