import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CodexModel } from './router.js';
import { obj, type Obj } from './source.js';

const effortValue = (value: unknown): value is string =>
  typeof value === 'string' && ['low', 'medium', 'high', 'xhigh', 'max'].includes(value);

// Only ordinary, unscoped Codex updates. Text, tools, agent-specific and future operations stay native.
export const simpleUpdate = (item: Obj): boolean => {
  const reasoning = obj(item['reasoning']);
  return item['type'] === 'configuration_update' && Object.keys(item).length === 2 &&
    !!reasoning && Object.keys(reasoning).length === 1 && effortValue(reasoning['effort']);
};
export const requestedUpdateEffort = (request: Obj): { present: boolean; effort: string | null } => {
  const updates = Array.isArray(request['input']) ? request['input'].filter(v => obj(v)?.['type'] === 'configuration_update') : [];
  return { present: updates.length > 0, effort: updates.length && updates.every(simpleUpdate)
    ? updates.at(-1).reasoning.effort as string : null };
};

// model/list does not expose the native supports_reasoning_effort_updates flag for all hosts.
// Limit switches to known update-capable families, never infer support from a list of efforts alone.
export const updateModel = (model: unknown): boolean => typeof model === 'string' &&
  /^gpt-6(?:-luna|\.1-terra|(?:\.1|\.2)?-sol|(?:\.2|\.3)?-astra)$/.test(model);

export const routableUpdate = (request: Obj): boolean => {
  const input = request['input'];
  if (!updateModel(request['model']) || !effortValue(obj(request['reasoning'])?.['effort']) ||
      request['previous_response_id'] || request['conversation'] || request['context_management'] ||
      request['truncation'] === 'auto' || request['agents'] || !Array.isArray(input)) return false;
  const compacted = input.findLastIndex(v => obj(v)?.['type'] === 'compaction');
  return input.findLastIndex(v => obj(v)?.['type'] === 'configuration_update') > compacted &&
    input.findLastIndex(v => obj(v)?.['role'] === 'user') > compacted && input.every(v => {
      const item = obj(v);
      return !!item && !item['agent'] && !item['agent_id'] &&
        !['compaction_trigger', 'drop_message', 'reposition'].includes(String(item['type'])) &&
        (item['type'] !== 'configuration_update' || simpleUpdate(item));
    });
};

// A model switch must support the entire submitted history, including prior proxy edits.
export const acceptsHistory = (model: CodexModel, request: Obj): boolean => {
  if (!updateModel(model.model) || model['supportsReasoningEffortUpdates'] === false ||
      model['supports_reasoning_effort_updates'] === false || !Array.isArray(request['input'])) return false;
  const efforts = new Set(model.supportedReasoningEfforts.map(e => e.reasoningEffort));
  const supported = (item: Obj): boolean => efforts.has(String(obj(item['reasoning'])?.['effort']));
  return supported(request) && request['input'].every(v => obj(v)?.['type'] !== 'configuration_update' || supported(v));
};

interface Edit { length: number; hash: string; at: number; effort: string }
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const valid = (edit: Edit, previous: number): boolean => !!edit && Number.isSafeInteger(edit.length) &&
  Number.isSafeInteger(edit.at) && edit.at >= previous && edit.at <= edit.length && edit.length > previous &&
  typeof edit.hash === 'string' && /^[a-f0-9]{64}$/.test(edit.hash) && effortValue(edit.effort);

/**
 * Codex replays its own input, not the proxy's changes. Keep only offsets, prefix digests and
 * effort, never plaintext or reasoning. Reinsert updates at the same boundaries on exact prefix
 * matches, including after resume. A changed/compacted prefix cannot inherit unrelated edits.
 * https://developers.openai.com/api/docs/guides/reasoning#change-reasoning-mid-conversation
 */
export const replayEffort = (root: string, id: string, request: Obj, target: unknown, candidate?: CodexModel): Obj | null => {
  if (!effortValue(target) || !Array.isArray(request['input']) || !routableUpdate(request)) return null;
  const input: unknown[] = request['input'];
  const dir = join(root, 'effort-history'), file = join(dir, digest(id) + '.json');
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) return null;
    let edits: Edit[] = [];
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size > 256 * 1024) return null;
      edits = JSON.parse(readFileSync(file, 'utf8'));
      if (!Array.isArray(edits) || edits.length > 1024 || !edits.every((e, i) => valid(e, edits[i - 1]?.length ?? 0))) return null;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }

    const hash = createHash('sha256');
    const matched: Edit[] = [];
    for (const [i, item] of input.entries()) {
      hash.update(JSON.stringify(item)).update('\n');
      const next = edits[matched.length];
      if (next?.length === i + 1 && next.hash === hash.copy().digest('hex')) matched.push(next);
    }
    if (candidate && (!acceptsHistory(candidate, request) || ![target, ...matched.map(e => e.effort)].every(
      effort => candidate.supportedReasoningEfforts.some(e => e.reasoningEffort === effort)))) return null;
    const result: unknown[] = [];
    let cursor = 0;
    const insert = (edit: Edit) => {
      while (cursor < edit.at) result.push(input[cursor++]);
      result.push({ type: 'configuration_update', reasoning: { effort: edit.effort } });
    };
    for (const edit of matched) insert(edit);
    const last = input.findLastIndex(v => obj(v)?.['type'] === 'configuration_update');
    const previous = matched.at(-1);
    const current = previous && previous.at > last ? previous.effort : requestedUpdateEffort(request).effort;
    if (current !== target) {
      // Never change an already submitted prefix on a conflicting retry.
      if (previous?.length === input.length || matched.length >= 1024) return null;
      const user = input.findLastIndex(v => obj(v)?.['role'] === 'user');
      const at = user > last && user >= (previous?.length ?? 0) && user === input.length - 1 ? user : input.length;
      const edit = { length: input.length, hash: hash.digest('hex'), at, effort: target };
      const tmp = file + '.' + randomUUID();
      try {
        writeFileSync(tmp, JSON.stringify([...matched, edit]), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, file);
      } finally { rmSync(tmp, { force: true }); }
      insert(edit);
    }
    if (!result.length) return request;
    while (cursor < input.length) result.push(input[cursor++]);
    return { ...request, input: result };
  } catch { return null; }
};
