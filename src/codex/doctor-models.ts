import { spawn } from 'node:child_process';
import type { Env } from '../config.js';
import { missingInventory, type ModelInventory, type ModelCompatibility } from '../doctor-models.js';
import { OWNED_AGENT_PROFILES } from '../agents.js';
import { CodexRpc, RpcRequestError } from './rpc.js';
import { normalizeCatalog, generalCodexModel, codexTargetAllowed, hostControlledEffort } from './catalog.js';
import { codexCandidates, type CodexModel } from './router.js';
import { obj } from './source.js';
import { loadCodexPolicy } from './config.js';

export interface CodexInventory extends ModelInventory {
  managedPreferencesFailed?: boolean;
  persistentDefault?: boolean;
  installations?: boolean[];
  catalog: CodexModel[];
  /** Native hooks/list rows; null when the list was not read. */
  hooks?: Record<string, unknown>[] | null;
}
/** Only native inventory and settings reads; no thread, turn, login, provider write, trust or permission grant. */
export const codexModelInventory = async (env: Env, cwd: string): Promise<CodexInventory> => {
  const child = spawn('codex', ['app-server', '--stdio'], { env, cwd, stdio: ['pipe', 'pipe', 'ignore'] });
  const rpc = new CodexRpc(child.stdout, child.stdin);
  child.on('error', () => rpc.close()); child.stdin.on('error', () => rpc.close());
  let size = 0; child.stdout.on('data', chunk => { size += chunk.length; if (size > 512 * 1024) { rpc.close(); child.kill(); } });
  const raw: unknown[] = [], cursors = new Set<string>(); let complete = false, managedPreferencesFailed = false; let hooks: Record<string, unknown>[] | null = null;
  const deadline = Date.now() + 4000, timer = setTimeout(() => { rpc.close(); child.kill(); }, 4000);
  try {
    await rpc.request('initialize', { clientInfo: { name: 'jev-gate-doctor', version: '1' }, capabilities: { experimentalApi: true } }, Math.max(1, deadline - Date.now()));
    rpc.send({ method: 'initialized' });
    let cursor: string | null = null;
    for (let page = 0; page < 20 && Date.now() < deadline; page++) {
      const result = await rpc.request('model/list', { includeHidden: true, ...(cursor ? { cursor } : {}) }, Math.max(1, deadline - Date.now()));
      if (!Array.isArray(result['data'])) break;
      raw.push(...result['data']);
      const next = result['nextCursor']; if (next === null || next === undefined || next === '') { complete = true; break; }
      if (typeof next !== 'string' || cursors.has(next)) break; cursors.add(next); cursor = next;
    }
  } catch (error) { managedPreferencesFailed = error instanceof RpcRequestError && error.managedPreferencesFailed; }
  try {
    const listed = await rpc.request('hooks/list', { cwds: [cwd] }, Math.max(1, deadline - Date.now()));
    if (Array.isArray(listed['data']) && listed['data'].every(e => Array.isArray((e as Record<string, unknown> | null)?.['hooks']))) hooks = listed['data'].flatMap(e => (e as Record<string, unknown>)['hooks'] as Record<string, unknown>[]);
  } catch { /* An unread list is unknown trust, not missing trust. */ }
  let installations: boolean[] | undefined, persistentDefault = false;
  try {
    const installed = await rpc.request('plugin/installed', {}, Math.max(1, deadline - Date.now()));
    const markets = installed['marketplaces'];
    if (Array.isArray(markets) && markets.every(m => Array.isArray(obj(m)?.['plugins']))) {
      installations = markets.flatMap(m => m.plugins).filter(p => obj(p)?.['name'] === 'jev-gate' && p.installed === true &&
        typeof p.enabled === 'boolean').map(p => p.enabled as boolean);
    }
  } catch { /* Fall back to the local marketplace when App Server cannot enumerate plugins. */ }
  try {
    const result = await rpc.request('config/read', { includeLayers: false }, Math.max(1, deadline - Date.now()));
    persistentDefault = obj(result['config'])?.['model_reasoning_effort'] === 'persistent';
  } catch { /* An unknown default is not a pin. */ }
  finally { clearTimeout(timer); rpc.close(); child.stdin.destroy(); child.kill(); }
  const parsed = normalizeCatalog(raw, complete);
  const valid = parsed.complete && Object.keys(parsed.excluded).length === 0 && parsed.models.length > 0;
  return { hooks, managedPreferencesFailed, persistentDefault, ...(installations ? { installations } : {}), catalog: parsed.models, models: parsed.models.map(m => ({ id: m.model, efforts: m.supportedReasoningEfforts.map(e => e.reasoningEffort) })), complete: valid,
    error: valid ? null : raw.length ? 'invalid_response' : missingInventory().error };
};
export const codexCompatibility = (inventory: CodexInventory, env: Env): ModelCompatibility[] => {
  const policy = loadCodexPolicy(env, inventory.catalog);
  const candidates = codexCandidates(inventory.catalog, policy.router.allowAstra);
  const targets = new Map(candidates.map(c => [c.id, c.efforts.filter(e => !hostControlledEffort(e))]));
  for (const model of Object.values(policy.gate.models)) if (model !== 'native-session-model' && !targets.has(model)) targets.set(model, []);
  for (const profile of OWNED_AGENT_PROFILES) { const model = policy.gate.models[profile.tier]; if (profile.effort && model !== 'native-session-model') { const efforts = targets.get(model) ?? []; if (!efforts.includes(profile.effort)) targets.set(model, [...efforts, profile.effort]); } }
  return [...targets].map(([model, efforts]) => {
    const found = inventory.catalog.find(m => m.model === model);
    const unsupported = found ? efforts.filter(e => !found.supportedReasoningEfforts.some(v => v.reasoningEffort === e)) : [];
    const state: ModelCompatibility['state'] = !found ? inventory.complete ? 'incompatible' : 'unverified' : !generalCodexModel(found) || !codexTargetAllowed(model, policy.router.allowAstra) ? 'excluded' : inventory.error !== null ? 'unverified' : unsupported.length ? 'incompatible' : 'compatible';
    return { model, resolved: found?.model ?? null, requestedEfforts: [...efforts], hostEfforts: found?.supportedReasoningEfforts.map(e => e.reasoningEffort) ?? null, unsupportedEfforts: unsupported, state,
      reason: state === 'compatible' ? 'native model/list advertises all routing efforts; provider/account execution remains unverified' : state === 'excluded' ? 'hidden, specialist, retired or frontier opt-in policy excludes this automatic target' : state === 'incompatible' ? unsupported.length ? `configured owned profile effort not advertised: ${unsupported.join(', ')} (runtime preserves or inherits a valid native effort)` : 'configured target absent from complete native model/list' : 'catalog unavailable or incomplete; absent target is unverified' };
  });
};
