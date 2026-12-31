import type { EngineInterface, On, Register } from 'claude-code';

import type { RouterConfig } from './config.js';
import { anyRouting, resolveConfig } from './config.js';
import type { HostPins, RouterEngine } from './router.js';
import { createRouter } from './router.js';
import { installedKeyPath, parseInstalledKey } from './key.js';
import { createRecorder, createRecordingState, type RecordingState } from './recording.js';
import { EFFECT_MAX_BYTES } from '../../../src/router-effect.js';
import { ROUTER_OBSERVATION_PROCESS_MS, type RouterObservation } from '../../../src/router-observation.js';
import { childStepContext } from '../../../src/router-child-context.js';
import { currentAliases, hostRelease } from './candidates.js';
import { factsOf, frontmatterEdits, frontmatterModel, frontmatterName, hostFlag } from './models.js';

const set = (v: string | undefined): boolean => v !== undefined && v.trim() !== '';
/**
 * CLAUDE_CODE_SUBAGENT_MODEL without _FORCE: since Claude Code 2.1.251 the model of a child whose call and definition
 * name none, and nothing more (the Router runs on 2.1.282+). `inherit` is unset.
 */
const subagentDefault = (model: string | undefined, force: string | undefined): string | undefined =>
  set(model) && model!.trim() !== 'inherit' && !hostFlag(force) ? model!.trim() : undefined;
/** Each session's root record lives under this prefix in the plugin's store, so a resume finds its native pair. */
const ROOT_KEY = 'router-root:';
const MAX_ROOT_RECORDS = 200;
/** Each session's root context (about 8k characters at most) for its resume; the latest sessions only keep the store small. */
const CONTEXT_KEY = 'router-context:';
const MAX_CONTEXT_RECORDS = 20;
/** #277: one key per model, true when its last root effort change read the cache. */
const EFFORT_KEY = 'router-effort-cache:';

const installedKey = async ($: EngineInterface): Promise<string | undefined> => {
  const existing = await $.env.get('TYPESAFE_API_KEY');
  if (existing?.trim()) return existing;
  try {
    const path = installedKeyPath(await $.env.get('HOME'), await $.env.get('XDG_CONFIG_HOME'));
    if (!path) return undefined;
    const parent = await $.fs.stat(path.slice(0, path.lastIndexOf('/'))); const stat = await $.fs.stat(path);
    if (parent.isLink || parent.kind !== 'dir' || stat.isLink || stat.kind !== 'file' || stat.size > 16 * 1024) return undefined;
    return parseInstalledKey(await $.fs.read(path));
  } catch { return undefined; }
};


const AGENT_FILE_MAX_BYTES = 256 * 1024;
/** The host's record of installed plugins; a larger file is not the one looked for here. */
const PLUGIN_REGISTRY_MAX_BYTES = 1024 * 1024;

/** One agent file's text: undefined when there is no file at `path`, null when what is there cannot be read as one. */
const agentText = async ($: EngineInterface, path: string): Promise<string | null | undefined> => {
  try {
    if (!await $.fs.exists(path)) return undefined;
    const stat = await $.fs.stat(path);
    return stat.kind === 'file' && stat.size <= AGENT_FILE_MAX_BYTES ? await $.fs.read(path) : null;
  } catch { return null; }
};

/**
 * A plugin's agent `<plugin>:<name>` runs from `agents/<name>.md` in an install of its plugin this session loads: the
 * user's, or a project install for this session's directory, as the host's `plugins/installed_plugins.json` lists
 * them. Installs whose files differ, a file that names another agent, or no file leave it unread.
 */
const pluginAgentFile = async ($: EngineInterface, plugin: string, name: string, user: string, root: string): Promise<string | null> => {
  try {
    const registry = `${user}/plugins/installed_plugins.json`;
    if (!await $.fs.exists(registry)) return null;
    const stat = await $.fs.stat(registry);
    if (stat.kind !== 'file' || stat.size > PLUGIN_REGISTRY_MAX_BYTES) return null;
    const plugins: unknown = (JSON.parse(await $.fs.read(registry)) as { plugins?: unknown } | null)?.plugins;
    if (typeof plugins !== 'object' || plugins === null) return null;
    const dirs = new Set<string>();
    for (const [key, installs] of Object.entries(plugins)) {
      if (key.split('@')[0] !== plugin || !Array.isArray(installs)) continue;
      for (const install of installs as Array<{ scope?: unknown; installPath?: unknown; projectPath?: unknown } | null>)
        if (typeof install?.installPath === 'string' && (install.scope === 'user' || install.projectPath === root)) dirs.add(install.installPath);
    }
    const texts = new Set<string>();
    for (const dir of dirs) {
      const text = await agentText($, `${dir}/agents/${name}.md`);
      if (text === null) return null;
      if (text !== undefined) texts.add(text);
    }
    const [text] = texts;
    return texts.size === 1 && text !== undefined && (frontmatterName(text) ?? name) === name ? text : null;
  } catch { return null; }
};

/** The file a custom or plugin agent type runs from, or null when there is none or it cannot be read. */
const agentFile = async ($: EngineInterface, type: string): Promise<string | null> => {
  const plugin = /^([\w-]+):([\w-]+)$/.exec(type);
  if (!plugin && !/^[\w-]+$/.test(type)) return null;
  const [root, configDir, home] = await Promise.all([$.session.root(), $.env.get('CLAUDE_CONFIG_DIR'), $.env.get('HOME')]);
  const user = configDir?.trim() ? configDir : home ? `${home}/.claude` : undefined;
  // A plugin's agent is defined by its plugin, never by a file under the agents directories below.
  if (plugin) return user ? pluginAgentFile($, plugin[1]!, plugin[2]!, user, root) : null;
  // The project's definition wins over the user's of the same name, as the host loads them.
  for (const dir of [`${root}/.claude/agents`, ...(user ? [`${user}/agents`] : [])]) {
    const text = await agentText($, `${dir}/${type}.md`);
    if (text !== undefined) return text;
  }
  return null;
};

/** Beside the trace directory (src/router-effect-store.ts reads it there); null where that directory is not a real one. */
const effectPath = async ($: EngineInterface): Promise<string | null> => {
  const [home, state, trace] = await Promise.all([$.env.get('HOME'), $.env.get('XDG_STATE_HOME'), $.env.get('JEV_GATE_TRACE_DIR')]);
  const traces = trace ?? (state || home ? `${state || `${home}/.local/state`}/jev-gate/claude/traces` : null);
  if (!traces || !traces.startsWith('/')) return null;
  const dir = traces.replace(/\/+$/, '').replace(/\/[^/]+$/, '');
  try { const stat = await $.fs.stat(dir); return dir && !stat.isLink && stat.kind === 'dir' ? `${dir}/router-effect.json` : null; } catch { return null; }
};

// The native validator follows $ only within this file; the shared recorder receives plain callbacks.
const recorderOf = ($: EngineInterface, state: RecordingState) => createRecorder({
  paths: async () => {
    const [home, state, config, trace, session] = await Promise.all([
      $.env.get('HOME'), $.env.get('XDG_STATE_HOME'), $.env.get('XDG_CONFIG_HOME'), $.env.get('JEV_GATE_TRACE_DIR'), $.session.id(),
    ]);
    return { home, state, config, trace, session };
  },
  stat: path => $.fs.stat(path), exists: path => $.fs.exists(path), read: path => $.fs.read(path),
  write: (path, text) => $.fs.write(path, text),
  wait: (ms, signal) => $.clock.sleep(ms, { signal }),
}, state);

/**
 * The host's `$` as the Router's engine. `$.env.get` takes literal names only (validate lists what a module reads),
 * so every variable is spelled out here and nowhere else.
 */
const engineOf = ($: EngineInterface, log: RouterEngine['log']): RouterEngine => ({
  observation: async (agent, since, usage, until) => {
    const path = $.plugin.root + '/dist/router-observation-hook.js';
    const result = await $.process.run(['node', path, await $.session.id(), agent ?? '', String(since), JSON.stringify(usage), String(until ?? Infinity)], { timeoutMs: ROUTER_OBSERVATION_PROCESS_MS });
    return result.exitCode === 0 ? JSON.parse(result.stdout) as RouterObservation | null : null;
  },
  fetch: (url, init) => $.http.fetch(url, init),
  sleep: (ms, signal) => $.clock.sleep(ms, { signal }),
  now: () => Date.now(),
  envKey: () => installedKey($),
  cacheCapability: async () => {
    const [auth, version, betas, base] = await Promise.all([$.session.authorize(), $.session.version(), $.env.get('CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS'), $.env.get('ANTHROPIC_BASE_URL')]);
    // No API here exposes organization HIPAA status. Runtime hit observations can establish preservation.
    return { host: version.base, connection: auth?.kind ?? 'unknown', excluded: betas === '1' || !!base && base !== 'https://api.anthropic.com', hipaa: null };
  },
  pins: async (scope = 'spawn'): Promise<HostPins> => {
    if (scope === 'effort')
      return { mainModel: false, mainEffort: set(await $.env.get('CLAUDE_CODE_EFFORT_LEVEL')), subagentModel: false, aliasRemap: false };
    if (scope === 'root') {
      const [model, effort] = await Promise.all([$.env.get('ANTHROPIC_MODEL'), $.env.get('CLAUDE_CODE_EFFORT_LEVEL')]);
      return { mainModel: set(model), mainEffort: set(effort), subagentModel: false, aliasRemap: false };
    }
    const [mainModel, mainEffort, subagent, subagentForce, opus, sonnet, haiku] = await Promise.all([
      $.env.get('ANTHROPIC_MODEL'),
      $.env.get('CLAUDE_CODE_EFFORT_LEVEL'),
      $.env.get('CLAUDE_CODE_SUBAGENT_MODEL'),
      $.env.get('CLAUDE_CODE_SUBAGENT_MODEL_FORCE'),
      $.env.get('ANTHROPIC_DEFAULT_OPUS_MODEL'),
      $.env.get('ANTHROPIC_DEFAULT_SONNET_MODEL'),
      $.env.get('ANTHROPIC_DEFAULT_HAIKU_MODEL'),
    ]);
    const fallback = subagentDefault(subagent, subagentForce);
    return {
      mainModel: set(mainModel),
      mainEffort: set(mainEffort),
      subagentModel: hostFlag(subagentForce),
      ...(fallback ? { subagentDefault: fallback } : {}),
      aliasRemap: set(opus) || set(sonnet) || set(haiku),
    };
  },
  availableModels: async () => {
    const v = (await $.settings.read())['availableModels'];
    if (v === undefined) return undefined;
    // A malformed allowlist allows nothing, rather than everything.
    return Array.isArray(v) && v.every((x): x is string => typeof x === 'string') ? v : [];
  },
  currentEffort: async () => {
    const override = await $.env.get('CLAUDE_CODE_EFFORT_LEVEL');
    const value = override?.trim() ? override : (await $.settings.read())['effortLevel'];
    return typeof value === 'number' || ['low', 'medium', 'high', 'xhigh', 'max'].includes(String(value)) ? value as 'low' | 'medium' | 'high' | 'xhigh' | 'max' | number : undefined;
  },
  hostModel: async () => {
    const env = await $.env.get('ANTHROPIC_MODEL');
    const value = env?.trim() ? env : (await $.settings.read())['model'];
    return typeof value === 'string' && value.trim() ? value : undefined;
  },
  transcript: async agentId => { const rows = agentId === undefined ? await $.session.messages() : await $.session.messages({ agentId }); return Array.isArray(rows) ? { length: rows.length, answered: rows.some(m => m.role === 'assistant') } : { length: 0, answered: false }; },
  loadRoot: async () => $.store.get(`${ROOT_KEY}${await $.session.id()}`),
  sessionId: () => $.session.id(),
  saveRoot: async (record, sessionId) => {
    await $.store.set(`${ROOT_KEY}${sessionId}`, record);
    // Keys keep insertion order: the oldest sessions' records go first.
    const keys = (await $.store.keys()).filter(k => k.startsWith(ROOT_KEY));
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ROOT_RECORDS))) await $.store.delete(k);
  },
  loadContext: async () => $.store.get(`${CONTEXT_KEY}${await $.session.id()}`),
  saveContext: async (context, sessionId) => {
    // Set again at the end, so the session saved last is the last one pruned.
    await $.store.delete(`${CONTEXT_KEY}${sessionId}`);
    await $.store.set(`${CONTEXT_KEY}${sessionId}`, context);
    const keys = (await $.store.keys()).filter(k => k.startsWith(CONTEXT_KEY));
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CONTEXT_RECORDS))) await $.store.delete(k);
  },
  loadEffect: async () => {
    const path = await effectPath($);
    if (!path || !await $.fs.exists(path)) return null;
    const stat = await $.fs.stat(path);
    return stat.isLink || stat.kind !== 'file' || stat.size > EFFECT_MAX_BYTES ? null : JSON.parse(await $.fs.read(path));
  },
  saveEffect: async ledger => { const path = await effectPath($); if (path) await $.fs.write(path, JSON.stringify(ledger)); },
  effortCacheHits: async () => {
    const keys = (await $.store.keys()).filter(k => k.startsWith(EFFORT_KEY));
    return new Map(await Promise.all(keys.map(async k => [k.slice(EFFORT_KEY.length), await $.store.get(k) === true] as const)));
  },
  saveEffortCache: (model, hit) => $.store.set(`${EFFORT_KEY}${model}`, hit),
  modelAliases: async () => {
    const [opus, sonnet, haiku, fable, bedrock, vertex, foundry, mantle, version, session] = await Promise.all([
      $.env.get('ANTHROPIC_DEFAULT_OPUS_MODEL'), $.env.get('ANTHROPIC_DEFAULT_SONNET_MODEL'), $.env.get('ANTHROPIC_DEFAULT_HAIKU_MODEL'),
      $.env.get('ANTHROPIC_DEFAULT_FABLE_MODEL'), $.env.get('CLAUDE_CODE_USE_BEDROCK'), $.env.get('CLAUDE_CODE_USE_VERTEX'),
      $.env.get('CLAUDE_CODE_USE_FOUNDRY'), $.env.get('CLAUDE_CODE_USE_MANTLE'), $.session.version(), (async () => $.session.model())().catch(() => undefined),
    ]);
    // Provider-specific deployments without an explicit verified mapping remain unresolved.
    const api = !set(bedrock) && !set(vertex) && !set(foundry) && !set(mantle);
    const release = hostRelease(version.base);
    const current = currentAliases(release, session);
    const supports = (family: 'sonnet' | 'haiku'): boolean => release !== undefined && release >= (factsOf(current[family])?.minimumHostRelease ?? Infinity);
    return { ...(opus || api ? { opus: opus || current.opus } : {}),
      ...(sonnet || api ? { sonnet: sonnet || (supports('sonnet') ? current.sonnet : 'claude-sonnet-5') } : {}),
      ...(haiku || api ? { haiku: haiku || (supports('haiku') ? current.haiku : 'claude-haiku-4-5') } : {}), ...(fable || api ? { fable: fable || current.fable } : {}) };
  },
  dispatchPair: async (tool, model, agent, eligible = true, token = '') => {
    // CLAUDE_PLUGIN_ROOT is injected into command hooks, not native Function Hooks. The host owns this path.
    const root = $.plugin.root;
    const path = root + '/dist/dispatch-policy.js';
    if (!await $.fs.exists(path)) return null; // Standalone Router has no owned Gate state.
    const result = await $.process.run(['node', path, await $.session.id(), tool, model, agent, String(eligible), token], { timeoutMs: 500 });
    const out = result.exitCode === 0 ? JSON.parse(result.stdout) : null;
    // Like a timeout, a failed or malformed answer is no answer: the Router denies and releases at its own boundary.
    if (!out || typeof out !== 'object') throw new Error('dispatch policy unavailable');
    return out;
  },
  agentModel: async type => {
    const [text, model, force] = await Promise.all([agentFile($, type), $.env.get('CLAUDE_CODE_SUBAGENT_MODEL'), $.env.get('CLAUDE_CODE_SUBAGENT_MODEL_FORCE')]);
    return text === null ? null : frontmatterModel(text, subagentDefault(model, force));
  },
  agentEdits: async type => { const text = await agentFile($, type); return text === null ? null : frontmatterEdits(text); },
  resumes: async name => (await $.agent.list()).some(a => a.name === name || a.id === name),
  hostBase: async () => (await $.session.version()).base,
  childContext: async agentId => {
    const rows = await $.session.messages({ agentId });
    return Array.isArray(rows) ? childStepContext(rows) : undefined;
  },
  log,
});

/** Bookkeeping and diagnostics never stand between the host and its own event: a failure here leaves it native. */
const quietly = (f: () => void): void => {
  try {
    f();
  } catch {
    // The event goes on unchanged.
  }
};

/**
 * #40: off by default, and off means no hook at all. An option the Router cannot read turns it off too.
 */
export const register: Register = (on, options) => {
  const resolved = resolveConfig(options);
  if (!resolved.ok) return;
  if (!anyRouting(resolved.config)) return;
  const observer: ContextObserver = {};
  registerRouter(on, resolved.config, false, observer);
  on('session.compact', async ($, e, next) => {
    const result = await next(e);
    if (result.skip === undefined) observer.contextChanged?.(e.agentId);
    return result;
  });
};

/** The hooks for a resolved config; the combined jev-gate module (hooks/register.ts) calls this directly. */
export interface ContextObserver { contextChanged?: (agentId?: string) => void }
export const registerRouter = (on: On, config: RouterConfig, ownedDispatch = false, observer?: ContextObserver, recording = createRecordingState()): void => {
  if (anyRouting(config) && !config.logDecisions) recording.failed = true;
  const router = createRouter(config, undefined, ownedDispatch);
  if (observer) observer.contextChanged = router.contextChanged;
  if (!ownedDispatch && !anyRouting(config)) return;

  // A subagent's run starts here too, with the message it was sent.
  if (router.stepEnabled) {
    on('turn.start', ($, e, next) => {
      quietly(() => router.turnStart(e));
      return next(e);
    });
  }
  if (router.stepEnabled) {
    on('turn.complete', async ($, e, next) => {
      const recorder = recorderOf($, recording);
      quietly(() => router.turnComplete(e, engineOf($, recorder.log)));
      try { return await next(e); }
      finally { await recorder.flush(); }
    });
  }
  // Root turns and subagent loops both step here.
  if (router.stepEnabled) {
    on('turn.step', async function* ($, e, next) {
      const recorder = recorderOf($, recording);
      try { return yield* router.turnStep(engineOf($, recorder.log), e, next); }
      finally {
        await recorder.flush();
        for (const { path, fields } of recorder.records) {
          if (!['root_result', 'child_result'].includes(String(fields.event)) || fields.request_ref !== null) continue;
          try {
            // The launcher exits before the bounded reader; transcript flushing can depend on this hook returning.
            await $.process.run(['node', $.plugin.root + '/dist/router-observation-hook.js', '--defer', path], { timeoutMs: 500 });
          } catch { /* Optional evidence stays unknown; never repeat the completed request. */ }
        }
      }
    });
  }
  if (router.spawnEnabled) {
    on('agent.offer', ($, e, next) => {
      quietly(() => router.agentOffer(e));
      return next(e);
    });
    on('agent.spawn', async ($, e, next) => {
      const recorder = recorderOf($, recording);
      try { return await router.agentSpawn(engineOf($, recorder.log), e, next); }
      finally { await recorder.flush(); }
    });
  }
  on('session.end', async ($, e, next) => {
    const recorder = recorderOf($, recording);
    // A process that exits right after a turn (a failed `-p` turn) otherwise drops the saves that turn queued; the
    // context is queued here too, in case the host ends the session before that turn's completion runs.
    await router.saved(engineOf($, recorder.log));
    quietly(() => router.sessionEnd({ log: recorder.log }));
    try { return await next(e); }
    finally { await recorder.finish(); }
  });

};
