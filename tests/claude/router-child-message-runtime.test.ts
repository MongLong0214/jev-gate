import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// A message sent to a finished subagent starts a new run of it, on the session's own effort unless the Router assesses it.
describe.skipIf(process.env['JEV_CLAUDE_E2E'] !== '1')('Claude Router later runs of a subagent', () => {
  it('assesses a message sent to a finished subagent and runs it at that effort, in its own process and in a later one', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'jev-router-child-message-'));
    const home = join(temp, 'home'); const config = join(home, '.claude'); const cwd = join(temp, 'project'); const trace = join(temp, 'trace');
    mkdirSync(config, { recursive: true }); mkdirSync(cwd); mkdirSync(trace, { mode: 0o700 });
    let rootStep = 0, message = 0, resumed = false;
    const tasks: Array<{ text: string; source?: string; original_contract?: string }> = [];
    const childEfforts: string[] = [];
    const api = createServer(async (req, res) => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      let bytes = Buffer.concat(chunks); if (req.headers['content-encoding'] === 'gzip') bytes = gunzipSync(bytes);
      const body = JSON.parse(bytes.toString() || '{}');
      if (req.url === '/jev') {
        tasks.push(body.state.task);
        const answers = Object.fromEntries(Object.entries(body.questions as Record<string, { type: string; criteria: string[] | Record<string, string> }>).map(([name, q]) => {
          if (q.type === 'noul') return [name, { type: 'noul', noul: .1 }];
          if (q.type === 'choice') { const keys = Object.keys(q.criteria); return [name, { type: 'choice', choice: keys[0], confidence: .99, probabilities: Object.fromEntries(keys.map((k, i) => [k, i === 0 ? .99 : .01 / (keys.length - 1)])) }]; }
          return [name, { type: 'score', probabilities: Object.fromEntries((q.criteria as string[]).map((_, i) => [i, i === 0 ? 1 : 0])) }];
        }));
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ model: body.model, answers, usage: { input_tokens: 30, output_tokens: 10 } })); return;
      }
      if (req.url?.includes('count_tokens')) { res.setHeader('content-type', 'application/json'); res.end('{"input_tokens":100}'); return; }
      if (!req.url?.includes('/v1/messages')) { res.setHeader('content-type', 'application/json'); res.end('{}'); return; }
      const all = JSON.stringify(body.messages ?? []);
      const isRoot = all.includes('ROOT-PROMPT');
      let tool: { name: string; input: object } | null = null;
      if (isRoot) {
        rootStep++;
        if (rootStep === 1) tool = { name: 'Agent', input: { description: 'list files', subagent_type: 'general-purpose', prompt: 'CHILD-CONTRACT: list the files.', run_in_background: false } };
        if (rootStep === 2) tool = { name: 'SendMessage', input: { to: /agentId: ([a-z0-9-]+)/i.exec(all.replaceAll('\\n', '\n'))?.[1] ?? 'unknown', message: 'CHILD-LATER: rename the helper.', summary: 'rename' } };
        if (all.includes('ROOT-RESUMED') && !resumed) { resumed = true; rootStep = 5; tool = { name: 'SendMessage', input: { to: /agentId: ([a-z0-9-]+)/i.exec(all.replaceAll('\\n', '\n'))?.[1] ?? 'unknown', message: 'CHILD-RESUMED: update the docs.', summary: 'docs' } }; }
        // The message runs the child beside the root, which stays up long enough for that run to end.
        if (rootStep === 3 || rootStep === 6) tool = { name: 'Bash', input: { command: 'sleep 4', description: 'wait' } };
      } else if (all.includes('CHILD-CONTRACT')) childEfforts.push(body.output_config?.effort);
      res.setHeader('content-type', 'text/event-stream');
      const event = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      event('message_start', { type: 'message_start', message: { id: `msg_${++message}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 0 } } });
      event('content_block_start', { type: 'content_block_start', index: 0, content_block: tool ? { type: 'tool_use', id: `toolu_${message}`, name: tool.name, input: {} } : { type: 'text', text: '' } });
      event('content_block_delta', { type: 'content_block_delta', index: 0, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) } : { type: 'text_delta', text: 'Done.' } });
      event('content_block_stop', { type: 'content_block_stop', index: 0 });
      event('message_delta', { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } });
      event('message_stop', { type: 'message_stop' }); res.end();
    });
    try {
      await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve));
      const url = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
      const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE_|ANTHROPIC_|TYPESAFE_|JEV_|XDG_)/.test(name)));
      Object.assign(env, { HOME: home, CLAUDE_CONFIG_DIR: config, XDG_CONFIG_HOME: join(home, '.config'), ANTHROPIC_API_KEY: 'fake-native-key', ANTHROPIC_BASE_URL: url, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: '1',
        TYPESAFE_API_KEY: 'fake-local-jev-key', JEV_GATE_MODE: 'off', JEV_DASHBOARD_NO_OPEN: '1', JEV_GATE_ONBOARDING: '0', JEV_GATE_TRACE_DIR: trace });
      const root = join(__dirname, '../..'); const plugin = join(temp, 'plugin'); mkdirSync(plugin);
      const packed = spawnSync(process.execPath, [join(root, 'scripts/pack.mjs'), temp], { encoding: 'utf8' }); expect(packed.status, packed.stderr).toBe(0);
      const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
      expect(spawnSync('unzip', ['-q', join(temp, `jev-gate-${version}.zip`), '-d', plugin]).status).toBe(0);
      const client = join(plugin, 'mods/router/hooks/client.ts'); writeFileSync(client, readFileSync(client, 'utf8').replace('https://api.typesafe.ai/v1/systemone', `${url}/jev`));
      writeFileSync(join(config, 'settings.json'), JSON.stringify({ pluginConfigs: { 'jev-gate@inline': { options: { routerEnabled: true, routeMainModel: false, routeMainEffort: false } } } }));
      const session = '4f2c1f0e-6f1b-4d55-9a53-0c1f4b7a2d10';
      const claude = (...args: string[]) => new Promise<{ code: number | null; output: string }>((resolve, reject) => {
        const child = spawn('claude', [...args.slice(0, -1), '--plugin-dir', plugin, '--strict-mcp-config', '--model', 'claude-opus-5-6', '--effort', 'xhigh', '--max-turns', '8', '--allowedTools', 'Bash,Agent,SendMessage', '-p', '--', args.at(-1)!], { cwd, env });
        child.stdin.end(); let output = '';
        child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
        const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
        child.on('error', error => { clearTimeout(timer); reject(error); });
        child.on('close', code => { clearTimeout(timer); resolve({ code, output }); });
      });
      const run = await claude('--session-id', session, 'ROOT-PROMPT go');
      expect(run.code, run.output).toBe(0);
      const later = await claude('--resume', session, 'ROOT-RESUMED go');
      expect(later.code, later.output).toBe(0);
      const records = readdirSync(trace).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(trace, f), 'utf8'))).filter(r => r.phase === 'mod_router').sort((a, b) => a.written_at.localeCompare(b.written_at));
      const diagnostic = JSON.stringify({ tasks, childEfforts, records });
      expect(tasks.map(t => t.source), diagnostic).toEqual(['child_contract', 'message_to_subagent', 'message_to_subagent']);
      expect(tasks[1], diagnostic).toMatchObject({ text: expect.stringContaining('CHILD-LATER: rename the helper.'), original_contract: 'CHILD-CONTRACT: list the files.' });
      // The later process never saw the contract, nor the effort the conversation is cached at: it holds the one it arrived with.
      expect(tasks[2], diagnostic).toMatchObject({ text: expect.stringContaining('CHILD-RESUMED: update the docs.') });
      expect(tasks[2], diagnostic).not.toHaveProperty('original_contract');
      expect(childEfforts, diagnostic).toEqual(['low', 'low', 'xhigh']);
      expect(records, diagnostic).toContainEqual(expect.objectContaining({ event: 'child_route', index: 0, later_run: true, sent: true, patch: expect.objectContaining({ effort: 'low' }) }));
    } finally {
      api.closeAllConnections(); await new Promise<void>(resolve => api.close(() => resolve()));
      rmSync(temp, { recursive: true, force: true });
    }
  }, 120_000);
});
