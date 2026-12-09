# 6. 인증과 세션

[← 위키 홈](./README.md)

사이트 전체가 **Firebase Authentication의 Google 로그인** 으로만 보호됩니다. 설정 절차는 [Firebase Google 로그인 설정](../google-login.md)을 참고하세요.

## 로그인 흐름

```mermaid
sequenceDiagram
    participant B as 브라우저
    participant F as Firebase Auth (Google)
    participant S as /api/auth/firebase/session
    B->>F: signInWithPopup (firebase-google-login.tsx)
    F-->>B: Firebase ID 토큰
    B->>S: POST { idToken } (Origin 헤더 필수)
    S->>S: verifyFirebaseIdentity()
    S-->>B: Set-Cookie: 세션 쿠키 (최대 1시간) + { user }
    Note over B: Firebase SDK가 토큰 갱신 시 같은 엔드포인트로 쿠키 갱신
```

## 토큰 검증 (`verifyFirebaseIdentity`)

[`auth-core.ts`](../../src/lib/server/auth-core.ts)에서 `jose` 로 Google의 공개 JWK(`securetoken@system.gserviceaccount.com`)를 사용해 검증합니다.

| 검사 항목 | 기준 |
|---|---|
| 알고리즘 | `RS256` |
| issuer / audience | `https://securetoken.google.com/<projectId>` / `<projectId>` |
| 필수 클레임 | `sub`, `exp`, `iat`, `auth_time`, `email`, `email_verified`, `firebase` |
| 시간 | `iat`·`auth_time` 이 미래가 아님, `exp` 미만료 (허용 오차 5초) |
| 이메일 | `email_verified === true` |
| 로그인 제공자 | `firebase.sign_in_provider === "google.com"` (비밀번호·익명 등 거부) |
| 크기 | 토큰 ≤ 16 KiB (세션 교환 시 ≤ 3,800자, 4 KiB 쿠키 한도 고려) |

검증 결과 `SiteUser = { id: uid, email, name, storageKey }` 를 얻습니다. `storageKey` 는 Google 계정 subject의 SHA-256으로, 브라우저 저장소 키를 계정별로 분리하는 데 쓰입니다.

## 세션 쿠키

| 환경 | 쿠키 이름 | 속성 |
|---|---|---|
| HTTPS | `__Host-prism-firebase-session` | `HttpOnly; Secure; SameSite=Lax; Path=/` |
| 로컬 HTTP | `prism-firebase-session` | `HttpOnly; SameSite=Lax; Path=/` |

쿠키 값은 Firebase ID 토큰 자체이며 `Max-Age` 는 토큰 만료까지(최대 3600초)입니다. 관리 화면에서 사용자를 중지해도 이미 발급된 토큰은 만료 전까지 유효할 수 있습니다.

로그인 계정이 바뀌면 이전 계정의 ChatGPT 플랜 세션 쿠키(`agora_chatgpt_session`)를 지웁니다. 로그아웃(`POST /api/auth/logout`)은 사이트 세션, 레거시 세션, ChatGPT 세션 쿠키를 모두 삭제합니다.

## 전역 게이트: `src/proxy.ts`

Next.js 16에서는 `middleware.ts` 대신 [`proxy.ts`](../../src/proxy.ts)를 사용합니다.

- **공개 경로**: `/login`, `/api/auth/firebase/session`, `/api/auth/logout`, `/api/auth/session`, `/api/auth/chatgpt/callback`
- **정적 자산 제외**(matcher): `_next/static`, `_next/image`, `favicon.ico`, `icon.svg`, `manifest.webmanifest`, `sw.js`, `offline.html`, `icons/`
- 로그인 상태 → 통과 + `Cache-Control: private, no-store`
- 미로그인 + `/api/*` → `401 { code: "UNAUTHENTICATED" }`
- 미로그인 + 페이지 → `303` 으로 `/login?next=<원래 경로>` 리다이렉트

`next` 값은 `safeReturnTo()` 로 정제되어 같은 사이트의 경로만 허용하고 `/login`, `/api`, `/_next` 로는 돌아가지 않습니다 (오픈 리다이렉트 방지).

각 Route Handler도 `requestSiteUser()` / `denyAnonymous()` 로 **다시** 세션을 검증합니다 (심층 방어).

## 사이트 오리진 해석 (`resolveAuthOrigin`)

쿠키 이름과 Origin 비교에 쓰는 "정식 오리진"을 결정합니다.

1. `AUTH_URL` 이 설정되어 있으면 그 값
2. Vercel이면 `Host` 헤더 기반 HTTPS 오리진
3. 로컬(`localhost`/`127.0.0.1`/`[::1]`/`0.0.0.0`)에서 포트가 같으면 `Host` 기반 오리진
4. 프로덕션에서 내부 오리진과 `Host` 가 다르면 오류 → 커스텀 프록시 뒤에서는 `AUTH_URL` 을 설정해야 합니다.

HTTPS가 아니면 로컬 호스트의 HTTP만 허용합니다.

## CSRF 방어

상태를 바꾸는 요청(로그인 세션 교환, 로그아웃, 기록 POST/DELETE, API 키 PUT, ChatGPT 연결 조작, Antigravity 사용)은 **`Origin` 헤더가 사이트 오리진과 정확히 일치**해야 합니다. 추가로 JSON `Content-Type` 을 요구해 단순 폼 전송을 차단합니다. 세션 쿠키는 `SameSite=Lax` 입니다.

## 계정 변경 감지 헤더

| 헤더 | 사용 API |
|---|---|
| `X-Prism-Api-Key-Owner: <uid>` | `/api/debate`, `/api/api-keys`, `/api/connection-test` |
| `X-Prism-History-Owner: <uid>` | `/api/history` |

브라우저는 자신이 알고 있는 현재 사용자 UID를 보내고, 서버는 쿠키로 검증한 UID와 다르면 `409 ACCOUNT_CHANGED` 를 반환합니다. 다른 탭에서 계정을 바꾼 뒤 오래된 화면이 다른 계정의 데이터를 읽거나 쓰는 상황을 막기 위한 것이며, **권한 부여에는 사용되지 않습니다** — 문서 선택은 항상 서버가 검증한 UID로 합니다.

## 클라이언트 측

- [`site-user-provider.tsx`](../../src/components/site-user-provider.tsx): 현재 사용자 컨텍스트(`useSiteUser`)와 `document.documentElement.dataset.userKey` 설정
- [`firebase-google-login.tsx`](../../src/components/firebase-google-login.tsx): 로그인 버튼 (Firebase 설정이 없으면 비활성화)
- [`user-menu.tsx`](../../src/components/user-menu.tsx): 사용자 메뉴·로그아웃
