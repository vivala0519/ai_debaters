# 5. AI 제공자 연결

[← 위키 홈](./README.md)

각 AI는 아래 방식 중 하나로 연결됩니다. 연결 방식과 모델은 **브라우저별**로 선택되어 `sessionStorage` 에 저장됩니다 (키: `agora-api-settings-v1:<userKey>`).

| 제공자 | 방식 | 사용 가능 환경 | 과금 |
|---|---|---|---|
| GPT | API 키 | 모든 환경 | OpenAI API 계정 |
| GPT | ChatGPT 플랜 (`gptAuthMode: "chatgpt"`) | 로컬 `http://localhost` / `127.0.0.1` | ChatGPT Plus/Pro 사용량 |
| Claude | API 키 | 모든 환경 | Anthropic API 계정 |
| Gemini | API 키 | 모든 환경 | Gemini API 계정 |
| Gemini | Antigravity CLI (`geminiAuthMode: "antigravity"`) | 로컬 전용 | Google 구독 사용량 |

## 1. API 키

### 키 결정 우선순위 (`resolveSettings`)

```mermaid
flowchart TD
    A{"API 키 동기화 활성?"} -->|"예"| B["계정에 저장된 키만 사용 (환경변수 대체 없음)"]
    A -->|"아니오"| C{"요청에 키 포함?"}
    C -->|"예"| D["브라우저가 보낸 키"]
    C -->|"아니오"| E["서버 환경변수 OPENAI_API_KEY 등"]
```

- API 키 동기화가 활성화되어 있으면 서버는 **검증된 계정의 저장소가 유일한 근거**입니다. 키를 삭제했다면 브라우저 캐시나 공용 환경변수로 대체하지 않습니다.
- 키 형식: 공백 없는 출력 가능 ASCII, 최대 1,024자.
- 모델 이름 형식: `^[a-zA-Z0-9][a-zA-Z0-9._:-]*$`, 최대 120자.

### 엔드포인트

| 제공자 | URL | 인증 헤더 |
|---|---|---|
| OpenAI | `POST https://api.openai.com/v1/responses` | `Authorization: Bearer` |
| Anthropic | `POST https://api.anthropic.com/v1/messages` | `x-api-key`, `anthropic-version: 2023-06-01` |
| Gemini | `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` | `x-goog-api-key` |

모든 요청은 `cache: "no-store"`, `redirect: "error"` 로 보내며 OpenAI 요청은 `store: false` 입니다.

### Claude 추론 수준

**AI 연결 설정 → Claude → 추론 수준**에서 모델이 지원하는 수준을 선택하고 저장합니다. 설정은 현재 브라우저 세션에 보관됩니다. 시작 팝업에 표시된 수준을 검색, 재검색, 세 라운드의 발언에 공통 적용합니다. 연결 테스트에는 저장 전 선택한 값이 적용됩니다.

Fable 5.2의 프리즘 기본값은 기존과 같은 Low입니다. 다른 Claude 5 모델의 프리즘 기본값은 웹 검색에서 Low이고 발언은 API 기본값을 따릅니다. [Anthropic의 추론 수준 안내](https://platform.claude.com/docs/en/build-with-claude/effort)에서 각 단계의 차이를 확인할 수 있습니다.

출력 한도에 도달하면 [발언을 한 번 더 요청](./04-debate-engine.md#claude-발언이-중단된-경우)합니다. 본문을 전혀 받지 못한 경우에만 Low를 지원하는 모델에서 추가 요청의 추론 수준을 Low로 설정합니다. 저장한 설정은 바뀌지 않습니다.

### 연결 테스트

설정 화면의 **연결 테스트**는 `POST /api/connection-test` 로 "Reply with OK only." 프롬프트를 보내고 지연 시간(`latencyMs`)만 반환합니다. 생성된 내용과 키는 응답에 포함되지 않습니다. 입력란이 비어 있으면 계정에 저장된 키로 테스트합니다.

## 2. GPT — ChatGPT 플랜 (로컬 전용)

구현: [`chatgpt-auth.ts`](../../src/lib/server/chatgpt-auth.ts), [`chatgpt-store.ts`](../../src/lib/server/chatgpt-store.ts), 라우트 [`/api/auth/chatgpt/[action]`](../../src/app/api/auth/chatgpt/[action]/route.ts)

OpenAI의 OAuth 2.0 Authorization Code + **PKCE(S256)** 흐름을 사용하며, 동적 클라이언트(`dynamic_agent_client`)로 시작합니다. OAuth 클라이언트 시크릿이나 기존 Codex 자격 증명은 필요 없습니다.

```mermaid
sequenceDiagram
    participant B as 브라우저 (localhost)
    participant S as Next.js 서버
    participant O as auth.openai.com
    B->>S: POST /api/auth/chatgpt/start
    S->>S: state · nonce · verifier 생성, pending 저장
    S-->>B: 인증 URL + agora_chatgpt_session 쿠키
    B->>O: 로그인 · 플랜 사용 승인
    O->>S: GET 127.0.0.1/api/auth/chatgpt/callback?code&state
    S->>O: code 교환 (PKCE verifier)
    S->>S: ID 토큰 검증 (issuer, audience, nonce) → completion 티켓 2분
    S-->>B: 303 → localhost/api/auth/chatgpt/finish?ticket
    B->>S: finish (HttpOnly 세션 쿠키로 소유 증명)
    S-->>B: 303 → /settings?chatgpt=connected
```

핵심 포인트:

- **콜백은 `127.0.0.1`**, 원래 화면은 `localhost` 일 수 있으므로, 콜백에서 바로 연결하지 않고 *completion 티켓* 을 만든 뒤 원래 브라우저가 HttpOnly 쿠키로 소유를 증명할 때 확정합니다.
- 필수 스코프: `chatgpt.tokens.use.direct`, `resource.invoke`. 승인되지 않으면 연결을 거부합니다.
- **토큰 저장소**: `.agora/chatgpt.enc` (AES-256-GCM, 키는 `.agora/chatgpt.key`, 파일 권한 0600). 파일 잠금(`chatgpt.lock`)으로 Next.js 워커 간 갱신을 직렬화하고, 원자적 rename으로 씁니다. 세션 유효기간 30일.
- **토큰 갱신**: 만료 60초 전부터 refresh token으로 갱신하며, 회전된 refresh token이 없으면 실패로 처리합니다.
- **연결 해제**: refresh token을 OpenAI revocation 엔드포인트로 폐기(최대 2회 시도)하고 대기 중인 로그인도 무효화합니다.
- 여러 계정을 연결해 활성 계정을 선택할 수 있습니다(`select`). 다른 탭에서 계정을 바꾸면 `gptAccountId` 불일치로 409를 반환합니다.
- 플랜 요청은 `stream: true` 로 보내고 [`plan-stream.ts`](../../src/lib/server/plan-stream.ts)가 SSE를 파싱합니다. **`response.completed` 이벤트를 받아야만 성공**으로 간주하며, 응답 크기는 2 MB로 제한합니다.

## 3. Gemini — Antigravity CLI (Google 구독, 로컬 전용)

구현: [`antigravity.ts`](../../src/lib/server/antigravity.ts)

공식 Antigravity CLI(`agy`)를 자식 프로세스로 실행해 Google 계정의 구독 사용량으로 Gemini를 호출합니다.

### 준비

1. Antigravity CLI 설치
2. 터미널에서 `agy` 를 실행해 Google 계정으로 로그인
3. CLI가 API 제공자 모드가 아닌지 확인 (`~/.gemini/antigravity-cli/settings.json` 의 `modelProvider` 가 `antigravity` 이거나 없음)
4. 개발 서버 재시작 → 설정 화면에서 Gemini 연결 방식을 **Google 구독**으로 선택

### 실행 파일 탐색 (`findCli`)

`AGORA_ANTIGRAVITY_PATH` → `PATH` 의 각 디렉터리 → 기본 위치(Windows: `%LOCALAPPDATA%\agy\bin\agy.exe`, 기타: `~/.local/bin/agy`). 경로는 HTTP 입력으로 절대 받지 않습니다.

### 격리 실행 (`callLocalGemini`)

호출마다 임시 디렉터리를 만들고 끝나면 삭제합니다. 그 안에:

- `.agents/agents/agora-debater.md` — `tools: []`, `commandExecutionPolicy: off` 인 토론 전용 에이전트
- `.agents/hooks.json` + `deny-tools.cjs` — 모든 `PreToolUse` 를 거부하는 훅

사진을 첨부하면 `agy acp`가 이미지 입력을 지원하는지 확인하고 `session/prompt`에 JPEG와 텍스트를 함께 보냅니다. 사진을 읽기 위한 파일 접근이나 웹 검색을 허용하지 않습니다. 이미지 입력이 지원되지 않으면 해당 AI의 발언에 오류를 표시합니다.

사진이 없을 때는 다음 인자로 실행합니다.

`--agent agora-debater --disable-slash-commands --model <m> --input-format stream-json --output-format stream-json --print-timeout <s>`

- `shell: false`, 최대 출력 1 MiB, 허용 목록 환경변수만 전달 (서버의 AI 키·`NODE_OPTIONS`·ADC 설정은 전달하지 않음)
- 출력 파싱(`parseCliResponse`): `init` 이벤트 1회, 에이전트 이름 확인, **도구/서브에이전트 실행 이벤트가 있으면 응답 폐기**, `result.status === "SUCCESS"` 필요
- 진단 메시지는 로그인 필요 / 사용 한도 / 타임아웃 등으로 분류만 하며 원문 출력·경로·인증 URL은 노출하지 않습니다.

### 상태 확인

`GET /api/gemini-local` 은 `agy models` 를 실행해 사용 가능한 `gemini-*` 모델 목록을 반환합니다. 설정 화면은 이 목록에서 모델을 고르게 합니다.

## 로컬 전용 판정

| 함수 | 조건 |
|---|---|
| `isLocalPlanRequest` / `isLocalCliRequest` | 요청 오리진이 `http://localhost` 또는 `http://127.0.0.1` 이고, Vercel 프로덕션/프리뷰가 아님 |
| `requireLocalCliRequest` | 위 조건 + `Origin` 헤더가 요청 오리진과 정확히 일치 |

오리진 판정에는 `X-Forwarded-Host` 나 `Origin` 을 신뢰하지 않으며, `0.0.0.0` 리슨 시에만 `Host` 헤더로 실제 오리진을 복원합니다 ([`request-origin.ts`](../../src/lib/server/request-origin.ts)).
