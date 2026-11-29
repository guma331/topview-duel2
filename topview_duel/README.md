# TOPVIEW DUEL 2.5

## 2.5 수정 사항
- 메테오: 화면 전체 흔들림 제거, 적 위치에 고정된 낙하 연출로 변경.
- 낙뢰: 누락된 대상 추적 ID를 연결해 실제 피해·기절·감전 중첩이 적용되도록 수정.
- 빙결창: 시전자 발사형 투사체를 제거하고 적 머리 위에서 긴 얼음창 5개가 떨어지는 방식으로 변경. 명중 피해와 속박 적용.
- 전장 배경: 지나치게 밝은 팔레트를 중간 명도의 슬레이트 계열로 조정. 상태 표시 가독성 개선.
- 전역 화면 흔들림 제거.

# TOPVIEW DUEL 2.0

2D 탑뷰 실시간 1:1 원소 대전 게임. 화염·바람·땅·물·얼음·번개·독·풀 8개 캐릭터. Node.js + Express + Socket.IO + Firebase Authentication/Firestore.

## 1) 로컬 실행

Node.js 20~24 설치 후 프로젝트 폴더에서:

```bash
npm install
npm start
```

브라우저에서 `http://localhost:3000` 접속.

## 2) Firebase 웹 설정

`public/firebase-config.js`의 예시 문자열을 기존 Firebase 웹 앱 설정값으로 교체합니다.

Firebase Console에서 다음을 활성화합니다.
- Authentication > Sign-in method > Google
- Firestore Database 생성
- Authentication > Settings > Authorized domains에 배포 도메인 등록

### Firestore Rules

이 버전은 브라우저가 점수를 직접 수정하지 않습니다. 브라우저는 자기 프로필을 읽기만 하고, 점수 변경은 Firebase Admin SDK를 사용하는 게임 서버가 수행합니다.

```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /players/{userId} {
      allow read: if request.auth != null && request.auth.uid == userId;
      allow write: if false;
    }
  }
}
```

## 3) Render 배포 및 안전한 점수 저장

1. GitHub 저장소에 이 폴더 안의 파일들을 업로드합니다.
2. Render Web Service를 생성하고 올바른 프로젝트 루트 폴더를 지정합니다.
3. Build Command: `npm install`
4. Start Command: `npm start`
5. Firebase Console > Project settings > Service accounts에서 서버용 서비스 계정 키(JSON)를 생성합니다.
6. Render > 해당 서비스 > Environment에 아래 환경 변수를 추가합니다.
   - Key: `FIREBASE_SERVICE_ACCOUNT_JSON`
   - Value: 다운로드한 서비스 계정 JSON 파일의 전체 내용
7. 저장 후 재배포합니다.

**서비스 계정 JSON은 비밀키입니다.** GitHub, 게임의 `public` 폴더, 채팅, 프런트엔드 코드에 절대 올리지 마세요. Render의 Environment에만 넣으세요. 이 키를 잃어버리거나 공개했다면 Firebase 콘솔에서 폐기하고 새 키를 발급해야 합니다.

서버가 이 키로 Firebase ID 토큰을 검증하므로, 환경 변수가 없으면 로그인 화면은 표시되더라도 매칭은 허용되지 않고 점수 저장도 동작하지 않습니다. 서버 로그에 `Firebase Admin connected`가 나오는지 확인하세요.

## 4) 게임 조작

- WASD: 이동
- 마우스: 조준
- 좌클릭: 평타
- Q / E / R / T: 캐릭터 스킬\n- F: 로비에서 선택한 스펠 (점멸/회복/찌르기/달팽이/해제/보호막/신속)\n- 로비에서 닉네임과 스펠을 설정할 수 있습니다.

모든 캐릭터 기본 체력은 300입니다. 승리 +10점, 패배 -3점(최저 0점).

## 5) 구현 범위 및 밸런스 해석

- 이동, 투사체 이동/충돌, 쿨타임, 피해, 상태이상, 벽/함정/장판, 경기 종료 및 점수 변경은 서버에서 처리합니다.
- 상태이상 설명의 '틱'은 별도 표기가 없는 경우 0.4초로 해석했습니다. 물 파도의 초당 피해는 1초 간격으로 7회까지 적용합니다.
- 바람 R은 적과의 거리에 따라 짧게 접근/후퇴하는 1초 재사용 스킬로 구현했습니다.
- 일부 원문 수치에 의미가 불명확한 괄호 표기(예: 20(12))는 첫 번째 값을 기본 쿨타임으로 사용했습니다. 괄호 안 수치는 업그레이드/대체 쿨타임으로 추정되지만 별도 업그레이드 시스템은 아직 없습니다.
- 그래픽은 Canvas 기반으로 구현된 원소별 절차적 스프라이트/이펙트이며, 외부 일러스트 스프라이트를 사용하지 않습니다.

## 6) 추가 기능과 최적화\n\n- 캐릭터/투사체/함정/장벽에 내 편(분홍-빨강)과 상대 편(하늘색) 테두리를 표시합니다.\n- 매칭 후 상대 닉네임과 점수를 캐릭터 선택 화면 및 전투 HUD에 표시합니다.\n- 화염 방사는 전방 부채꼴의 불꽃 흐름으로 표현하며, 화염 궁극기는 플레이어를 따라오는 원형 폭풍으로 표현합니다.\n- 물의 물대포/파도/함정/궁극기 시각 형태를 분리했습니다.\n- 정적인 경기장 배경을 오프스크린 캔버스에 캐싱하고 파티클 수를 줄여 클라이언트 렌더링 부담을 낮췄습니다. 서버 틱은 30Hz, 상태 전송은 약 10Hz입니다. 네트워크 지연 자체는 서버와 플레이어 사이의 물리적 거리 및 연결 품질에 영향을 받습니다.\n\n## 7) 점수 보안

클라이언트 Firestore 규칙은 `players/{uid}` 문서 읽기만 허용합니다. 점수는 서버가 Firebase Admin SDK로 경기 결과를 반영합니다. 다만 이 버전은 게임 서버 한 인스턴스에서 동작하는 초기 1:1 게임 구조이며, 시즌 랭킹/재접속 복구/다중 서버 확장/관전/리플레이는 별도 작업입니다.

## 8) 신규 원소 구현 메모

- 워드 문서의 이미지형 스킬 설명을 참고해 얼음·번개·독·풀 캐릭터를 추가했습니다.
- 문서의 그림은 개별 투명 스프라이트가 아니라 게임 화면 캡처/설명 이미지라서, 원본 이미지를 그대로 붙이기보다는 Canvas로 비슷한 색감과 형태를 재현했습니다.
- 작은 글씨로 표시된 일부 지속시간/중첩 수치는 판독이 어려워 게임 내 밸런스에 맞게 근사 구현했습니다. 세부 수치는 실제 플레이 후 조정할 수 있습니다.

## 2.2.0 gameplay revision

This revision rewrites the requested skill behavior in the authoritative server simulation:

- Flame: target-tracking meteor warning/impact, longer flame cone, slower trail ticks, expanding moving flame storm.
- Wind: visible timed gale aura, wider/stronger wind blade, rear-position dash, thrown long-range vortex projectile.
- Earth: forward ground fissure line, perpendicular mountain wall with displacement on placement, faster earthquake pulses.
- Water: self-slowing distance-scaled cannon with knockback, moving wave that leaves a damaging/slow pool, stationary charged ultimate cannon with long travel and reduced damage.
- Ice: five target-tracking falling spear markers, forward freeze cone, owner/enemy speed path, large ice-age root and release damage.
- Lightning: shock stacks that discharge at three and retain overflow stacks, delayed marked lightning, five-ray fan, non-damaging shock field, rapid storm strikes.
- Poison: stack-based poison ticks and visible stack counter, larger liquid pool, moving gas field, 20 HP cleanse, larger/longer poison domain.
- Grass: vine pull with three 10-damage pulls, fruit impact pools, 7-second hit-based life steal, large world tree root and empowered state.
- Spell F remains usable during stun/root so Cleanse can be used. The former Stab spell is displayed as Flame and deals 30 damage.
- Four obstacle layouts are selected randomly per match. Map obstacles are server-side collision walls.
- Player/team borders, status rings, poison/shock counters and map-specific floor palettes are rendered client-side.

## Verification notes

`node --check server.js` and `node --check public/game.js` pass. This is a syntax check, not a completed two-client playtest. The game should be tested in a private Render deployment with two accounts before public use; tune durations/damage after observing real matches. Firebase web config and the Render `FIREBASE_SERVICE_ACCOUNT_JSON` secret remain deployment-specific and are intentionally not included.


## 2.3.0 수정 사항
- 메테오와 낙뢰의 표식이 실제 낙하 판정 전에 만료되던 문제 수정
- 빙결창 표식의 명중 판정이 만료 처리보다 먼저 실행되도록 수정
- 번개 덫·낙뢰 폭풍의 감전 중첩과 독의 군림의 중독 중첩 처리 보완
- 전류 방출을 기본 번개 공격과 같은 투사체 5발 발사로 변경
- 열매 폭격의 투사체 피해를 발당 30에서 22로 조정


## 2.4 전투 연출 및 밸런스 수정
- 메테오: 적을 따라가는 경고 후 하늘에서 화염구가 낙하하고 착탄 연출을 표시.
- 빙결창: 표식형 낙하가 아니라 시전자 방향에서 얼음창 5개를 연속 발사.
- 낙뢰: 경고 후 하늘에서 번개가 직접 내리치며 피해·기절·감전을 적용.
- 낙뢰 폭풍: 원형 회전 장식 대신 범위 안 임의 지점에 연속 낙뢰를 발생시킴.
- 전류 방출: 평타형 번개 투사체 5발 발사, 적중 시 감전 중첩.
- 초목술사: 덩굴 채찍을 직선 투사체형 그랩으로 변경, 세계수 생성 시 나무 실루엣 표시.
- 초목술사 평타 간격 감소, 열매 폭격 피해 감소.
- 풍술사 평타 사거리 소폭 증가 및 궁극기 투사체 크기 증가.
- 화염 궁극기 첫 발동 시 넉백 적용, 대지진 충격파 넉백 강화.
- 로비·캐릭터 선택·전투 HUD·전장 배경을 밝은 테마로 변경.

실제 온라인 2인 대전과 Firebase/Render 환경에서의 검증은 배포 후 별도로 진행해야 합니다.

## 2.6 targeted-skill correction
- Meteor and lightning Q now use one fixed world-coordinate strike zone each. They no longer follow a live player coordinate during rendering, and no camera transform or screen-shake code is used.
- Ice Q now creates one `iceSpearRain` zone containing five long overhead spears, rather than five separately-following zones. This prevents duplicate zone rendering and applies the five spear hits once as a single resolved cast.
- Server state explicitly serializes the target ID and resolved state used by these effects.
- Validation: JavaScript syntax checks and ZIP integrity check. A live two-client match has not been run in this environment.
