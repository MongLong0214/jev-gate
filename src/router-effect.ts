/**
 * What lowering a root turn's effort saves, measured on the person's own work. Routing records alone cannot say: the
 * Router lowers the turns it judges easy, and those would have cost less at any effort. So one lowered turn in
 * `HOLDOUT_ONE_IN`, picked by its id and by nothing about the work, runs unrouted, and the two groups are compared
 * within the same baseline and target effort. The ledger keeps sums only: no prompt, path or answer.
 */
export const HOLDOUT_ONE_IN = 10;
/**
 * Lowered turns before any is held out: a new installation, a bench cell and a scripted test route every turn. They are
 * counted (`warmup`) and never compared: none of them could have been held out.
 */
export const HOLDOUT_AFTER = 10;
export const EFFECT_MAX_STRATA = 64;
export const EFFECT_MAX_BYTES = 64 * 1024;
export type EffectArm = 'applied' | 'holdout';
export interface EffectSums { turns: number; requests: number; output: number; usd: number; usdSquares: number }
export interface EffectLedger { version: 1; since: string; warmup: number; strata: Record<string, Record<EffectArm, EffectSums>> }
export interface EffectTurn { requests: number; output: number; usd: number }

/** FNV-1a over the turn id: the same turn is always in the same group, whatever process asks. */
export const heldOut = (turnId: string): boolean => {
  let h = 0x811c9dc5;
  for (let i = 0; i < turnId.length; i++) { h ^= turnId.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  // The low bits of FNV repeat with the last character; the high ones do not.
  return (h >>> 8) % HOLDOUT_ONE_IN === 0;
};

const BOUND = 1e12;
const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= BOUND;
const whole = (v: unknown): v is number => count(v) && Number.isInteger(v);
/** Sums no set of priced turns could have left are refused: they would be compared as if measured. */
const sums = (v: unknown): EffectSums | null => {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const { turns, requests, output, usd, usdSquares } = o;
  if (!whole(turns) || !whole(requests) || !whole(output) || !count(usd) || !count(usdSquares)) return null;
  if (turns === 0 ? requests + output + usd + usdSquares !== 0 : requests < turns || usdSquares * turns < usd * usd * (1 - 1e-9) || usdSquares > usd * usd * (1 + 1e-9)) return null;
  return { turns, requests, output, usd, usdSquares };
};
/** Null for anything but a whole ledger of this version: a reader never repairs one, and a writer never replaces it. */
export const parseEffectLedger = (v: unknown): EffectLedger | null => {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const strata = o['strata'], warmup = o['warmup'];
  if (o['version'] !== 1 || typeof o['since'] !== 'string' || o['since'].length > 64 || !whole(warmup) || warmup > HOLDOUT_AFTER || !strata || typeof strata !== 'object' || Array.isArray(strata)) return null;
  const entries = Object.entries(strata as Record<string, unknown>);
  if (entries.length > EFFECT_MAX_STRATA) return null;
  const out: EffectLedger['strata'] = {};
  for (const [key, value] of entries) {
    const applied = sums((value as Record<string, unknown> | null)?.['applied']), holdout = sums((value as Record<string, unknown> | null)?.['holdout']);
    if (!applied || !holdout || !key || key.length > 128) return null;
    out[key] = { applied, holdout };
  }
  // A turn is compared only once holding out has begun.
  if (warmup < HOLDOUT_AFTER && entries.length) return null;
  return { version: 1, since: o['since'], warmup, strata: out };
};
export const effectReady = (ledger: EffectLedger | null): boolean => ledger !== null && ledger.warmup >= HOLDOUT_AFTER;
/** One more lowered turn before holding out begins; the ledger starts with the first. */
export const addWarmupTurn = (ledger: EffectLedger | null, at: string): EffectLedger | null =>
  effectReady(ledger) ? null : { version: 1, since: ledger?.since ?? at, warmup: (ledger?.warmup ?? 0) + 1, strata: {} };
const EMPTY: EffectSums = { turns: 0, requests: 0, output: 0, usd: 0, usdSquares: 0 };
/** Null when the turn cannot be counted: holding out has not begun, an invalid total, or a new stratum past the bound. */
export const addEffectTurn = (ledger: EffectLedger | null, stratum: string, arm: EffectArm, turn: EffectTurn): EffectLedger | null => {
  if (!ledger || !effectReady(ledger) || !whole(turn.requests) || !whole(turn.output) || !count(turn.usd) || turn.requests < 1 || !stratum || stratum.length > 128) return null;
  const own = ledger.strata[stratum] ?? { applied: EMPTY, holdout: EMPTY };
  if (!ledger.strata[stratum] && Object.keys(ledger.strata).length >= EFFECT_MAX_STRATA) return null;
  const s = own[arm];
  return { ...ledger, strata: { ...ledger.strata, [stratum]: { ...own, [arm]: { turns: s.turns + 1, requests: s.requests + turn.requests, output: s.output + turn.output, usd: s.usd + turn.usd, usdSquares: s.usdSquares + turn.usd * turn.usd } } } };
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
/** A difference is called only when it clears its interval by the half cent the report rounds to: sums of equal costs differ by rounding alone. */
export const effectConclusive = (e: EffectEstimate | null): e is EffectEstimate => e !== null && e.comparedHoldout >= EFFECT_MIN_HOLDOUT && Math.abs(e.savedUsd) - e.marginUsd >= 0.005;
