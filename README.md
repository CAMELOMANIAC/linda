# 린다 (Linda) — 캘린더 기반 GitOps AI 자동화 하네스

채팅 중심 AI의 피로도를 줄이고, 시간표·타임라인 GUI에서 여러 AI 모델에게 업무 스케줄을 배정하는 **DB 없는 GitOps 비동기 AI 워크플로우 앱**입니다.

## 제품 포지셔닝

린다는 즉각적인 응답을 주고받는 **수동 즉시 질의 도구가 아니라, 기다림이 상관없는 비동기·정기 심층 작업**에 최적화된 AI 자동화 하네스입니다.

- **핵심 활용 시나리오**: 주간 경쟁사/투자 리서치 3단계 교차 검증, 정기 기술 동향·변경점 교차 감사, PR/문서 야간 2차 리뷰, 웹 페이지 정밀 변경 감지(`url_diff`), 저장소 문서/노트 정기 정리
- **연쇄 검증 구조**: 멀티 모델 연쇄 프리셋(`after_task` + `@멘션`)과 `chainRunId` 기반 통합 결과 뷰어를 통해, 여러 모델이 수집 → 반론(Red-Team) → 종합 단계를 비동기적으로 수행한 결과를 한 화면에서 검토합니다.

## 핵심 특징

- **Zero-DB · Git as SSOT**: 모든 작업 설정, 공용 러너, 실행 이력, 결과물 마크다운이 사용자의 Private Git 저장소(`linda-workspace`)에 저장됩니다.
- **멀티 백엔드 어댑터 (`SchedulerProvider`)**:
  - **GitHub Actions**: 작업별 `.github/workflows/linda-{id}.yml` 자동 생성, 사용자 타임존 → UTC/요일 시프트 자동 변환, Secrets 암호화(`crypto_box_seal`).
  - **GitLab CI/CD**: GitLab.com OAuth 및 **사내망 셀프호스티드 GitLab(URL + PAT)** 지원, `cron_timezone` 네이티브 활용, Pipeline Schedules REST API CRUD.
  - **데모 모드**: 토큰 없이 즉시 스티커 캘린더, `@멘션` 자동완성, 결과 뷰어, 시뮬레이션 실행을 체험할 수 있습니다.
- **무의존성 공용 러너 (`.linda/runner.mjs`)**: Node.js 20+ 내장 `fetch`만 사용해 매 실행 시 `npm install` 시간이 사라집니다.
  - OpenAI · Anthropic · Gemini · OpenAI 호환 커스텀 엔드포인트(OpenRouter, 사내 LLM)
  - 네이티브 웹 검색 옵션 + URL / RSS 사전 수집
  - `@이전작업` 최신 성공 결과 주입 + 선행 작업 완료 직후 자동 연쇄(`after_task`)
  - 단발성 예약 실행 완료 후 자동 비활성화
  - Slack / Discord / 범용 Webhook 알림

## 저장소 구조 (`linda-workspace`)

```text
linda-workspace/
├── .linda/
│   ├── config.json              # 타임존, runnerVersion, 기본 모델, 커스텀 엔드포인트, 알림
│   ├── runner.mjs               # 무의존성 AI 실행 러너 (원클릭 업데이트 지원)
│   ├── tasks/{task-id}.json     # 작업 정의
│   └── logs/YYYY-MM.jsonl       # 캘린더 빠른 조회용 월별 실행 요약 인덱스
├── .github/workflows/
│   └── linda-{task-id}.yml      # (GitHub) 작업별 크론 + workflow_dispatch
├── .gitlab-ci.yml               # (GitLab) 공용 파이프라인 템플릿
└── outputs/{task-id}/
    └── YYYY-MM-DD_HHmm.md       # YAML Frontmatter + AI 결과 마크다운
```

## 로컬 실행

```bash
cp .env.example .env.local
# LINDA_SESSION_SECRET 설정 (openssl rand -hex 32)
# 필요 시 GITHUB_CLIENT_ID/SECRET, GITLAB_CLIENT_ID/SECRET 설정

pnpm install
pnpm dev
```

브라우저에서 `http://localhost:3000`을 열면 OAuth, PAT(GitHub / 셀프호스티드 GitLab), 또는 데모 모드로 바로 시작할 수 있습니다.

## 테스트 & 빌드

```bash
pnpm test       # Cron 변환, GitHub Secret 암호화, runner.mjs E2E 통합 테스트
pnpm typecheck  # TypeScript 정적 검증
pnpm build      # Next.js 프로덕션 빌드
```

## 셀프호스팅 러너에서 작업 실행

설정의 "알림 & 기본 설정" 탭에서 **기본 실행 러너**를 "직접 지정"으로 바꾸고 러너의 라벨(GitHub) 또는 태그(GitLab)를 입력하면 모든 작업과 배치 결과 수집이 그 러너에서 실행됩니다.

- **비공개 저장소**에서만 사용할 수 있으며, 리눅스 러너만 지원합니다.
- **GitHub**: 러너에 `git`과 `curl`이 필요합니다. `self-hosted` 라벨은 자동으로 포함됩니다.
- **GitLab**: Docker 방식 러너를 권장합니다. 셸 방식이면 `git`과 Node.js 20을 미리 설치하세요.
- 저장소에 접근할 수 있는 사람은 러너에서 명령을 실행할 수 있습니다. 권한을 제한한 전용 계정과 항상 켜져 있는 공용 서버를 사용하세요.
- 러너가 꺼져 있으면 작업은 대기하며, 클라우드로 자동 전환되지 않습니다.

## Docker 셀프호스팅

```bash
docker build -t linda .
docker run -p 3000:3000 --env-file .env.local linda
```
