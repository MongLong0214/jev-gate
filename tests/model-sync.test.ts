// @ts-expect-error The maintenance CLI is an ESM script, exercised here without network requests.
import { parseClaude, hostRelease, synchronizeClaude, parseCodex, verifyCodex, verifyCodexCredits, fetchSource, replaceFacts, priceMetadata } from '../scripts/model-sync.mjs';
import { describe, expect, it } from 'vitest';
import { MODEL_FACTS, type ModelFacts } from '../src/claude-models.js';
import { normalizeCatalog, generalCodexModel, hostControlledEffort } from '../src/codex/catalog.js';
import { catalogTierModels } from '../src/codex/config.js';
import { codexCandidates } from '../src/codex/router.js';

// Minimal synthetic publisher documents: no live API, credential or copied documentation snapshot.
const names = ['Fable 5.2', 'Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5'];
const ids = ['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'];
const defaults = ['high', 'medium', 'medium', 'medium'];
const row = (label: string, values: string[]) => `| ${label} | ${values.join(' | ')} |`;
const overview = [row('Feature', names.map(n => `Claude ${n}`)), row('---', names.map(() => '---')),
  row('Description', names.map(() => 'A current general-purpose model')),
  row('Claude API ID', ids.map(id => '`' + id + '`')),
  row('Amazon Bedrock ID', ids.map(id => '`anthropic.' + id + '`')),
  row('Thinking', ['Adaptive (always on)', 'Adaptive (always on)', 'Adaptive (always on)', 'Adaptive']),
  row('[Default effort](https://example.test/effort)', defaults.map(d => '`' + d + '`')),
  row('[Context window](https://example.test/context)', names.map(() => '1M tokens')),
  row('Max output', names.map(() => '128K tokens')), '', 'Other publisher text'].join('\n');
const effort = names.map((name, i) => `### Recommended effort levels for Claude ${name}\n\nThis model supports all five effort levels, and \`${defaults[i]}\` is the default.\n` +
  (i < 3 ? '' : 'The disabled mode accepts `high` effort or below. At `xhigh` or `max`, it returns a 400 error.\n')).join('\n');
const policy = { normalizeCatalog, generalCodexModel, hostControlledEffort, catalogTierModels, codexCandidates };
const rawCodex = {
  models: [
    { slug: 'gpt-6.1-sol', description: 'Latest workhorse model for coding and everyday work.', visibility: 'list' },
    { slug: 'gpt-6.1-terra', description: 'GPT-6.1 Terra Codex model.', visibility: 'list' },
    { slug: 'gpt-6-luna', description: 'Fast and affordable model for easier tasks.', visibility: 'list' },
    { slug: 'gpt-6-astra', description: 'Frontier intelligence for the most demanding work.', visibility: 'list' },
    // Deliberately precedes no successor ordering contract: old versions must not get picked by description/rank.
    { slug: 'gpt-5.6-luna', description: 'Older fast model for easier tasks.', visibility: 'list' },
    { slug: 'hidden', description: 'Fast model', visibility: 'hide' },
  ].map(m => ({ ...m, input_modalities: ['text'], default_reasoning_level: 'medium', supported_reasoning_levels:
    ['low', 'medium', 'high', 'xhigh', 'max', ...(m.slug === 'gpt-6-luna' ? [] : ['ultra'])].map(effort => ({ effort })) })),
};

describe('official model freshness CI', () => {
  it('accepts a global inference profile as the Bedrock ID and rejects an unknown scope', () => {
    const scoped = (scope: string) => overview.replace('`anthropic.claude-fable-5-2`', '`' + scope + 'anthropic.claude-fable-5-2`');
    expect(parseClaude(scoped('global.'), effort)[0].ids).toEqual(['claude-fable-5-2', 'global.anthropic.claude-fable-5-2']);
    expect(() => parseClaude(scoped('elsewhere.'), effort)).toThrow(/role\/provider identity/);
  });
  it('rejects changed, missing and ambiguous native credit rates and changed cache-write billing', () => {
    const billing = 'Codex credit billing has no separate cache-write charge.';
    const table = '<tr><td>GPT-6.1 Sol</td><td>50 credits</td><td>2.5 credits</td><td>1,250 credits</td></tr>';
    const rates = { 'gpt-6.1-sol': [50, 2.5, 1250] };
    expect(() => verifyCodexCredits(billing + table, rates)).not.toThrow();
    for (const text of [table, billing, billing + table + table, billing + table.replace('2.5 credits', '5 credits'), billing + table.replace('50 credits', 'unknown')]) {
      expect(() => verifyCodexCredits(text, rates)).toThrow();
    }
  });
  it('keeps unconditional effort separate from thinking-dependent levels and the published default', () => {
    const models: ModelFacts[] = parseClaude(overview, effort);
    expect(models.find(m => m.family === 'haiku')).toMatchObject({ ids: ['claude-haiku-5-5', 'anthropic.claude-haiku-5-5'],
      contextTokens: 1_000_000, maxOutputTokens: 128_000, defaultEffort: 'medium', unconditionalEffort: ['low', 'medium', 'high'], conditionalEffort: ['xhigh', 'max'] });
    expect(models.find(m => m.family === 'opus')?.unconditionalEffort).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });
  it('reads linked model headings without borrowing adjacent model facts or accepting duplicate sections', () => {
    const linked = effort.replace(/^### Recommended effort levels for (Claude .+)$/gm, '**[$1](https://example.test/model)** — *Model guidance*');
    expect(parseClaude(overview, linked)).toEqual(parseClaude(overview, effort));
    // Fable 5.2's section (2026-11) states its default as "The API default is `high`."
    const apiDefault = linked.replace(/and `(\w+)` is the default\./g, 'The API default is `$1`.');
    expect(apiDefault).not.toEqual(linked);
    expect(parseClaude(overview, apiDefault)).toEqual(parseClaude(overview, effort));
    expect(() => parseClaude(overview, apiDefault.replace('The API default is `high`', 'The API default is `low`'))).toThrow(/default disagreement/);
    // Sonnet 5.5's section (2026-11) states the same restriction without the comma and names the accepted levels.
    const reworded = effort.replaceAll('The disabled mode accepts `high` effort or below. At `xhigh` or `max`, it returns a 400 error.',
      'To have the model respond without thinking first, send `thinking: {"type": "between_tools"}`, not `"disabled"`. It works at `low`, `medium`, and `high` effort. At `xhigh` or `max` it returns a 400 error, so use adaptive thinking, the default, at those levels.');
    expect(reworded).not.toEqual(effort);
    expect(parseClaude(overview, reworded)).toEqual(parseClaude(overview, effort));
    expect(() => parseClaude(overview, reworded.replaceAll('400 error', 'valid request'))).toThrow(/restrictions/);
    expect(() => parseClaude(overview, linked.replace('[Claude Fable 5.2]', '[Claude Mythos 5.2]'))).toThrow(/effort section/);
    expect(() => parseClaude(overview, linked.replace('all five effort', 'all four effort'))).toThrow(/effort support/);
    expect(() => parseClaude(overview, linked + '\n' + effort)).toThrow(/ambiguous effort section/);
  });
  it('retains API long-context surcharges across publisher wording and rejects unknown or duplicate surcharge rules', () => {
    const page = (model: string) => `Model ID: \`${model}\`\nMaximum input tokens: 922,000\n| Input | $2 | 1M tokens |\n| Cached input | $0.1 | 1M tokens |\n| Cache writes | $2.5 | 1M tokens |\n| Output | $10 | 1M tokens |\n`;
    const raw = Object.fromEntries(['sol', 'terra', 'luna', 'astra', 'solPrevious', 'astraPrevious', 'astraEarlier'].map(key => [key, page(`gpt-${key}`)]));
    const rule = 'prompts with more than 272K input tokens are priced at 2x input and cache rates and 1.5x output for the full request.\n';
    const expected = [{ input: 2, read: 0.1, write: 2.5, output: 10, maxPrompt: 272000 }, { input: 4, read: 0.2, write: 5, output: 15, maxPrompt: 922000 }];
    // The 6.2 pages (2026-11) state the same surcharge as "For requests with more than …".
    const reworded = 'For requests with more than 272K input tokens, input and cache rates double and output costs 1.5 times the short-context rate for the full request.\n';
    for (const text of ['P' + rule.slice(1), 'API p' + rule.slice(1), reworded]) {
      expect(priceMetadata({ ...raw, sol: raw.sol + text }, [])[0].bands).toEqual(expected);
    }
    // The 6.3 page (2026-12) states the long-context rates themselves, beside a 12-hour cache write.
    const stated = 'Above 272,000 input tokens, long-context rates apply to the entire request. Standard input costs $4, cached input costs $0.20, and output costs $15 per million tokens. Cache writes cost $5 for 30 minutes or $10 for 12 hours per million tokens.\n';
    expect(priceMetadata({ ...raw, astra: raw.astra + '- The cache write price covers 30 minutes of retention.\n- ' + stated }, []).find((p: { model: string }) => p.model === 'gpt-astra').bands).toEqual(expected);
    expect(() => priceMetadata({ ...raw, astra: raw.astra + stated + reworded }, [])).toThrow(/long-context price contract/);
    for (const surcharge of [rule.replace('2x', '3x'), rule + rule, reworded.replace('double', 'triple'), reworded + rule]) {
      expect(() => priceMetadata({ ...raw, sol: raw.sol + surcharge }, [])).toThrow(/long-context price contract/);
    }
    // A recognized rule does not cover an unrecognized one beside it, on any page and in either order.
    for (const known of [rule, reworded]) for (const unknown of [rule.replace('2x', '3x'), reworded.replace('double', 'triple')]) {
      for (const surcharge of [known + unknown, unknown + known]) for (const key of Object.keys(raw)) {
        expect(() => priceMetadata({ ...raw, [key]: raw[key] + surcharge }, []), key + ': ' + surcharge).toThrow(/long-context price contract/);
      }
    }
    // A recognized start covers neither the rest of its line nor a later line that names a quantity of input tokens.
    const full = ' for the full request.\n';
    for (const known of ['P' + rule.slice(1), reworded]) for (const key of Object.keys(raw)) {
      for (const surcharge of [known.replace(full, ', except that input and cache rates triple above 500K input tokens.\n'), known.replace(full, full.trimEnd() + ' Above 500K input tokens the rates triple.\n'), known + 'Above 500K input tokens, input and cache rates triple.\n']) {
        expect(surcharge).not.toEqual(known);
        expect(() => priceMetadata({ ...raw, [key]: raw[key] + surcharge }, []), key + ': ' + surcharge).toThrow(/long-context price contract/);
      }
    }
    expect(priceMetadata(raw, [])[0].bands).toEqual([{ input: 2, read: 0.1, write: 2.5, output: 10, maxPrompt: 922000 }]);
  });
  it.each([
    ['missing family', overview.replace(' | Claude Haiku 5.5', '')],
    ['duplicate table', overview + '\n' + overview],
    ['ID/header conflict', overview.replace('`claude-haiku-5-5`', '`claude-haiku-5-6`')],
    ['missing output', overview.replace(/\| Max output[^\n]*\n/, '')],
    ['unknown units', overview.replace('128K tokens', 'unlimited')],
    ['changed thinking', overview.replace('Adaptive (always on)', 'Unknown mode')],
  ])('fails closed on %s instead of silently producing an empty/current table', (_, document) => {
    expect(() => parseClaude(document, effort)).toThrow();
  });
  it('rejects a default mismatch and new effort semantics', () => {
    expect(() => parseClaude(overview, effort.replace('`medium` is the default', '`high` is the default'))).toThrow(/default disagreement/);
    expect(() => parseClaude(overview, effort.replace('all five effort', 'all six effort'))).toThrow(/effort support/);
    expect(() => parseClaude(overview, effort.replaceAll('400 error', 'valid request'))).toThrow(/restrictions/);
  });
  it('accepts a complete table at EOF but rejects zero or overflowing capacities', () => {
    expect(parseClaude(overview.split('\n\n')[0], effort)).toHaveLength(4);
    expect(() => parseClaude(overview.replace('1M tokens', '0M tokens'), effort)).toThrow(/Invalid token/);
    expect(() => parseClaude(overview.replace('1M tokens', '999999999999999999M tokens'), effort)).toThrow(/Invalid token/);
  });
  it('keeps the version before a new one served, retires the one before that and requires a verified host release', () => {
    const official: ModelFacts[] = parseClaude(overview, effort);
    const newer = official.map(m => m.family === 'haiku' ? { ...m, ids: ['claude-haiku-5-6', 'anthropic.claude-haiku-5-6'] } : m);
    const changelog = '## 2.1.300\n\n- Added Haiku 5.6 support.\n\n## 2.1.293\n\n- Added Haiku 5.5.\n';
    const updated: ModelFacts[] = synchronizeClaude(MODEL_FACTS, newer, changelog);
    expect(updated.find(m => m.ids[0] === 'claude-haiku-5-5')?.legacy).toBeUndefined();
    expect(updated.find(m => m.ids[0] === 'claude-haiku-5-6')).toMatchObject({ minimumHostRelease: 300, family: 'haiku' });
    expect(updated.find(m => m.ids[0] === 'claude-haiku-4-5-20251001')).toEqual(MODEL_FACTS.find(m => m.ids[0] === 'claude-haiku-4-5-20251001'));
    // The next version after that retires 5.5; a table naming the served 5.5 again is a regression.
    const later: ModelFacts[] = synchronizeClaude(updated, official.map(m => m.family === 'haiku' ? { ...m, ids: ['claude-haiku-5-7', 'anthropic.claude-haiku-5-7'] } : m), '## 2.1.310\n\n- Added Haiku 5.7 support.\n');
    expect(later.filter(m => m.family === 'haiku' && !m.legacy).map(m => m.ids[0])).toEqual(['claude-haiku-5-6', 'claude-haiku-5-7']);
    expect(() => synchronizeClaude(updated, official, changelog)).toThrow(/retired/);
    expect(() => synchronizeClaude(MODEL_FACTS, newer, '')).toThrow(/host introduction/);
    expect(() => hostRelease('## 3.0.1\n- Added Haiku 5.6 support.\n', 'claude-haiku-5-6')).toThrow(/version scheme/);
  });
  it('does not revert an automatic family to a historical model when a source is stale', () => {
    const official: ModelFacts[] = parseClaude(overview, effort);
    expect(() => synchronizeClaude(MODEL_FACTS, official.map(m => m.family === 'haiku' ? { ...m, ids: ['claude-haiku-4-5'] } : m), '')).toThrow(/retired/);
  });
  it('updates the production table alone, retains suffixes and is stable on a second sync', () => {
    const official: ModelFacts[] = parseClaude(overview, effort);
    const next = synchronizeClaude(MODEL_FACTS, official, '');
    expect(next.find((m: ModelFacts) => m.ids[0] === 'claude-sonnet-5-5').suffixes).toEqual(['[1m]']);
    expect(synchronizeClaude(next, official, '')).toEqual(next);
    const source = 'const unrelated = "keep me";\nexport const MODEL_FACTS: readonly ModelFacts[] = [];\n// keep this too\n';
    const result = replaceFacts(source, next);
    expect(result.startsWith('const unrelated = "keep me";\n')).toBe(true);
    expect(result.endsWith(';\n// keep this too\n')).toBe(true);
    expect(replaceFacts(result, next)).toBe(result);
    expect(() => replaceFacts('const other = [];', next)).toThrow(/single production/);
  });
  it('checks real Codex selectors: current fast defaults, legacy exclusion and per-model efforts', () => {
    const catalog = parseCodex(rawCodex);
    expect(verifyCodex(catalog, policy)).toEqual({ fast: 'gpt-6-luna', standard: 'gpt-6.1-sol', deep: 'gpt-6.1-sol', frontier: 'gpt-6-astra' });
    expect(codexCandidates(catalog, false).find(m => m.id === 'gpt-6-luna')?.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(codexCandidates(catalog, false).find(m => m.id === 'gpt-6.1-terra')).toMatchObject({ rank: 1, efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] });
    expect(codexCandidates(catalog, true).some(m => m.id === 'gpt-5.6-luna')).toBe(false);
    expect(catalogTierModels('gpt-5.6-luna', catalog).fast).toBe('gpt-6-luna');
  });
  it('places the 6.2 generation by documented role where its catalog wording says fast or names no role', () => {
    const [sol, terra, luna] = parseCodex(rawCodex);
    // Descriptions as the publisher catalog lists them (2026-11-19).
    const catalog = [
      { ...sol, model: 'gpt-6.2-sol', description: 'Fast, go-to model for coding and everyday work.' },
      { ...sol, model: 'gpt-6.2-astra', description: 'Our most capable model for complex coding and professional work.' },
      { ...sol, model: 'gpt-6-astra', description: 'Previous generation model for complex coding and professional work.' },
      { ...sol, description: 'Previous generation model for coding and everyday work.' },
      { ...terra, description: 'Efficient model that excels at visual understanding and computer use.' },
      luna,
    ];
    expect(verifyCodex(catalog, policy)).toEqual({ fast: 'gpt-6-luna', standard: 'gpt-6.2-sol', deep: 'gpt-6.2-sol', frontier: 'gpt-6.2-astra' });
    expect(codexCandidates(catalog, true).map(c => [c.id, c.rank])).toEqual([['gpt-6.2-sol', 2], ['gpt-6.2-astra', 3], ['gpt-6.1-terra', 1], ['gpt-6-luna', 0]]);
    // The same wording on a model the role table does not name reads as fast, so no workhorse is left and the check stops.
    expect(() => verifyCodex(catalog.map(m => m.model === 'gpt-6.2-sol' ? { ...m, model: 'gpt-6.3-sol' } : m), policy)).toThrow(/workhorse changed/);
  });
  it('places GPT-6.3 Astra as frontier and accepts its host-run persistent mode, which production never offers as an effort', () => {
    const [sol, terra, luna] = parseCodex(rawCodex);
    // As the publisher catalog lists them (2026-12-22).
    const astra = { ...sol, model: 'gpt-6.3-astra', description: 'Our most capable and intuitive model.', supportedReasoningEfforts: [...sol.supportedReasoningEfforts, { reasoningEffort: 'persistent' }] };
    const catalog = [astra, { ...sol, model: 'gpt-6.2-sol', description: 'Fast, go-to model for coding and everyday work.' },
      { ...sol, model: 'gpt-6.2-astra', description: 'Previous generation model for complex coding and professional work.' }, terra, luna];
    expect(verifyCodex(catalog, policy).frontier).toBe('gpt-6.3-astra');
    expect(codexCandidates(catalog, true).find(c => c.id === 'gpt-6.3-astra')).toMatchObject({ rank: 3, efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] });
    expect(codexCandidates(catalog, true).some(c => c.id === 'gpt-6.2-astra')).toBe(false);
  });
  it('does not mistake folders in a current model description for an older model', () => {
    const catalog = parseCodex(rawCodex).map((m: { model: string }) => m.model === 'gpt-6.1-sol' ? { ...m, description: 'Latest workhorse model for coding across folders.' } : m);
    expect(verifyCodex(catalog, policy).deep).toBe('gpt-6.1-sol');
  });
  it('fails on changed Codex effort support or an unclassified new general model', () => {
    const catalog = parseCodex(rawCodex);
    expect(() => verifyCodex([...catalog, { ...catalog[0], model: 'new-general', description: 'New unclassified capabilities' }], policy)).toThrow(/role or effort/);
    expect(() => verifyCodex(catalog.map((m: typeof catalog[number]) => m.model === 'gpt-6-luna' ? { ...m, supportedReasoningEfforts: [...m.supportedReasoningEfforts, { reasoningEffort: 'newlevel' }] } : m), policy)).toThrow(/role or effort/);
    expect(() => parseCodex({ models: [] })).toThrow();
    expect(() => parseCodex({ models: [rawCodex.models[0], rawCodex.models[0]] })).toThrow();
  });
  it('treats HTTP errors, empty bodies and oversized metadata as failures', async () => {
    await expect(fetchSource('https://example.test', async () => new Response('no', { status: 503 }))).rejects.toThrow(/HTTP 503/);
    await expect(fetchSource('https://example.test', async () => new Response(''))).rejects.toThrow(/Empty/);
    await expect(fetchSource('https://example.test', async () => new Response('x'.repeat(2_000_001)))).rejects.toThrow(/Oversized/);
    await expect(fetchSource('https://example.test', async () => new Response('valid metadata'))).resolves.toBe('valid metadata');
  });
});
