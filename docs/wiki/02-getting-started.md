# 2. 시작하기

[← 위키 홈](./README.md)

## 요구 사항

- Node.js **22.13 이상** (`package.json` 의 `engines`)
- Firebase 프로젝트 (Google 로그인 활성화) — 로그인 없이는 어떤 화면도 사용할 수 없습니다.
- (선택) OpenAI / Anthropic / Gemini API 키
- (선택) Firestore + 서비스 계정 — 기기 간 기록·API 키 동기화용
- (선택) [Antigravity CLI](./05-providers.md#3-gemini--antigravity-cli-google-구독-로컬-전용) — Google 구독으로 Gemini를 사용할 때

## 설치와 실행

```sh
npm install
cp .env.example .env.local   # 값 채우기 (아래 표 참고)
npm run dev                  # http://localhost:3000
```

`npm run dev` 는 `--hostname 0.0.0.0` 으로 실행되므로 같은 네트워크의 기기에서도 접속할 수 있습니다. 단, Google 로그인을 위해 접속 도메인을 Firebase **승인된 도메인**에 등록해야 하며, ChatGPT 플랜·Antigravity 연결은 `localhost` / `127.0.0.1` 에서만 동작합니다.

## npm 스크립트

| 스크립트 | 명령 | 설명 |
|---|---|---|
| `dev` | `next dev --hostname 0.0.0.0` | 개발 서버 |
| `build` | `next build` | 프로덕션 빌드 |
| `start` | `next start --hostname 0.0.0.0` | 빌드 결과 실행 |
| `typecheck` | `tsc --noEmit` | 타입 검사 |
| `test` | `node --test tests/*.test.mjs` | 단위 테스트 (아래 주의 참고) |
| `test:smoke` | `node scripts/smoke.mjs` | 실행 중인 서버 대상 HTTP 스모크 테스트 |
| `test:http` | `node scripts/check-http.mjs` | 빌드 후 임시 서버 HTTP 검사 |

> [!WARNING]
> 현재 저장소에는 `tests/` 디렉터리와 `scripts/check-http.mjs` 가 커밋되어 있지 않아 `npm test`, `npm run test:http` 는 그대로 실행되지 않습니다. 자세한 내용은 [배포·테스트·운영](./10-deployment-testing.md#테스트)을 참고하세요.

## 환경변수

모든 값은 Git에서 제외되는 `.env.local` (또는 Vercel 환경변수)에 넣습니다. 템플릿은 [`.env.example`](../../.env.example)입니다.

### Firebase (브라우저 공개 설정) — 필수

| 변수 | 필수 | 설명 |
|---|---|---|
| `NEXT_PUBLIC_FIREBASE_API_KEY` | ✅ | 웹 앱 API 키 (공개 식별자) |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | ✅ | |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | ✅ | 서버 토큰 검증의 issuer/audience로도 사용 |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | ✅ | |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | | |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | | |
| `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID` | | Analytics는 초기화하지 않음 |

### AI 제공자 (서버 전용, 선택)

| 변수 | 설명 |
|---|---|
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` | 서버 공용 대체 키. 사용자가 키를 입력하지 않았고 **API 키 동기화가 비활성일 때만** 사용 |
| `OPENAI_MODEL`, `ANTHROPIC_MODEL`, `GEMINI_MODEL` | 기본 모델 덮어쓰기 |

> [!CAUTION]
> AI 키, 관리자 키, 암호화 키에는 절대 `NEXT_PUBLIC_` 접두사를 붙이지 마세요. 브라우저 번들에 그대로 노출됩니다.

### 사이트 주소

| 변수 | 설명 |
|---|---|
| `AUTH_URL` | 별도 리버스 프록시 뒤에서 운영할 때의 정확한 HTTPS 오리진. `localhost`·Vercel에서는 비워 둡니다. |

### Firestore 동기화 (서버 전용, 선택)

| 변수 | 설명 |
|---|---|
| `FIREBASE_ADMIN_PROJECT_ID` | `NEXT_PUBLIC_FIREBASE_PROJECT_ID` 와 **같아야** 함 |
| `FIREBASE_ADMIN_CLIENT_EMAIL` | 서비스 계정 이메일 |
| `FIREBASE_ADMIN_PRIVATE_KEY` | PEM 키 (`\n` 이스케이프 허용) |
| `FIREBASE_ADMIN_USE_APPLICATION_DEFAULT` | `true` 이면 이메일·키 대신 ADC 사용 |
| `PRISM_API_KEYS_ENCRYPTION_KEY` | API 키 동기화용 32바이트 키 (base64 / base64url / 64자리 hex). 레거시 `PRISM_CONNECTIONS_ENCRYPTION_KEY` 도 허용 |
| `PRISM_HISTORY_SYNC_ORIGIN` | 로컬 개발 시 관리자 키 없이 배포 사이트의 기록 API로 중계 ([기록 동기화](./07-data-sync.md#로컬-중계-모드)) |

암호화 키 생성:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

### 로컬 전용 연결

| 변수 | 설명 |
|---|---|
| `AGORA_CHATGPT_AUTH_DIR` | ChatGPT 플랜 토큰 저장 디렉터리 (기본 `.agora/`, Git 제외) |
| `AGORA_ANTIGRAVITY_PATH` | `agy` 실행 파일 절대 경로. 없으면 `PATH` 와 기본 설치 위치에서 탐색 |

## 기능별 최소 설정

| 하고 싶은 것 | 필요한 설정 |
|---|---|
| 데모 토론만 | Firebase 공개 설정 |
| 실제 AI 토론 (브라우저에 키 입력) | + 설정 화면에서 세 API 키 입력 |
| 기기 간 기록 동기화 | + `FIREBASE_ADMIN_*` + Firestore 생성 + 규칙 배포 |
| 기기 간 API 키 동기화 | + 위 항목 + `PRISM_API_KEYS_ENCRYPTION_KEY` |
| ChatGPT 구독으로 GPT 사용 | 로컬 실행 (`http://localhost`) + 설정에서 ChatGPT 연결 |
| Google 구독으로 Gemini 사용 | 로컬 실행 + `agy` 설치·로그인 |
