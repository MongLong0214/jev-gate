import type { PluginOptions, Register } from 'claude-code';

import { COMPACT_OPTION_NAMES, resolveCompactConfig } from '../mods/compact/hooks/config.js';
import { registerCompact } from '../mods/compact/hooks/register.js';
import { resolveConfig } from '../mods/router/hooks/config.js';
import { registerRouter, type ContextObserver } from '../mods/router/hooks/register.js';
import { createRecordingState } from '../mods/router/hooks/recording.js';


/**
 * The one plugin's option name for each option a Mod reads. A name two Mods share, or one that would read as the
 * gate's, carries the Mod's prefix; tests/plugin-modules.test.ts holds plugin.json's userConfig to this table.
 */
export const OPTION_NAMES = {
  compact: COMPACT_OPTION_NAMES,
  router: {
    enabled: 'routerEnabled',
    allowFable: 'routerAllowFable',
    routeSubagentModel: 'routeSubagentModel',
    routeExplicitSpawnModel: 'routeExplicitSpawnModel',
    routeSubagentEffort: 'routeSubagentEffort',
    routeMainEffort: 'routeMainEffort',
    routeMainModel: 'routeMainModel',
    typesafeApiKey: 'typesafeApiKey',
    fastModel: 'routerFastModel',
    standardModel: 'routerStandardModel',
    deepModel: 'routerDeepModel',
    frontierModel: 'routerFrontierModel',
    minUpgradeConfidence: 'routerMinUpgradeConfidence',
    minDowngradeConfidence: 'routerMinDowngradeConfidence',
    timeoutMs: 'routerTimeoutMs',
    logDecisions: 'routerLogDecisions',
  },
} as const;

/**
 * Built-in tools a model calls only when a person, a slash command or a skill asks for one by name. While the engine
 * lists one in the prompt, every request re-sends its schema; behind ToolSearch only its name goes, and the model
 * loads it when asked. HarnessTax (arXiv 2612.05657, §6.2) finds definitions of tools the model never calls in every
 * call's cost. Measured on Claude Code 2.1.336 (`claude -p`, Haiku): a fresh session's first request is 3,093 tokens
 * smaller (41,126 to 38,033). None of these was called in this machine's 48 hours of transcripts to 2026-12-04.
 */
export const DEFERRED_BUILT_INS: ReadonlySet<string> = new Set([
  'ReportFindings', 'ScheduleWakeup', 'SendFeedback', 'ShareOnboardingGuide', 'PushNotification', 'RemoteTrigger',
  'CronCreate', 'CronDelete', 'CronList', 'DesignSync', 'PublishPlugin',
]);

const rename = (o: PluginOptions, names: Readonly<Record<string, string>>): PluginOptions =>
  Object.fromEntries(Object.entries(names).flatMap(([own, merged]) => (o[merged] === undefined ? [] : [[own, o[merged]]])));

/**
 * The host loads one hooks module per plugin, and a second registration of one event fails that whole module. The
 * Mods' own hooks never share an event, so this module resolves the options itself and registers each Mod once. A Mod
 * with an unusable option stays off, as it does alone, and the others run.
 */
export const register: Register = (on, options) => {
  const o = options ?? {};
  const compact = resolveCompactConfig(rename(o, OPTION_NAMES.compact));
  const router = resolveConfig(rename(o, OPTION_NAMES.router));
  on('session.start', async ($, e, next) => {
    try {
      if (await $.env.get('CLAUDE_CODE_FORK_SUBAGENT') === undefined) await $.env.set('CLAUDE_CODE_FORK_SUBAGENT', '0');
      if (await $.env.get('CLAUDE_CODE_DISABLE_BACKGROUND_TASKS') === undefined) await $.env.set('CLAUDE_CODE_DISABLE_BACKGROUND_TASKS', '0');
      const key = router.ok && router.config.explicitKey.kind === 'valid' ? router.config.explicitKey.value : undefined;
      if (key && !await $.env.get('TYPESAFE_API_KEY')) await $.env.set('TYPESAFE_API_KEY', key);
      await $.env.set('CLAUDE_PLUGIN_OPTION_ROUTERALLOWFABLE', String(router.ok && router.config.allowFable));
    } catch { /* Initialization cannot interrupt the host. Command hooks also resolve the shared key. */ }
    return next(e);
  });

  // A built-in the engine lists in front moves behind ToolSearch; every other tool keeps the engine's placement. The
  // answer is the same for the whole session, so the prompt cache holds.
  on('tool.describe', async (_$, e, next) => {
    const described = await next(e);
    return e.provider.plugin === 'engine' && DEFERRED_BUILT_INS.has(e.tool) && !described.isDeferred ? { ...described, isDeferred: true } : described;
  });

  const fallback = resolveConfig({ enabled: false, allowFable: false });
  const observer: ContextObserver = {};
  const recording = createRecordingState();
  if (router.ok) registerRouter(on, router.config, true, observer, recording);
  else if (fallback.ok) registerRouter(on, fallback.config, true, observer, recording);
  const compactFallback = resolveCompactConfig({ enabled: false });
  if (compact.ok) registerCompact(on, compact.config, observer, recording);
  else if (compactFallback.ok) registerCompact(on, compactFallback.config, observer, recording);
};
