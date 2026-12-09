# Prism AI Debate — 프로젝트 위키

> **Prism(프리즘)** 은 하나의 주제에 대해 **GPT · Claude · Gemini** 세 AI가 3라운드(독립 입론 → 상호 반박 → 최종 입장)에 걸쳐 토론하는 Next.js 기반 웹 스튜디오입니다. 한 번의 토론은 총 9개의 발언으로 구성됩니다.

## 목차

| # | 문서 | 내용 |
|---|------|------|
| 1 | [개요](./01-overview.md) | 제품 소개, 주요 기능, 기술 스택 |
| 2 | [시작하기](./02-getting-started.md) | 설치, 로컬 실행, 환경변수, npm 스크립트 |
| 3 | [아키텍처](./03-architecture.md) | 디렉터리 구조, 계층, 요청 흐름 |
| 4 | [토론 엔진](./04-debate-engine.md) | 라운드 진행, 프롬프트, NDJSON 스트림, 데모 모드 |
| 5 | [AI 제공자 연결](./05-providers.md) | API 키, ChatGPT 플랜(OAuth), Antigravity CLI(Gemini) |
| 6 | [인증과 세션](./06-authentication.md) | Firebase Google 로그인, 프록시, 쿠키, CSRF 방어 |
| 7 | [데이터 동기화](./07-data-sync.md) | 토론 기록 동기화, API 키 암호화 동기화, Firestore 구조 |
| 8 | [API 레퍼런스](./08-api-reference.md) | 모든 Route Handler의 요청/응답 명세 |
| 9 | [보안 설계](./09-security.md) | 위협 모델과 방어 장치 요약 |
| 10 | [배포·테스트·운영](./10-deployment-testing.md) | Vercel 배포, Firestore 규칙, 테스트, 문제 해결 |

## 기존 운영 문서

위키는 아래의 기존 설정 가이드를 대체하지 않고 연결합니다.

- [Firebase Google 로그인 설정](../google-login.md)
- [토론 기록 동기화](../history-sync.md)
- [계정별 API 키 동기화](../api-key-sync.md)

## 한눈에 보기

```mermaid
flowchart LR
    U["사용자 브라우저 (PWA)"] -->|"Google 로그인"| FB["Firebase Auth"]
    U -->|"세션 쿠키 + NDJSON"| N["Next.js 서버 (Route Handlers)"]
    N --> O["OpenAI Responses API"]
    N --> A["Anthropic Messages API"]
    N --> G["Gemini API"]
    N -.->|"로컬 전용"| CG["ChatGPT 플랜 (OAuth)"]
    N -.->|"로컬 전용"| AGY["Antigravity CLI (agy)"]
    N -->|"Firebase Admin"| FS[("Firestore: 기록 · 암호화된 API 키")]
```

> [!IMPORTANT]
> 이 프로젝트는 **Next.js 16.4** 를 사용합니다. 학습 데이터의 Next.js와 API·규칙이 다를 수 있으므로 코드를 수정하기 전에 `node_modules/next/dist/docs/` 의 가이드를 확인하세요 (예: 미들웨어 대신 `src/proxy.ts` 사용). 자세한 내용은 [AGENTS.md](../../AGENTS.md)를 참고하세요.
