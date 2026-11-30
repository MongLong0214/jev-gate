import type { WorkerObservation } from '../verify.js';

export type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : null;
export const textInput = (v: unknown): string | null => {
  if (!Array.isArray(v) || v.some(i => obj(i)?.['type'] !== 'text' || typeof obj(i)?.['text'] !== 'string')) return null;
  return v.map(i => obj(i)!['text']).join('\n');
};
/**
 * The single shell word the host wrapped a command in, unquoted. The host single-quotes a command and switches to
 * double quotes around one that holds a single quote. An expansion, a bare metacharacter or a second word is no word.
 */
const shellWord = (s: string): string | null => {
  let out = '';
  for (let i = 0; i < s.length;) {
    const c = s[i]!;
    if (c === "'") {
      const end = s.indexOf("'", i + 1); if (end < 0) return null;
      out += s.slice(i + 1, end); i = end + 1;
    } else if (c === '"') {
      for (i++; s[i] !== '"'; i++) {
        if (i >= s.length || s[i] === '$' || s[i] === '`') return null;
        if (s[i] === '\\' && '$`"\\'.includes(s[i + 1] ?? '')) i++;
        out += s[i];
      }
      i++;
    } else if (c === '\\' && i + 1 < s.length) { out += s[i + 1]; i += 2; }
    else if (/[A-Za-z0-9_.,:=@%+\/-]/.test(c)) { out += c; i++; } else return null;
  }
  return out;
};
/** Check acceptance consumes observed terminal commands and edits, never a worker's asserted pass. */
export const codexObservation = (items: readonly Obj[], complete = true, commands: ReadonlyMap<string, string> = new Map()): WorkerObservation => {
  const runs: WorkerObservation['runs'] = [];
  let lastWrite: number | null = null;
  let openWrite = false;
  items.forEach((i, at) => {
    if (i['type'] === 'fileChange') { lastWrite = at; if (i['status'] === 'inProgress') openWrite = true; }
    if (i['type'] === 'commandExecution' && typeof i['command'] === 'string') {
      const original = commands.get(String(i['id']));
      // Native commandExecution wraps the hook's command in a shell. Attribute the original only when the
      // observed full command is that exact shell invocation of it as one word. No suffix is discarded.
      const wrapper = /^\/[^\s]+\/(?:zsh|bash|sh) -(?:lc|c) (.*)$/s.exec(i['command']);
      const command = original !== undefined && (i['command'] === original || wrapper && shellWord(wrapper[1]!) === original) ? original : i['command'];
      runs.push({ command, at,
      status: i['status'] === 'completed' && i['exitCode'] === 0 ? 'passed' : i['status'] === 'failed' || typeof i['exitCode'] === 'number' && i['exitCode'] !== 0 ? 'failed' : 'unknown',
      });
    }
  });
  return { runs, lastWrite, ...(openWrite ? { openWrite: true } : {}), truncated: !complete };
};
