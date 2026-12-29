# 1. 개요

[← 위키 홈](./README.md)

## 제품 소개

Prism은 "서로 다른 AI의 생각이 만나, 당신의 관점이 더 깊어지는" 토론 스튜디오입니다. 사용자가 **토론 주제**(필수, 글자 수 제한 없음)와 **나의 입론**(선택, 최대 4,000자)을 입력하면 세 AI가 다음 세 라운드를 진행합니다.

| 라운드 | 이름 | 각 AI가 보는 정보 |
|---|---|---|
| 1 | 독립 입론 | 주제와 사용자 입론만 (다른 AI 발언 없음) |
| 2 | 상호 반박 | 자신의 1라운드 발언 + 다른 두 AI의 **1라운드** 발언 |
| 3 | 최종 입장 | 자신의 이전 발언 + 다른 두 AI의 **1·2라운드** 발언 |

같은 라운드 안의 다른 AI 응답은 절대 공유되지 않으며, 세 AI는 라운드마다 병렬로 호출됩니다. 자세한 내용은 [토론 엔진](./04-debate-engine.md)을 참고하세요.

## 토론 패널

[`PROVIDERS`](../../src/lib/debate.ts) 상수에 정의되어 있습니다.

| ID | 이름 | 회사 | 기본 모델 | 연결 방식 |
|---|---|---|---|---|
| `gpt` | GPT | OpenAI | `gpt-5.4-mini` | API 키 또는 **ChatGPT 플랜**(로컬 전용) |
| `claude` | Claude | Anthropic | `claude-sonnet-5-5` | API 키 |
| `gemini` | Gemini | Google | `gemini-3.8-flash` | API 키 또는 **Antigravity CLI / Google 구독**(로컬 전용) |

설정 화면에서 고를 수 있는 모델 목록은 [`MODEL_OPTIONS`](../../src/lib/model-options.ts)에 있습니다. 서버 환경변수(`OPENAI_MODEL` 등)로 기본 모델을 덮어쓸 수 있고, 브라우저에서 선택한 모델이 가장 우선합니다.

## 주요 기능

- **실제 AI 모드 / 데모 모드**: 데모 모드는 API 키 없이 미리 작성된 템플릿 응답으로 전체 흐름을 보여줍니다. 데모 응답에는 항상 `[데모 응답 · 실제 AI 응답이 아닙니다]` 표시가 붙습니다.
- **시작 전 확인 대화상자**: 각 AI의 연결 방식·모델·준비 상태를 보여주고, 확인한 설정 그대로 토론을 실행합니다 ([`debate-start.ts`](../../src/lib/debate-start.ts)).
- **실시간 스트리밍**: 서버가 NDJSON으로 이벤트를 흘려보내며, 화면은 라운드 탭과 AI별 카드로 결과를 표시합니다.
- **토론 기록**: 최근 30개를 브라우저에 저장하고, 서버 설정이 있으면 같은 Google 계정의 기기 간 동기화합니다.
- **API 키 계정 동기화**: AES-256-GCM으로 암호화해 Firestore에 저장하고 PC·모바일에서 함께 사용합니다.
- **Markdown 내보내기 / 복사**: 토론 전체를 `.md` 파일로 내보내거나 클립보드에 복사합니다.
- **PWA**: 설치 가능한 매니페스트, 오프라인 안내 페이지, 토론 완료 알림을 제공합니다.
- **Google 계정 전용 접근**: 로그인하지 않은 사용자는 모든 페이지·API에 접근할 수 없습니다.

## 화면 구성

| 경로 | 파일 | 설명 |
|---|---|---|
| `/` | [`src/app/page.tsx`](../../src/app/page.tsx) | 토론 스튜디오 (입력, 패널, 라운드 결과, 기록 대화상자) |
| `/settings` | [`src/app/settings/page.tsx`](../../src/app/settings/page.tsx) | API 키·모델·연결 방식 설정, 연결 테스트, 알림 설정 |
| `/guide` | [`src/app/guide/page.tsx`](../../src/app/guide/page.tsx) | 사용 안내 |
| `/login` | [`src/app/login/page.tsx`](../../src/app/login/page.tsx) | Firebase Google 로그인 |

URL 쿼리: `/?history=1` 은 기록 대화상자를 열고, `/?debate=<id>` 는 해당 기록을 바로 엽니다 (완료 알림 클릭 시 사용).

## 기술 스택

| 영역 | 사용 기술 |
|---|---|
| 프레임워크 | Next.js `16.4.2` (App Router, Route Handlers, `proxy.ts`), React `19.3` |
| 언어 | TypeScript 5.7 (strict), Node.js `>= 22.13` |
| 인증 | Firebase Authentication (Google), `jose` 로 JWT 검증 |
| 저장소 | Firebase Admin SDK + Firestore (서버 전용), `localStorage` / `sessionStorage` |
| UI | 순수 CSS (`globals.css` 등), `lucide-react` 아이콘, `react-markdown` |
| 배포 | Vercel (기본), 로컬 실행 지원 |

> [!NOTE]
> 코드 곳곳의 `agora` 접두사(예: `.agora/`, `agora-api-settings-v1`, `AGORA_*` 환경변수)는 프로젝트의 이전 이름에서 남은 것입니다. 저장 키 호환성을 위해 유지되고 있으므로 임의로 바꾸지 마세요.
