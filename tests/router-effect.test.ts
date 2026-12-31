import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { addEffectTurn, effectEstimate, EFFECT_MAX_STRATA, heldOut, HOLDOUT_ONE_IN, parseEffectLedger, type EffectLedger } from '../src/router-effect.js';
import { effectLedgerPath, readEffectLedger } from '../src/router-effect-store.js';

const AT = '2026-12-31T00:00:00.000Z';
const fill = (stratum: string, applied: number[], holdout: number[], from: EffectLedger | null = null): EffectLedger => {
  let ledger = from;
  for (const usd of applied) ledger = addEffectTurn(ledger, AT, stratum, 'applied', { requests: 2, output: 100, usd });
  for (const usd of holdout) ledger = addEffectTurn(ledger, AT, stratum, 'holdout', { requests: 4, output: 300, usd });
  return ledger!;
};

describe('router effect measurement', () => {
  it('holds out one turn in ten by its id alone, the same one every time', () => {
    const ids = Array.from({ length: 20_000 }, () => randomUUID());
    const share = ids.filter(heldOut).length / ids.length;
    expect(share).toBeGreaterThan(1 / HOLDOUT_ONE_IN - 0.01); expect(share).toBeLessThan(1 / HOLDOUT_ONE_IN + 0.01);
    expect(ids.slice(0, 100).map(heldOut)).toEqual(ids.slice(0, 100).map(heldOut));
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
  it('reports a loss as one: lowered turns that cost more than the held-out ones', () => {
    expect(effectEstimate(fill('a', [3, 3, 3], [1, 1]))!.savedUsd).toBeCloseTo(-6);
  });
  it('counts no turn it cannot price, and no stratum past its bound', () => {
    expect(addEffectTurn(null, AT, 'a', 'applied', { requests: 0, output: 1, usd: 1 })).toBeNull();
    expect(addEffectTurn(null, AT, 'a', 'applied', { requests: 1, output: 1, usd: Number.NaN })).toBeNull();
    let ledger: EffectLedger | null = null;
    for (let i = 0; i < EFFECT_MAX_STRATA; i++) ledger = addEffectTurn(ledger, AT, `s${i}`, 'applied', { requests: 1, output: 1, usd: 1 });
    expect(addEffectTurn(ledger, AT, 'one-more', 'applied', { requests: 1, output: 1, usd: 1 })).toBeNull();
    expect(addEffectTurn(ledger, AT, 's0', 'holdout', { requests: 1, output: 1, usd: 1 })!.strata['s0']!.holdout.turns).toBe(1);
  });
  it('round-trips through its file form and rejects another shape', () => {
    const ledger = fill('a', [1, 2], [3, 4]);
    expect(parseEffectLedger(JSON.parse(JSON.stringify(ledger)))).toEqual(ledger);
    for (const bad of [null, [], { version: 2, since: AT, strata: {} }, { version: 1, since: AT, strata: { a: { applied: { turns: -1 } } } }]) expect(parseEffectLedger(bad)).toBeNull();
  });
  it('reads the ledger beside the trace directory, and never through a link', () => {
    const home = mkdtempSync(join(tmpdir(), 'jev-effect-')), env = { HOME: home };
    expect(effectLedgerPath(env)).toBe(join(home, '.local/state/jev-gate/claude/router-effect.json'));
    expect(readEffectLedger(env)).toBeNull();
    mkdirSync(join(home, '.local/state/jev-gate/claude'), { recursive: true });
    const ledger = fill('a', [1, 2], [3, 4]);
    writeFileSync(effectLedgerPath(env), JSON.stringify(ledger));
    expect(readEffectLedger(env)).toEqual(ledger);
    const other = mkdtempSync(join(tmpdir(), 'jev-effect-link-'));
    mkdirSync(join(other, '.local/state/jev-gate'), { recursive: true });
    symlinkSync(join(home, '.local/state/jev-gate/claude'), join(other, '.local/state/jev-gate/claude'));
    expect(readEffectLedger({ HOME: other })).toBeNull();
    expect(readEffectLedger({ HOME: home, JEV_GATE_TRACE_DIR: join(home, '.local/state/jev-gate/claude/traces') })).toEqual(ledger);
  });
});
