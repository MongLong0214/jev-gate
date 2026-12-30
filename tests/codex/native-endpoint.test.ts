import { createServer, request } from 'node:http';
import { createHash } from 'node:crypto';
import * as zlib from 'node:zlib';
import { mkdtempSync, writeFileSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { startCodexSession } from '../../src/codex/launch.js';
import { InterruptedPolicy } from '../../src/codex/policy.js';
import type { Obj } from '../../src/codex/source.js';

it.for(['length', 'chunked', 'zstd', 'unknown encoding', 'invalid zstd', 'invalid json', 'failed transform'] as const)('delivers uninspected Codex uploads exactly once (%s, #437)', async (mode, ctx) => {
  if (mode === 'zstd' && !zlib.zstdCompressSync) ctx.skip('Host Node lacks zstd');
  const root = mkdtempSync(join(tmpdir(), 'jev-native-large-'));
  writeFileSync(join(root, 'codex'), `#!${process.execPath}\nimport {createInterface} from 'node:readline';createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({id:m.id,result:m.method==='model/list'?{data:[],nextCursor:null}:{}})+'\\n');});\n`, { mode: 0o755 });
  writeFileSync(join(root, 'policy.json'), '{}');
  const forwarded: Array<{ url?: string | undefined; hash: string; encoding?: string | undefined; auth?: string | undefined }> = [];
  const upstream = createServer(async (req, res) => {
    const hash = createHash('sha256');
    for await (const chunk of req) hash.update(chunk);
    forwarded.push({ url: req.url, hash: hash.digest('hex'), encoding: req.headers['content-encoding'], auth: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"type":"response.completed","response":{"status":"completed","model":"native","usage":{"input_tokens":42,"input_tokens_details":{"cached_tokens":10,"cache_write_tokens":2},"output_tokens":2}}}\n\n');
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
  const session = await startCodexSession({ cwd: root, env: { HOME: root, PATH: root, JEV_CODEX_CONFIG: join(root, 'policy.json'), JEV_GATE_STATE_DIR: join(root, 'state'), JEV_CODEX_TRACE_DIR: join(root, 'trace'), JEV_CODEX_UPSTREAM: `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1` }, connection: { token: 'a'.repeat(64), port: 0 } });
  try {
    await session.policy.externalHook({ hook_event_name: 'SessionStart', session_id: 's', cwd: root, model: 'native' });
    await session.policy.externalHook({ hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: root, turn_id: 'p', prompt: 'Check this fixture.' });
    const router = vi.spyOn(session.policy, 'externalRequest');
    if (mode === 'failed transform') router.mockRejectedValueOnce(new Error('PRIVATE failure'));
    const compact = vi.spyOn(session.policy, 'compactRequest');
    const submitted = vi.spyOn(session.policy, 'observeRequest');
    const observed = vi.spyOn(session.policy, 'observeUsage');
    const large = ['length', 'chunked', 'zstd'].includes(mode);
    const original = large ? Buffer.concat([Buffer.from('{"model":"native","input":[{"type":"input_image","image_url":"data:image/png;base64,'), Buffer.alloc(33 * 1024 * 1024, 'A'), Buffer.from('"}]}')])
      : Buffer.from(mode === 'invalid json' ? 'PRIVATE {' : '{ "model" : "native", "input": [], "value": "PRIVATE" }');
    const wire = mode === 'zstd' ? zlib.zstdCompressSync(original) : original;
    const encoding = mode === 'zstd' || mode === 'invalid zstd' ? 'zstd' : mode === 'unknown encoding' ? 'future' : undefined;
    const path = mode === 'chunked' ? '/responses/compact?test=1' : '/responses?test=1';
    const url = session.url.replace('ws:', 'http:') + `/native/${session.token}`;
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(url + path, { method: 'POST', headers: {
        authorization: 'Bearer native-test', 'session-id': 's', ...(encoding ? { 'content-encoding': encoding } : {}),
        ...(mode === 'chunked' ? {} : { 'content-length': wire.length }),
      } }, res => { res.resume(); res.once('end', () => resolve(res.statusCode)); });
      req.once('error', reject);
      if (mode === 'chunked') req.write(wire.subarray(0, -4096));
      req.end(mode === 'chunked' ? wire.subarray(-4096) : wire);
    });
    expect(status).toBe(200);
    expect(forwarded).toEqual([{ url: '/v1' + path, hash: createHash('sha256').update(wire).digest('hex'), encoding, auth: 'Bearer native-test' }]);
    expect(router).toHaveBeenCalledTimes(mode === 'failed transform' ? 1 : 0); router.mockClear();
    expect(compact).not.toHaveBeenCalled();
    expect(submitted).not.toHaveBeenCalled();
    if (mode !== 'chunked') await vi.waitFor(() => expect(observed).toHaveBeenCalledTimes(1));
    const rows = readdirSync(join(root, 'trace')).map(file => JSON.parse(readFileSync(join(root, 'trace', file), 'utf8')) as Obj);
    const find = (phase: string) => rows.find(r => r['phase'] === phase);
    expect(JSON.stringify(rows)).not.toMatch(/PRIVATE|data:image|Bearer native-test/);
    expect(find('codex_route_applied')).toBeUndefined();
    if (mode === 'chunked') {
      const receipt = rows.find(r => r['phase'] === 'codex_compact' && r['stage'] === 'prepared');
      expect(receipt).toMatchObject({ applied: false, path: 'native', request_id: expect.any(String), reason: 'request_inspection_limit' });
      expect(rows.find(r => r['phase'] === 'codex_compact' && r['stage'] === 'result')).toMatchObject({
        request_id: receipt?.['request_id'], outcome: 'completed', usage: { input: 30, read: 10, write: 2, output: 2 }, total_token_saving: 'unmeasured',
      });
      expect(find('codex_model_request')).toBeUndefined();
    } else {
      const reason = large ? 'request_inspection_limit' : mode === 'failed transform' ? 'request_transform_failed' : 'request_unreadable';
      const requestId = observed.mock.calls[0]?.[2]?.requestId;
      expect(requestId).toEqual(expect.any(String));
      expect(find('codex_router_skipped')).toMatchObject({ request_id: requestId, reason, applied: false });
      expect(find('codex_router_skipped')?.['known_not_sent']).toBe(mode === 'failed transform' ? undefined : true);
      expect(find('codex_model_request')).toMatchObject({ request_id: requestId, submitted_model: null, submitted_effort: null });
      expect(find('codex_router_response')).toMatchObject({ request_id: requestId, reason: 'request_uninspected', observed_model: 'native', provider_input_tokens: 42 });
    }
    const small = Buffer.from('{ "model" : "native", "input": [] }');
    const followUp = mode === 'zstd' ? zlib.zstdCompressSync(small) : small;
    const next = await fetch(url + '/responses', { method: 'POST', headers: { 'session-id': 's', ...(mode === 'zstd' ? { 'content-encoding': 'zstd' } : {}) }, body: followUp });
    expect(next.status).toBe(200); await next.text();
    expect(router).toHaveBeenCalledTimes(1);
    expect(submitted).toHaveBeenCalledTimes(1);
    expect(forwarded).toHaveLength(2);
    expect(forwarded[1]).toMatchObject({ hash: createHash('sha256').update(followUp).digest('hex'), encoding: mode === 'zstd' ? 'zstd' : undefined });
    if (mode === 'failed transform') {
      router.mockRejectedValueOnce(new InterruptedPolicy());
      const interrupted = await fetch(url + '/responses', { method: 'POST', headers: { 'session-id': 's' }, body: '{}' });
      expect(interrupted.status).toBe(409);
      expect(forwarded).toHaveLength(2);
    }
  } finally { await session.close(); upstream.closeAllConnections(); await new Promise<void>(r => upstream.close(() => r())); rmSync(root, { recursive: true, force: true }); }
});

it('forwards execution guidance only for a changed full-context pair and preserves native compact and incremental requests', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jev-routed-execution-'));
  writeFileSync(join(root, 'codex'), `#!${process.execPath}\nimport {createInterface} from 'node:readline';createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({id:m.id,result:m.method==='model/list'?{data:[],nextCursor:null}:{}})+'\\n');});\n`, { mode: 0o755 });
  writeFileSync(join(root, 'policy.json'), '{}');
  const forwarded: Obj[] = [];
  const upstream = createServer(async (req, res) => {
    let raw = ''; for await (const b of req) raw += String(b); forwarded.push(JSON.parse(raw));
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"status":"completed"}');
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
  const session = await startCodexSession({ cwd: root, env: { HOME: root, PATH: root, JEV_CODEX_CONFIG: join(root, 'policy.json'), JEV_GATE_STATE_DIR: join(root, 'state'), JEV_CODEX_TRACE_DIR: join(root, 'trace'), JEV_CODEX_UPSTREAM: `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1` }, connection: { token: 'a'.repeat(64), port: 0 } });
  try {
    vi.spyOn(session.policy, 'requestSession').mockReturnValue('native-session');
    const submitted = vi.spyOn(session.policy, 'observeRequest');
    const router = vi.spyOn(session.policy, 'externalRequest').mockImplementation(async (_id, request) => ({ request: request['pinned'] ? request : { ...request, model: 'selected' } }));
    const original: Obj = { model: 'native', reasoning: { effort: 'high' }, input: [
      { type: 'additional_tools', role: 'developer', tools: [{ type: 'function', name: 'native_tool' }] },
      { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Native permissions.' }] },
      { type: 'reasoning', encrypted_content: 'opaque-native-checkpoint' },
      { type: 'function_call_output', call_id: 'native-call', output: 'Keep exact output.' },
    ], prompt_cache_key: 'native-cache', metadata: { owner: true } };
    const cases = [original, { ...original, instructions: 'Native full instructions.' }, { ...original, previous_response_id: 'native-state' }, { ...original, pinned: true }, original, original];
    for (const [i, input] of cases.entries()) {
      const url = session.url.replace('ws:', 'http:') + `/native/${session.token}/responses${i === 4 ? '/compact' : ''}`;
      const response = await fetch(url, { method: 'POST', headers: i === 5 ? { 'x-codex-turn-metadata': '{"request_kind":"compaction"}' } : {}, body: JSON.stringify(input) });
      expect(response.status).toBe(200); await response.text();
    }
    expect(router).toHaveBeenCalledTimes(4);
    expect(submitted.mock.calls[0]?.[3]).toEqual({ ...original, model: 'selected' });
    const lite = forwarded[0]!; expect(lite['model']).toBe('selected');
    expect((lite['input'] as Obj[]).slice(0, -1)).toEqual(original['input']);
    expect((lite['input'] as Obj[]).at(-1)).toMatchObject({ role: 'developer', content: [{ text: expect.stringContaining('required verification remain authoritative') }] });
    expect({ ...lite, input: original['input'] }).toEqual({ ...original, model: 'selected' });
    expect(forwarded[1]).toEqual({ ...cases[1], model: 'selected', input: lite['input'] });
    expect(submitted.mock.calls[0]?.[4]).toMatchObject({ native: original, guidance: true });
    expect(lite).not.toHaveProperty('prompt_cache_options');
    expect(forwarded.slice(2)).toEqual([{ ...cases[2], model: 'selected' }, cases[3], original, original]);
  } finally { await session.close(); upstream.closeAllConnections(); await new Promise<void>(r => upstream.close(() => r())); rmSync(root, { recursive: true, force: true }); }
});

it('authenticates the built-in endpoint, preserves native auth, selects SSE before inference and defers busy updates', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jev-endpoint-'));
  writeFileSync(join(root, 'codex'), `#!${process.execPath}\nimport {createInterface} from 'node:readline';createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({id:m.id,result:m.method==='model/list'?{data:[],nextCursor:null}:{}})+'\\n');});\n`, { mode: 0o755 });
  writeFileSync(join(root, 'policy.json'), '{}');
  const forwarded: Array<{ path: string | undefined; auth: string | undefined; privateHeader: unknown; body: string }> = [];
  let arrived!: () => void; const receiving = new Promise<void>(r => { arrived = r; });
  let finish!: () => void;
  const upstream = createServer(async (req, res) => {
    let body = ''; for await (const b of req) body += String(b);
    forwarded.push({ path: req.url, auth: req.headers.authorization, privateHeader: req.headers['x-jev-gate-session'], body });
    if (req.url === '/v1/models') { res.end('{"models":[]}'); return; }
    finish = () => res.end('data: {"type":"response.completed"}\n\n');
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); arrived();
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
  const restart = vi.fn();
  const session = await startCodexSession({ cwd: root, env: { HOME: root, PATH: root, JEV_CODEX_CONFIG: join(root, 'policy.json'), JEV_GATE_STATE_DIR: join(root, 'state'), JEV_CODEX_TRACE_DIR: join(root, 'trace'), JEV_CODEX_UPSTREAM: `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1` }, connection: { token: 'a'.repeat(64), port: 0, restart } });
  const base = session.url.replace('ws:', 'http:'); const endpoint = `${base}/native/${session.token}`;
  const restartRequest = () => fetch(base + '/restart', { method: 'POST', headers: { authorization: `Bearer ${session.token}` } });
  try {
    for (const url of [base + '/responses', base + '/native/' + 'b'.repeat(64) + '/responses', endpoint + 'x/responses']) expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(401);
    expect(forwarded).toEqual([]);
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(endpoint + '/responses', { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': Buffer.alloc(16).toString('base64'), 'sec-websocket-version': '13' } }, res => { res.resume(); resolve(res.statusCode!); });
      req.on('error', reject); req.end();
    });
    expect(status).toBe(426); expect(forwarded).toEqual([]); // No prewarm or paid inference reaches upstream.
    expect(await (await fetch(endpoint + '/models', { headers: { authorization: 'Bearer native-account-token' } })).text()).toBe('{"models":[]}');
    const raw = '{"model":"owner-model","input":[],"owner_field":"preserve"}';
    const response = fetch(endpoint + '/responses', { method: 'POST', headers: { authorization: 'Bearer native-account-token' }, body: raw });
    await receiving;
    expect((await restartRequest()).status).toBe(409); expect(restart).not.toHaveBeenCalled();
    const beforeClose = vi.fn(async () => undefined);
    expect(await session.retire(beforeClose)).toBe(false); expect(beforeClose).not.toHaveBeenCalled();
    finish(); expect(await (await response).text()).toContain('response.completed');
    expect(forwarded).toEqual([{ path: '/v1/models', auth: 'Bearer native-account-token', privateHeader: undefined, body: '' }, { path: '/v1/responses', auth: 'Bearer native-account-token', privateHeader: undefined, body: raw }]);
    const busy = vi.spyOn(session.policy, 'hasActiveWorkers').mockReturnValue(true);
    expect((await restartRequest()).status).toBe(409);
    expect(await session.retire(beforeClose)).toBe(false); expect(beforeClose).not.toHaveBeenCalled(); busy.mockRestore();
    let release!: () => void;
    const restoring = new Promise<void>(r => { release = r; });
    const retired = session.retire(async () => { await restoring; throw new Error('revision changed'); });
    const rejected = expect(retired).rejects.toThrow('revision changed');
    expect((await fetch(endpoint + '/models')).status).toBe(503);
    expect((await restartRequest()).status).toBe(409);
    release(); await rejected;
    expect((await fetch(endpoint + '/models')).status).toBe(200); // Failed config restoration reopens serving.
    expect((await restartRequest()).status).toBe(204); await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
  } finally { finish?.(); await session.close(); upstream.closeAllConnections(); await new Promise<void>(r => upstream.close(() => r())); rmSync(root, { recursive: true, force: true }); }
});

it.each([false, true])('survives an upstream connection reset before headers or during SSE without replaying inference (native compact=%s)', async nativeCompact => {
  const root = mkdtempSync(join(tmpdir(), 'jev-reset-'));
  writeFileSync(join(root, 'codex'), `#!${process.execPath}\nimport {createInterface} from 'node:readline';createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({id:m.id,result:m.method==='model/list'?{data:[],nextCursor:null}:{}})+'\\n');});\n`, { mode: 0o755 });
  writeFileSync(join(root, 'policy.json'), '{}');
  let sent = 0; let abort: (() => void) | undefined;
  const upstream = createServer(async (req, res) => {
    for await (const _ of req) { /* Consume the body. */ }
    sent++;
    if (sent === 1) { req.socket.destroy(); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (sent === 2) { res.write('data: {"type":"response.created"}\n\n'); abort = () => res.destroy(); return; }
    res.end('data: {"type":"response.completed","response":{"status":"completed"}}\n\n');
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
  const session = await startCodexSession({ cwd: root, env: { HOME: root, PATH: root, JEV_CODEX_CONFIG: join(root, 'policy.json'), JEV_GATE_STATE_DIR: join(root, 'state'), JEV_CODEX_TRACE_DIR: join(root, 'trace'), JEV_CODEX_UPSTREAM: `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1` }, connection: { token: 'a'.repeat(64), port: 0 } });
  const base = session.url.replace('ws:', 'http:'); const endpoint = `${base}/native/${session.token}/responses`;
  try {
    await session.policy.externalHook({ hook_event_name: 'SessionStart', session_id: 's', cwd: root, model: 'gpt-6.1-sol' });
    await session.policy.externalHook({ hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: root, turn_id: 'p', prompt: 'Preserve the parser contract.' });
    const compact = vi.spyOn(session.policy, 'recordCompact');
    const failure = vi.spyOn(session.policy, 'observeRequestFailure');
    const headers = { 'session-id': 's', 'x-codex-turn-metadata': JSON.stringify({ session_id: 's', ...(nativeCompact ? { request_kind: 'compaction' } : {}) }) };
    const first = await fetch(endpoint, { method: 'POST', body: '{}', headers }); expect(first.status).toBe(502); await first.text();
    const response = await fetch(endpoint, { method: 'POST', body: '{}', headers });
    const failed = expect(response.text()).rejects.toThrow(); abort!(); await failed;
    expect(sent).toBe(2); // Native caller decides whether to retry; the gateway never replays.
    expect((await fetch(base + '/health', { headers: { authorization: `Bearer ${session.token}` } })).status).toBe(200);
    expect(await (await fetch(endpoint, { method: 'POST', body: '{}', headers })).text()).toContain('response.completed');
    expect(sent).toBe(3);
    if (nativeCompact) {
      await vi.waitFor(() => expect(compact.mock.calls.filter(c => c[2] === 'result')).toHaveLength(3));
      expect(compact.mock.calls.filter(c => c[2] === 'result').map(c => c[3].outcome)).toEqual(['failed', 'failed', 'completed']);
    } else {
      expect(failure).toHaveBeenCalledTimes(2);
      expect(failure.mock.calls.map(c => c[2])).toEqual([
        { stage: 'connect', elapsed_ms: expect.any(Number) },
        { stage: 'stream', elapsed_ms: expect.any(Number), status: 200 },
      ]);
    }
  } finally { abort?.(); await session.close(); upstream.closeAllConnections(); await new Promise<void>(r => upstream.close(() => r())); rmSync(root, { recursive: true, force: true }); }
});

it.each(['during_upload', 'upload_rejected', 'before_headers', 'during_stream', 'completed_gzip', 'duplicate_completed', 'failed_sse', 'incomplete_sse', 'http_error', 'clean_eof', 'clean_eof_gzip'])('settles an exact native model request on %s without replay or invented usage (#396, #397, #404, #437)', async scenario => {
  const root = mkdtempSync(join(tmpdir(), 'jev-request-terminal-'));
  writeFileSync(join(root, 'codex'), `#!${process.execPath}\nimport {createInterface} from 'node:readline';createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({id:m.id,result:m.method==='model/list'?{data:[],nextCursor:null}:{}})+'\\n');});\n`, { mode: 0o755 });
  writeFileSync(join(root, 'policy.json'), '{}');
  let arrived!: () => void; const receiving = new Promise<void>(r => { arrived = r; }); let sent = 0;
  const value = { id: 'response-1', model: 'gpt-6.1-sol', status: scenario === 'failed_sse' ? 'failed' : scenario === 'incomplete_sse' ? 'incomplete' : 'completed', usage: { input_tokens: 42, output_tokens: 2 } };
  const upstream = createServer(async (req, res) => {
    if (scenario === 'during_upload' || scenario === 'upload_rejected') {
      sent++; req.once('data', () => {
        arrived();
        if (scenario === 'upload_rejected') { res.writeHead(413); res.end('native limit'); }
      });
      return;
    }
    for await (const _ of req) { /* The fixture never forwards a real prompt. */ }
    sent++;
    if (scenario === 'before_headers') { arrived(); return; }
    if (scenario === 'http_error') { res.writeHead(503); res.end('PRIVATE upstream error'); arrived(); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream', ...(scenario.endsWith('_gzip') ? { 'content-encoding': 'gzip' } : {}) });
    if (scenario === 'during_stream') { res.write('data: {"type":"response.created"}\n\n'); arrived(); return; }
    const bytes = Buffer.from(`data: ${JSON.stringify(scenario.startsWith('clean_eof') ? { type: 'response.created', response: { id: value.id, status: 'in_progress' } } : { type: `response.${value.status}`, response: value })}\n\n`);
    res.end(scenario.endsWith('_gzip') ? zlib.gzipSync(bytes) : scenario === 'duplicate_completed' ? Buffer.concat([bytes, bytes]) : bytes); arrived();
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
  const session = await startCodexSession({ cwd: root, env: { HOME: root, PATH: root, JEV_CODEX_CONFIG: join(root, 'policy.json'), JEV_GATE_STATE_DIR: join(root, 'state'), JEV_CODEX_TRACE_DIR: join(root, 'trace'), JEV_CODEX_UPSTREAM: `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1` }, connection: { token: 'a'.repeat(64), port: 0 } });
  try {
    await session.policy.externalHook({ hook_event_name: 'SessionStart', session_id: 's', cwd: root, model: 'gpt-6.1-sol' });
    await session.policy.externalHook({ hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: root, turn_id: 'p', prompt: 'Preserve the parser contract.' });
    const cancelled = vi.spyOn(session.policy, 'observeRequestCancellation'), failed = vi.spyOn(session.policy, 'observeRequestFailure'), observed = vi.spyOn(session.policy, 'observeUsage');
    const endpoint = `${session.url.replace('ws:', 'http:')}/native/${session.token}/responses`;
    const headers = { 'session-id': 's', 'x-codex-turn-metadata': '{"session_id":"s"}' };
    if (scenario === 'during_upload' || scenario === 'upload_rejected') {
      // No second chunk until upstream has seen the first. Buffering here would hang the test.
      const client = request(endpoint, { method: 'POST', headers: { ...headers, 'content-length': 34 * 1024 * 1024 } });
      client.on('error', () => undefined);
      const response = new Promise<number | undefined>(resolve => client.once('response', res => { res.resume(); res.once('end', () => resolve(res.statusCode)); }));
      client.write('first bytes'); await receiving;
      if (scenario === 'during_upload') {
        client.destroy();
        await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1));
        expect(failed).not.toHaveBeenCalled();
      } else {
        expect(await response).toBe(413); client.destroy();
        expect(failed.mock.calls[0]?.[2]).toMatchObject({ stage: 'http', status: 413 });
        expect(failed).toHaveBeenCalledTimes(1); expect(cancelled).not.toHaveBeenCalled();
      }
      expect(observed).not.toHaveBeenCalled();
    } else if (scenario === 'before_headers' || scenario === 'during_stream') {
      const client = request(endpoint, { method: 'POST', headers }, res => res.resume()); client.on('error', () => undefined); client.end('{}');
      await receiving; client.destroy();
      await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1));
      expect(cancelled.mock.calls[0]?.[1]).toMatchObject({ requestId: expect.any(String), prompt: 'p' });
      expect(failed).not.toHaveBeenCalled(); expect(observed).not.toHaveBeenCalled();
    } else if (scenario === 'http_error') {
      const response = await fetch(endpoint, { method: 'POST', headers, body: '{}' });
      expect(response.status).toBe(503); expect(await response.text()).toBe('PRIVATE upstream error');
      expect(observed).not.toHaveBeenCalled(); expect(cancelled).not.toHaveBeenCalled();
      expect(failed).toHaveBeenCalledTimes(1);
      expect(failed.mock.calls[0]?.[2]).toEqual({ stage: 'http', status: 503, elapsed_ms: expect.any(Number) });
    } else if (scenario.startsWith('clean_eof')) {
      const response = await fetch(endpoint, { method: 'POST', headers, body: '{}' });
      expect(response.status).toBe(200); expect(await response.text()).toContain('response.created');
      await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
      expect(failed.mock.calls[0]?.[1]).toMatchObject({ requestId: expect.any(String), prompt: 'p' });
      expect(failed.mock.calls[0]?.[2]).toEqual({ stage: 'eof', status: 200, elapsed_ms: expect.any(Number) });
      expect(observed).not.toHaveBeenCalled(); expect(cancelled).not.toHaveBeenCalled();
      const rows = readdirSync(join(root, 'trace')).map(file => JSON.parse(readFileSync(join(root, 'trace', file), 'utf8')) as Obj).filter(row => row['phase'] === 'codex_model_failure');
      expect(rows).toEqual([expect.objectContaining({ request_id: failed.mock.calls[0]?.[1]?.requestId, reason: 'response_terminal_not_observed', failure_stage: 'eof', http_status: 200, usage: null })]);
    } else {
      const response = await fetch(endpoint, { method: 'POST', headers, body: '{}' });
      expect(await response.text()).toContain(`response.${value.status}`);
      await vi.waitFor(() => expect(observed).toHaveBeenCalledTimes(1));
      expect(observed.mock.calls[0]?.[1]).toEqual(value);
      expect(cancelled).not.toHaveBeenCalled(); expect(failed).toHaveBeenCalledTimes(['completed_gzip', 'duplicate_completed'].includes(scenario) ? 0 : 1);
      if (scenario.endsWith('_sse')) expect(failed.mock.calls[0]?.[2]).toEqual({ stage: 'sse', status: 200, elapsed_ms: expect.any(Number) });
    }
    expect(sent).toBe(1);
  } finally { await session.close(); upstream.closeAllConnections(); await new Promise<void>(r => upstream.close(() => r())); rmSync(root, { recursive: true, force: true }); }
});
