import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeCompatibility, claudeModelInventory, parseClaudeInventory } from '../src/doctor-models.js';
import { codexCompatibility, codexModelInventory, type CodexInventory } from '../src/codex/doctor-models.js';
import { claudeDoctor } from '../src/cli.js';
import { parseFrontmatter } from '../src/claude-models.js';
import { codexDoctor } from '../src/codex/cli.js';
import { loadCodexPolicy } from '../src/codex/config.js';
import { storageIssue, moduleIssues, renderDoctor } from '../src/doctor.js';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));
const temporary = () => { const path = mkdtempSync(join(tmpdir(), 'jev-doctor-test-')); dirs.push(path); return path; };
const claudeModels = [{ value: 'haiku', resolvedModel: 'claude-haiku-5-5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] }];
const codexModel = (model = 'gpt-6-luna', efforts = ['low', 'medium', 'high', 'xhigh', 'max']) => ({ model, description: 'Fast and affordable model for easier tasks', supportedReasoningEfforts: efforts.map(reasoningEffort => ({ reasoningEffort })) });
function fixture(host: 'claude' | 'codex', rows: unknown[], delayedVersion = false, hooks: unknown[] = [], plugins: boolean[] = [], managedFailure = false, persistent = false) {
  const dir = temporary(), log = join(dir, 'rpc.log');
  const script = `#!${process.execPath}\nif(process.argv.includes('--version')){if(${delayedVersion})setTimeout(()=>{},60000);else console.log('${host === 'claude' ? '2.1.294 (Claude Code)' : 'codex-cli 0.161.0'}')}else if(process.argv[2]==='plugin'){console.log(JSON.stringify({installed:${JSON.stringify(plugins)}.map(enabled=>({name:'jev-gate',installed:true,enabled}))}))}else if(process.argv[2]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai'}))}else{const fs=require('node:fs'),readline=require('node:readline');const rows=${JSON.stringify(rows)};readline.createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);fs.appendFileSync(process.env.PROBE_LOG,JSON.stringify(r)+'\\n');if(r.type==='control_request')process.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:r.request_id,response:{models:rows}}})+'\\n');else if(r.method==='model/list'&&${managedFailure})process.stdout.write(JSON.stringify({id:r.id,error:{message:'private-canary Failed to synchronize managed preferences'}})+'\\n');else if(r.id)process.stdout.write(JSON.stringify({id:r.id,result:r.method==='initialize'?{}:r.method==='plugin/installed'&&!${managedFailure}?{marketplaces:[{plugins:${JSON.stringify(plugins)}.map(enabled=>({name:'jev-gate',installed:true,enabled}))}]}:r.method==='config/read'?{config:{model_reasoning_effort:${persistent}?'persistent':'high',other:'private-canary'}}:r.method==='hooks/list'?{data:[{hooks:${JSON.stringify(hooks)}}]}:{data:rows,nextCursor:null}})+'\\n')});}`;
  writeFileSync(join(dir, host), script); chmodSync(join(dir, host), 0o700);
  return { dir, log, env: { PATH: `${dir}:${dirname(process.execPath)}`, HOME: dir, CODEX_HOME: dir, XDG_STATE_HOME: join(dir, 'state'), PROBE_LOG: log } };
}
describe('Doctor native model and effort compatibility', () => {
  it('rejects Haiku 5.5 on a pre-2.1.293 CLI even if a synthetic inventory advertises it', () => {
    const row = claudeCompatibility(parseClaudeInventory(claudeModels), '2.1.292', []).find(v => v.model === 'claude-haiku-5-5')!;
    expect(row.state).toBe('incompatible'); expect(row.reason).toContain('2.1.293');
  });
  it('detects a stale haiku alias resolving to 4.5 and does not approve its effort', () => {
    const inventory = parseClaudeInventory([{ value: 'haiku', resolvedModel: 'claude-haiku-4-5', supportsEffort: false }]);
    const row = claudeCompatibility(inventory, '2.1.294', [{ model: 'haiku', effort: 'low' }]).find(v => v.model === 'haiku')!;
    expect(row.state).toBe('incompatible'); expect(row.reason).toContain('resolves to claude-haiku-4-5'); expect(row.unsupportedEfforts).toEqual(['low']);
  });
  it('checks the versions this host runs, and accepts an alias an account keeps on the earlier served one', () => {
    const none = { models: [], complete: false, error: 'unavailable' as const };
    const models = (host: string) => claudeCompatibility(none, host, []).map(r => r.model);
    expect(models('2.1.353')).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2']);
    expect(models('2.1.354')).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-fable-5-2']);
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
    for (const id of ['claude-opus-5-6', 'claude-opus-5-5']) {
      const inventory = parseClaudeInventory([{ value: 'opus', resolvedModel: id, supportedEffortLevels: efforts }]);
      expect(claudeCompatibility(inventory, '2.1.354', [{ model: 'opus', effort: 'high' }]).find(r => r.model === 'opus')).toMatchObject({ resolved: id, state: 'compatible' });
    }
  });
  it('checks every offered effort and keeps missing capability fields unknown', () => {
    const inventory = parseClaudeInventory(claudeModels);
    const row = claudeCompatibility(inventory, '2.1.294', [{ model: 'claude-haiku-5-5', effort: 'max' }]).find(v => v.model === 'claude-haiku-5-5')!;
    expect(row.unsupportedEfforts).toEqual(['max']); expect(row.state).toBe('incompatible');
    const unknown = parseClaudeInventory([{ value: 'haiku', resolvedModel: 'claude-haiku-5-5' }]);
    expect(claudeCompatibility(unknown, '2.1.294', []).find(v => v.model === 'claude-haiku-5-5')?.state).toBe('unverified');
  });
  it('marks missing targets as incompatible only in a complete inventory', () => {
    expect(claudeCompatibility(parseClaudeInventory(claudeModels), '2.1.294', []).find(v => v.model === 'claude-opus-5-5')?.state).toBe('incompatible');
    expect(claudeCompatibility({ models: [], complete: false, error: 'unavailable' }, '2.1.294', []).find(v => v.model === 'claude-opus-5-5')?.state).toBe('unverified');
  });
  it('checks current Opus and Fable host introductions from the shared model table', () => {
    const rows = claudeCompatibility({ models: [], complete: false, error: 'unavailable' }, '2.1.256', [{ model: 'claude-fable-5-2', effort: 'max' }]);
    expect(rows.find(r => r.model === 'claude-opus-5-5')?.reason).toContain('2.1.280');
    expect(rows.find(r => r.model === 'claude-fable-5-2')?.reason).toContain('2.1.321');
  });
  it('does not mistake an unlisted context variant for a missing base model', () => {
    const inventory = parseClaudeInventory([{ value: 'opus', resolvedModel: 'claude-opus-5-5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }]);
    const row = claudeCompatibility(inventory, '2.1.294', [{ model: 'claude-opus-5-5[1m]', effort: 'high' }]).find(c => c.model.endsWith('[1m]'))!;
    expect(row.state).toBe('unverified'); expect(row.reason).toContain('context variant');
    expect(claudeCompatibility(inventory, '2.1.279', [{ model: 'claude-opus-5-5[1m]' }]).find(c => c.model.endsWith('[1m]'))?.state).toBe('incompatible');
  });
  it('queries actual Claude control protocol without a user message or permission change', async () => {
    const fake = fixture('claude', claudeModels), inventory = await claudeModelInventory(fake.env, fake.dir);
    expect(inventory.complete).toBe(true); expect(inventory.models[0]).toEqual({ alias: 'haiku', id: 'claude-haiku-5-5', efforts: ['low', 'medium', 'high'] });
    const requests = readFileSync(fake.log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(requests).toEqual([{ type: 'control_request', request_id: 'jev-doctor-models', request: { subtype: 'initialize' } }]);
  });
  it('queries Codex only with read-only inventory RPCs and enumerates all supported efforts', async () => {
    const fake = fixture('codex', [codexModel()]), inventory = await codexModelInventory(fake.env, fake.dir);
    expect(inventory.complete).toBe(true); expect(inventory.models[0]?.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(readFileSync(fake.log, 'utf8').trim().split('\n').map(line => JSON.parse(line).method)).toEqual(['initialize', 'initialized', 'model/list', 'hooks/list', 'plugin/installed', 'config/read']);
    expect(codexCompatibility(inventory, fake.env).find(v => v.model === 'gpt-6-luna')?.state).toBe('compatible');
  });
  it('rejects unavailable explicit Codex targets and unsupported owned-profile efforts', () => {
    const dir = temporary(), config = join(dir, 'codex.json');
    writeFileSync(config, JSON.stringify({ gate: { models: { fast: 'missing-luna', deep: 'gpt-6-luna' } } }));
    const catalog = [codexModel('gpt-6-luna', ['low', 'medium'])];
    const rows = codexCompatibility({ catalog, models: [], complete: true, error: null }, { HOME: dir, JEV_CODEX_CONFIG: config });
    expect(rows.find(r => r.model === 'missing-luna')?.state).toBe('incompatible');
    expect(rows.find(r => r.model === 'gpt-6-luna')?.unsupportedEfforts).toContain('high');
    expect(rows.find(r => r.model === 'gpt-6-luna')?.state).toBe('incompatible');
  });
  it('never turns missing binaries, malformed catalogs or duplicate entries into an empty successful inventory', async () => {
    const dir = temporary(), env = { HOME: dir, PATH: '/nonexistent' };
    expect((await claudeModelInventory(env, dir)).complete).toBe(false);
    expect((await codexModelInventory(env, dir)).complete).toBe(false);
    expect(parseClaudeInventory([...claudeModels, ...claudeModels]).complete).toBe(false);
    expect(parseClaudeInventory('secret payload').error).toBe('invalid_response');
  });
  it('never certifies contradictory aliases or capabilities in either order', () => {
    const supported = { value: 'haiku', resolvedModel: 'claude-haiku-5-5', supportedEffortLevels: ['low', 'medium', 'high'] };
    for (const conflicting of [
      { ...supported, supportedEffortLevels: ['low'] },
      { ...supported, value: 'default', supportsEffort: false },
    ]) for (const rows of [[supported, conflicting], [conflicting, supported]]) {
      const inventory = parseClaudeInventory(rows);
      expect(inventory.complete).toBe(false);
      expect(claudeCompatibility(inventory, '2.1.294', []).find(c => c.model === 'claude-haiku-5-5')?.state).toBe('unverified');
    }
    const agreeing = parseClaudeInventory([supported, { ...supported, value: 'default' }]);
    expect(agreeing.complete).toBe(true);
    expect(claudeCompatibility(agreeing, '2.1.294', []).find(c => c.model === 'claude-haiku-5-5')?.state).toBe('compatible');
    const malformed = parseClaudeInventory([supported, {}]);
    expect(claudeCompatibility(malformed, '2.1.294', []).find(c => c.model === 'claude-haiku-5-5')?.state).toBe('unverified');
  });
  it.each([{ supportsEffort: 'true' }, { resolvedModel: false }, { supportedEffortLevels: ['low', 'low'] }, { supportedEffortLevels: null }, { supportsEffort: false, supportedEffortLevels: ['low'] }])('preserves unknown for malformed Claude capability fields: %j', invalid => {
    const inventory = parseClaudeInventory([{ ...claudeModels[0], ...invalid }]);
    expect(inventory.complete).toBe(false); expect(inventory.error).toBe('invalid_response');
    expect(claudeCompatibility(inventory, '2.1.294', []).find(c => c.model === 'claude-haiku-5-5')?.state).toBe('unverified');
  });
  it('never turns conflicting rows and a malformed tail into order-dependent failures', () => {
    const low = { value: 'haiku', resolvedModel: 'claude-haiku-5-5', supportedEffortLevels: ['low'] };
    const high = { ...low, value: 'default', supportedEffortLevels: ['low', 'medium', 'high'] };
    for (const rows of [[low, high, {}], [high, low, {}], [{}, low, high], [low, {}]]) {
      const inventory = parseClaudeInventory(rows);
      expect(inventory.error).toBe('invalid_response');
      expect(claudeCompatibility(inventory, '2.1.294', []).find(c => c.model === low.resolvedModel)?.state).toBe('unverified');
    }
  });
});
describe('Doctor reports', () => {
  it('accepts every packaged Codex bootstrap hook without executing the command (#373)', async () => {
    const fake = fixture('codex', [codexModel()]);
    const report = (await codexDoctor(join(__dirname, '../plugins/codex'), fake.env, fake.dir)).report;
    const hooks = report.checks.filter(c => c.message.includes(': one unfiltered native hook'));
    expect(hooks).toHaveLength(11);
    expect(hooks.filter(c => c.level !== 'ok')).toEqual([]);
    expect(readFileSync(fake.log, 'utf8')).not.toContain('turn/start');
  });
  it.each([['trusted', 'ok'], ['managed', 'ok'], ['modified', 'fail'], ['untrusted', 'fail']] as const)('reads native hook approval: %s hooks report %s', async (trustStatus, level) => {
    const hooks = ['sessionStart', 'userPromptSubmit', 'stop'].map(eventName => ({ eventName, key: eventName, source: 'plugin', pluginId: 'jev-gate@jev-gate-codex', enabled: true, trustStatus: eventName === 'stop' ? trustStatus : 'trusted' }));
    const fake = fixture('codex', [codexModel()], false, [...hooks, { eventName: 'stop', key: 'other', source: 'plugin', pluginId: 'other@market', enabled: true, trustStatus: 'modified' }]);
    const result = await codexDoctor(join(__dirname, '../plugins/codex'), fake.env, fake.dir);
    const trust = result.report.checks.filter(c => c.message.startsWith('Codex hook trust:'));
    expect(trust).toHaveLength(1); expect(trust[0]!.level).toBe(level); expect(trust[0]!.group).toBe('host');
    if (level === 'fail') { expect(result.ok).toBe(false); expect(trust[0]!.message).toContain(`1 of 3 installed Jev Gate hooks are not approved (${trustStatus})`); expect(trust[0]!.action).toContain('/hooks'); }
    expect(readFileSync(fake.log, 'utf8')).not.toMatch(/config\/batchWrite|config\/value\/write|turn\/start/);
  });
  it.each([[false], [true, true]])('fails for disabled or duplicate plugin installations (%s)', async (...plugins) => {
    const fake = fixture('codex', [codexModel()], false, [], plugins);
    const result = await codexDoctor(join(__dirname, '../plugins/codex'), fake.env, fake.dir);
    expect(result.report.checks.some(c => c.level === 'fail' && /installed but disabled|Multiple Jev Gate/.test(c.message))).toBe(true);
  });
  it('reports a pinned persistent default without exposing unrelated settings', async () => {
    const fake = fixture('codex', [codexModel()], false, [], [true], false, true);
    const result = await codexDoctor(join(__dirname, '../plugins/codex'), fake.env, fake.dir);
    expect(result.report.checks.some(c => c.message.includes('defaults to persistent'))).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private-canary');
  });
  it('identifies managed preferences failures without reporting raw RPC details', async () => {
    const fake = fixture('codex', [], false, [], [false], true);
    const result = await codexDoctor(join(__dirname, '../plugins/codex'), fake.env, fake.dir);
    expect(result.report.checks.some(c => c.level === 'fail' && c.message.includes('managed preferences'))).toBe(true);
    expect(result.report.checks.some(c => c.message.includes('installed but disabled'))).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private-canary');
  });
  it('keeps hook approval unverified when no Jev Gate hook is listed', async () => {
    const fake = fixture('codex', [codexModel()]);
    const trust = (await codexDoctor(join(__dirname, '../plugins/codex'), fake.env, fake.dir)).report.checks.filter(c => c.message.startsWith('Codex hook trust:'));
    expect(trust.map(c => c.level)).toEqual(['warn']); expect(trust[0]!.message).toContain('no enabled Jev Gate plugin hook');
  });
  it.each(['command', 'matcher', 'duplicate-group', 'duplicate-handler', 'missing-event', 'type', 'timeout', 'terminal-timeout'])('rejects a changed Codex hook declaration: %s', async invalid => {
    const fake = fixture('codex', [codexModel()]), root = join(fake.dir, 'plugin');
    cpSync(join(__dirname, '../plugins/codex'), root, { recursive: true });
    const file = join(root, 'hooks/hooks.json'), manifest = JSON.parse(readFileSync(file, 'utf8'));
    const event = invalid === 'terminal-timeout' ? 'SessionEnd' : 'PostCompact';
    const groups = manifest.hooks[event], handler = groups[0].hooks[0];
    if (invalid === 'command') handler.command += ' --unexpected';
    else if (invalid === 'matcher') groups[0].matcher = 'Agent';
    else if (invalid === 'duplicate-group') groups.push(structuredClone(groups[0]));
    else if (invalid === 'duplicate-handler') groups[0].hooks.push(structuredClone(handler));
    else if (invalid === 'missing-event') delete manifest.hooks[event];
    else if (invalid === 'type') handler.type = 'prompt';
    else handler.timeout = invalid === 'terminal-timeout' ? 5 : 6;
    writeFileSync(file, JSON.stringify(manifest));
    const report = (await codexDoctor(root, fake.env, fake.dir)).report;
    expect(report.checks.find(c => c.message.startsWith(`Codex ${event}:`))?.level).toBe('fail');
  });
  it.each(['claude-haiku-4-5', 'unavailable-legacy-fast'])('checks the active Claude Gate mapping %s and Router pins', async model => {
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
    const rows = ['haiku', 'sonnet', 'opus', 'fable'].map(value => ({ value, resolvedModel: value === 'fable' ? 'claude-fable-5-2' : `claude-${value}-5-5`, supportedEffortLevels: efforts }));
    const fake = fixture('claude', rows), config = join(fake.dir, 'config.json');
    writeFileSync(config, JSON.stringify({ version: 5, mode: 'auto', models: { fast: model } }));
    const env = { ...fake.env, JEV_GATE_CONFIG: config };
    const pinned = await claudeDoctor(join(__dirname, '..'), { ...env, CLAUDE_PLUGIN_OPTION_ROUTERFASTMODEL: model }, fake.dir);
    expect(pinned.checks.some(c => c.group === 'models' && c.level === 'fail' && c.message.startsWith(model))).toBe(true);
    const active = await claudeDoctor(join(__dirname, '..'), env, fake.dir);
    expect(active.models?.compatibility.find(c => c.model === model)?.state).toBe('incompatible');
  });
  it('checks Codex Gate mappings against the active catalog', () => {
    const dir = temporary(), config = join(dir, 'codex.json');
    const catalog = [codexModel('gpt-6-sol'), codexModel()];
    const inventory: CodexInventory = { catalog, models: [], complete: true, error: null };
    writeFileSync(config, JSON.stringify({ gate: { mode: 'auto', models: { fast: 'unavailable-legacy-fast' } } }));
    const rows = codexCompatibility(inventory, { HOME: dir, JEV_CODEX_CONFIG: config });
    expect(rows.find(c => c.model === 'gpt-6-luna')?.state).toBe('compatible');
    expect(rows.find(c => c.model === 'unavailable-legacy-fast')?.state).toBe('incompatible');
  });
  it.each([
    ['maxParallelWorkers', 3], ['plannerDefaultTier', 'fast'],
    ['guardAllowTools', []], ['maxParallelWorkers', 'many'], ['plannerDefaultTier', false], ['guardAllowTools', 'invalid'],
  ])('reports withdrawn Codex Gate key %s even when its value is malformed', async (key, value) => {
    const fake = fixture('codex', [codexModel()]), config = join(fake.dir, 'codex.json');
    writeFileSync(config, JSON.stringify({ gate: { [key]: value } }));
    const env = { ...fake.env, JEV_CODEX_CONFIG: config };
    const result = await codexDoctor(join(__dirname, '../plugins/codex'), env, fake.dir);
    const notice = result.report.checks.find(c => c.group === 'configuration' && c.level === 'info' && c.message.includes(key) && c.message.includes('withdrawn key'));
    expect(notice).toBeDefined();
    expect(result.lines).toContain(`[info] ${notice!.message}`);
    expect(renderDoctor(result.report, true)).toContain(`[info] ${notice!.message}`);
    expect(result.report.checks.some(c => c.group === 'configuration' && c.level === 'ok' && c.message.startsWith('policy: Gate'))).toBe(true);
    expect(loadCodexPolicy(env).gate).not.toHaveProperty(key);
  });
  it.each(['home', 'xdg'])('reports withdrawn Codex Gate keys from the default %s config path', async location => {
    const fake = fixture('codex', [codexModel()]), base = location === 'home' ? join(fake.dir, '.config') : join(fake.dir, 'xdg');
    const dir = join(base, 'jev-gate'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'codex.json'), JSON.stringify({ gate: { workerIsolation: 'worktree', guardAllowTools: [] } }));
    const result = await codexDoctor(join(__dirname, '../plugins/codex'), { ...fake.env, ...(location === 'xdg' ? { XDG_CONFIG_HOME: base } : {}) }, fake.dir);
    expect(result.lines.some(line => line.startsWith('[info]') && line.includes('guardAllowTools is a withdrawn key'))).toBe(true);
    expect(result.lines).toContain('[info] workerIsolation=worktree: workers use a snapshot worktree; integrate their diff before final checks');
    expect(result.lines.some(line => line.includes('workerIsolation') && line.includes('withdrawn key'))).toBe(false);
  });
  it.each(['hooks/register.ts', 'mods/router/hooks/config.ts', 'src/provider-prices-data.ts', 'plugins/evidence/dist/server.mjs'])('rejects a missing declared package dependency: %s', async missing => {
    const dir = temporary(), root = join(dir, 'plugin'); mkdirSync(root);
    for (const file of ['.claude-plugin', 'hooks', 'agents', 'mods', 'src']) cpSync(join(__dirname, '..', file), join(root, file), { recursive: true });
    mkdirSync(join(root, 'dist')); for (const file of ['entry.js', 'hook.js', 'compact-hook.js']) writeFileSync(join(root, 'dist', file), '');
    mkdirSync(join(root, 'plugins/evidence/dist'), { recursive: true });
    writeFileSync(join(root, 'plugins/evidence/dist/server.mjs'), '// Fake packaged entry; Doctor does not execute it.\n');
    const env = { HOME: dir, PATH: '/nonexistent', XDG_STATE_HOME: join(dir, 'state') };
    const before = await claudeDoctor(root, env, dir);
    expect(before.checks.filter(c => c.group === 'package' && c.level === 'fail')).toEqual([]);
    rmSync(join(root, missing));
    const after = await claudeDoctor(root, env, dir);
    expect(after.checks.filter(c => c.group === 'package' && c.level === 'fail').some(c => c.message.includes(missing))).toBe(true);
  });
  it('keeps a timed-out Codex version unknown while independently checking its native catalog', async () => {
    const fake = fixture('codex', [codexModel()], true);
    const report = (await codexDoctor(join(__dirname, '../plugins/codex'), fake.env, fake.dir)).report;
    expect(report.checks.find(c => c.group === 'host')?.level).toBe('warn');
    expect(report.checks.find(c => c.group === 'host')?.message).toContain('unverified');
    expect(report.models?.complete).toBe(true);
    expect(report.models?.compatibility.find(c => c.model === 'gpt-6-luna')?.state).toBe('compatible');
  });
  it.each(['missing-server', 'wrong-command'])('rejects a broken MCP discovery declaration: %s', async broken => {
    const dir = temporary(), root = join(dir, 'plugin'); mkdirSync(root);
    for (const file of ['.claude-plugin', 'hooks', 'agents', 'mods', 'src']) cpSync(join(__dirname, '..', file), join(root, file), { recursive: true });
    mkdirSync(join(root, 'dist')); for (const file of ['entry.js', 'hook.js', 'compact-hook.js']) writeFileSync(join(root, 'dist', file), '');
    mkdirSync(join(root, 'plugins/evidence/dist'), { recursive: true });
    writeFileSync(join(root, 'plugins/evidence/dist/server.mjs'), '// Fake packaged entry; Doctor does not execute it.\n');
    const path = join(root, '.claude-plugin/plugin.json'), manifest = JSON.parse(readFileSync(path, 'utf8'));
    if (broken === 'missing-server') delete manifest.mcpServers.evidence;
    else manifest.mcpServers.evidence.command = 'missing-runtime';
    writeFileSync(path, JSON.stringify(manifest));
    const report = await claudeDoctor(root, { HOME: dir, PATH: '/nonexistent', XDG_STATE_HOME: join(dir, 'state') }, dir);
    expect(report.checks.some(c => c.group === 'package' && c.level === 'fail' && c.message.includes('Plugin MCP'))).toBe(true);
  });
  it('diagnoses invalid explicit keys on both hosts without printing them', async () => {
    const dir = temporary(), env = { HOME: dir, PATH: '/nonexistent', XDG_STATE_HOME: join(dir, 'state'), TYPESAFE_API_KEY: 'bad\nsecret', CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: '0' };
    const claude = await claudeDoctor(join(__dirname, '..'), env, dir);
    const codex = (await codexDoctor(join(__dirname, '../plugins/codex'), env, dir)).report;
    for (const report of [claude, codex]) {
      expect(report.checks.some(c => c.group === 'credentials' && c.level === 'fail' && c.message.includes('invalid format'))).toBe(true);
      expect(JSON.stringify(report)).not.toContain('secret');
    }
    expect(claude.checks.some(c => c.group === 'configuration' && c.level === 'warn' && c.message.includes('Function Hooks explicitly disabled'))).toBe(true);
    for (const [pluginKey, shouldFail] of [['invalid\nsecret', true], ['valid-plugin-secret', false]] as const) {
      const overrides = { ...env, CLAUDE_PLUGIN_OPTION_TYPESAFEAPIKEY: pluginKey };
      const reports = [await claudeDoctor(join(__dirname, '..'), overrides, dir), (await codexDoctor(join(__dirname, '../plugins/codex'), overrides, dir)).report];
      for (const report of reports) {
        expect(report.checks.some(c => c.group === 'credentials' && c.level === 'fail' && c.message.includes('invalid format'))).toBe(shouldFail);
        expect(JSON.stringify(report)).not.toContain('secret');
      }
    }
  });
  it('is reentrant and returns actionable JSON facts without key values or directory creation', async () => {
    const dir = temporary(), env = { HOME: dir, PATH: '/nonexistent', TYPESAFE_API_KEY: 'private-key-do-not-print', JEV_GATE_TRACE_DIR: join(dir, 'traces') };
    const first = await claudeDoctor(join(__dirname, '..'), env, dir), second = await claudeDoctor(join(__dirname, '..'), env, dir);
    expect(second.checks).toHaveLength(first.checks.length); expect(first.counts).toEqual(second.counts);
    expect(JSON.stringify(first)).not.toContain(env.TYPESAFE_API_KEY); expect(renderDoctor(first)).not.toContain(env.TYPESAFE_API_KEY);
    expect(first.checks.filter(c => c.level === 'fail' || c.level === 'warn').every(c => c.action)).toBe(true);
    expect(first.models?.complete).toBe(false);
  });
  it('accepts CRLF and rejects duplicate or false closing delimiters in frontmatter', () => {
    expect(parseFrontmatter('---\r\nname: worker\r\n---\r\n').fields.name).toBe('worker');
    expect(parseFrontmatter('---\nmodel: opus\nmodel: haiku\n---\n').error).toContain('duplicate');
    expect(parseFrontmatter('---\nmodel: opus\n---oops\n').error).toBe('unterminated frontmatter');
  });
  it('rejects a file masquerading as storage and a relative path without mutating either', () => {
    const dir = temporary(), file = join(dir, 'file'); writeFileSync(file, 'unchanged');
    expect(storageIssue(file)).toContain('not a directory'); expect(storageIssue('relative')).toContain('absolute');
    expect(readFileSync(file, 'utf8')).toBe('unchanged');
    expect(storageIssue(join(dir, 'not-created', 'trace'))).toBeNull();
  });
  it('keeps module dependency inspection inside the installed package through symlinked directories', () => {
    const dir = temporary(), root = join(dir, 'plugin'), outside = join(dir, 'workspace'); mkdirSync(root); mkdirSync(outside);
    writeFileSync(join(outside, 'private.ts'), 'export const privateSource = true;');
    symlinkSync(outside, join(root, 'linked'), 'dir');
    writeFileSync(join(root, 'entry.ts'), "import { privateSource } from './linked/private.ts';");
    expect(moduleIssues(root, 'entry.ts')).toEqual(['linked/private.ts: relative module import escapes the plugin']);
  });
});
