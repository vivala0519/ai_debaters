# 9. 보안 설계

[← 위키 홈](./README.md)

이 문서는 코드 곳곳에 흩어진 보안 장치를 위협별로 정리합니다. 수정 시 아래 불변 조건을 깨지 않도록 주의하세요.

## 위협별 방어 장치

| 위협 | 방어 | 위치 |
|---|---|---|
| 비로그인 접근 | 전역 `proxy.ts` + 각 라우트 재검증 | [`proxy.ts`](../../src/proxy.ts), [`site-auth.ts`](../../src/lib/server/site-auth.ts) |
| 위조·타 프로젝트 토큰 | JWK 서명, issuer/audience, `email_verified`, `google.com` 제공자 강제 | [`auth-core.ts`](../../src/lib/server/auth-core.ts) |
| 세션 탈취 | `HttpOnly`, `Secure`, `__Host-` 접두사, 최대 1시간 | `cookieOptions` |
| 로그인 CSRF / CSRF | 정확한 `Origin` 일치 + JSON 전용 + `SameSite=Lax` | 각 상태 변경 라우트 |
| 오픈 리다이렉트 | `safeReturnTo` (상대 경로만, `/api`·`/login` 제외) | `auth-core.ts` |
| 탭 간 계정 혼동 | `X-Prism-*-Owner` 헤더 → `409` | 데이터 라우트 |
| 계정 간 데이터 접근 | 서버 검증 UID의 SHA-256으로만 문서 선택, 브라우저 Firestore 접근 전면 거부 | 저장소, [`firestore.rules`](../../firestore.rules) |
| 암호문 계정 간 복사 | AES-GCM AAD에 UID 포함 | [`api-key-store.ts`](../../src/lib/server/api-key-store.ts) |
| 삭제한 키의 부활 | 동기화 활성 시 브라우저 키·환경변수로 대체하지 않음 | `/api/debate`, `resolveSettings` |
| 프롬프트 인젝션 | 사용자·타 AI 텍스트를 JSON 데이터로 분리, 시스템 프롬프트에서 지시 무시 명시 | [`debate-engine.ts`](../../src/lib/server/debate-engine.ts) |
| CLI 도구 남용 | 임시 격리 디렉터리, `tools: []` 에이전트, `PreToolUse` 전면 거부 훅, 도구 이벤트 감지 시 응답 폐기 | [`antigravity.ts`](../../src/lib/server/antigravity.ts) |
| 명령 인젝션 | `execFile` + `shell: false`, 실행 파일 경로는 서버 설정에서만, 모델명 정규식 | `antigravity.ts` |
| 환경변수 유출 (CLI) | 허용 목록 환경변수만 자식 프로세스에 전달 | `cliEnvironment` |
| 비밀 노출 (오류) | 상위 응답 본문·CLI 원문 미반환·미로그, 분류된 메시지만 | [`providers.ts`](../../src/lib/server/providers.ts) |
| 로컬 기능 원격 사용 | 로컬 오리진 + 비 Vercel 판정, `X-Forwarded-Host` 불신 | [`request-origin.ts`](../../src/lib/server/request-origin.ts) |
| OAuth 탈취 | PKCE S256, state·nonce 일회성, 리다이렉트 URI 일치, ID 토큰 검증, completion 티켓 소유 증명 | [`chatgpt-auth.ts`](../../src/lib/server/chatgpt-auth.ts) |
| 로컬 토큰 파일 유출 | AES-256-GCM 암호화, 0600 권한, `.gitignore`·`.vercelignore`·빌드 추적 제외 | [`chatgpt-store.ts`](../../src/lib/server/chatgpt-store.ts), [`next.config.ts`](../../next.config.ts) |
| 기록 중계 남용 | 로컬 전용, HTTPS 고정 대상, 세션 토큰 외 미전달, 상위 헤더 미전달 | [`history-relay.ts`](../../src/lib/server/history-relay.ts) |
| 대용량 요청 DoS | 스트리밍 읽기 중 바이트 상한 (32 KiB / 8 KiB / 4 MiB), 토론 요청은 전체 4 MiB, 주제와 사진을 제외한 본문 32 KiB, JPEG 2 MiB까지 허용 | 각 라우트 |
| 서비스 워커 캐시 오염 | 오프라인 페이지만 캐시, API·RSC·비탐색 요청 미개입, 엄격한 CSP | [`public/sw.js`](../../public/sw.js) |

## 지켜야 할 불변 조건

1. **비밀은 `NEXT_PUBLIC_` 금지.** AI 키, Firebase Admin 키, 암호화 키는 서버 전용입니다.
2. **문서 선택은 오직 서버가 검증한 UID로.** 클라이언트가 보낸 ID·헤더로 Firestore 경로를 만들지 마세요.
3. **상위 서비스 응답 본문을 클라이언트에 그대로 전달하거나 로그로 남기지 마세요.** 제출된 키가 포함될 수 있습니다.
4. **로컬 전용 기능(ChatGPT 플랜, Antigravity, 기록 중계)의 Vercel 차단 조건을 제거하지 마세요.**
5. **설정 오류를 조용히 대체하지 마세요.** 암호화 키나 관리자 설정이 잘못되면 `503` 으로 실패하는 것이 의도된 동작입니다.
6. **같은 라운드의 응답을 프롬프트에 섞지 마세요.** `precedingRounds` 스냅샷이 토론의 공정성을 보장합니다.
7. **데모 응답에는 항상 데모 표시를 유지하세요.**

## 알려진 제약

- Firebase 콘솔에서 사용자를 중지해도 이미 발급된 ID 토큰(세션 쿠키)은 최대 1시간 유효합니다.
- `NEXT_PUBLIC_FIREBASE_*` 값은 브라우저에 공개됩니다. Google Cloud에서 웹 API 키에 API·앱 제한을 거세요.
- 이미 커밋된 비밀은 `.gitignore` 로 지워지지 않습니다. 노출 시 키를 교체하세요 ([google-login.md](../google-login.md#github-경고와-이전-커밋)).
