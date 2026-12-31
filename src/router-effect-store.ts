import { lstatSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { Env } from './config.js';
import { claudeTraceDir } from './claude-setup.js';
import { EFFECT_MAX_BYTES, parseEffectLedger, type EffectLedger } from './router-effect.js';

/** Beside the Claude trace directory, where the Router Mod writes it; unlike the records there it is not pruned. */
export const effectLedgerPath = (env: Env): string => join(dirname(env['JEV_GATE_TRACE_DIR'] || claudeTraceDir(env)), 'router-effect.json');

/** Best-effort, like liveness: a missing, oversized, symlinked or corrupt file reads as no measurement. */
export const readEffectLedger = (env: Env): EffectLedger | null => {
  try {
    const file = effectLedgerPath(env);
    if (lstatSync(dirname(file)).isSymbolicLink() || lstatSync(file).isSymbolicLink()) return null;
    const st = statSync(file);
    if (!st.isFile() || st.size > EFFECT_MAX_BYTES) return null;
    return parseEffectLedger(JSON.parse(readFileSync(file, 'utf8')));
  } catch { return null; }
};
