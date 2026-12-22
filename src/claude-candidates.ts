import { MODEL_FACTS, factsOf, sameIdentity, claudeTargetAllowed, currentClaudeModel, lastCurrentRelease, type Family, type ModelFacts } from './claude-models.js';
import type { RouteCandidate, Situation } from './router-selection.js';

export type ModelAliases = Readonly<Record<string, string>>;
// Product roles, not a measured price/performance ranking. Same-family versions have the same role.
const ROLES = {
  haiku: { rank: 0, text: 'fast: prioritize for file discovery, lookup, listing and mechanical edits with clear checks.' },
  sonnet: { rank: 1, text: 'standard: ordinary multistep implementation or investigation under established contracts.' },
  opus: { rank: 2, text: 'deep: hard debugging, competing design constraints or subtle correctness.' },
  fable: { rank: 3, text: 'frontier: the most ambitious, open-ended technical work, long unattended runs and open research problems.' },
} as const;
/**
 * The work Fable serves when the person opts in, after Anthropic's model guidance (claude.dev "Which Claude model should
 * you build with?", 2026-11-09, and the platform's choosing-a-model page): major refactors and migrations, architecture
 * planning, leading many subagents, long unattended runs, deep research and scientific or quantitative analysis, while
 * everyday hard engineering starts on Opus. The shared frontier option only covers open research problems, which left an
 * opted-in Fable all but unused. Codex keeps the shared wording; its frontier model has no such published guidance.
 */
const FRONTIER: { option: string; situation: Situation } = { option: 'open_ended', situation: {
  what: 'The most ambitious, open-ended technical work: a codebase-wide or system-wide effort that must be planned and carried through many interdependent steps or parallel workstreams, often for hours unattended, or a hard problem in coding, mathematics, science or quantitative analysis whose answer must be researched or discovered rather than applied.',
  examples: ['a major refactor or migration across a large codebase or many services', 'plan the architecture of a large system, or a major redesign spanning many components', 'lead many parallel workers through a large multi-part task', 'a long unattended run expected to take hours', 'in-depth multistep research, or a scientific or quantitative analysis carried through to written findings', 'devise a novel algorithm or proof with no established method'],
  not_for: 'Everyday hard engineering, however risky or subtle: finding one failure\'s cause, a review, a schema, API, permission or money change, a production data migration, or a single architecture decision.',
} };
/** Explicit alias mappings come from effective host settings/environment, never the alias's spelling. */
export const resolveClaudeModel = (id: string, aliases: ModelAliases): string | null => factsOf(id) ? id : aliases[id] && factsOf(aliases[id]!) ? aliases[id]! : null;
export const claudeModelAllowed = (id: string, available: readonly string[] | undefined, aliases: ModelAliases): boolean => available === undefined || available.some(value => {
  const resolved = resolveClaudeModel(value, aliases);
  if (resolved && (resolved === id || sameIdentity(resolved, id))) return true;
  const f = factsOf(id);
  if (!resolved && ['haiku', 'sonnet', 'opus', 'fable'].includes(value)) return f?.family === value;
  // Official version-prefix allowlists match only a whole model segment.
  return factsOf(value) !== null && (id === value || id.startsWith(value + '-'));
});
/**
 * What the host's family aliases run on Claude Code 2.1.`release`. A session on an earlier served version (`session`)
 * keeps its aliases in that generation: a plan or provider that left it there may not serve the newer one.
 */
export const currentAliases = (release = Infinity, session?: string): Record<Family, string> => {
  const upTo = Math.min(release, session ? lastCurrentRelease(session) : Infinity);
  return { haiku: currentClaudeModel('haiku', upTo), sonnet: currentClaudeModel('sonnet', upTo), opus: currentClaudeModel('opus', upTo), fable: currentClaudeModel('fable', upTo) };
};
export const hostRelease = (base: string | undefined): number | undefined => { const m = /^2\.1\.(\d+)$/.exec(base ?? ''); return m ? Number(m[1]) : undefined; };
/** Amazon Bedrock IDs, with or without an inference-profile scope (`global.`). */
const isBedrock = (id: string): boolean => /^(?:[a-z]+\.)?anthropic\./.test(id);
/** A smaller window needs a current complete-request bound and room for its entire maximum output. */
export const claudeContextFits = (baseline: string, target: string, tokens?: number): boolean => {
  const base = factsOf(baseline); const candidate = factsOf(target);
  if (!base || !candidate) return false;
  if (candidate.contextTokens >= base.contextTokens) return true;
  return typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0 && candidate.maxOutputTokens !== undefined &&
    tokens + candidate.maxOutputTokens < candidate.contextTokens;
};
export const claudeCandidates = (args: {
  baseline: string; available?: readonly string[]; aliases: ModelAliases; hostBase?: string;
  scope?: 'root' | 'spawn'; preferences?: readonly string[]; switches?: readonly { from: string; to: string }[];
  inputUpperBound?: number; requestCompatible?: boolean; excluded?: Record<string, number>;
}): RouteCandidate[] => {
  const baseId = resolveClaudeModel(args.baseline, args.aliases) ?? args.baseline;
  const base = factsOf(baseId);
  const ids = [baseId, ...MODEL_FACTS.map(f => isBedrock(baseId) ? f.ids.find(isBedrock) ?? '' : f.ids[0]!), ...(args.available ?? []), ...(args.preferences ?? [])];
  const release = hostRelease(args.hostBase);
  // One version serves each family: the one its alias runs here, else the newest this host and session run. A tier set to a version by its ID keeps it.
  const current = currentAliases(release, baseId);
  const named = (args.preferences ?? []).map(factsOf);
  const servesFamily = (f: ModelFacts): boolean => {
    const alias = factsOf(args.aliases[f.family] ?? '');
    return f === (alias?.family === f.family && !alias.legacy ? alias : factsOf(current[f.family])) || named.includes(f);
  };
  const seen = new Set<string>(); const out: RouteCandidate[] = [];
  for (const wire of ids) {
    const id = resolveClaudeModel(wire, args.aliases); if (!id || seen.has(id) || [...seen].some(s => sameIdentity(s, id))) continue;
    const f = factsOf(id); if (!f) continue;
    seen.add(id);
    let reason = '';
    if (id !== baseId) {
      if (!base && args.scope !== 'spawn') reason = 'baseline_unknown';
      else if (f.legacy) reason = 'legacy_model';
      else if (!claudeTargetAllowed(id, baseId)) reason = 'fable_above_baseline';
      else if (!claudeModelAllowed(id, args.available, args.aliases)) reason = 'model_not_allowed';
      else if (args.scope !== 'spawn' && base && f.contextTokens < base.contextTokens) {
        if (args.requestCompatible !== true || args.inputUpperBound === undefined || !Number.isFinite(args.inputUpperBound) || args.inputUpperBound < 0) reason = 'context_unverified';
        else if (!claudeContextFits(baseId, id, args.inputUpperBound)) reason = 'context_exceeded';
      }
      if (!reason && args.switches && !args.switches.some(s => s.from === args.baseline && s.to === id)) reason = 'switch_not_allowed';
    }
    if (!reason && f.minimumHostRelease && release !== undefined && release < f.minimumHostRelease) reason = 'host_unverified';
    if (!reason && id !== baseId && !servesFamily(f)) reason = 'other_version';
    if (reason) { if (args.excluded) args.excluded[reason] = (args.excluded[reason] ?? 0) + 1; continue; }
    out.push({ id, rank: ROLES[f.family].rank, description: `${f.family} model ${id}; ${f.role ?? 'Legacy version; no comparative performance is established here.'} Product role ${ROLES[f.family].text} Documented context ${f.contextTokens} tokens. Account entitlement is not inferred.`,
      efforts: f.unconditionalEffort, omitEffort: f.unconditionalEffort.length === 0 && f.conditionalEffort.length === 0, ...(f.family === 'fable' ? { capability: FRONTIER } : {}) });
  }
  return out;
};
