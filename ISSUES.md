# Linda (린다) 현실적 문제점 분석 리포트

코드베이스와 실제 사용 흐름을 기준으로, **실제로 배포·운영할 때 바로 부딪히는 기술적 결함**과 **실사용에서 발목을 잡는 기획·UX적 한계**만 추려 정리했습니다.

---

## Part 1. 기술·구현 측면의 현실적 문제

### 1. 실제 실행 시 바로 실패하는 버그 (최우선)

#### 1-1. GitHub Actions 단발성 작업(`mode: "once"`)의 `git push` 실패
- **위치**: `src/lib/runner-template.ts` (`deactivateOneTimeTask`, `generateGitHubWorkflowYaml`)
- **원인**: 단발성 작업이 성공하면 `deactivateOneTimeTask()`가 `.github/workflows/linda-{id}.yml`을 삭제한 뒤 `commitAndPush()`를 호출합니다. 그러나 `generateGitHubWorkflowYaml()`은 기본 `GITHUB_TOKEN`으로 체크아웃하며, GitHub Actions 정책상 기본 `GITHUB_TOKEN`은 `workflows` 권한이 없어 `.github/workflows/` 하위 파일 변경 커밋 push를 무조건 거절합니다.
- **영향**: 단발성 작업은 AI 호출이 성공하더라도 push가 5회 재시도 끝에 실패하며, 결과물(`.md`), 실행 로그(`.jsonl`), 완료 상태(`status: "completed"`) 커밋이 통째로 반영되지 않습니다.
- **방향**: `runner.mjs`에 이미 단발성 재실행 방지 가드가 있으므로 워크플로우 파일 삭제를 제거하거나, `workflow` 권한이 있는 토큰으로 체크아웃하도록 변경해야 합니다.

#### 1-2. GitLab OAuth 2시간 만료 및 첫 실행 `git push` 실패
- **위치**: `src/app/api/auth/gitlab/callback/route.ts`, `src/lib/providers/gitlab.ts` (`ensureInitialized`)
- **원인**:
  1. GitLab OAuth 콜백이 `access_token`만 세션에 저장하고 `refresh_token`을 저장·갱신하지 않습니다. GitLab OAuth 액세스 토큰은 기본 2시간 만료인 반면 세션 쿠키는 14일간 유지되어, 2시간 뒤부터 로그인 상태는 유지된 채 모든 API 요청이 401로 실패합니다.
  2. `ensureInitialized()`가 `authType === "pat"`일 때만 `LINDA_GIT_TOKEN` CI 변수를 자동 등록합니다. OAuth 로그인 사용자는 `.gitlab-ci.yml`이 `git remote set-url`을 실행하지 못하고 push 권한이 없는 기본 `CI_JOB_TOKEN`으로 push를 시도하다 실패합니다.

#### 1-3. 동시 실행 시 `.linda/logs/YYYY-MM.jsonl` Git Rebase 충돌로 결과 유실
- **위치**: `src/lib/runner-template.ts` (`commitAndPush`, `finalizeTaskResult`)
- **원인**: 두 개 이상의 작업이 비슷한 시각에 완료되어 같은 달의 `.linda/logs/YYYY-MM.jsonl` 맨 끝줄에 각자 append하면, 뒤늦게 push하는 러너의 `git pull --rebase --autostash`에서 텍스트 충돌이 발생합니다.
- **영향**: 충돌 해소나 `git rebase --abort` 로직이 없어 5회 재시도 후 예외로 종료되며, 해당 실행의 결과물과 로그가 저장소에 올라가지 않습니다.
- **방향**: 실행별 개별 로그 파일(또는 `outputs/` 메타데이터 인덱싱) 구조로 바꾸거나, rebase 충돌 시 `.jsonl` 양쪽 라인을 병합하는 복구 로직이 필요합니다.

---

### 2. 비용·운영 쿼터 문제

#### 2-1. 배치 기능을 쓰지 않아도 GitHub Actions 무료 쿼터의 ~70% 상시 소모
- **위치**: `src/lib/providers/github.ts` (`ensureInitialized`), `src/lib/runner-template.ts` (`generateGitHubBatchCollectorYaml`)
- **원인**: 워크스페이스 초기화 시 `.github/workflows/linda-batch-collector.yml`이 기본 생성되며 `*/30 * * * *`(30분마다) 스케줄로 실행됩니다.
- **영향**: 대기 배치가 없을 때 Node 설치를 건너뛰더라도 GitHub Actions는 Job 실행당 **최소 1분 단위로 올림 과금**합니다. 배치 기능을 전혀 쓰지 않는 워크스페이스도 `48회/일 × 30일 = 월 ~1,440분`을 소비해, Private 저장소 무료 한도(월 2,000분)의 70% 이상이 유휴 상태에서 빠져나갑니다.
- **방향**: 배치 모드 작업을 실제로 처음 생성할 때만 컬렉터 워크플로우를 활성화하거나, 대기 배치가 없을 때 스케줄을 끄는 구조가 필요합니다.

---

### 3. 설정 변경 시 동기화 누락

#### 3-1. 전역 설정 변경이 기존 작업 워크플로우에 미반영
- **위치**: `src/app/api/workspace/config/route.ts`
- **원인**: 설정 저장(`PUT /api/workspace/config`) 시 `.linda/config.json`과 `linda-batch-collector.yml`만 업데이트하고 기존 `.github/workflows/linda-*.yml`은 재생성하지 않습니다.
- **영향**: 커스텀 엔드포인트를 새로 등록하거나 기본 웹훅 시크릿 이름(`defaultWebhookSecretName`)을 변경해도, 기존 작업을 일일이 다시 저장하기 전까지는 워크플로우 `env:` 블록에 새 시크릿이 전달되지 않습니다.

#### 3-2. 배치 수집 및 `after_task` 연쇄 실행 시 시크릿 누락
- **위치**: `src/lib/runner-template.ts` (`generateGitHubBatchCollectorYaml`, `generateGitHubWorkflowYaml`)
- **원인**: `linda-batch-collector.yml`에는 `config.customEndpoints`의 API 키 시크릿과 개별 작업의 `overrideWebhookSecretName`이 주입되지 않습니다. 개별 작업 워크플로우 역시 자기 자신의 `overrideWebhookSecretName`만 주입하고 자식 작업(`after_task`)의 개별 웹훅은 포함하지 않습니다.
- **영향**: 배치 완료 후 연쇄 실행되는 자식 작업이 커스텀 엔드포인트나 별도 웹훅을 쓰면 환경 변수가 비어 있어 실패하거나 알림이 누락됩니다.

---

### 4. 셀프호스팅 / 외부 배포 시 보안·안정성

- **`LINDA_SESSION_SECRET` 미설정 시 기본 키 폴백 (`src/lib/session.ts`)**: 환경 변수가 비어 있으면 소스코드에 하드코딩된 문자열로 JWE 쿠키를 암호화합니다. 쿠키 안에 사용자의 GitHub/GitLab `accessToken`이 저장되므로, 프로덕션(`NODE_ENV === "production"`)에서는 기본 키 폴백 대신 즉시 에러를 발생시켜야 합니다.
- **임의 URL 서버 사이드 요청 / SSRF (`src/app/api/auth/gitlab-pat/route.ts`, `src/lib/secret-verify.ts`)**: 사내망 GitLab과 사내 LLM 지원을 위해 사용자가 입력한 임의 `baseUrl`로 서버가 직접 `fetch`합니다. 개인 로컬 환경에서는 문제없지만 클라우드(AWS/GCP 등)에 공개 호스팅할 경우 내부망/메타데이터(`169.254.169.254`) 접근 경로가 될 수 있어, 공개 배포용 사설 IP 차단 옵션이 필요합니다.

---

### 5. 기타 확인된 세부 결함

- **캘린더 타임존 불일치 (`src/components/calendar/WeekTimeGrid.tsx`)**: `timezone` prop을 받지만 실제로는 사용하지 않고 브라우저 로컬 시간(`date.getHours()`)으로 카드를 배치합니다. 워크스페이스 타임존과 다른 시간대에서 접속하면 표시 시각이 어긋납니다.
- **저장소·시크릿 100개 조회 상한 (`src/lib/providers/github.ts`, `gitlab.ts`)**: `per_page=100` 단일 페이지 조회만 수행해 저장소가 100개 이상인 계정에서는 원하는 저장소가 목록에 나타나지 않을 수 있습니다.

---

## Part 2. 기획·UX 측면의 현실적 한계 (활용하기 어려운 지점)

기술적 버그를 모두 고치더라도, 실제 사용자가 매일 켜서 쓰기까지 걸리는 **구조적·기획적 마찰**입니다.

### 1. 타겟 사용자와 진입 장벽의 괴리
- **문제**: "채팅 피로도를 줄이는 캘린더 기반 AI 자동화"라는 가치는 일반 실무자·지식노동자에게도 매력적이지만, 실제 시작하려면 **GitHub/GitLab 계정 + PAT(`repo`, `workflow` 스코프) 발급 + AI API 키 별도 종량제 결제(ChatGPT Plus·Claude Pro 구독과 별도) + Private 저장소 개념**을 모두 통과해야 합니다.
- **현실적 딜레마**: 비개발자에게는 초기 세팅 허들이 지나치게 높고, 반대로 이 과정을 쉽게 통과하는 개발자/파워유저 입장에서는 이미 로컬 cron, GitHub Actions 직접 작성, n8n/Make 같은 익숙한 대안이 있어 **어느 쪽에도 딱 맞지 않는 중간 지대**에 놓이기 쉽습니다.

### 2. 컨텍스트 입력 소스의 빈약함 → '내 진짜 업무'를 맡기기 어려움
- **문제**: 현재 외부 데이터 소스는 `URL(단순 HTML 텍스트 추출)`, `RSS`, `Git 커밋/Diff` 3가지뿐입니다.
- **현실적 한계**:
  - 실제 직장인·개발자의 반복 업무는 대부분 **Gmail, Google Calendar, Slack/Teams, Jira/Linear, GitHub Issues/PR, Notion** 데이터에서 발생합니다.
  - 온보딩 기본 프리셋 중 하나인 `일일 업무 회고 요약`도 연결된 데이터가 없어(`contextSources: []`), 매일 퇴근 전 뻔한 일반론 템플릿만 반복 생성하게 됩니다.
  - `URL` 수집은 단순 `fetch` + HTML 태그 제거 방식이라 로그인 필요 페이지, SPA(클라이언트 렌더링), 봇 차단 뉴스 사이트에서는 본문을 거의 가져오지 못합니다.
  - 결과적으로 실전에서 꾸준히 유지할 만한 유스케이스가 **"RSS/웹검색 기반 뉴스 브리핑"**과 **"Git 커밋/Diff 리뷰"** 정도로 좁아집니다.

### 3. `git_commits`의 평일 스케줄 + 고정 `sinceHours` 누락 구조
- **문제**: 기본 스케줄이 평일(`1-5`)이고 `git_commits` 기본 조회 범위가 `sinceHours: 24`입니다.
- **현실적 한계**: 월요일 오전 9시에 실행되면 일요일 오전 9시 이후 커밋만 긁어오므로 **금요일 주간·저녁 및 토요일 커밋이 통째로 누락**됩니다. 실무에서 코드 리뷰/취약점 점검 용도로 쓰려면 "마지막 성공 실행 시각 이후(`since last run`)" 또는 "마지막으로 본 커밋 SHA 이후" 기준 수집이 필요합니다.

### 4. 단방향 보고서 생성의 한계 (읽고 끝나는 구조)
- **문제**: 실행 결과가 마크다운 파일 저장 + 웹훅 알림으로 끝나며, 후속 상호작용이 없습니다.
- **현실적 한계**:
  - **웹훅 알림의 실용성 부족**: `runner.mjs`가 본문 앞 **260자만 잘라서 전송**하고 결과물 뷰어나 GitHub 파일로 바로 가는 **링크조차 포함하지 않습니다.** 슬랙/디스코드 알림을 받아도 전체 내용을 보려면 직접 앱이나 GitHub에 들어가 찾아야 하므로, 며칠 지나면 알림을 무시하게 됩니다.
  - **후속 대화·액션 불가**: AI 브리핑이나 코드 리뷰를 읽었을 때 가장 자연스러운 다음 행동은 *"3번 항목만 더 파줘"*, *"이 리뷰 내용을 해당 커밋/PR에 코멘트로 남겨줘"*인데, 현재는 수정·재질문이나 외부 쓰기 액션(PR 코멘트, 이슈 생성, 이메일 초안 등)으로 이어지지 않습니다.

### 5. '주간 시간표(캘린더)' UI 메타포와 실제 자동화 특성의 충돌
- **문제**: 캘린더 타임그리드는 데모 임팩트와 직관성이 좋지만, 실제 AI 스케줄 업무의 패턴과 어긋나는 지점이 있습니다.
- **현실적 한계**:
  - **특정 시간대 몰림**: 실무 자동화 작업은 대부분 오전 8~9시(아침 브리핑·어제 커밋 점검)와 오후 5~6시(마감 요약)에 몰립니다. 실제 실행은 10~30초인데 캘린더에는 `durationMinutes`(기본 30분) 높이 카드로 그려져, 작업이 5~10개만 넘어가도 아침 시간대가 겹치고 복잡해집니다.
  - **정시 실행 보장 불가**: GitHub Actions `schedule`은 정시 부하로 5~30분 지연되거나 드물게 드롭됩니다. 또한 Batch API 모드는 제출 후 수 시간~24시간 내 완료되므로 "캘린더의 특정 시간 칸"이라는 개념과 실제 완료 시점이 맞지 않습니다.

### 6. 반복 실행 시 중복 방지(기억) 및 결과 탐색·비용 통제 부재
- **중복 방지**: 매일 도는 뉴스 브리핑 등에서 "어제 이미 다룬 이슈 제외"를 하려면 사용자가 직접 프롬프트에 자기 자신(`@self`)을 멘션해 설계해야 합니다.
- **결과 소비·검색**: 마크다운 파일이 `outputs/`에 계속 쌓이지만 앱 내에 **과거 결과물 통합 검색**이나 **특정 작업의 시계열 히스토리 비교 뷰**가 없어, 시간이 지날수록 "쌓이기만 하고 다시 찾지 않는 아카이브"가 되기 쉽습니다.
- **비용 가드레일 부재**: API 키를 등록하고 `webSearch: true`나 상위 모델(`gemini-2.5-pro`, `gpt-4.1`, `claude-sonnet-4-5`) + `after_task` 연쇄 작업을 켜두면 백그라운드에서 매일 과금이 누적되는데, **월간 예상 비용 표시나 토큰/비용 상한(자동 일시정지)** 장치가 없어 사용자가 방치 시 예상치 못한 API 요금을 맞을 수 있습니다.

---

## Part 3. 세부 기능 부족으로 YAML·JSON을 직접 수정해야 하는 지점

워크플로우 파일이 `# Managed by Linda — DO NOT EDIT MANUALLY`로 자동 생성·관리되기 때문에, **실무 요구사항 때문에 YAML을 직접 고쳐도 UI에서 작업을 저장하거나 러너를 업데이트하면 덮어써지는 구조적 마찰**이 발생합니다.

### 1. CI 실행 환경 제약 때문에 YAML을 직접 고쳐야 하는 경우

- **사내망·셀프호스티드 CI 러너 설정 불가 (`runs-on`, `tags`, 커스텀 이미지, 프록시/CA)**
  - GitHub Actions는 `runs-on: ubuntu-latest`, `timeout-minutes: 15`로 고정되어 있고, GitLab CI는 `image: node:20-alpine`으로 고정되어 있습니다.
  - 실제 사내 GitLab CI는 대부분 **전용 Runner `tags`**, **사내 컨테이너 레지스트리 이미지**, **`HTTP_PROXY` / `NODE_EXTRA_CA_CERTS`** 설정이 필수이지만 UI에서 지정할 수 없어 결국 `.gitlab-ci.yml`을 직접 수정해야 합니다.
- **시간 스케줄 외 이벤트 트리거 불가 (`push`, `pull_request`, `repository_dispatch`)**
  - Cron·단발·선행작업(`after_task`)만 지원해 *"PR이 열릴 때 자동 리뷰"*, *"main 브랜치 push 직후 변경점 요약"*, *"외부 시스템 Webhook으로 즉시 실행"* 같은 개발 실무 트리거는 YAML의 `on:` 블록을 직접 작성해야 합니다.
- **실행 전/후 커스텀 셸 스텝 삽입 불가**
  - `pnpm audit`, 테스트 실행, 로그/DB 조회, `gh issue list` 같은 CLI 결과를 수집해 AI에게 넘기는 전처리·후처리 스텝을 붙일 수 없어, 복합 파이프라인은 별도 YAML을 직접 짜야 합니다.

### 2. 스키마·러너에는 구현되어 있으나 UI에 없어 JSON을 직접 편집해야 하는 경우

- **작업별 웹훅 채널 분리 및 성공/실패 알림 선택**
  - `schemas.ts`와 `runner.mjs`에는 `notifications.overrideWebhookSecretName`, `onSuccess`, `onFailure`가 이미 구현되어 있습니다.
  - 하지만 `TaskEditorDrawer.tsx`에는 "Webhook 알림 전송" 체크박스 1개만 있고 저장 시 `onSuccess: true, onFailure: true`로 고정해 덮어씁니다. 채널 분리나 실패 시에만 알림을 받으려면 `.linda/tasks/{id}.json`을 직접 편집해야 하며, `onSuccess`/`onFailure`는 UI에서 다시 저장하는 순간 초기화됩니다.
- **멘션 실패 정책·길이 제한 및 컨텍스트 소스 세부 옵션**
  - `mentionOptions`(`onMissingMention: "fail"`, `maxCharsPerMention`), `RSS/URL` 소스의 `maxItems`·`label`, `git_commits`의 `maxDiffChars`(기본 30,000자) 조절 UI가 빠져 있어 세부 튜닝 시 JSON을 직접 수정해야 합니다.

### 3. 실무 자동화로 쓰다 보면 막혀서 별도 YAML/스크립트로 빠져나가게 되는 세부 기능

- **변경 사항 없을 때 스킵(No-op) 옵션 부재**: `git_commits`에서 새 커밋이 0개여도 `(최근 24시간 내 새 커밋이 없습니다)` 문자열을 그대로 LLM에 보내 API 호출·커밋·웹훅 알림까지 모두 실행합니다.
- **인증이 필요한 HTTP API / 커스텀 헤더 수집 불가**: `url` 소스가 무인증 `GET` + 단순 HTML 텍스트 추출만 지원해, `Authorization` 헤더나 `POST`·JSON 파싱이 필요한 사내 API나 Notion·Jira·Linear API를 연결할 수 없습니다.
- **프롬프트 내 실행 시점 변수(`{{date}}` 등) 및 수동 실행 파라미터 부재**: `runner.mjs`가 프롬프트에 현재 날짜/시간을 주입하지 않아 웹 검색을 끈 작업에서는 모델이 "오늘/이번 주" 기준을 정확히 모릅니다. 또한 `workflow_dispatch`의 `inputs`를 지원하지 않아 특정 PR 번호나 주제를 넘겨 수동 실행할 수 없습니다.
- **Git Diff 경로 필터링(`include`/`exclude`) 부재**: `isSkippableDiffFile()`에 lockfile과 `.min.js`만 하드코딩되어 있어, 모노레포에서 특정 서비스 디렉터리만 리뷰하거나 테스트 스냅샷·자동생성 코드를 제외할 수 없습니다.
- **다중 선행 작업 수렴(Fan-in) 불가**: `after_task`의 `parentTaskId`가 단일 값이라 *"A와 B 작업이 모두 끝난 뒤 C 종합 리포트 실행"* 같은 병렬 수렴 파이프라인을 구성할 수 없습니다.
- **모델·엔드포인트 세부 옵션 부족**: 추론 모델(`o4-mini`, `gemini-2.5-pro`, Claude)의 추론 강도(`reasoning effort` / `thinking budget`)나 Azure OpenAI(`api-key` 헤더 + `api-version` 쿼리)·OpenRouter(`HTTP-Referer`) 같은 커스텀 헤더/인증 변형을 설정할 수 없습니다.
- **결과 저장 경로 및 출력 형식 고정**: 출력이 `outputs/{task-id}/YYYY-MM-DD_HHmm.md`로 고정되어 있어 특정 문서(`docs/WEEKLY.md` 등)를 갱신하거나 JSON 구조화 출력으로 받아 다른 자동화에 넘기기 어렵습니다.

---

## 요약: 우선 해결 권장 순서

1. **즉시 수정 (동작 버그·쿼터)**: 단발성 작업 워크플로우 삭제 push 실패, 배치 컬렉터 30분 상시 과금, `.jsonl` 동시 실행 충돌
2. **단기 개선 (실사용 체감·UI 노출)**: 웹훅 알림에 원문 링크 추가 및 작업별 웹훅/성공·실패 옵션 UI 노출, `git_commits`의 `since last run` + 변경 없음 스킵 옵션, 프롬프트 날짜 변수 주입, 전역 설정 변경 시 워크플로우 일괄 동기화, GitLab OAuth 토큰 갱신·`LINDA_GIT_TOKEN` 처리
3. **기획·확장성 고도화 (YAML 이탈 방지)**: 사내 CI용 `runs-on`/`image`/`tags`/프록시 설정 지원, 인증 헤더 지원 HTTP API·GitHub Issues/PR 소스 보강, 이벤트 트리거(`pull_request`/`push`) 및 전·후처리 스텝 확장 검토, 월간 토큰·비용 추정치 노출
