# 3. 아키텍처

[← 위키 홈](./README.md)

## 디렉터리 구조

```text
ai_debater/
├─ src/
│  ├─ proxy.ts                  # 전역 인증 게이트 (Next.js 16의 미들웨어 대체)
│  ├─ app/                      # App Router
│  │  ├─ page.tsx               # 토론 스튜디오 (클라이언트 컴포넌트)
│  │  ├─ settings/ guide/ login/
│  │  ├─ layout.tsx, manifest.ts, globals.css
│  │  └─ api/                   # Route Handlers → 08-api-reference.md
│  ├─ components/               # UI 컴포넌트 (사이드바, 로그인, 연결 패널, PWA 등)
│  └─ lib/
│     ├─ *.ts                   # 클라이언트/공용 타입·유틸
│     └─ server/                # 서버 전용 로직 (토론 엔진, 제공자, 인증, 저장소)
├─ public/                      # sw.js, offline.html, 아이콘
├─ scripts/                     # 스모크 테스트
├─ docs/                        # 운영 문서와 이 위키
├─ firestore.rules, firestore.indexes.json, firebase.json
└─ .env.example
```

## 계층 구조

```mermaid
flowchart TD
    subgraph Client["브라우저"]
        P["page.tsx / settings/page.tsx"]
        CS["client-store.ts (localStorage · sessionStorage)"]
        HS["history-sync.ts + use-debate-history.ts"]
        DS["debate-start.ts"]
    end
    subgraph Edge["요청 게이트"]
        PX["proxy.ts"]
    end
    subgraph Routes["src/app/api"]
        RD["/api/debate"]
        RH["/api/history"]
        RK["/api/api-keys"]
        RC["/api/connection-test"]
        RA["/api/auth/*"]
        RG["/api/gemini-local"]
    end
    subgraph Server["src/lib/server"]
        IN["input.ts (검증·설정 해석)"]
        DE["debate-engine.ts"]
        PR["providers.ts"]
        AG["antigravity.ts"]
        CA["chatgpt-auth.ts + chatgpt-store.ts"]
        AU["auth-core.ts + site-auth.ts"]
        HST["history-store.ts / history-relay.ts"]
        AKS["api-key-store.ts"]
        FA["firebase-admin.ts"]
    end
    P --> PX --> Routes
    RD --> IN --> DE --> PR
    PR --> AG
    RD --> CA
    RD --> AKS
    RH --> HST --> FA
    RK --> AKS --> FA
    Routes --> AU
```

### 공용 모듈 (`src/lib`)

| 파일 | 역할 |
|---|---|
| [`debate.ts`](../../src/lib/debate.ts) | 핵심 타입(`ProviderId`, `DebateRequest`, `DebateEvent`…)과 `PROVIDERS`, `ROUNDS` |
| [`model-options.ts`](../../src/lib/model-options.ts) | 설정 화면의 모델 선택지 |
| [`debate-start.ts`](../../src/lib/debate-start.ts) | 시작 확인 대화상자용 요청 페이로드 고정(`prepareDebateStart`) |
| [`client-store.ts`](../../src/lib/client-store.ts) | 브라우저 저장소 키, 설정/기록 읽기·쓰기, Markdown 변환 |
| [`history.ts`](../../src/lib/history.ts) | 기록 스키마 검증·병합(클라이언트·서버 공용) |
| [`history-sync.ts`](../../src/lib/history-sync.ts) | 로컬 ↔ 서버 기록 동기화 상태 머신 |
| [`api-keys.ts`](../../src/lib/api-keys.ts) | API 키 패치 파싱과 상태 타입 |
| [`firebase-client.ts`](../../src/lib/firebase-client.ts), [`firebase-settings.ts`](../../src/lib/firebase-settings.ts) | Firebase 웹 SDK 초기화, 환경변수 읽기 |
| [`pwa.ts`](../../src/lib/pwa.ts) | 서비스 워커 등록, 완료 알림 |

### 서버 모듈 (`src/lib/server`)

| 파일 | 역할 |
|---|---|
| [`input.ts`](../../src/lib/server/input.ts) | JSON 읽기(기본 32 KiB, 토론 전체 4 MiB), `readDebateRequest` 사진 검사, `validateDebateRequest`, `resolveSettings` |
| [`debate-engine.ts`](../../src/lib/server/debate-engine.ts) | 시스템 프롬프트, 라운드별 프롬프트, `runDebate` |
| [`providers.ts`](../../src/lib/server/providers.ts) | OpenAI/Anthropic/Gemini HTTP 호출과 응답 파싱 |
| [`plan-stream.ts`](../../src/lib/server/plan-stream.ts) | ChatGPT 플랜 SSE 응답 파싱 |
| [`antigravity.ts`](../../src/lib/server/antigravity.ts) | `agy` CLI 탐색·격리 실행·출력 파싱 |
| [`chatgpt-auth.ts`](../../src/lib/server/chatgpt-auth.ts), [`chatgpt-store.ts`](../../src/lib/server/chatgpt-store.ts) | ChatGPT OAuth(PKCE) 흐름, 암호화된 로컬 토큰 저장소 |
| [`auth-core.ts`](../../src/lib/server/auth-core.ts), [`site-auth.ts`](../../src/lib/server/site-auth.ts) | Firebase ID 토큰 검증, 사이트 오리진 해석, 세션 쿠키 |
| [`request-origin.ts`](../../src/lib/server/request-origin.ts) | `0.0.0.0` 리슨 시 실제 오리진 복원 |
| [`firebase-admin.ts`](../../src/lib/server/firebase-admin.ts) | Admin SDK 초기화와 설정 검사 |
| [`history-store.ts`](../../src/lib/server/history-store.ts), [`history-relay.ts`](../../src/lib/server/history-relay.ts) | Firestore 기록 저장소, 로컬→배포 중계 |
| [`api-key-store.ts`](../../src/lib/server/api-key-store.ts) | API 키 AES-256-GCM 암호화 저장소 |
| [`connection-test.ts`](../../src/lib/server/connection-test.ts) | 제공자별 "OK" 연결 테스트 |
| [`demo.ts`](../../src/lib/server/demo.ts) | 데모 모드 템플릿 응답 |

## 토론 요청 흐름

```mermaid
sequenceDiagram
    participant B as 브라우저 (page.tsx)
    participant X as proxy.ts
    participant R as /api/debate
    participant E as debate-engine
    participant P as providers
    B->>X: GET /api/debate (X-Prism-Api-Key-Owner)
    X->>R: 세션 확인 후 통과
    R-->>B: 구성 정보 (사용 가능한 제공자, 모델, 플랜 상태)
    Note over B: 시작 확인 대화상자 → prepareDebateStart()
    B->>R: POST /api/debate (DebateRequest JSON)
    R->>R: 검증 · 저장된 키 로드 · resolveSettings
    R->>E: runDebate(emit)
    loop 라운드 1..3
        E->>P: 세 AI 병렬 호출
        P-->>E: 텍스트 / ProviderError
        E-->>B: NDJSON 이벤트 (round-start, message×3, round-complete)
    end
    E-->>B: complete
    B->>B: 기록 저장 → /api/history 동기화
```

## 설계 원칙

- **서버가 비밀을 다룬다**: AI 호출, 키 복호화, 토큰 갱신은 모두 서버에서 실행됩니다. 브라우저는 키 *존재 여부*만 받습니다.
- **입력은 모두 재검증**: 클라이언트 검증과 별도로 서버가 길이·형식·허용 필드를 엄격히 검사합니다.
- **계정 경계 유지**: 모든 사용자 데이터 API는 서버가 검증한 UID로만 문서를 선택하고, 클라이언트의 `X-Prism-*-Owner` 헤더는 계정 전환 감지용으로만 씁니다 ([인증](./06-authentication.md#계정-변경-감지-헤더)).
- **로컬 전용 기능의 명시적 차단**: ChatGPT 플랜·Antigravity·기록 중계는 Vercel 환경에서 코드 레벨로 비활성화됩니다.
- **오류 메시지 정제**: 상위 서비스 응답 본문이나 CLI 원문 출력은 반환·로그하지 않고, 분류된 한국어 메시지만 돌려줍니다.
