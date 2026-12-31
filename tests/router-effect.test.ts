import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { addEffectTurn, addWarmupTurn, effectConclusive, effectEstimate, effectReady, EFFECT_MAX_STRATA, heldOut, HOLDOUT_AFTER, HOLDOUT_ONE_IN, parseEffectLedger, type EffectLedger } from '../src/router-effect.js';
import { effectLedgerPath, readEffectLedger } from '../src/router-effect-store.js';

const AT = '2026-12-31T00:00:00.000Z';
const ready = (): EffectLedger => { let l: EffectLedger | null = null; for (let i = 0; i < HOLDOUT_AFTER; i++) l = addWarmupTurn(l, AT); return l!; };
const fill = (stratum: string, applied: number[], holdout: number[], from: EffectLedger = ready()): EffectLedger => {
  let ledger: EffectLedger | null = from;
  for (const usd of applied) ledger = addEffectTurn(ledger, stratum, 'applied', { requests: 2, output: 100, usd });
  for (const usd of holdout) ledger = addEffectTurn(ledger, stratum, 'holdout', { requests: 4, output: 300, usd });
  return ledger!;
};

describe('router effect measurement', () => {
  it('holds out one turn in ten by its id alone, the same one every time', () => {
    const ids = Array.from({ length: 20_000 }, () => randomUUID());
    const share = ids.filter(heldOut).length / ids.length;
    expect(share).toBeGreaterThan(1 / HOLDOUT_ONE_IN - 0.01); expect(share).toBeLessThan(1 / HOLDOUT_ONE_IN + 0.01);
    expect(ids.slice(0, 100).map(heldOut)).toEqual(ids.slice(0, 100).map(heldOut));
  });
  it('counts the turns before holding out begins and compares none of them', () => {
    let ledger: EffectLedger | null = null;
    for (let i = 0; i < HOLDOUT_AFTER; i++) {
      expect(effectReady(ledger)).toBe(false);
      // No turn that could not have been held out reaches the sums the comparison reads.
      expect(addEffectTurn(ledger, 'a', 'applied', { requests: 1, output: 1, usd: 1 })).toBeNull();
      ledger = addWarmupTurn(ledger, AT);
    }
    expect(ledger).toEqual({ version: 1, since: AT, warmup: HOLDOUT_AFTER, strata: {} });
    expect(effectReady(ledger)).toBe(true); expect(addWarmupTurn(ledger, AT)).toBeNull(); expect(effectEstimate(ledger!)).toBeNull();
  });
  it('compares each effort pair with its own held-out turns and bounds the difference', () => {
    // Easy turns are lowered further and cost less at any effort: pooled, 1.0 against 5.5 would read as a saving of 4.5 a turn.
    const ledger = fill('opus:xhigh>high', [4, 6], [9, 11], fill('opus:xhigh>low', [0.5, 1.5, 1, 1], [1.5, 2.5]));
    const e = effectEstimate(ledger)!;
    expect(e).toMatchObject({ applied: 6, holdout: 4, comparedApplied: 6, comparedHoldout: 4, since: AT });
    expect(e.appliedUsd).toBeCloseTo(14); expect(e.wouldCostUsd).toBeCloseTo(4 * 2 + 2 * 10); expect(e.savedUsd).toBeCloseTo(14);
    expect(e.appliedOutput).toBe(600); expect(e.wouldOutput).toBe(1800);
    expect(e.marginUsd).toBeGreaterThan(0); expect(e.marginUsd).toBeLessThan(e.savedUsd);
  });
  it('compares nothing until a pair has two turns in each group', () => {
    expect(effectEstimate(fill('a', [1, 2, 3], [4]))).toBeNull();
    expect(effectEstimate(fill('b', [1, 2], [3, 4], fill('a', [1, 2, 3], [4])))).toMatchObject({ applied: 5, holdout: 3, comparedApplied: 2, comparedHoldout: 2 });
  });
  it('calls a difference only from 30 held-out turns and clear of its interval, in either direction', () => {
    const many = (a: number, h: number, n = 30): EffectLedger => fill('a', Array.from({ length: n * 9 }, (_, i) => a + (i % 2) * 0.01), Array.from({ length: n }, (_, i) => h + (i % 2) * 0.01));
    expect(effectConclusive(effectEstimate(many(0.5, 1.5)))).toBe(true);
    expect(effectEstimate(many(1.5, 0.5))!.savedUsd).toBeLessThan(0); expect(effectConclusive(effectEstimate(many(1.5, 0.5)))).toBe(true);
    expect(effectConclusive(effectEstimate(many(0.5, 1.5, 29)))).toBe(false);
    // 425 and 51 turns of one cost differ by rounding alone (a sum of -7e-14 with a margin of 0 once read as a loss).
    const same = fill('a', Array.from({ length: 425 }, () => 0.06604), Array.from({ length: 51 }, () => 0.06604));
    expect(Math.abs(effectEstimate(same)!.savedUsd)).toBeLessThan(1e-9); expect(effectConclusive(effectEstimate(same))).toBe(false);
    expect(effectConclusive(null)).toBe(false);
  });
  it('counts no turn it cannot price, and no stratum past its bound', () => {
    expect(addEffectTurn(ready(), 'a', 'applied', { requests: 0, output: 1, usd: 1 })).toBeNull();
    expect(addEffectTurn(ready(), 'a', 'applied', { requests: 1, output: 1, usd: Number.NaN })).toBeNull();
    expect(addEffectTurn(null, 'a', 'applied', { requests: 1, output: 1, usd: 1 })).toBeNull();
    let ledger: EffectLedger | null = ready();
    for (let i = 0; i < EFFECT_MAX_STRATA; i++) ledger = addEffectTurn(ledger, `s${i}`, 'applied', { requests: 1, output: 1, usd: 1 });
    expect(addEffectTurn(ledger, 'one-more', 'applied', { requests: 1, output: 1, usd: 1 })).toBeNull();
    expect(addEffectTurn(ledger, 's0', 'holdout', { requests: 1, output: 1, usd: 1 })!.strata['s0']!.holdout.turns).toBe(1);
  });
  it('round-trips through its file form and refuses whatever is not a whole ledger', () => {
    const ledger = fill('a', [1, 2], [3, 4]);
    expect(parseEffectLedger(JSON.parse(JSON.stringify(ledger)))).toEqual(ledger);
    const sums = (over: object) => ({ ...ledger, strata: { a: { applied: { turns: 30, requests: 60, output: 10, usd: 30, usdSquares: 30, ...over }, holdout: ledger.strata['a']!.holdout } } });
    expect(parseEffectLedger(sums({}))).not.toBeNull();
    for (const bad of [null, [], { ...ledger, version: 2 }, { ...ledger, warmup: undefined }, { ...ledger, warmup: HOLDOUT_AFTER + 1 }, { ...ledger, warmup: 3 },
      // Sums no set of priced turns leaves: costs with no requests, squares below or above what the total allows, a turn count that is no count.
      sums({ requests: 0 }), sums({ usdSquares: 0 }), sums({ usdSquares: 901 }), sums({ turns: 2.5 }), sums({ turns: 0 }), sums({ usd: -1 }),
      { ...ledger, strata: Object.fromEntries(Array.from({ length: EFFECT_MAX_STRATA + 1 }, (_, i) => [`s${i}`, ledger.strata['a']])) },
    ]) expect(parseEffectLedger(bad), JSON.stringify(bad)?.slice(0, 120)).toBeNull();
  });
  it('reads the ledger beside the trace directory it is given, and never through a link', () => {
    const home = mkdtempSync(join(tmpdir(), 'jev-effect-')), traces = join(home, 'state/claude/traces');
    expect(effectLedgerPath(traces)).toBe(join(home, 'state/claude/router-effect.json'));
    expect(readEffectLedger(traces)).toBeNull(); expect(readEffectLedger(undefined)).toBeNull();
    mkdirSync(traces, { recursive: true });
    const ledger = fill('a', [1, 2], [3, 4]);
    writeFileSync(effectLedgerPath(traces), JSON.stringify(ledger));
    expect(readEffectLedger(traces)).toEqual(ledger);
    // Another trace directory has another ledger: a reader never falls back to a default place.
    const other = join(home, 'elsewhere/traces'); mkdirSync(other, { recursive: true });
    expect(readEffectLedger(other)).toBeNull();
    const linked = mkdtempSync(join(tmpdir(), 'jev-effect-link-'));
    symlinkSync(join(home, 'state/claude'), join(linked, 'claude'));
    expect(readEffectLedger(join(linked, 'claude/traces'))).toBeNull();
    writeFileSync(effectLedgerPath(traces), JSON.stringify({ ...ledger, version: 2 }));
    expect(readEffectLedger(traces)).toBeNull();
  });
});
