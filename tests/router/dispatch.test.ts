import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatchPolicy } from '../../src/dispatch-policy.js';
import { newGeneration, readJob, reserve, updateJob } from '../../src/job.js';
import { OWNED_AGENTS, type Reservation } from '../../src/types.js';
describe('shared automatic child eligibility and ownership', () => {
  it('runs the packaged policy entrypoint through a symlink and keeps the exact allocated pair', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jev-dispatch-entry-')); const env = { ...process.env, JEV_GATE_STATE_DIR: dir };
    try {
      updateJob(env, 'root', () => { const state = newGeneration(null, 'root', 'prompt', 'orchestrated').state; const current = reserve(state.current, 'tool', { role: 'worker', taskId: null, contractHash: null, rev: null, tier: 'standard', attempt: 1, deliverables: [] }); return { ...state, current: { ...current, active: { tool: { ...current.active.tool!, allocation_pair: { model: 'claude-opus-5-5', effort_edit: { kind: 'set', value: 'high' } } } } } }; });
      const root = join(__dirname, '../..');
      const staged = join(dir, 'package'); mkdirSync(staged);
      writeFileSync(join(staged, 'package.json'), '{"type":"module"}');
      const build = spawnSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(root, 'tsconfig.json'), '--outDir', join(staged, 'dist')], { encoding: 'utf8' });
      expect(build.status, build.stdout + build.stderr).toBe(0);
      const link = join(dir, 'installed plugin'); symlinkSync(staged, link);
      const result = spawnSync(process.execPath, [join(link, 'dist/dispatch-policy.js'), 'root', 'tool', 'opus', 'jev-gate:worker', 'true', ''], { env, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0); expect(JSON.parse(result.stdout)).toEqual({ model: 'claude-opus-5-5', effort_edit: { kind: 'set', value: 'high' } });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it.each(Object.keys(OWNED_AGENTS))('runs a worker on its own Fable model and never on a retired one in %s',agent=>{
    const dir=mkdtempSync(join(tmpdir(),'jev-dispatch-')); const env={JEV_GATE_STATE_DIR:dir};
    try {
      const profile=OWNED_AGENTS[agent]!;
      updateJob(env,'root',()=>{const state=newGeneration(null,'root','prompt','orchestrated').state;return {...state,current:reserve(state.current,'tool',{role:profile.role,taskId:null,contractHash:null,rev:null,tier:profile.tier,attempt:1,deliverables:[]})};});
      expect(dispatchPolicy('root','tool','fable',env,agent)).toMatchObject({model:'claude-fable-5-2'});
      expect(dispatchPolicy('root','tool','claude-opus-5',env,agent)).toMatchObject({deny:expect.stringContaining('main session')});
      const job=readJob(env,'root'); expect(job.ok&&job.value?.current).toMatchObject({active:{},root_fallback:true});
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
  it.each(['codex','background','launch-pending'] as const)('preserves %s reservations without a confirmed unstarted boundary',kind=>{
    const dir=mkdtempSync(join(tmpdir(),'jev-dispatch-protected-')); const env={JEV_GATE_STATE_DIR:dir};
    try {
      updateJob(env,'root',()=>{const state=newGeneration(null,'root','prompt','orchestrated').state;
        const extra: Partial<Reservation> = kind==='codex'?{codex_execution:{thread_id:'worker',turn_id:null,cwd:dir,root_cwd:dir}}:{background_execution:{token:'owner',agent_id:kind==='background'?'native':null,subagent_type:'jev-gate:worker',resolved_model:null}};
        const current=reserve(state.current,'tool',{role:'worker',taskId:null,contractHash:null,rev:null,tier:'standard',attempt:1,deliverables:['src/x.ts']});
        return {...state,current:{...current,active:{tool:{...current.active.tool!,...extra}}}};
      });
      expect(dispatchPolicy('root','tool','claude-opus-5',env,'jev-gate:worker')).toMatchObject({deny:expect.stringContaining('protected')});
      const job=readJob(env,'root'); expect(job.ok&&job.value?.current.active.tool).toBeTruthy();
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
});
