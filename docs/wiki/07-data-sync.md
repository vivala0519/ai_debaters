# 7. 데이터 동기화

[← 위키 홈](./README.md)

브라우저는 Firestore에 **직접 접근하지 않습니다** (`firestore.rules` 가 모든 접근 거부). 모든 읽기·쓰기는 세션을 검증한 서버가 Firebase Admin SDK로 수행합니다.

운영 설정은 [토론 기록 동기화](../history-sync.md), [계정별 API 키 동기화](../api-key-sync.md)를 참고하세요.

## 저장 위치 요약

| 데이터 | 브라우저 | 서버 |
|---|---|---|
| 토론 기록 (최근 30개) | `localStorage["agora-debates-v1:<userKey>"]` | `prismHistory/{sha256(uid)}/…` |
| API 키 | `sessionStorage["agora-api-settings-v1:<userKey>"]` (동기화 비활성 시) | `prismApiKeys/{sha256(uid)}` (암호화) |
| 모델·연결 방식 | `sessionStorage` (같은 키) | — |
| ChatGPT 플랜 토큰 | — | 로컬 `.agora/chatgpt.enc` |
| 완료 알림 설정 | `localStorage["prism-completion-notifications"]` | — |

`<userKey>` 는 Google 계정 subject의 SHA-256이므로 같은 브라우저에서도 계정별로 데이터가 분리됩니다.

## 토론 기록

### 스키마 (`SavedDebate`)

```ts
{
  id: string;              // [A-Za-z0-9_-]{1,128}
  topic: string;           // 공백 외 문자가 있어야 함
  position: string;        // ≤ 4000
  mode: "demo" | "live";
  createdAt: string;       // ISO, 현재+5분 이내
  messages: DebateMessage[]; // ≤ 9, content ≤ 60,000 / error ≤ 1,000
  status: "complete" | "stopped" | "error";
}
```

제한값 ([`history.ts`](../../src/lib/history.ts)): 계정당 `HISTORY_LIMIT = 30`, 요청 최대 4 MiB, 토론 하나 최대 800,000 바이트. 허용되지 않은 필드가 있으면 거부합니다.

### Firestore 구조

```text
prismHistory/{sha256(uid)}                 # 메타데이터 문서
  { version: 1, generation, clearedAt, revision, cleanupPending }
  └─ generations/{generation}
       └─ debates/{debateId}               # SavedDebate
```

- **generation**: "전체 삭제" 할 때마다 1씩 증가합니다. 업로드·삭제 요청은 클라이언트가 알고 있는 generation을 함께 보내고, 서버와 다르면 `409` 를 반환합니다 (다른 기기에서 삭제한 뒤 오래된 기록이 다시 올라오는 것을 방지).
- **clearedAt**: 삭제 시각. 이 시각 이전에 생성된 기록은 병합에서 제외됩니다.
- **불변 ID**: 이미 있는 ID는 덮어쓰지 않습니다 (`mergeHistory`). 재시도해도 서버 내용이 바뀌지 않습니다.
- **직렬화**: 모든 변경은 메타데이터 문서를 갱신하는 트랜잭션 안에서 이뤄져 기기 간 업로드가 직렬화됩니다.
- **정리(cleanup)**: 이전 generation과 30개를 초과한 기록을 5개 단위 배치로 물리 삭제합니다. 실패해도 `cleanupPending` 플래그로 다음 읽기 때 재시도합니다.

### 클라이언트 동기화 (`createHistorySync`)

[`history-sync.ts`](../../src/lib/history-sync.ts)는 작업 큐로 직렬화된 상태 머신입니다.

```mermaid
flowchart TD
    A["refresh / save"] --> B["GET /api/history"]
    B --> C{"enabled?"}
    C -->|"아니오"| D["로컬 기록만 유지"]
    C -->|"예"| E["서버 + 로컬 병합 (generation · clearedAt 반영)"]
    E --> F["서버에 없는 로컬 기록을 3.5MB 배치로 POST"]
    F --> G["각 배치 응답을 즉시 localStorage에 반영"]
    B -.->|"409"| B
```

- **트리거**: 마운트, 2분 주기, `focus`·`pageshow`·`online`·`visibilitychange`, 다른 탭의 `storage` 이벤트, 토론 저장 직후
- **knownIds**: 서버가 확인한 기록 ID 목록. 다른 기기에서 삭제(generation 증가)가 감지되면 이 ID들만 로컬에서 지웁니다 — 아직 업로드되지 않은 새 기록은 보존됩니다.
- 로컬 기록과 메타데이터는 하나의 `localStorage` 항목에 원자적으로 저장됩니다 (`{ version: 2, history, generation, knownIds }`).
- 서버 제한을 넘는 오래된 기록은 업로드하지 않고 이 기기에만 보관하며 안내 메시지를 표시합니다.
- 네트워크 오류 시 로컬 기록을 유지하고 다음 트리거에서 재시도합니다.

### 로컬 중계 모드

로컬 개발 환경에 관리자 키를 복사하지 않고 배포 사이트의 Firestore를 쓰고 싶을 때 `PRISM_HISTORY_SYNC_ORIGIN=https://<배포 주소>` 를 설정합니다 ([`history-relay.ts`](../../src/lib/server/history-relay.ts)).

- 로컬 호스트에서만 동작하며 Vercel에서는 비활성화됩니다.
- `FIREBASE_ADMIN_*` 가 일부라도 설정되어 있으면 중계하지 않습니다 (직접 저장 우선, 부분 설정 은폐 금지).
- 대상은 HTTPS·경로 없음·자기 자신 아님이어야 합니다.
- 전달하는 것은 **Firebase 세션 토큰과 기록 본문뿐**입니다. 다른 쿠키, API 키, 플랜 인증, 상위 응답의 `Set-Cookie` 는 전달하지 않습니다.
- 로컬과 배포 사이트는 같은 Firebase 프로젝트를 사용해야 합니다.

## API 키 동기화

### 활성 조건

`PRISM_API_KEYS_ENCRYPTION_KEY`(또는 레거시 `PRISM_CONNECTIONS_ENCRYPTION_KEY`)와 Firebase Admin 설정이 모두 있어야 합니다.

| 상태 | 동작 |
|---|---|
| 암호화 키 없음 | 동기화 비활성 → 브라우저 세션 저장 모드 |
| 키·설정 정상 | 계정 저장소 사용 |
| 키가 잘못됨 / Firestore 접근 불가 | `503` — 동기화와 저장된 키 사용을 모두 중단 (조용한 대체 없음) |

### 암호화 (`createApiKeyStore`)

- 문서: `prismApiKeys/{sha256(uid)}` = `{ version: 1, iv, ciphertext, tag }` (base64)
- 알고리즘: **AES-256-GCM**, 12바이트 랜덤 IV, 16바이트 태그
- **AAD**: `prism-api-keys:v1:<uid>` — 문서를 다른 계정 경로로 복사해도 복호화되지 않습니다.
- 부분 수정은 Firestore 트랜잭션으로 수행합니다. 빈 문자열은 해당 제공자 키 삭제, 생략된 제공자는 유지입니다.
- 브라우저에는 `{ enabled, configuredProviders }` 만 반환하며 키 값은 다시 보내지 않습니다.
- 동기화에 성공한 키는 브라우저 설정 캐시에서 제거됩니다.

> [!WARNING]
> 암호화 키를 바꾸거나 잃어버리면 기존에 저장된 키를 복호화할 수 없습니다. 모든 서버(로컬 포함, 같은 Firebase를 쓰는 경우)에서 같은 키를 사용하고 배포마다 바꾸지 마세요.

### 동기화되지 않는 것

ChatGPT 플랜 인증과 Antigravity CLI 인증은 기기 로컬 자격 증명이므로 동기화 대상이 아닙니다. 모델과 연결 방식 선택도 브라우저별입니다.
