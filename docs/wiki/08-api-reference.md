# 8. API 레퍼런스

[← 위키 홈](./README.md)

모든 Route Handler는 `runtime = "nodejs"`, `dynamic = "force-dynamic"` 이며 응답에 `Cache-Control: private, no-store` 를 붙입니다. 오류 응답 형식은 공통으로 `{ "error": "<한국어 메시지>", "code"?: "..." }` 입니다.

## 공통 규칙

| 항목 | 내용 |
|---|---|
| 인증 | `/api/auth/session`, `/api/auth/firebase/session`, `/api/auth/logout`, `/api/auth/chatgpt/callback` 외 전부 세션 쿠키 필요 → 없으면 `401 UNAUTHENTICATED` |
| 계정 헤더 | 표시된 API는 `X-Prism-Api-Key-Owner` 또는 `X-Prism-History-Owner` 에 현재 UID 필요 → 불일치 시 `409 ACCOUNT_CHANGED` |
| Origin | 상태 변경 요청은 `Origin` 이 사이트 오리진과 같아야 함 → 아니면 `403` |
| 본문 | `Content-Type: application/json` 필수 (`415`), 엄격한 UTF-8, 크기 초과 시 `413` |

---

## 토론

### `GET /api/debate`

토론 시작 전 구성 정보를 조회합니다. 헤더: `X-Prism-Api-Key-Owner`. 쿼리 `?gemini=antigravity` 이면 로컬 CLI 상태도 확인합니다.

```jsonc
{
  "liveAvailable": true,
  "availableProviders": ["gpt", "claude", "gemini"],
  "missingProviders": [],
  "providers": [{ "id": "gpt", "name": "GPT", "company": "OpenAI", "model": "gpt-5.4-mini", "color": "#537967", "description": "..." }],
  "apiKeys": { "enabled": true, "configuredProviders": ["gpt", "claude", "gemini"] },
  "chatgptConnected": false,
  "chatgptAccountId": null,
  "geminiLocalReady": false
}
```

API 키 동기화가 활성이면 `availableProviders` 는 계정에 저장된 키 기준, 아니면 서버 환경변수 기준입니다. 저장소 오류 시 `503`.

### `POST /api/debate`

토론을 실행하고 NDJSON 스트림을 반환합니다 ([이벤트 명세](./04-debate-engine.md#ndjson-이벤트-스트림)). 헤더: `X-Prism-Api-Key-Owner`. 요청 전체는 최대 4 MiB이고 주제와 사진 데이터 URL을 제외한 나머지 본문은 최대 32 KiB입니다. 주제의 글자 수에는 제한이 없지만 모델별 입력 한도가 적용됩니다. `maxDuration`은 240초입니다.

```jsonc
{
  "topic": "주 4일 근무제, 지금 도입해야 할까?",   // 필수, 공백 외 문자가 있어야 함
  "position": "…",                               // 선택, ≤ 4000자
  "mode": "live",                                // "demo" | "live"
  "photo": "data:image/jpeg;base64,…",           // 선택, 실시간 토론에만 JPEG 1장
  "research": true,                              // 선택, 실제 AI 웹 검색
  "researchTargets": ["근로 시간", "생산성"],     // 선택, 검색 전 확인한 목록
  "models": { "gpt": "gpt-5.4", "claude": "claude-sonnet-5-5", "gemini": "gemini-3.8-flash" },
  "claudeEffort": "high",                        // 선택, low / medium / high / xhigh / max
  "credentials": { "claude": "sk-ant-…" },       // 선택, 동기화 활성 시 무시됨
  "gptAuthMode": "api-key",                       // "api-key" | "chatgpt"
  "gptAccountId": "…43자…",                      // chatgpt 모드에서 확인한 계정
  "geminiAuthMode": "api-key"                     // "api-key" | "antigravity"
}
```

| 상태 | 원인 |
|---|---|
| 200 | 스트림 시작 (이후 오류는 `error` 이벤트로 전달) |
| 400 / 413 / 415 | 입력 형식·크기 |
| 401 | 미로그인, ChatGPT 미연결·만료 |
| 403 | 다른 오리진, 로컬 전용 기능을 원격에서 사용 |
| 409 | 계정 변경, 다른 탭에서 ChatGPT 계정 변경 |
| 422 | API 키 누락·형식 오류, 모델 설정 오류 |
| 503 | API 키 저장소 오류 |

스트림을 열기 전에 세 제공자의 자격 증명을 모두 확인하므로, 설정 오류는 HTTP 상태로 즉시 반환됩니다.

`photo`는 브라우저에서 변환을 마친 JPEG 데이터 URL입니다. 서버에서 Base64를 디코딩한 파일 용량(최대 2 MiB), JPEG 형식, 가로와 세로(각각 최대 2,048픽셀), 이미지 손상 여부를 검사합니다. [사진을 첨부한 토론](./04-debate-engine.md#사진을-첨부한-토론)을 참고하세요.

`researchTargets`는 실시간 모드에서 `research`가 참일 때만 허용합니다. 항목은 중복 없이 최대 16개이며 각 160자, 합계 2,000자까지입니다. 생략하거나 빈 배열을 보내면 주제 전체를 조사합니다. [항목별 웹 검색 동작](./04-debate-engine.md#항목별-웹-검색)을 참고하세요.

### `POST /api/connection-test`

헤더: `X-Prism-Api-Key-Owner`. `maxDuration` 90초, 제공자 타임아웃 25초.

```jsonc
// 요청
{ "providerId": "claude", "apiKey": "sk-ant-…", "model": "claude-sonnet-5-5", "claudeEffort": "high" }
// 성공
{ "ok": true, "providerId": "claude", "model": "claude-sonnet-5-5", "latencyMs": 812 }
// 실패
{ "ok": false, "error": "API 키 또는 모델 접근 권한을 확인해 주세요." }
```

`apiKey` 가 비어 있으면 계정에 저장된 키를 사용합니다. 클라이언트가 취소하면 `499`.

---

## 기록

### `GET /api/history`

헤더: `X-Prism-History-Owner`. 응답은 64 KiB 단위로 스트리밍되는 JSON입니다.

```jsonc
{ "enabled": true, "history": [ /* SavedDebate[] (≤ 30) */ ], "generation": 3, "clearedAt": 1761450000000 }
```

서버 설정이 없으면 `{ "enabled": false, "history": [], "generation": 0, "clearedAt": null }`.

### `POST /api/history`

기록 업로드(병합). 헤더: `X-Prism-History-Owner`, `Origin`. 최대 4 MiB.

```jsonc
{ "history": [ /* SavedDebate[] ≤ 30 */ ], "generation": 3 }
```

### `DELETE /api/history`

전체 삭제. 본문 `{ "generation": 3 }`. 성공 시 `generation` 이 1 증가한 스냅샷을 반환합니다.

| 상태 | 원인 |
|---|---|
| 409 | generation 불일치 (다른 기기에서 변경) 또는 계정 변경 |
| 503 | 저장소 미설정·오류, 중계 실패 |

---

## API 키

### `GET /api/api-keys`

헤더: `X-Prism-Api-Key-Owner`. 응답: `{ "enabled": boolean, "configuredProviders": ProviderId[] }`

### `PUT /api/api-keys`

헤더: `X-Prism-Api-Key-Owner`, `Origin`. 최대 8 KiB. 최상위 필드는 `credentials` 하나만 허용합니다.

```jsonc
{ "credentials": { "gpt": "sk-…", "claude": "" } }  // gpt 저장, claude 삭제, gemini 유지
```

동기화가 비활성이거나 저장소 오류 시 `503`.

---

## 인증

| 메서드·경로 | 설명 |
|---|---|
| `GET /api/auth/session` | 현재 사용자 `{ user }` (미로그인 시 `401`, `user: null`) |
| `POST /api/auth/firebase/session` | `{ idToken }` → 검증 후 세션 쿠키 발급, `{ user }` 반환 |
| `POST /api/auth/logout` | 모든 세션 쿠키 삭제, `{ ok: true }` |

### ChatGPT 플랜 — `/api/auth/chatgpt/[action]` (로컬 전용)

| 메서드 | action | 설명 |
|---|---|---|
| GET | `status` | 연결 상태 `{ enabled, connected, activeAccountId, accounts[], welcomeRequired, message? }` |
| GET | `models` | 플랜에서 사용 가능한 모델 `{ models: [{ id, label }] }` (`?accountId=`) |
| GET | `callback` | OAuth 콜백 (공개 경로, `127.0.0.1`) → 303 |
| GET | `finish` | 티켓 확정 → `/settings?chatgpt=connected` 로 303 |
| POST | `start` | `{ accountId? }` → `{ url }` + 세션 쿠키 |
| POST | `select` | 활성 계정 변경 |
| POST | `acknowledge` | 첫 연결 안내 확인 |
| POST | `disconnect` | 토큰 폐기·삭제 `{ ok, revocationConfirmed }` |

실패 시 `/settings?chatgpt_error=denied|invalid|permission|session` 으로 돌아갑니다.

---

## 로컬 Gemini

### `GET /api/gemini-local`

```jsonc
{ "enabled": true, "installed": true, "ready": true, "models": [{ "id": "gemini-3.8-flash", "label": "…" }], "message": "…" }
```

로컬이 아니면 `enabled: false` 와 안내 메시지를 반환합니다.
