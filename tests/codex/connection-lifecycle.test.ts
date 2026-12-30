import { createServer } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { serveConnection } from '../../src/codex/connection.js';
import * as launch from '../../src/codex/launch.js';

it.each(['idle', 'in turn', 'setting changed'] as const)('keeps streams and workers through upgrades and drains a removed installation (%s, #322, #437)', async mode => {
  const root = mkdtempSync(join(tmpdir(), 'jev-lifecycle-'));
  const home = join(root, 'home'); mkdirSync(home);
  mkdirSync(join(root, '.codex-plugin')); writeFileSync(join(root, '.codex-plugin/plugin.json'), '{"version":"1.0.0"}');
  const configPath = join(root, 'config.json'); const pluginPath = join(root, 'plugin.json');
  const original = { model: 'owner-model', model_reasoning_effort: 'high', plugins: { 'jev-gate@fixture': { enabled: true } } };
  writeFileSync(configPath, JSON.stringify(original));
  const plugin = (installed: boolean, localVersion = '1.0.0') => writeFileSync(pluginPath, JSON.stringify({ installed, localVersion }));
  plugin(true);
  writeFileSync(join(root, 'codex'), `#!${process.execPath}
const {createInterface}=require('node:readline');const fs=require('node:fs');
let revision=0;createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);if(m.id===undefined)return;let result={};
 if(m.method==='model/list')result={data:[],nextCursor:null};
 if(m.method==='plugin/installed'){fs.appendFileSync(${JSON.stringify(join(root, 'checks'))},'x');const p=JSON.parse(fs.readFileSync(${JSON.stringify(pluginPath)}));result={marketplaces:[{plugins:[{id:'jev-gate@fixture',name:'jev-gate',enabled:true,...p}]}]};}
 if(m.method==='config/read')result={layers:[{name:{type:'user',file:${JSON.stringify(configPath)}},version:String(revision),config:JSON.parse(fs.readFileSync(${JSON.stringify(configPath)}))}]};
 if(m.method==='config/batchWrite'){const c=JSON.parse(fs.readFileSync(${JSON.stringify(configPath)}));for(const e of m.params.edits){if(e.value===null)delete c[e.keyPath];else c[e.keyPath]=e.value;}revision++;fs.writeFileSync(${JSON.stringify(configPath)},JSON.stringify(c));}
 process.stdout.write(JSON.stringify({id:m.id,result})+'\\n');});
`, { mode: 0o755 });
  let finish: (() => void) | undefined;
  const uploads: string[] = [];
  const upstream = createServer(async (req, res) => {
    let input = ''; for await (const chunk of req) input += String(chunk);
    uploads.push(input);
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"type":"response.created"}\n\n');
    finish = () => res.end('data: {"type":"response.completed"}\n\n');
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
  const start = launch.startCodexSession;
  let session: Awaited<ReturnType<typeof start>> | undefined;
  vi.spyOn(launch, 'startCodexSession').mockImplementation(async o => session = await start(o));
  // Only the service's poll clock is advanced; fake CLI/HTTP I/O remains real.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const service = serveConnection(root, { HOME: home, CODEX_HOME: home, PATH: root, XDG_CONFIG_HOME: join(root, 'private-config'), JEV_CODEX_CONFIG: join(root, 'policy.json'), JEV_CODEX_TRACE_DIR: join(root, 'trace'), JEV_GATE_STATE_DIR: join(root, 'state'), JEV_CODEX_UPSTREAM: `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1` });
  const wait = async (ready: () => boolean) => { const until = performance.now() + 3000; while (!ready() && performance.now() < until) await new Promise(r => setTimeout(r, 5)); expect(ready()).toBe(true); };
  const checks = () => existsSync(join(root, 'checks')) ? readFileSync(join(root, 'checks'), 'utf8').length : 0;
  const poll = async () => { const before = checks(); vi.advanceTimersByTime(5000); await wait(() => checks() > before); await new Promise(r => setTimeout(r, 30)); };
  try {
    await wait(() => existsSync(join(home, 'jev-gate/connection/owner.json')) && readFileSync(configPath, 'utf8').includes('/native/'));
    const state = JSON.parse(readFileSync(join(home, 'jev-gate/connection/owner.json'), 'utf8')) as { port: number; token: string };
    const base = `http://127.0.0.1:${state.port}`;
    const healthy = async () => expect((await fetch(base + '/health', { headers: { authorization: `Bearer ${state.token}` } })).status).toBe(200);
    const response = await fetch(`${base}/native/${state.token}/responses`, { method: 'POST', body: '{}' });
    const text = response.text(); void text.catch(() => undefined);
    const held = vi.spyOn(session!.policy, 'hasActiveWorkers').mockReturnValue(true);
    plugin(true, '1.1.0'); await poll(); await healthy();
    plugin(false); await poll(); await poll(); await healthy();
    finish!(); expect(await text).toContain('response.completed');
    await poll(); await healthy(); // The owned worker remains active between requests.
    held.mockRestore(); plugin(true, '1.1.0'); await poll(); await healthy();
    plugin(false); await poll(); await healthy();
    plugin(true, '1.1.0'); await poll(); await healthy(); // One missing sample is not an uninstall.
    const endpoint = `${base}/native/${state.token}/responses`;
    const auth = { authorization: `Bearer ${state.token}` };
    const send = (body: string) => fetch(endpoint, { method: 'POST', headers: { 'session-id': 's' }, body });
    const config = () => JSON.parse(readFileSync(configPath, 'utf8'));
    if (mode !== 'idle') {
      await session!.policy.externalHook({ hook_event_name: 'SessionStart', session_id: 's', cwd: root, model: 'owner-model' });
      await session!.policy.externalHook({ hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: root, prompt: 'Run a tool.' });
      const first = await send('{}'); finish!(); await first.text();
      // There is no open HTTP request while Codex runs the tool.
      expect((await fetch(base + '/restart', { method: 'POST', headers: auth })).status).toBe(409);
    }
    plugin(false); await poll(); await poll();
    expect(config()).toEqual(original);
    if (mode !== 'idle') {
      const health = async () => (await fetch(base + '/health', { headers: auth })).json();
      expect(await health()).toMatchObject({ ready: false, draining: true });
      const route = vi.spyOn(session!.policy, 'externalRequest');
      const compact = vi.spyOn(session!.policy, 'compactRequest');
      const hook = vi.spyOn(session!.policy, 'externalHook');
      const dispatch = vi.spyOn(session!.policy, 'dispatch');
      expect(await (await fetch(base + '/hook', { method: 'POST', headers: auth, body: '{}' })).json()).toEqual({});
      expect((await fetch(base + '/agent', { method: 'POST', headers: auth, body: '{}' })).status).toBe(503);
      expect(hook).not.toHaveBeenCalled(); expect(dispatch).not.toHaveBeenCalled();
      vi.setSystemTime(Date.now() + 39 * 60_000); await poll();
      const raw = '{  "model" : "owner-model", "input": [] }';
      const next = await send(raw); finish!(); expect(await next.text()).toContain('response.completed');
      expect(uploads).toEqual(['{}', '{}', raw]);
      expect(route).not.toHaveBeenCalled(); expect(compact).not.toHaveBeenCalled();
      vi.setSystemTime(Date.now() + 39 * 60_000); await poll(); await healthy();
      if (mode === 'setting changed') writeFileSync(configPath, JSON.stringify({ ...original, openai_base_url: 'https://owner.example' }));
      plugin(true); await poll();
      if (mode === 'in turn') {
        expect(config().openai_base_url).toBe(endpoint.slice(0, -'/responses'.length));
        expect(await health()).toMatchObject({ ready: true });
        // The helper missed hooks while disabled. Never select using the old prompt.
        const unbound = await send(raw); finish!(); await unbound.text();
        expect(route).not.toHaveBeenCalled(); expect(compact).not.toHaveBeenCalled();
        expect(uploads.at(-1)).toBe(raw);
        await session!.policy.externalHook({ hook_event_name: 'SessionStart', session_id: 's', cwd: root, model: 'owner-model' });
        await session!.policy.externalHook({ hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: root, prompt: 'Continue.' });
        const resumed = await send('{}'); finish!(); await resumed.text();
        expect(route).toHaveBeenCalledTimes(1);
      } else {
        expect(config().openai_base_url).toBe('https://owner.example');
        expect(await health()).toMatchObject({ ready: false });
      }
      plugin(false); await poll(); await poll();
      vi.setSystemTime(Date.now() + 61 * 60_000); await poll();
    }
    await service;
    expect(config()).toEqual(mode === 'setting changed' ? { ...original, openai_base_url: 'https://owner.example' } : original);
  } finally {
    finish?.(); await session?.close(); await service;
    vi.useRealTimers(); vi.restoreAllMocks(); upstream.closeAllConnections(); await new Promise<void>(r => upstream.close(() => r()));
    rmSync(root, { recursive: true, force: true });
  }
});
