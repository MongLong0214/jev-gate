/**
 * What lowering a root turn's effort saves, measured on the person's own work. Routing records alone cannot say: the
 * Router lowers the turns it judges easy, and those would have cost less at any effort. So one lowered turn in
 * `HOLDOUT_ONE_IN`, picked by its id and by nothing about the work, runs unrouted, and the two groups are compared
 * within the same baseline and target effort. The ledger keeps sums only: no prompt, path or answer.
 */
export const HOLDOUT_ONE_IN = 10;
/** Recorded turns before any is held out: a new installation, a bench cell and a scripted test route every turn. */
export const HOLDOUT_AFTER = 10;
export const EFFECT_MAX_STRATA = 64;
export const EFFECT_MAX_BYTES = 64 * 1024;
export type EffectArm = 'applied' | 'holdout';
export interface EffectSums { turns: number; requests: number; output: number; usd: number; usdSquares: number }
export interface EffectLedger { version: 1; since: string; strata: Record<string, Record<EffectArm, EffectSums>> }
export interface EffectTurn { requests: number; output: number; usd: number }

/** FNV-1a over the turn id: the same turn is always in the same group, whatever process asks. */
export const heldOut = (turnId: string): boolean => {
  let h = 0x811c9dc5;
  for (let i = 0; i < turnId.length; i++) { h ^= turnId.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  // The low bits of FNV repeat with the last character; the high ones do not.
  return (h >>> 8) % HOLDOUT_ONE_IN === 0;
};

const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const sums = (v: unknown): EffectSums | null => {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const { turns, requests, output, usd, usdSquares } = o;
  return count(turns) && count(requests) && count(output) && count(usd) && count(usdSquares) && Number.isSafeInteger(turns) ? { turns, requests, output, usd, usdSquares } : null;
};
export const parseEffectLedger = (v: unknown): EffectLedger | null => {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const strata = o['strata'];
  if (o['version'] !== 1 || typeof o['since'] !== 'string' || !strata || typeof strata !== 'object' || Array.isArray(strata)) return null;
  const out: EffectLedger['strata'] = {};
  for (const [key, value] of Object.entries(strata as Record<string, unknown>).slice(0, EFFECT_MAX_STRATA)) {
    const applied = sums((value as Record<string, unknown> | null)?.['applied']), holdout = sums((value as Record<string, unknown> | null)?.['holdout']);
    if (!applied || !holdout || key.length > 128) return null;
    out[key] = { applied, holdout };
  }
  return { version: 1, since: o['since'], strata: out };
};
const EMPTY: EffectSums = { turns: 0, requests: 0, output: 0, usd: 0, usdSquares: 0 };
/** Null when the turn cannot be counted: an invalid total, or a new stratum past the bound. */
export const addEffectTurn = (ledger: EffectLedger | null, at: string, stratum: string, arm: EffectArm, turn: EffectTurn): EffectLedger | null => {
  if (![turn.requests, turn.output, turn.usd].every(count) || turn.requests < 1 || !stratum || stratum.length > 128) return null;
  const base = ledger ?? { version: 1 as const, since: at, strata: {} };
  const own = base.strata[stratum] ?? { applied: EMPTY, holdout: EMPTY };
  if (!base.strata[stratum] && Object.keys(base.strata).length >= EFFECT_MAX_STRATA) return null;
  const s = own[arm];
  return { ...base, strata: { ...base.strata, [stratum]: { ...own, [arm]: { turns: s.turns + 1, requests: s.requests + turn.requests, output: s.output + turn.output, usd: s.usd + turn.usd, usdSquares: s.usdSquares + turn.usd * turn.usd } } } };
};

export interface EffectEstimate {
  since: string;
  /** Every turn recorded, and those in a stratum with at least two turns in each group, which alone are compared. */
  applied: number; holdout: number; comparedApplied: number; comparedHoldout: number;
  /** The compared applied turns' cost, and what the held-out turns of their strata say they would have cost unrouted. */
  appliedUsd: number; wouldCostUsd: number; savedUsd: number;
  /** Half-width of the 95% interval of savedUsd, from each group's variance within its stratum. */
  marginUsd: number;
  appliedOutput: number; wouldOutput: number;
}
/** Null until some stratum has two turns in each group: a mean of one turn has no variance to bound it with. */
export const effectEstimate = (ledger: EffectLedger): EffectEstimate | null => {
  const e: EffectEstimate = { since: ledger.since, applied: 0, holdout: 0, comparedApplied: 0, comparedHoldout: 0, appliedUsd: 0, wouldCostUsd: 0, savedUsd: 0, marginUsd: 0, appliedOutput: 0, wouldOutput: 0 };
  let variance = 0;
  const spread = (s: EffectSums): number => Math.max(0, s.usdSquares - s.usd * s.usd / s.turns) / (s.turns - 1);
  for (const { applied: a, holdout: h } of Object.values(ledger.strata)) {
    e.applied += a.turns; e.holdout += h.turns;
    if (a.turns < 2 || h.turns < 2) continue;
    e.comparedApplied += a.turns; e.comparedHoldout += h.turns;
    e.appliedUsd += a.usd; e.wouldCostUsd += a.turns * h.usd / h.turns;
    e.appliedOutput += a.output; e.wouldOutput += a.turns * h.output / h.turns;
    variance += a.turns * a.turns * (spread(h) / h.turns + spread(a) / a.turns);
  }
  if (!e.comparedApplied) return null;
  e.savedUsd = e.wouldCostUsd - e.appliedUsd; e.marginUsd = 1.96 * Math.sqrt(variance);
  return e;
};
/** Held-out turns below this leave the interval too wide to call either way. */
export const EFFECT_MIN_HOLDOUT = 30;
