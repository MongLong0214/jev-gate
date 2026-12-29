import { chmodSync, mkdtempSync, statSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { replayEffort, requestedUpdateEffort, routableUpdate } from '../../src/codex/effort-update.js';
import { wireSource } from '../../src/codex/wire.js';
import { requestChange } from '../../src/codex/cache-reuse.js';

const roots: string[] = [];
const state = () => { const dir = mkdtempSync(join(tmpdir(), 'effort-')); roots.push(dir); return dir; };
afterEach(() => roots.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));
const update = (effort: string) => ({ type: 'configuration_update', reasoning: { effort } });
const user = { type: 'message', role: 'user', content: 'private task' };
const high = update('high'), low = update('low');
const request = { model: 'gpt-6.2-sol', reasoning: { effort: 'high', summary: 'auto' }, input: [high, user] };

describe('native effort history #433', () => {
  it('preserves offsets across retries, tool continuations, helper restarts and resumed native edits', () => {
    const root = state();
    const first = replayEffort(root, 'session', request, 'low');
    expect(first).toEqual({ ...request, input: [high, low, user] });
    expect(requestChange(request, first!)).toMatchObject({ effort_changed: true, settings_changed: false });
    expect(replayEffort(root, 'session', request, 'low')).toEqual(first);
    expect(replayEffort(root, 'session', request, 'medium')).toBeNull();
    const opaque = { type: 'reasoning', encrypted_content: 'opaque' };
    const tool = [{ type: 'function_call', call_id: 'a' }, { type: 'function_call_output', call_id: 'a', output: 'private' }];
    const next = { ...request, input: [...request.input, opaque, ...tool] };
    const second = replayEffort(root, 'session', next, 'high');
    expect(second?.input).toEqual([high, low, user, opaque, ...tool, high]);
    const resume = { ...request, input: [...next.input, opaque, low, user] };
    expect(replayEffort(root, 'session', resume, 'low')?.input).toEqual([high, low, user, opaque, ...tool, high, opaque, low, user]);
    expect(replayEffort(root, 'different', resume, 'low')).toBe(resume);
    const dir = join(root, 'jev-gate', 'effort-history');
    const saved = readFileSync(join(dir, readdirSync(dir)[0]!), 'utf8');
    expect(saved).not.toMatch(/session|private|opaque/);
    expect(JSON.parse(saved).edits).toHaveLength(2);
  });
  it('never carries an old edit into a changed or compacted prefix', () => {
    const root = state();
    replayEffort(root, 's', request, 'low');
    for (const input of [[high, { ...user, content: 'different' }], [{ type: 'compaction' }, high, user]]) {
      const changed = { ...request, input };
      expect(replayEffort(root, 's', changed, 'high')).toBe(changed);
    }
  });
  it('preserves native history on state failure, malformed storage or symlink', () => {
    const root = state(), dir = join(root, 'jev-gate', 'effort-history');
    replayEffort(root, 's', request, 'low');
    const file = join(dir, readdirSync(dir)[0]!);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    chmodSync(file, 0o644);
    expect(replayEffort(root, 's', request, 'low')).toBeNull();
    chmodSync(file, 0o600);
    writeFileSync(file, JSON.stringify({ version: 1, edits: [{}] }));
    expect(replayEffort(root, 's', request, 'low')).toBeNull();
    rmSync(file); symlinkSync(join(root, 'absent'), file);
    expect(replayEffort(root, 's', request, 'low')).toBeNull();
    expect(replayEffort(file, 's', request, 'low')).toBeNull();
  });
  it('never creates history below a linked or shared Jev directory', () => {
    const root = state(), other = state(), dir = join(root, 'jev-gate');
    symlinkSync(other, dir);
    expect(replayEffort(root, 's', request, 'low')).toBeNull();
    expect(readdirSync(other)).toEqual([]);
    rmSync(dir);
    replayEffort(root, 's', request, 'low');
    chmodSync(dir, 0o755);
    expect(replayEffort(root, 's', request, 'low')).toBeNull();
  });
  it.each([{ previous_response_id: 'p' }, { model: 'gpt-5.6-luna' }, { agents: [] }, { reasoning: {} },
    { input: [high, { type: 'compaction' }, user] }, { input: [high, { ...user, agent_id: 'a' }] },
    { input: [high, user, null] }, { truncation: 'auto' }, { context_management: [{}] }, { input: [high, user, { type: 'compaction_trigger' }] }])('rejects unsupported envelope %j', patch => {
    expect(routableUpdate({ ...request, ...patch })).toBe(false);
  });
  it.each([{ ...high, agent: 'a' }, { ...high, text: {} }, update('persistent'), { ...high, reasoning: {} }, { ...high, reasoning: { effort: 'high', other: true } }])('treats opaque updates as unknown %j', item => {
    const input = [item, high, user];
    expect(requestedUpdateEffort({ input })).toEqual({ present: true, effort: null });
    expect(wireSource(input, user.content, 'p').complete).toBe(false);
    expect(wireSource(request.input, user.content, 'p').complete).toBe(true);
  });
});
