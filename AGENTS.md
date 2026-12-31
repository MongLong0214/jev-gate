# jev-gate 구현 지침 (V5)

명세는 GitHub 이슈가 소유한다. **현재 이슈 본문이 정본이고, 과거 댓글·HANDOFF·폐기된 요구는 정본이 아니다.**

- lean: [#217](https://github.com/MongLong0214/jev-gate/issues/217)에서 철회·삭제. 과거 명세(#21~#36)는 역사 기록이다.
- **legacy 라우팅(off/native/auto)**: [#23](https://github.com/MongLong0214/jev-gate/issues/23)~[#31](https://github.com/MongLong0214/jev-gate/issues/31). ADR 본문의 r2 개정(A1–A16)이 그보다 앞선 문장을 덮어쓴다. #1–#18은 V3·V4 역사 기록이다.

추가 PRD 사본·승인 JSON·문서 validator·review ledger·오케스트레이션 프레임워크를 만들지 않는다.

## 구조

호스트 중립 코어와 Claude Code 어댑터를 구분한다. 코어에는 벤더 모델 이름이 들어가지 않는다(V6 Codex 어댑터가 같은 정책을 그대로 쓴다).

| 경로 | 층 | 역할 |
| --- | --- | --- |
| `src/types.ts` | 코어 | tier(fast/standard/deep/frontier), 4개 owned worker 매핑, ConfigV5, PlannedTask(Gate B 입력)/WorkerReply, JobState, 닫힌 코드 유니온 |
| `src/agents.ts` | 코어 | `OWNED_AGENT_PROFILES`(#48): file/role/tier/effort/tools 단일 테이블. `model`은 없음 -- `DEFAULT_CONFIG.models[tier]`를 읽는다. doctor·`gen-agents.mjs`가 이 테이블 하나를 읽는다 |
| `src/config.ts` | 코어 | ConfigV5(version 5, 기본 off). `models.frontier` 기본값 opus(#48, 과거 fable). #289로 삭제된 planner·가드 키(`IGNORED_KEYS`)는 무시하고 양 호스트 doctor가 info로 알린다. `workerIsolation`은 단일 워커에서 유지(`none` 기본, `worktree` 지원). V3·V4 레이아웃은 거부 + 마이그레이션 샘플 |
| `src/jev.ts` | 코어 | 고정 endpoint POST 1회, headers+body 단일 deadline, retry 0, Choice 엄격 검증, tier 설명 텍스트 |
| `src/recent-prompts.ts` | 어댑터 | Compact·Router의 최근 사용자 입력 공용 helper. `humanInputText`는 tool_result·meta·sidechain·커맨드·task notification·compact summary와 비밀정보 의심 턴을 제외(#281). host notice 행은 `isHostNoticeRow` 하나로 판별. Gate A는 현재 요청만 1회 판정하며 이 helper로 재판정하지 않는다 |
| `src/admission.ts` | 코어 | Gate A 질문과 판정. needs_context·unclear·self_contained 근거 부족·동률을 별도 사유로 direct 보존, 재판정 없음. bounded_tool_worker는 실제 선택 trace가 있어 유지 |
| `src/allocation.ts` | 코어 | Gate B(worker tier + upgrade_basis) 질문과 판정. 빠른 등급 요건의 확신 있는 음성은 route_not_fast, 불확실은 route_low_confidence |
| `src/plan.ts` | 코어 | JSON 추출, 단일 워커 프롬프트 합성(사용자 원문 동봉), WorkerReply 파싱, 워커 보고 기반 수락 판정(done·blocker 없음·모든 보고 검사 단 1회 pass, 변경 시 검사 0건 거부), Gate B용 라우팅 대상 마스킹 |
| `src/job.ts` | 코어 | `(session_id, prompt_id)` 세대별 상태 파일, 예약, 상한, 히스토리. 0700/0600, 원자적 쓰기, symlink 거부, pid 기반 stale lock |
| `src/liveness.ts` | 코어 | (#48) `<stateRoot>/jev-gate/liveness.json` 링버퍼(cap 50), auto 모드 admission 판정마다 1건. job.ts와 같은 파일 쓰기 패턴(0700/0600, tmp+rename, symlink 거부). 락 없음(동시 세션은 갱신 유실 가능, 의도적) |
| `src/router-effect.ts`, `src/router-effect-store.ts` | 코어 / 어댑터 | Router 절감 측정. 모델은 그대로 두고 effort만 낮추는 루트 턴이 대상. 처음 10턴은 세기만 하고(`warmup`) 비교하지 않는다. 그 뒤 10개 중 1개를 턴 id 해시로 골라 라우팅 없이 실행하고(`heldOut`), 두 그룹의 턴별 요청 수·출력 토큰·정가 비용 합계를 Claude trace 디렉터리 옆 `router-effect.json`에 쌓는다(합계만, 락 없음, trace 보존 기간과 무관, recording off면 쓰지 않고 보류도 없다). 모든 요청이 그룹의 모델·effort로 나가 값이 매겨진 턴만 센다. 온전한 v1 장부가 아닌 파일은 덮어쓰지 않는다. `effectEstimate`는 같은 모델·effort 쌍 안에서만 비교하고 doctor `router_effect`와 대시보드 Router 행이 95% 구간과 함께 보고한다(`effectConclusive`: 보류 턴 30개 이상이고 차이가 구간을 벗어날 때만 결론). 어떤 요청도 장부 I/O를 기다리지 않는다. 설정 없음. Mod는 `src/router-effect.ts`만 싣는다(`ROUTER_SHARED`) |
| `src/coordinator.ts` | 코어 | 고정 지침·워커 디스패치 거부 사유. `JEV_GATE_EXPERIMENT_ADMISSION`은 벤치 강제 오케스트레이션 전용. orchestrated 턴에만 단일 워커 지침 하나(#289). direct는 모델 컨텍스트 추가 0 |
| `src/host-window.ts` | 어댑터 | (#48) 호스트 auto-compaction window 판독: env `CLAUDE_CODE_AUTO_COMPACT_WINDOW` → cwd `.claude/settings.local.json`/`settings.json` → 사용자 settings.json. `effectiveDepthFloor`(src/config.ts)가 이 값을 소비 |
| `src/entry.ts` | 어댑터 | (#48) `dist/entry.js`. gate 모듈 static import 0개. `JEV_GATE_MODE=off` 또는 config 파일 `mode:"off"`면 stdin 소비 후 즉시 종료, 아니면 `./hook.js`를 동적 import해 `main()` 호출. hooks.json이 가리키는 실제 진입점 |
| `src/hook.ts` | 어댑터 | 이벤트 디스패치. (#356) auto 모드 direct 턴의 루트 비-Agent PreToolUse에서, 이번 턴 요청 수(`readTurnProgress`, transcript `promptId` 기준)가 비용 모델 손익분기(`handoffBreakEven`) 이상이면 남은 작업을 워커 하나에 넘기라는 additionalContext를 턴당 1회(`handoff_offered`) 준다. 위임 중·Gate 작업 중·위임 금지 요청·판독 불가 턴은 제외. 진행 중인 턴의 `prompt_id`로 다시 오는 UserPromptSubmit(턴 중 큐 입력, Code Mode 스크립트 결과; 호스트 2.1.327)은 새 요청이 아니다: Gate A를 묻지 않고 세대·예약을 건드리지 않으며 `same_turn`으로 기록한다(`sameTurn`). 요청 수와 깊이는 호스트가 Code Mode 내부 도구 호출마다 쓰는 `<synthetic>` assistant 행을 세지 않는다(`src/depth.ts`). 다음 사용자 프롬프트/Stop에서 실행 미연결 예약을 worker_no_result로 해제. 실제 native 실행은 종료 확인까지 보존. 워커 실패 사유 기록·TaskStop cancelled 처리(화면에서 중지한 워커는 #281 규칙으로 증명된 호스트 killed notice, 또는 그 뒤 transcript의 호스트 notice 행으로 같은 처리, #427)·보고된 pass 실행 검증. `JEV_GATE_MODE=off`는 상태·config 읽기 전에 종료. `main()` export를 자기 main-module 블록과 entry.ts 양쪽에서 호출. job state가 없는 native Agent 호출도(#48) `post`/`failure` trace에 `subagent_type`/`requested_model`/`resolved_model` 기록(과거엔 기록 없이 skip) |
| `src/brief.ts` | 어댑터 | 적격성, 입력 패치(원문이 정확한 prefix), 출력 ≤512 KiB. `renderSystemMessage`(#48)는 모델 컨텍스트로 가지 않는 SessionStart·depth_unknown 사용자 알림 전용. 루트 도구 가드는 #289로 삭제: 루트의 Agent 외 PreToolUse는 차단·수정하지 않고 #356 handoff 제안만 하며, 판정하지 않는다 |
| `src/outbound-text.ts` | 코어 | 호스트 중립 송신 텍스트 선별: `looksSecret` 비밀정보 스크린, `estimateTokens`. hook·recent-prompts가 쓰고 `src/router-secret.ts`가 미러링 |
| `src/cli.ts` | 어댑터 | `doctor` + `explain`. 추론 0. (#48) doctor는 host window·effective floor·liveness도 같은 FAIL/WARN 기준으로 보고. doctor는 `OWNED_AGENT_PROFILES`+`DEFAULT_CONFIG.models`에서 파생된 기대값과 설치된 frontmatter 불일치, 그리고 유효 config의 `models.<tier>`와 설치된 frontmatter의 family 불일치(#48)를 각각 fail 처리 |
| `src/doctor-activity.ts` | 어댑터 | (#279) doctor `activity` 그룹: 두 호스트 trace(`dashboardSources`)의 최근 24시간으로 기능별 발화·적용·효과·회귀를 판정하는 순수 함수(`activityChecks`). liveness 링은 `gate_a`에 흡수. Gate A/B 판정 사유·워커 거부/실패 사유·cancelled 종료를 구분해 표시. Codex `owner.json`은 root·pid만 읽는다. trace가 없거나 recording off면 `추적 불가` warn |
| `hooks/hooks.json`, `agents/*.md` | 어댑터 | (legacy) UserPromptSubmit·PreToolUse(matcher 없음, 백그라운드 워커 종료 대조용·#356 handoff 제안)·PostToolUse/Failure(`^Agent$`)·Stop·SessionStart(#48, matcher 없음); worker 4종, 모두 Agent·SendMessage 금지. 커맨드는 `dist/entry.js`(#48) |
| `src/bench/ab.ts` | 도구 | (#130) 설치된 플러그인의 짝지은 A/B 벤치: 4조건(A off/B Gate/C Compact/D all)×2턴(프라이밍→`--resume`)×조건 순서 회전. 타임아웃·영구 out 디렉토리·git worktree 정리·셀별 시각 기록. `report`는 ok 셀 중앙값+cache_create/read 분리+짝지은 부호 판정. 해석 주의는 `docs/bench-ab.md` |
| `src/bench/{run,report,paths,checker,usage}.ts` | 도구 | legacy 8 arm 실행기(계획=stdout만, 실행=배타적 새 out + 입력 동결 + 셀별 state dir + 부모 환경 차단), 계획 우선 보고, checker 프로토콜 |
| `hooks/register.ts` | 어댑터 | (v0.6.0) 한 plugin의 유일한 Function Hooks 모듈. compact·router의 `registerX(on, config)`를 부르고, 옵션 이름을 `OPTION_NAMES`로 각 Mod 이름으로 바꾸며, 옵션 오류 진단은 `session.start` 하나에서 쓴다(호스트는 모듈 하나·이벤트당 등록 하나만 받는다). `tool.describe`로 사람·명령·스킬이 이름으로 부를 때만 쓰는 내장 도구(`DEFERRED_BUILT_INS`)를 ToolSearch 뒤로 옮긴다(옵션 없음, 다른 도구 배치는 그대로). `plugin.json` userConfig는 `tests/plugin-modules.test.ts`가 각 Mod manifest와 일치시킨다 |
| `mods/router/` | Mod | (router, #40–#43) Function Hooks Mod, v0.6.0부터 `jev-gate` plugin 안에서 로드(단독 `--plugin-dir`는 개발·벤치용 `jev-gate-router`). 기본 on (`routerEnabled` true, v0.6.3). root의 실제 모델·effort 조합과 일반 subagent를 라우팅한다(#143–151). Gate B는 기존 배치에서 배정한다. Claude Fable은 설정이 없다: 기준 모델이 Fable일 때만 후보이고(Fable 세션은 opus·sonnet·haiku로 내려갈 수 있다), Fable 아래 모델을 Fable로 올리는 라우팅은 없다. 끝난 서브에이전트에 메시지를 보내 시작된 실행은 첫 단계에서 그 메시지와 원래 계약 앞부분(비밀정보 검사 통과분)으로 effort를 다시 판정하고 모델은 유지한다. 이 프로세스가 스폰하지 않은 서브에이전트(플러그인 재로드·세션 재개)는 계약 없이 메시지만으로 판정한다. 모델 계열마다 이 호스트가 실행하는 버전 하나만 후보이고, 5.5 세션은 5.5를 유지한다. Codex Astra 자동 타깃은 기존 opt-in boolean true일 때만 허용한다. 단독 개발은 pack --profile router로 추출한 디렉터리를 --plugin-dir로 로드한다. 비밀정보 패턴은 `src/outbound-text.ts`의 `looksSecret` 사본(`src/router-secret.ts`)이고 `tests/router/secret-parity.test.ts`가 일치를 강제한다. 타입은 `mods/tsconfig.json`, 테스트는 `tests/router/`(vitest)와 `mods/router/tests/`(호스트 키트), 패키지는 `pack --profile router` |
| `bench/v5/`, `bench/v4/` | 도구 | 평가 job·checker·reference. V4는 개발 데이터로 보존 |
| `bench/results/` | 기록 | 공개 가능한 집계만. 원자료는 저장소 밖 |

## 규칙

- hook는 언제나 exit 0. 패치는 `updatedInput`으로 전체 입력을 돌려주며 권한을 승인하지 않는다.
- 수락은 코드가 소유한다. `done` + blockers 없음 + 모든 required check가 정확히 한 번 `pass`여야 한다.
- 불확실·invalid·timeout·키 없음은 **원래 호출 보존**. 낮은 confidence를 상위 tier로 올리지 않는다. deep/frontier는 구체적 upgrade basis가 있어야 한다. abstain은 호출된 프로필을 유지한다.
- `prompt_id`가 없으면 오케스트레이션이 없다. 새 프롬프트는 이전 세대를 히스토리로 밀어내고, 늦게 도착한 결과는 기록만 한다. HTTP 후에는 세대와 rev를 다시 확인한 뒤 적용한다.
- TypeSafe로 가는 것: auto에서 현재 사용자 요청(Gate A 1회, needs_context도 재판정 없음), 합성된 단일 워커 계약(Gate B). 저장소·transcript·credential을 훅이 스스로 읽지 않는다. 키는 Authorization 헤더 외 어디에도 없다. 신뢰 순서는 사용자 제약·네이티브 권한 > 계약 > worker 보고 사실 > route note.
- trace 보존: Claude·Codex 판단 기록은 공통 `src/trace.ts` 정책으로 48시간 보관한다. doctor activity 판정은 최근 24시간만 쓴다.
- 회계: intent 기록이 없으면 "안 보냄"이 아니라 "모름". 실패 후에도 소비는 가능. 빈 usage는 0이 아니다. 요청한 프로필·실제 모델·실제 effort는 서로 다른 사실이다. haiku는 frontmatter effort가 적용되지 않는다(2026-09-18 관측). job state가 없다고 기록을 안 남기지 않는다(#48) -- root-caller Agent 호출은 job 유무와 무관하게 `off` 모드를 제외한 모든 모드에서 `requested_model`/`resolved_model`/`subagent_type`을 trace에 남긴다.
- 벤치: 계획 행이 분모. 누락 파일은 not_started가 아니다. 측정 세션은 부모 환경을 상속하지 않는다(`CLAUDE_*` 제거). 유리한 결과 선택·checker 사후 조정 금지(결함은 기록하고 전원 재채점, 이력 보존). arm을 뺄 때는 결과를 보기 전에 근거를 기록한다.
- 변경 후 `npm run typecheck && npm test && npm run build && npm run validate:plugin`을 실제 실행하고 결과를 그대로 보고한다. `validate:plugin`은 marketplace manifest와 **패키징된 plugin 디렉터리**를 `claude plugin validate --strict`로 검증한다(호스트 2.1.323부터 검증기가 대상 디렉터리의 TypeScript를 전부 타입 체크하므로 `node_modules`가 있는 체크아웃 루트는 검증할 수 없다). 배포되는 hooks 모듈(`hooks/`, `mods/*/hooks/`, 공유 `src/*.ts`)의 상대 import는 `.js`로 쓴다 -- 검증기의 타입 체크가 `.ts` 지정자를 거부한다(TS5097). 테스트는 fake HTTP·fake CLI만 사용하며 키/로그인이 필요 없다.
- 구현 완료 / 설치 호스트 관측 / 측정된 제품 효과는 서로 다른 완료다. packet이 작아진 것, Jev를 호출한 것, 테스트가 통과한 것을 "토큰이 줄었다"로 바꾸어 보고하지 않는다. 요청 없이 release/npm publish/marketplace/홍보를 하지 않는다.
