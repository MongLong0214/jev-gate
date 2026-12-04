import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * hooks/register.ts types itself against the host's `claude-code` declarations, which this Node typecheck does not
 * load, so it is imported by URL and driven through the structural shape below (as tests/compact/register.test.ts).
 */
type Hook = (...args: unknown[]) => unknown;
type On = (name: string, ...rest: unknown[]) => void;
type Module = { register: (on: On, options: Record<string, unknown>) => unknown; OPTION_NAMES: Record<string, Record<string, string>>; DEFERRED_BUILT_INS: ReadonlySet<string> };
const load = async (): Promise<Module> => (await import(/* @vite-ignore */ new URL('../hooks/register.ts', import.meta.url).href)) as Module;

const root = join(import.meta.dirname, '..');
const readJson = (rel: string) => JSON.parse(readFileSync(join(root, rel), 'utf8')) as { userConfig?: Record<string, { title: string }> };

// Like the host: a second registration of one event and matcher fails the load.
const registered = async (options: Record<string, unknown>) => {
  const hooks = new Map<string, Hook>();
  (await load()).register((name, ...rest) => {
    const key = rest.length > 1 ? `${name} ${JSON.stringify(rest[0])}` : name;
    if (hooks.has(key)) throw new Error(`${key} registered twice`);
    hooks.set(key, rest[rest.length - 1] as Hook);
  }, options);
  return hooks;
};

describe('the one plugin’s hooks module', () => {
  it('offers every Mod option under its plugin name, with the Mod’s type and default', async () => {
    const { OPTION_NAMES } = await load();
    const expected: Record<string, unknown> = {};
    const label = { compact: 'Compact', router: 'Router' } as const;
    for (const mod of ['compact', 'router'] as const) {
      const own = readJson(`mods/${mod}/.claude-plugin/plugin.json`).userConfig!;
      expect(Object.keys(OPTION_NAMES[mod]!).sort(), mod).toEqual(Object.keys(own).sort());
      for (const [key, option] of Object.entries(own)) expected[OPTION_NAMES[mod]![key]!] = { ...option, title: `${label[mod]}: ${option.title}` };
    }
    const { gateMode, ...mods } = readJson('.claude-plugin/plugin.json').userConfig!;
    expect(gateMode).toMatchObject({ type: 'string', default: 'auto' });
    // The integrated key config serves every feature; its type/sensitivity still match the Router option.
    const actualKey = mods['typesafeApiKey']; const expectedKey = expected['typesafeApiKey'] as Record<string, unknown>;
    expect(actualKey).toMatchObject({ type: expectedKey['type'], sensitive: expectedKey['sensitive'] });
    delete mods['typesafeApiKey']; delete expected['typesafeApiKey'];
    expect(mods).toEqual(expected);
  });

  it('keeps owned dispatch eligibility with all Mods off and reads only plugin option names', async () => {
    const off = { compactEnabled: false, routerEnabled: false };
    expect([...(await registered(off)).keys()]).toEqual(['session.start', 'tool.describe', 'turn.complete', 'turn.step', 'agent.offer', 'agent.spawn', 'session.end', 'session.compact']);
    expect([...(await registered({ ...off, enabled: true })).keys()]).toEqual(['session.start', 'tool.describe', 'turn.complete', 'turn.step', 'agent.offer', 'agent.spawn', 'session.end', 'session.compact']);
  });

  it('registers each event once with every option at its default, both Mods on', async () => {
    const defaults = Object.fromEntries(Object.entries(readJson('.claude-plugin/plugin.json').userConfig!).map(([k, v]) => [k, (v as { default?: unknown }).default]));
    for (const options of [{}, defaults]) {
      expect([...(await registered(options)).keys()].sort()).toEqual(['session.start', 'tool.describe', 'agent.offer', 'agent.spawn', 'session.compact', 'session.end', 'turn.complete', 'turn.start', 'turn.step'].sort());
    }
  });

  it('sets missing background defaults and shares the configured key without changing explicit host settings', async () => {
    const hooks = await registered({ typesafeApiKey: 'fake-configured-key' });
    const env: Record<string, string | undefined> = { CLAUDE_CODE_FORK_SUBAGENT: '1' };
    const input = { cwd: '/r' };
    await hooks.get('session.start')!({ env: { get: async (name: string) => env[name], set: async (name: string, value: string | undefined) => { env[name] = value; } } }, input, async (e: unknown) => e);
    expect(env).toEqual({ CLAUDE_CODE_FORK_SUBAGENT: '1', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '0', TYPESAFE_API_KEY: 'fake-configured-key', CLAUDE_PLUGIN_OPTION_ROUTERALLOWFABLE: 'false' });
  });

  it('moves only the listed built-ins behind ToolSearch, whatever the options, and keeps every other placement', async () => {
    const { DEFERRED_BUILT_INS } = await load();
    const engine = { plugin: 'engine', tier: 'core' };
    for (const options of [{}, { compactEnabled: false, routerEnabled: false }]) {
      const describe = (await registered(options)).get('tool.describe')!;
      const answer = async (tool: string, provider: object, isDeferred?: true) =>
        describe({}, { tool, description: tool + ' does things', provider }, async (e: { description: string }) => ({ description: e.description, ...(isDeferred ? { isDeferred } : {}) }));
      expect(await answer('ScheduleWakeup', engine)).toEqual({ description: 'ScheduleWakeup does things', isDeferred: true });
      expect(await answer('ReportFindings', engine)).toEqual({ description: 'ReportFindings does things', isDeferred: true });
      // An already deferred one is answered as the engine answered it.
      expect(await answer('CronCreate', engine, true)).toEqual({ description: 'CronCreate does things', isDeferred: true });
      // The tools a model reaches for unasked, and Workflow, which other plugins' skills run, stay where the engine puts them.
      for (const tool of ['Bash', 'Read', 'Edit', 'Write', 'Agent', 'Skill', 'ToolSearch', 'ListAgents', 'AskUserQuestion', 'Workflow'])
        expect(await answer(tool, engine), tool).toEqual({ description: tool + ' does things' });
      // A plugin's or an MCP server's tool of a listed name is not the built-in.
      expect(await answer('ScheduleWakeup', { plugin: 'someone', tier: 'append' })).toEqual({ description: 'ScheduleWakeup does things' });
      expect(await answer('ScheduleWakeup', { plugin: 'mcp:cron', tier: 'user' })).toEqual({ description: 'ScheduleWakeup does things' });
    }
    expect([...DEFERRED_BUILT_INS]).not.toContain('Workflow');
  });

  it('keeps the other Mod when one option is unusable, and ignores an option no Mod owns any more', async () => {
    // A removed Mod's option, or a Mod option with a bad value, never throws or turns off the Mod beside it.
    const compactOff = await registered({ compactEnabled: true, compactMode: 'fast', routerEnabled: true });
    expect([...compactOff.keys()].filter((k) => !k.startsWith('turn.') && !k.startsWith('agent.'))).toEqual(['session.start', 'tool.describe', 'session.end', 'session.compact']);
    expect([...compactOff.keys()]).toContain('turn.step');
    const ignored = await registered({ compactEnabled: true, routerEnabled: true, outputEnabled: true });
    expect([...ignored.keys()].sort()).toEqual([...(await registered({ compactEnabled: true, routerEnabled: true })).keys()].sort());
  });
});
