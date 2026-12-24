# 10. 배포 · 테스트 · 운영

[← 위키 홈](./README.md)

## Vercel 배포

1. Vercel 프로젝트에 저장소 연결 (빌드 명령 `next build`, Node 22.13+)
2. **Settings → Environment Variables** 에 필요한 변수를 Production / Preview 별로 입력 ([환경변수 목록](./02-getting-started.md#환경변수))
3. 배포 후 Firebase 콘솔 → Authentication → **승인된 도메인**에 배포 도메인 추가
4. `/login` 에서 로그인 후 원래 화면으로 돌아오는지 확인

> [!NOTE]
> `NEXT_PUBLIC_*` 변수는 **빌드 시점**에 번들에 포함됩니다. 값만 바꿨다면 반드시 재배포하세요.

Vercel에서의 동작 차이:

| 기능 | Vercel |
|---|---|
| API 키 방식 토론 | ✅ |
| ChatGPT 플랜 | ❌ (로컬 전용) |
| Antigravity CLI | ❌ (로컬 전용) |
| 기록 중계 (`PRISM_HISTORY_SYNC_ORIGIN`) | ❌ (무시됨) |
| `AUTH_URL` | 비워 둠 (Host 자동 감지) |

[`.vercelignore`](../../.vercelignore)는 `.agora/`, `.env*`, 서비스 계정·자격 증명 JSON 파일이 업로드되지 않도록 합니다. [`next.config.ts`](../../next.config.ts)는 `.agora/` 를 출력 파일 추적에서 제외하고 `/sw.js` 에 캐시 금지·CSP 헤더를 설정합니다.

## Firestore 설정

1. Firebase 로그인과 **같은 프로젝트**에 Firestore 데이터베이스 생성
2. 서비스 계정에 Firestore 읽기·쓰기 IAM 권한 부여
3. 규칙·인덱스 배포:

```sh
firebase deploy --only firestore:rules,firestore:indexes --project YOUR_FIREBASE_PROJECT_ID
```

- [`firestore.rules`](../../firestore.rules): 브라우저의 모든 읽기·쓰기 거부 (Admin SDK는 IAM으로 접근)
- [`firestore.indexes.json`](../../firestore.indexes.json): `debates` 의 `messages`·`position`·`topic`, `prismApiKeys` 의 `ciphertext` 인덱싱 비활성화 (대용량 필드·암호문 인덱스 방지)

## PWA

- [`src/app/manifest.ts`](../../src/app/manifest.ts): `display: standalone`, 192/512/maskable 아이콘
- [`public/sw.js`](../../public/sw.js): `offline.html` 만 캐시하고, 탐색 요청이 네트워크 실패하면 오프라인 페이지를 보여줍니다. 알림 클릭 시 같은 오리진의 `/?debate=<id>` 로 이동합니다.
- 서비스 워커는 **프로덕션 + 보안 컨텍스트(HTTPS 또는 localhost)** 에서만 등록됩니다 ([`pwa.ts`](../../src/lib/pwa.ts)).
- 완료 알림은 열린 페이지가 토론 완료를 받았을 때만 표시됩니다 (백그라운드 실행 아님).

## 테스트

### 스모크 테스트 (`npm run test:smoke`)

[`scripts/smoke.mjs`](../../scripts/smoke.mjs)는 **이미 실행 중인 서버**를 대상으로 하며 실제 AI API를 호출하지 않습니다.

```sh
npm run build && npm start          # 다른 터미널
AGORA_BASE_URL=http://localhost:3000 npm run test:smoke
# 인증된 검사까지 하려면 실제 세션 쿠키 제공 (Git·채팅에 공유 금지)
AGORA_SESSION_COOKIE="prism-firebase-session=..." npm run test:smoke
```

| 검사 | 세션 필요 |
|---|---|
| 비로그인 페이지 → `/login` 303, API → 401, 위조 쿠키 거부 | |
| 로그인 화면 렌더링 | |
| PWA 매니페스트, PNG 아이콘 크기, SW 헤더, 오프라인 페이지 | |
| 페이지 렌더링, 구성 조회, 입력 검증 400 | ✅ |
| 데모 스트림: 3라운드 · 9응답 · 데모 표시, 입론 생략 케이스 | ✅ |

[`scripts/auth-smoke.mjs`](../../scripts/auth-smoke.mjs)는 가짜 세션을 만들지 않고 `/api/auth/firebase/session` 의 입력 검증(빈 토큰, 잘못된 JSON, 길이 초과, 위조 토큰 → 400/401)을 검사합니다. [`scripts/load-auth-core.mjs`](../../scripts/load-auth-core.mjs)는 `auth-core.ts` 를 Node에서 직접 로드하기 위한 보조 로더입니다.

### 타입 검사

```sh
npm run typecheck
```

> [!WARNING]
> **누락된 테스트 파일**: `package.json` 의 `npm test` (`tests/*.test.mjs`)와 `npm run test:http` (`scripts/check-http.mjs`)가 참조하는 파일이 현재 저장소에 없습니다. [google-login.md](../google-login.md#개발-검증)에 설명된 암호화·계정 분리·동시 저장·CSRF 검사를 복원하거나, 스크립트 항목을 정리해야 합니다.

## 문제 해결

| 증상 | 확인할 것 |
|---|---|
| 로그인 버튼이 비활성 | `NEXT_PUBLIC_FIREBASE_API_KEY`·`AUTH_DOMAIN`·`PROJECT_ID`·`APP_ID` 설정 여부, 재빌드 여부 |
| 로그인 팝업 후 `auth/unauthorized-domain` | Firebase 승인된 도메인에 현재 호스트 추가 (`127.0.0.1` 은 별도 등록) |
| 프로덕션에서 "사이트 주소 설정을 확인해주세요" (503) | 커스텀 프록시 뒤라면 `AUTH_URL` 설정 |
| "로그인 계정이 변경되었습니다" (409) | 다른 탭에서 계정 전환 → 새로고침 |
| 기록 창에 "기기에 기록을 보관합니다" | 서버 Firestore 설정 없음 (정상 동작) |
| "토론 기록을 동기화하지 못했습니다" (503) | `FIREBASE_ADMIN_*` 부분 설정, 프로젝트 ID 불일치, IAM 권한, Firestore 미생성 |
| API 키 저장 시 503 | 암호화 키 형식(32바이트), Admin 설정, Firestore 접근 |
| 키를 바꾼 뒤 저장된 키를 읽지 못함 | 암호화 키가 변경됨 → 원래 키 복원 또는 키 재입력 |
| ChatGPT 연결 버튼이 비활성 / 403 | `http://localhost` 또는 `127.0.0.1` 로 접속했는지 (원격 IP·Vercel 불가) |
| ChatGPT 401 "인증이 만료" | 설정에서 다시 연결 (refresh 실패 시 토큰 삭제됨) |
| Gemini 로컬 "CLI가 필요합니다" | `agy` 설치, `PATH` 또는 `AGORA_ANTIGRAVITY_PATH`, 서버 재시작 |
| Gemini 로컬 "API 제공자로 설정" (409) | `agy` 에서 Google 계정 연결 모드로 전환 |
| "출력 제한으로 답변이 중단" | 모델의 요청별 출력 한도를 초과하면 질문 범위를 줄이거나 다른 모델로 재시도 |
| 토론이 중간에 끊김 | 프록시 버퍼링·타임아웃(240초), 네트워크. 수신한 발언은 기록에 저장됨 |
