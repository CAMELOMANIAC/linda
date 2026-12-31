# Linda (린다) 이슈 및 백로그 관리

프로젝트의 기술적 결함, 기획·UX 개선점, 신규 기능 백로그와 해결 이력을 관리하는 문서입니다.

- **상태 표기**: `[ ]` 예정/미해결 · `[~]` 부분 완료 · `[x]` 완료
- **분류 코드**: `BUG` (버그/안정성) · `SEC` (보안) · `UX` (캘린더/UI·UX) · `FEAT` (핵심 기능/자동화) · `CI` (CI·YAML·러너 확장)

---

## 1. 핵심 신규 기능 백로그 (논의 및 기획)

### [x] FEAT-01. 연쇄 작업 자동 후속 액션 (자동 이슈 생성 & 헤드리스 코딩 에이전트)
- **해결**: 일반 AI 작업의 `postActions`(`create_issue`, 첫 `# 제목` 파싱·중복 `skip`/`comment`/`allow`·`<!-- linda:no-issue -->` 스킵)와 독립 `coding_agent` 작업(Claude Code / Codex CLI / Gemini CLI, PATH 우선→`npx` 폴백, 임시 폴더 강제 정리, 소프트 타임아웃, 기본 브랜치 직접 푸시 차단, Draft PR/MR + `Closes #N` 자동 연결, 연결 이슈 코멘트) 구현 및 워크플로 권한/타임아웃 자동 확장 완료.

### [x] UX-01. 캘린더 뷰 개편 (`일` 뷰 → `월` 뷰 전환)
- **해결**: `주 · 월 · 목록` 3탭으로 개편하고 `MonthGrid`를 추가. 날짜 클릭 시 해당 주의 `주` 뷰 이동, 셀 `+` 버튼으로 새 작업 추가, 월 경계 포함 로그 조회(`/api/logs?months=...`) 연동 완료. 이후 `MonthGrid`는 `UX-05`의 스티커 캘린더로 대체됨.

### [~] UX-05. 스티커 캘린더로 프론트 전면 개편
- **완료**: 첫 화면을 스티커 캘린더로 교체(`StickerCalendar`, `DayPanel`). 연쇄 작업은 하루에 한 묶음으로 보여 주고, 선택한 주만 크게 표시. 상단 알림 띠를 `확인할 일` 목록(`NoticeList`)으로 통합. 메뉴는 `캘린더 · 결과`, 스티커북 버튼은 오른쪽 위, 휴대폰은 하단 메뉴. 계산은 `src/lib/stickers.ts`, `src/lib/month-chips.ts`.
- **완료**: 작업 편집 서랍을 전체 화면 `editor/StickerEditor`로 교체. 할 일, 시간, 꾸미기 순서로 입력하고 나머지는 `세부 설정`에 접음. 고른 모양은 작업 파일의 `stickerShape`에 저장(없으면 자동). 폼 계산은 `src/lib/task-draft.ts`.
- **완료**: 겹치던 `시간표` 메뉴를 없애고 캘린더 안의 `월간 · 주간` 전환으로 합침(`CalendarPaper`, `WeekCalendar`). 주간은 스티커를 시각 순으로 놓고 빈 시간은 접음. 시각이 하나로 정해진 예정 스티커는 끌어서 옮길 수 있음. 계산은 `src/lib/week-rows.ts`.
- **완료**: 결과 서랍과 목록을 `results/ResultsView` 한 화면으로 교체. 연쇄 작업은 실행 한 번이 한 줄이고 단계는 탭으로 전환. 이어서 묻기, 이슈·댓글, 다시 실행, 삭제 유지. 계산은 `src/lib/result-flows.ts`.
- **완료**: 사이드바 작업 목록을 `StickerBook`으로 교체(실행, 켜고 끄기, 꺼진 작업 보기). 별도 화면이 아니라 오른쪽을 덮는 모달로 열림.
- **완료**: 첫 화면(`StartScreen`)과 처음 시작하기를 `저장소 연결 · AI 키 등록 · 첫 스티커 붙이기` 3단계로 교체(`WorkspaceScreen`, `FirstSetup`). 로그인만으로 저장소를 만들지 않고 내 저장소와 팀 저장소 중에서 고르며, 마지막에 쓴 저장소를 기억해 다음부터 바로 엶(`src/lib/login-workspace.ts`). 린다 파일이 없는 저장소는 확인을 받은 뒤에만 파일을 추가.
- **완료**: 이어지는 작업을 스티커 아래 실로 이은 작은 스티커로 표시(월간·주간, `src/lib/sticker-thread.ts`)하고, 하루 상세와 스티커북 목록도 실로 이음(`ThreadList`). 이어지는 작업도 모양과 색을 고를 수 있음.
- **완료**: 다른 날의 결과를 읽는 관계(`@작업ID`, `@작업ID:7d`)를 가는 점선 실로 표시(`ReadThreads`, 계산은 `src/lib/read-links.ts`). 얽혀 보이지 않도록 선택한 스티커와 이어진 실만 그림.
- **완료**: 스티커북의 스티커를 캘린더로 끌어다 놓거나 `붙이기`를 눌러 하나 더 붙임(`StickDrag`, `StickDialog`, 계산은 `src/lib/sticker-copy.ts`). 원본과 별개인 복사본이며, 날짜·시각·반복을 확인한 뒤 저장. 이어진 작업은 묶음째 커밋 하나로 저장(`POST /api/tasks/bulk`, `createTasks`). 한 번만 붙인 복사본은 `copiedFrom`으로 원본 카드 아래에 모음.
- **남은 과제**: 설정 화면. 예약 없이 보관하는 템플릿, 끌면서 다음 달로 넘기기, 끝난 복사본의 워크플로 파일 정리.

### [x] FEAT-16. 최근 며칠의 결과 모아 읽기
- **완료**: 프롬프트의 `@작업ID`는 최신 결과 하나, `@작업ID:7d`는 최근 7일의 성공한 결과를 모두 읽음(1~99일, 최대 50개). 편집 화면의 참조 목록에서 기간을 고름(`src/lib/mentions.ts`). 길이는 결과끼리 고르게 나누며, 코딩 에이전트는 명령 인자 한도(128KB) 때문에 더 적게 읽음. 러너 0.10.0 필요.

### [~] FEAT-15. 바뀐 점 요약 (팀 활동)
- **완료**: 요약을 켠 작업(`LindaTask.changeSummary`, 기본 꺼짐)은 실행마다 AI가 지난 결과와 비교해 바뀐 점을 최대 3줄로 남기고(`LogEntry.changes`, 답변 끝의 `<linda_changes>` 블록을 러너가 분리), 캘린더 아래 `바뀐 점` 목록(내용이 없으면 숨김)과 스티커 상세에 표시. 작업 저장 커밋 메시지에 바뀐 항목(`Linda-Task`, `Linda-Change`)을 남겨 누가 무엇을 바꿨는지 함께 표시(`src/lib/task-commits.ts`). 직접 실행한 사람 기록(`LogEntry.runBy`). 작업 편집기에 `제품 바뀐 점 요약` 템플릿 추가(요약 켜짐). 러너 0.9.0 필요.
- **원칙**: 커밋·실행 목록을 그대로 나열하지 않고, 팀원별 실행 횟수나 순위는 표시하지 않음. 프롬프트 본문은 커밋 메시지에 남기지 않음.
- **남은 과제**: 지난 방문 이후 새 소식 표시.

### [ ] FEAT-11. Git 스냅샷 기반 정밀 변경 감지 (`url_diff` 모니터링)
- **우선순위**: 1순위 (공통 기반 `FEAT-04`·`FEAT-06` 직후)
- **핵심 가치**: 직전 본문을 `.linda/snapshots/{task-id}/{source-hash}.txt`에 Git 스냅샷으로 저장하고 실제 diff가 발생한 줄만 AI에 전달해 환각 없이 유의미한 변경만 요약.
- **주요 흐름**:
  - 첫 실행: 기준 스냅샷만 저장하고 AI 호출·알림 없이 조용히 종료.
  - 정기 실행: 변경 없으면 AI 호출 스킵(비용 0원) / 변경 시 diff만 전달해 실질적 변화 여부 판단 후 `[SKIP]` 또는 결과 저장·알림.
  - 결과 뷰어: 상단 AI 요약 + 원문 Diff 토글 제공.
- **현실적 스코프 및 예외 정책**:
  - 무의존성 `runner.mjs` 원칙을 유지하기 위해 1차는 CSS Selector 대신 **키워드 구간(시작~끝 마커) + 본문 추출** 중심으로 구현하고, 설정 화면의 "지금 긁어보기" 미리보기로 SPA·로그인 벽·봇 차단 사이트를 사전 필터링(추후 필요 시 외부 추출 API 옵션 검토).
  - HTTP 403/429·비정상 단문(100자 미만) 등 수집 실패 시 기존 스냅샷 덮어쓰기 금지.
  - AI가 "무의미한 변경"으로 `[SKIP]` 처리했을 때의 스냅샷 갱신 정책(반복 노이즈로 매번 AI가 재호출되지 않도록 스냅샷/해시 갱신 여부 및 3회 연속 노이즈 시 안내 배지) 명시.

### [ ] FEAT-12. 저장소 파일 컨텍스트 소스 (`repo_files`) 및 단일 파일 PR 제안
- **우선순위**: 2순위
- **핵심 가치**: `git_commits`·`git_items` 외에 저장소 내 고정 파일/폴더 자체를 읽어 문서·마크다운 노트·리딩리스트·설정 파일을 정기 정리하고 PR 초안으로 제안.
- **주요 설정**:
  - 대상 지정: 특정 파일(`reading-list.md`) / 경로 패턴(Glob: `notes/*.md`, `docs/*.md`) / 최근 N개 파일 자동 선택(수정일·파일명 기준).
  - 토큰 폭탄 방지: 총 글자 수 상한(기본 40,000자) 및 UI 내 매칭 파일 수·예상 글자 수 사전 경고.
- **역할 분리 및 안전 정책**:
  - 일반 `ai` 작업의 PR 출력은 **지정 단일 파일 1개 생성/덮어쓰기**(`linda/update-{task-id}-{date}` 브랜치 PR, `main` 직접 덮어쓰기 기본 비활성화)로 한정(`FEAT-10` 연계).
  - 다중 파일 동시 수정(예: `reading-list.md` 체크 표시 + `archive/YYYY-MM.md` 생성)은 이미 구현된 `coding_agent` 작업에 위임해 출력 파싱 불안정성과 기능 중복을 방지.
  - 클라우드 CI 러너 한계를 고려해 민감 개인 데이터(카드 명세서 등)보다 개발자·PKM 문서/노트/리딩리스트 유스케이스에 집중.

### [ ] FEAT-13. 비동기 멀티 모델 교차 검증 연쇄 프리셋 & `chainRunId` 통합 결과 뷰어
- **우선순위**: 3순위
- **포지셔닝**: 린다는 CI 러너 부팅 지연이 있는 비동기 하네스이므로 **수동 즉시 질의 도구가 아니라, 기다림이 상관없는 비동기·정기 심층 작업**(예: 주간 경쟁사/투자 리서치 3단계 검증, 정기 기술 동향 교차 감사, PR/문서 야간 2차 리뷰)용 연쇄 파이프라인으로 포지셔닝.
- **주요 구성**:
  - 멀티 모델 연쇄 프리셋 템플릿: `Step 1 수집(웹 검색)` → `Step 2 비판적 감사/Red-Team(@step1)` → `Step 3 최종 종합(@step1, @step2)` 3개 작업을 한 번에 생성(비긴급 Step 2·3은 Batch API 50% 절감 혼합 가능).
  - 통합 결과 뷰어(`chainRunId`): 같은 연쇄 실행으로 묶인 `after_task` 결과(코딩 에이전트 연쇄 포함)를 단일 뷰어 내 탭(`최종 결론 | 1단계 | 2단계`)으로 비교.
  - 실패 복구: 중간 단계 실패 시 `onMissingMention: "fail"` 기본 적용 및 실패 단계부터 재실행 안내.
  - 캘린더 정체성 유지를 위해 별도 온디맨드 수동 실행 사이드바 확장은 지양하고, 기존 스케줄/`after_task` 워크플로우와 `StickerEditor` 복잡도 관리에 집중.

### [ ] FEAT-14. 자기 회고형 프롬프트 & Prompt Tuning PR (Self-Tuning Prompt Loop)
- **핵심 가치**: 결과 뷰어(`OutputViewerDrawer`)에서 남긴 짧은 피드백을 `.linda/feedback/{task-id}.jsonl`에 축적하고, 일정 건수 이상 쌓이면 러너가 `.linda/tasks/{task-id}.json`의 프롬프트 개선안과 변경 근거를 **Draft PR/MR**로 자동 제안해 "돌릴수록 똑똑해지는 GitOps 하네스" 구현.
- **저장소 & 스키마 확장**:
  - `.linda/feedback/{task-id}.jsonl` (`.gitattributes` `merge=union` 규칙 재사용)에 `TaskFeedbackEntrySchema`(`id`, `runId`, `outputPath`, `rating`, `note`, `createdAt`, `consumedByPr`) append-only 저장.
  - `LindaTaskSchema`에 선택 필드 `selfTuning`(`enabled`, `minFeedbackCount`, `cadence`, `includeDryRunPreview`) 추가.
- **실행 흐름 & 가드레일**:
  - `OutputViewerDrawer` 피드백 바 → `POST /api/tasks/[id]/feedback`으로 Git 커밋.
  - `batchCollector`와 동일한 워크스페이스 공용 주간 워크플로(`linda-self-tuner.yml`)가 `selfTuning.enabled` 및 미처리 피드백 임계치 이상인 작업만 필터링(없으면 즉시 스킵, 열린 `linda/tune-{task-id}-*` PR 존재 시 중복 스킵).
  - 기존 불변 규약(`<!-- linda:no-issue -->`, `[SKIP]`, `@멘션`, 출력 언어) 누락을 방지하며, `linda/tune-{task-id}-{YYYYMMDD}` 브랜치로 단일 파일(`.linda/tasks/{task-id}.json`) Draft PR/MR 생성(Before/After 비교 요약 + 반영 피드백 링크 + 웹훅 알림).
- **구현 단계**: Phase 1(MVP: 피드백 저장 API + `OutputViewerDrawer` 피드백 바 + 수동 튜닝 PR 트리거) → Phase 2(공용 주간 자동 워크플로 + 직전 실행 기준 Before/After 드라이런 비교).

- **권장 구현 순서**: 공통 기반(`FEAT-04` `[SKIP]` 규약 + `FEAT-06` 내장 변수) → `FEAT-11`(`url_diff`) → `FEAT-12`(`repo_files` + 단일 파일 PR) → `FEAT-13`(`chainRunId` 통합 뷰어 + 비동기 연쇄 프리셋) → `FEAT-14`(자기 회고형 Prompt Tuning PR)

---

## 2. 미해결 버그 · 보안 · 세부 결함

### [x] SEC-01. `LINDA_SESSION_SECRET` 미설정 시 기본 키 폴백 차단
- **해결**: `NODE_ENV === "production"`에서 `LINDA_SESSION_SECRET`이 비어 있으면 즉시 에러를 throw하도록 차단(`src/lib/session.ts`).

### [x] SEC-02. 공개 셀프호스팅 환경용 임의 URL SSRF 방지 옵션
- **해결**: `LINDA_BLOCK_PRIVATE_URLS=true` 옵트인 시 사설 IP·메타데이터(`169.254.169.254`)·DNS 리졸빙 우회·리다이렉트를 차단하는 `src/lib/url-guard.ts` 추가 및 `gitlab-pat`/`gitlab.ts`/`secret-verify.ts` 적용.

### [x] BUG-01. 캘린더 타임존 불일치
- **해결**: `cron-utils.ts`에 타임존 유틸(`getZonedDateKey`, `getZonedMinutesOfDay`, `formatTimeInTimezone`, `buildZonedDate`)을 추가하고 `WeekTimeGrid`/`MonthGrid`/`AgendaView` 전체에 워크스페이스 `timezone` 반영.

### [x] BUG-02. 저장소·시크릿 100개 조회 상한 (페이지네이션 누락)
- **해결**: GitHub `Link` 헤더(`rel="next"`) 및 GitLab `x-next-page` 헤더 기반 페이지네이션 루프(최대 10페이지)를 `listRepositories()`와 `listSecretNames()`에 적용.

---

## 3. 기획 · UX 개선 백로그

### [ ] UX-02. 초기 진입 장벽 완화 및 타겟 포지셔닝 명확화
- **문제**: 시작을 위해 GitHub/GitLab 계정 + PAT(`repo`, `workflow`) + AI API 키 종량제 + Private 저장소 개념을 모두 거쳐야 함. 비개발자에게는 허들이 높고, 개발자에게는 기존 cron/Actions/n8n 대비 명확한 차별점이 필요.
- **진행**: 첫 화면과 시작 단계에서 전문 용어와 필수 입력을 줄임(`UX-05`). 이미 스티커가 있는 팀 저장소에 들어온 사람에게는 키를 묻지 않음.

### [~] FEAT-02. 컨텍스트 입력 소스 확장
- **현황**: `git_items`(GitHub/GitLab Issues & PR/MR)는 추가 완료(`f09057a`).
- **남은 과제**:
  - Gmail, Google Calendar, Slack/Teams, Jira/Linear, Notion 등 실무 데이터 소스 연동 검토.
  - `URL` 소스의 SPA/로그인 필요 페이지/봇 차단 사이트 한계 보완(헤드리스 추출 또는 인증 헤더 지원).
  - 온보딩 프리셋(`일일 업무 회고 요약`)이 실제 연결된 컨텍스트 기반으로 동작하도록 개선.

### [x] UX-03. 주간 시간표 밀집 및 비동기 실행(지연/Batch) 표현 개선
- **문제**: 자동화 작업은 오전 8~9시·오후 5~6시에 몰리고 실제 실행은 10~30초인데 `durationMinutes`(기본 30분) 높이 카드로 그려져 작업이 늘어나면 겹침. GitHub Actions `schedule` 지연(5~30분) 및 Batch API 비동기 완료 시점과도 메타포가 어긋남.
- **현황**: 기본 화면이 시각 대신 날짜 단위의 스티커 캘린더(`UX-05`)로 바뀌어 첫 화면의 밀집은 해소. `시간표`는 캘린더의 주간 보기로 바꿔, 시각마다 칸을 나누고 연쇄 작업을 스티커 하나로 묶어 겹치지 않음. 지연·배치는 실제 시작 시각과 `배치 대기` 상태로 표시.

### [~] FEAT-03. 반복 실행 중복 방지(기억) 및 결과 탐색 고도화
- **현황**: 인박스 검색, 작업별 히스토리 탐색, 월간 비용 대시보드·예산 상한 가드레일은 추가 완료(`f09057a`).
- **남은 과제**:
  - 반복 작업에서 "이전 실행에서 이미 다룬 항목 제외"를 위한 내장 중복 방지/기억 옵션(직접 `@self` 멘션을 짜지 않아도 되도록).
  - 결과물 본문 전체 통합 검색 및 특정 작업의 시계열 diff/비교 뷰.

---

## 4. CI · 스키마 · UI 동기화 백로그 (YAML/JSON 수동 편집 방지)

워크플로우 파일이 `# Managed by Linda — DO NOT EDIT MANUALLY`로 덮어써지므로, 실무 요구사항을 UI/스키마로 흡수해 수동 편집 이탈을 줄여야 하는 항목들입니다.

### [~] CI-01. 사내망·셀프호스티드 CI 러너 설정 지원
- **완료**: 워크스페이스 기본 러너 지정(`config.json`의 `ciRunner` → GitHub `runs-on` 라벨 / GitLab `tags`), 비공개 저장소 제한, 러너 상태 확인, 10분 이상 대기 경고.
- **남은 과제**:
  - 작업별 러너 지정 (GitLab은 공용 `.gitlab-ci.yml`을 러너 조합별로 나누고 작업 저장·삭제 시 재생성 필요).
  - GitHub `timeout-minutes`, 러너 그룹, GitLab `image`, `HTTP_PROXY` / `NODE_EXTRA_CA_CERTS` 설정.
  - Windows 러너 지원, 사내 AI 주소 허용, GitLab 밀린 실행의 중복 방지(`resource_group`).

### [ ] CI-02. 시간 스케줄 외 이벤트 트리거 지원
- Cron·단발·`after_task` 외에 `push`, `pull_request`, `issues`, `repository_dispatch` 등 이벤트 기반 트리거 지원.

### [ ] CI-03. 실행 전/후 커스텀 셸 스텝 삽입
- `pnpm audit`, 테스트 실행, `gh` CLI 조회 등 전처리·후처리 커스텀 스텝을 워크플로우에 안전하게 선언할 수 있는 구조.

### [ ] UX-04. 스키마·러너에 구현된 세부 옵션의 UI 노출
- **위치**: `src/components/calendar/editor/`
- **내용**:
  - 작업별 웹훅 채널 분리(`notifications.overrideWebhookSecretName`) 및 성공/실패 개별 알림(`onSuccess`, `onFailure`) UI 노출 (현재 저장 시 `true`로 덮어쓰는 문제 해결).
  - `mentionOptions`(`onMissingMention`, `maxCharsPerMention`), `RSS/URL`의 `maxItems`·`label`, `git_commits`의 `maxDiffChars` 조절 UI 노출.

### [ ] FEAT-04. 조건부 스킵(`[SKIP]`) 공통 규약 및 변경 없음(No-op) 옵션
- **공통 기반 (최우선)**: 소스 단계(`git_commits`·`git_items` 신규 0건, `url_diff` 변경 없음) 또는 AI 응답 단계(`[SKIP]` 마커)에서 중단하면 불필요한 LLM 호출·커밋·웹훅 알림을 생략해 비용과 알림 피로를 차단.

### [ ] FEAT-05. 인증 헤더·POST·JSON 파싱 지원 HTTP API 컨텍스트 소스
- 무인증 `GET` HTML 추출 외에 `Authorization` 헤더(시크릿 참조), `POST`, JSON 필드 선택을 지원해 사내 API·Notion·Jira·Linear 연동 가능하게 확장.

### [ ] FEAT-06. 프롬프트 내장 변수(`{{today}}` 등) 및 수동 실행 파라미터(`workflow_dispatch inputs`)
- **1차(우선)**: 러너 실행 시점 내장 변수(`{{today}}`, `{{weekday}}` 등)를 프롬프트 치환 규칙으로 통일.
- **2차(선택)**: 수동 실행 시 PR 번호·주제 등 입력 파라미터(`workflow_dispatch inputs` / GitLab Pipeline Variables) 전달은 실제 수요 확인 후 확장.

### [ ] FEAT-07. Git Diff 경로 필터링(`include`/`exclude`)
- `isSkippableDiffFile()`의 하드코딩(lockfile, `.min.js`)을 넘어, 모노레포 디렉터리 지정 및 테스트 스냅샷·자동생성 코드 제외 패턴 설정 지원.

### [ ] FEAT-08. 다중 선행 작업 수렴(Fan-in)
- `after_task`의 `parentTaskId`를 복수 지원해 *"A와 B가 모두 끝난 뒤 C 종합 리포트 실행"* 같은 병렬 수렴 파이프라인 구성.

### [ ] FEAT-09. 모델·엔드포인트 세부 옵션 확장
- 추론 모델의 `reasoning effort` / `thinking budget` 설정 및 Azure OpenAI(`api-key` 헤더 + `api-version` 쿼리), OpenRouter(`HTTP-Referer`) 등 커스텀 헤더/인증 변형 지원.

### [ ] FEAT-10. 출력 저장 경로 커스터마이징 및 단일 파일 PR 갱신
- `outputs/{task-id}/YYYY-MM-DD_HHmm.md` 고정 경로 외에 특정 단일 문서(`docs/WEEKLY.md`, `INDEX.md` 등) 덮어쓰기/PR 갱신 및 JSON 구조화 출력 지원(`FEAT-12` 연계, 다중 파일 편집은 `coding_agent`에 위임).

---

## 5. 해결 완료 아카이브

### [x] GitHub Actions 단발성 작업(`mode: "once"`) `git push` 실패 (`f09057a`)
- `runner.mjs`에서 `.github/workflows/linda-*.yml` 삭제 로직을 제거하고 완료 상태 가드에 의존하도록 변경해 기본 `GITHUB_TOKEN`의 `workflows` 권한 부족으로 인한 push 실패 해결.

### [x] GitLab OAuth 2시간 만료 및 첫 실행 `git push` 실패 (`f09057a`)
- GitLab OAuth 회전 리프레시 토큰 저장·자동 갱신(동시 요청 중복 제거 포함) 및 Project Access Token 기반 `LINDA_GIT_TOKEN` 자동 프로비저닝(사용자 PAT 비덮어쓰기) 구현.

### [x] 동시 실행 시 `.linda/logs/YYYY-MM.jsonl` Git Rebase 충돌 (`f09057a`)
- `.gitattributes` `merge=union` 규칙과 `commitAndPush` 내 결정적 `:2:`/`:3:` 충돌 병합 및 안전한 `rebase --abort` 복구 로직 추가.

### [x] 배치 미사용 시 GitHub Actions 무료 쿼터 상시 소모 (`f09057a`)
- 초기화 시 배치 컬렉터 자동 생성 제거 및 대기 배치가 있을 때만 GitHub 워크플로 enable/disable·GitLab 스케줄 토글로 동작하도록 최적화.

### [x] 전역 설정 변경·연쇄 실행 시 워크플로우 시크릿 동기화 누락 (`f09057a`)
- 전역 설정 및 `after_task` 변경 시 기존 작업 워크플로우와 배치 컬렉터 `env:` 블록을 일괄 재생성해 커스텀 엔드포인트 키와 자식 작업 웹훅 시크릿 동기화.

### [x] `git_commits` 평일 스케줄 주말 커밋 누락 (`f09057a`)
- `git_commits`에 `sinceMode: "last_run"` 추가.

### [x] 웹훅 알림 원문 링크 부재 및 결과 후속 액션 기초 (`f09057a`)
- Slack/Discord/Generic 웹훅에 멀티라인 미리보기 및 커밋된 결과물 직링크 추가.
- 결과 뷰어(`OutputViewerDrawer`)에서 후속 질문 단발 실행, GitHub/GitLab 수동 이슈 생성 및 이슈/PR 코멘트 작성 기능 추가.

### [x] 월간 비용 가시성·예산 가드레일 및 인박스 검색 (`f09057a`)
- UI·러너 공통 모델 가격표(Batch 50% 할인 포함) 기반 월간 예상 비용 대시보드와 예산 상한 자동 일시정지 가드레일, 인박스 검색 및 작업별 히스토리 탐색 추가.

### [x] 자동 이슈 생성 & 헤드리스 코딩 에이전트 (`FEAT-01`)
- AI 작업 `postActions`(`create_issue`) 및 독립 `coding_agent` 작업 유형(Claude Code / Codex CLI / Gemini CLI, 소프트 타임아웃, 셀프호스팅 PATH 우선/임시폴더 정리, Draft PR/MR + `Closes #N`, 연결 이슈 코멘트, 기본 브랜치 푸시 차단) 추가.
- GitHub Actions 워크플로 권한(`issues: write`, `pull-requests: write`)·타임아웃 자동 계산 및 GitLab CI `image: node:20` 전환.

### [x] 캘린더 월 뷰 개편 & 타임존 정합성 (`UX-01`, `BUG-01`)
- `주 · 월 · 목록` 3탭 개편 및 `MonthGrid` 컴포넌트 추가.
- `cron-utils.ts` 타임존 헬퍼 기반으로 `WeekTimeGrid`, `MonthGrid`, `AgendaView`의 날짜·시각 표시 및 드래그 리스케줄을 워크스페이스 `timezone`에 통일.

### [x] 보안 강화 & 페이지네이션 (`SEC-01`, `SEC-02`, `BUG-02`)
- 프로덕션 `LINDA_SESSION_SECRET` 폴백 차단, `LINDA_BLOCK_PRIVATE_URLS=true` 옵트인 SSRF 가드(`src/lib/url-guard.ts`), GitHub `Link` 및 GitLab `x-next-page` 기반 저장소·시크릿 페이지네이션 적용.


### [x] 종료된 모델 교체 · 설정 덮어쓰기 방지 · 배치 결과 유실 방지
- 기본 모델 목록을 현행 모델로 교체하고, `temperature`를 받지 않는 모델에는 보내지 않도록 변경(`src/lib/constants.ts`, 러너 v0.8.1).
- `.linda/config.json`이 유효하지 않으면 기본값으로 대체해 저장하지 않고 409로 중단하며, 화면에 원인을 표시.
- 배치 조회의 일시 오류(429·5xx·인증·네트워크)는 대기 상태로 유지하고, 48시간 만료 판정은 결과 조회 이후에 수행.
