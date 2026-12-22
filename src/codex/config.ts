import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { validateConfig, type Env } from '../config.js';
import type { ConfigV5, Tier } from '../types.js';
import { codexCandidates, type CodexModel } from './router.js';
import { frontierRoutingEnabled } from '../frontier-config.js';
import type { CodexCompactConfig } from './compact.js';

export interface CodexPolicyConfig {
  gate: ConfigV5;
  router: { enabled: boolean; model: boolean; effort: boolean; allowAstra: boolean; minUpgradeConfidence: number; minDowngradeConfidence: number; timeoutMs: number };
  compact: CodexCompactConfig;
}
export const resolveCodexConfigPath = (env: Env): string =>
  env['JEV_CODEX_CONFIG'] ?? join(env['XDG_CONFIG_HOME'] ?? join(env['HOME'] || homedir(), '.config'), 'jev-gate', 'codex.json');

export const catalogTierModels = (baseline: string, catalog: readonly CodexModel[]): Record<Tier, string> => {
  // Use this account's models through the Router's own roles, never invented IDs or hidden specialist/review models.
  // Wording alone does not place a model: the 6.2 catalog calls its workhorse "Fast, go-to".
  const roles = codexCandidates(catalog, true);
  const ranked = (rank: number, fallback: string): string => roles.find(c => c.rank === rank)?.id ?? fallback;
  const deep = roles.some(c => c.id === baseline && c.rank === 2) ? baseline : ranked(2, baseline);
  // The host's default can be its frontier model (GPT-6.3 Astra, 2026-12-22), which only the opt-in dispatches.
  const general = catalog.filter(m => roles.some(c => c.id === m.model && c.rank !== 3));
  const standard = general.find(m => m.isDefault)?.model ?? general.find(m => /balanced|everyday|workhorse/i.test(m.description ?? ''))?.model ?? deep;
  return { fast: ranked(0, ranked(1, standard)), standard, deep, frontier: ranked(3, deep) };
};
/** `gateOffOnInvalid`: a Gate value that does not validate turns only the Gate off, so the Router keeps its own settings. */
export const loadCodexPolicy = (env: Env, catalog: readonly CodexModel[] = [], gateOffOnInvalid = false): CodexPolicyConfig => {
  let raw: Record<string, unknown> = {};
  const path = resolveCodexConfigPath(env);
  try { raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; }
  catch (e) { if (env['JEV_CODEX_CONFIG'] || (e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('invalid Codex policy config'); }
  // Historical compact budgets are accepted for migration; the new selector has fixed bounded input.
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !['gate', 'router', 'compact'].includes(k))) throw new Error('invalid Codex policy config');
  const gateRaw = raw['gate'] ?? {};
  if (!gateRaw || typeof gateRaw !== 'object' || Array.isArray(gateRaw)) throw new Error('invalid Codex gate config');
  // Session creation supplies the actual native model. Before that, this placeholder is never dispatched.
  // Never run Claude aliases in Codex or guess what models the current account can execute.
  const baseline = env['JEV_CODEX_MODEL'] ?? 'native-session-model';
  const models = catalogTierModels(baseline, catalog);
  const gate = validateConfig({ version: 5, mode: 'auto', ...gateRaw, ...(env['JEV_GATE_MODE'] ? { mode: env['JEV_GATE_MODE'] } : {}), models: { ...models, ...(gateRaw as Record<string, unknown>)['models'] as object } });
  const checked = gate.ok || !gateOffOnInvalid ? gate : validateConfig({ version: 5, mode: 'off', models });
  if (!checked.ok) throw new Error('invalid Codex gate config');
  const section = (key: string, defaults: Record<string, unknown>): Record<string, unknown> => {
    const v = raw[key] ?? {};
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !(k in defaults))) throw new Error(`invalid Codex ${key} config`);
    const out = { ...defaults, ...v };
    for (const k of Object.keys(defaults)) if (typeof out[k] !== typeof defaults[k]) throw new Error(`invalid Codex ${key} config`);
    return out;
  };
  const router = section('router', { enabled: true, model: true, effort: true, allowAstra: false, minUpgradeConfidence: 0.8, minDowngradeConfidence: 0.6, timeoutMs: 800 }) as unknown as CodexPolicyConfig['router'];
  router.allowAstra = frontierRoutingEnabled(env, router.allowAstra);
  if (![router.minUpgradeConfidence, router.minDowngradeConfidence].every(n => Number.isFinite(n) && n > .5 && n <= 1) || !Number.isInteger(router.timeoutMs) || router.timeoutMs < 50 || router.timeoutMs > 3500) throw new Error('invalid Codex policy bounds');
  const oldCompact = raw['compact'];
  if (oldCompact !== undefined && (!oldCompact || typeof oldCompact !== 'object' || Array.isArray(oldCompact))) throw new Error('invalid Codex compact config');
  const compactRaw = (oldCompact ?? {}) as Record<string, unknown>;
  const compact = { enabled: compactRaw['enabled'] ?? true, timeoutMs: compactRaw['timeoutMs'] ?? 800 };
  if (typeof compact.enabled !== 'boolean' || typeof compact.timeoutMs !== 'number' || !Number.isInteger(compact.timeoutMs) || compact.timeoutMs < 50 || compact.timeoutMs > 3500) throw new Error('invalid Codex compact config');
  return { gate: checked.config, router, compact: compact as CodexCompactConfig };
};

/** A Gate value that does not validate turns off only the Gate. Any other runtime failure preserves the owner's root and disables every new policy dispatch. Doctor still reports the loader error. */
export const runtimeCodexPolicy = (env: Env, catalog: readonly CodexModel[] = []): CodexPolicyConfig => {
  try { return loadCodexPolicy(env, catalog, true); }
  catch {
    const model = env['JEV_CODEX_MODEL'] ?? 'native-session-model';
    const checked = validateConfig({ version: 5, mode: 'off', models: { fast: model, standard: model, deep: model, frontier: model } });
    if (!checked.ok) throw new Error('native baseline unavailable');
    return { gate: checked.config, router: { enabled: false, model: false, effort: false, allowAstra: false, minUpgradeConfidence: .8, minDowngradeConfidence: .6, timeoutMs: 800 }, compact: { enabled: false, timeoutMs: 800 } };
  }
};
