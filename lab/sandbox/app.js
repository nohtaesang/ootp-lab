// 상황 놀이터 실험실(#1873) — playfield.wasm 이 그린 시간표를 위에서 본 2D 로 재생한다. 프레임워크 없음.
// 판정은 전부 코어(wasm)가 한다. 이 파일은 그리기 · 재생 · 입력만.
'use strict';

const NAMES = ['투', '포', '1', '2', '3', '유', '좌', '중', '우'];
const POSNAME = ['투수', '포수', '1루수', '2루수', '3루수', '유격수', '좌익수', '중견수', '우익수'];
const RUNNER = ['타', '1', '2', '3'];
const $ = (s) => document.querySelector(s);
const canvas = $('#field');
const ctx = canvas.getContext('2d');

let wasm = null;
let FIELD = null;
let FIELD0 = null; // 기본 구장 — 장면에 담장(input.fence · 실제 경기 구장)이 있으면 FIELD 는 그 담장으로 다시 받는다(r10b 1004)
let SCENES = [];
let TL = null;
let mark = null;
let t = 0;
let playing = false;
let rate = 1;
let last = 0;
let variant = 'normal';
let placing = false;
let showParts = false;
// 이유 표시(#1980 1단계) — 선수마다 맡은 일 · 따르는 줄(일 이름) · 루마다 주자가 공보다 먼저 닿을 확률(엔진 PlanSnap.reach)
let showWhy = false;
let kind = 'ground';
let SCENE = null;
// 판정 판(review.json · ?round=r2-1) — 판 안의 장면만 돈다 · 장면마다 지난번 판정과 메모 · 바뀐 선수 · 메모에 나온 선수
let ROUND = null;
let ITEM = null;
let WHO = [];
// 요청 장부 전체(review.json ledger · 어긴 요청 고르기의 「다른 요청」)
let LEDGER = [];
// 친구 화면은 판정에 필요한 것만 — ?dev 면 개발 도구(낙하점 X · 부품 번호 · 놓기 · 목록 · 배속)도 보인다
const DEV = new URLSearchParams(location.search).has('dev');
// 라벨링(?blind) — 다른 사람 판정 · 메모 · 바뀐 선수를 숨긴다(앞 사람을 따라가지 않게 · 사용자 2026-10-22 판정표 고정 뒤 라벨링)
const BLIND = new URLSearchParams(location.search).has('blind');
// 판정자(?by=태훈) · 판본(배포 커밋 — deploy.sh 가 app.js?v= 로 붙임) — 「전체 복사」 첫 줄에 남아 어떤 엔진 · 장면으로 누가 판정했는지 안다
const BY = new URLSearchParams(location.search).get('by') || '';
const BUILD = ((document.currentScript && document.currentScript.getAttribute('src')) || '').match(/[?&]v=([\w-]+)/)?.[1] || '로컬';

// ── wasm 맨 ABI(app-wasm 과 같다) ──────────────────────────
function call(fn, input) {
  const ex = wasm.exports;
  let out;
  if (input !== undefined) {
    const bytes = new TextEncoder().encode(input);
    const p = ex.alloc(bytes.length);
    new Uint8Array(ex.memory.buffer, p, bytes.length).set(bytes);
    out = ex[fn](p, bytes.length);
  } else {
    out = ex[fn]();
  }
  const len = new DataView(ex.memory.buffer).getUint32(out, true);
  const text = new TextDecoder().decode(new Uint8Array(ex.memory.buffer, out + 4, len));
  ex.dealloc(out, 4 + len);
  return JSON.parse(text);
}

// ── 색(토큰이 없으면 기본값) ──────────────────────────────
const css = getComputedStyle(document.documentElement);
const tok = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
const C = {
  bg: tok('--bg-canvas', '#1d1d1f'),
  grass: tok('--ground-grass', '#2f5d3a'),
  mow: tok('--ground-mow', '#2a5233'),
  dirt: tok('--ground-dirt', '#8a6a4a'),
  wall: tok('--ground-wall', '#3a3a3c'),
  chalk: tok('--ground-chalk', '#f2f2f2'),
  text: tok('--text-normal', '#f5f5f5'),
  fielder: tok('--primary', '#5b5bd6'),
  runner: tok('--attention-solid', '#e0a030'),
  on: tok('--primary-on', '#ffffff'),
  error: tok('--danger-text', '#ff6b6b'),
  // 떨어질 자리 — 정보 색(하늘) · 잔디 · 흙 위에서 잘 보이고 야수(남색) · 주자(호박) · 실책(빨강)과 안 겹친다(사용자 2026-10-22 「회색 말고 잘 보이는 색」)
  land: tok('--info-solid', '#3cb4e6'),
};

// ── 좌표: 홈 원점 · +y 중견 · +x 1루 쪽 ─────────────────────
const VIEW = { x0: -100, x1: 100, y0: -22, y1: 132 };
// 그림용 치수(m · 모양만 · 판정과 무관): 내야 흙 원호 반지름(투수판 기준) · 안쪽 잔디 비율 · 마운드 · 홈 흙 · 바둑알 · 공
// hopSlow · hopFast: 땅 찍는 원 크기 — 바닥 찍는 순간 수평 속도(m/s)가 hopSlow 이하면 가장 큰 원(landR) · hopFast 이상이면 가장 작은 원(0.3배)
// callS: 경합 뜬공의 「콜」을 잡기 몇 초 전부터 띄우나
const LOOK = { callS: 1.5, hopSlow: 12, hopFast: 40, landR: 4.0, bounceS: 1.5, catchS: 0.9, skin: 29, infieldGrass: 0.8, mound: 2.7, home: 4, bag: 0.6, token: 1.1, ball: 0.4, ballGrow: 0.04, groundZ: 0.3, trailStep: 0.05, trailN: 8, dashPeak: 0.95, dashSlackS: 0.3, dashLookS: 1.2, dashBeforeS: 1.0, dashAfterS: 0.5, dashGhostDt: 0.12, dashGhostN: 5, splashS: 0.3, splashR: 2.2, splashZ: 0.02, boxX: 1.0, boxTokenFrac: 0.8, boxBlendS: 0.3, errorS: 1.2, headMinV: 1.0, headLen: 1.4, headW: 0.12, headDt: 0.1, stepDelayS: 0.3, stepS: 0.8, stepSide: 0.8, stepBack: 2.0 };
let S = { k: 1, ox: 0, oy: 0, dpr: 1 };
function fit() {
  const r = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(r.width * dpr));
  canvas.height = Math.max(1, Math.round(r.height * dpr));
  const k = Math.min(canvas.width / (VIEW.x1 - VIEW.x0), canvas.height / (VIEW.y1 - VIEW.y0));
  S = { k, dpr, ox: (canvas.width - k * (VIEW.x1 - VIEW.x0)) / 2, oy: (canvas.height - k * (VIEW.y1 - VIEW.y0)) / 2 };
}
const sx = (x) => S.ox + (x - VIEW.x0) * S.k;
const sy = (y) => S.oy + (VIEW.y1 - y) * S.k;
const wx = (px) => (px - S.ox) / S.k + VIEW.x0;
const wy = (py) => VIEW.y1 - (py - S.oy) / S.k;

function poly(pts, close = true) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(sx(x), sy(y)) : ctx.moveTo(sx(x), sy(y))));
  if (close) ctx.closePath();
}
function circle(x, y, r) {
  ctx.beginPath();
  ctx.arc(sx(x), sy(y), r, 0, Math.PI * 2);
}

function drawField() {
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const f = FIELD;
  const fence = f.fence;
  const lf = fence[0];
  const rf = fence[fence.length - 1];
  // 파울 지역 · 페어 지역
  const room = f.foul_room;
  const n = (v) => { const l = Math.hypot(v[0], v[1]); return [v[0] / l, v[1] / l]; };
  const ul = n(lf), ur = n(rf);
  const pl = [-ul[1], ul[0]], pr = [ur[1], -ur[0]];
  poly([[lf[0] + pl[0] * room, lf[1] + pl[1] * room], [pl[0] * room - ul[0] * room, -f.back_room], [pr[0] * room - ur[0] * room, -f.back_room], [rf[0] + pr[0] * room, rf[1] + pr[1] * room], ...fence.slice().reverse()]);
  ctx.fillStyle = C.mow;
  ctx.fill();
  poly([[0, 0], ...fence]);
  ctx.fillStyle = C.grass;
  ctx.fill();
  // 워닝트랙(담장 앞 흙길 · field.track_m) — 외야수가 이 안에서 공을 잡으면 중계 두 명(태훈 R34 · f1 2026-11-12 「워닝트랙 흙바닥 표시」)
  if (f.track > 0) {
    const inner = fence.map(([x, y]) => { const d = Math.hypot(x, y); const k = Math.max(0, d - f.track) / d; return [x * k, y * k]; });
    poly([...fence, ...inner.slice().reverse()]);
    ctx.fillStyle = C.dirt;
    ctx.fill();
  }
  // 내야 흙(투수판에서 반지름 29 m 원호 · 페어 안) · 안쪽 잔디
  ctx.save();
  poly([[0, 0], ...fence]);
  ctx.clip();
  const [mx, my] = f.mound;
  circle(mx, my, LOOK.skin * S.k);
  ctx.fillStyle = C.dirt;
  ctx.fill();
  ctx.restore();
  const b = f.bags;
  const cy = b[2][1] / 2;
  poly(b.map(([x, y]) => [x * LOOK.infieldGrass, cy + (y - cy) * LOOK.infieldGrass]));
  ctx.fillStyle = C.grass;
  ctx.fill();
  circle(mx, my, LOOK.mound * S.k);
  ctx.fillStyle = C.dirt;
  ctx.fill();
  circle(0, 0, LOOK.home * S.k);
  ctx.fill();
  // 담장 · 파울라인
  poly(fence, false);
  ctx.strokeStyle = C.wall;
  ctx.lineWidth = Math.max(3, 1.2 * S.k);
  ctx.stroke();
  ctx.strokeStyle = C.chalk;
  ctx.lineWidth = Math.max(1, 0.15 * S.k);
  poly([lf, [0, 0], rf], false);
  ctx.stroke();
  // 루
  const s = Math.max(4, LOOK.bag * S.k);
  ctx.fillStyle = C.chalk;
  for (const [x, y] of b) {
    ctx.save();
    ctx.translate(sx(x), sy(y));
    ctx.rotate(Math.PI / 4);
    ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.restore();
  }
}

// ── 시간표 읽기 ─────────────────────────────────────────
function at(pts, tt) {
  if (!pts.length) return [0, 0, 0];
  if (tt <= pts[0][0]) return pts[0].slice(1);
  let lo = 0, hi = pts.length - 1;
  if (tt >= pts[hi][0]) return pts[hi].slice(1);
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid][0] <= tt) lo = mid; else hi = mid;
  }
  const a = pts[lo], b = pts[hi];
  const k = (tt - a[0]) / Math.max(1e-9, b[0] - a[0]);
  return a.slice(1).map((v, i) => v + (b[i + 1] - v) * k);
}

// 공이 바닥을 찍는 자리들 [t, x, y, 그때 수평 속도 m/s] — 공 자취에서 땅 가까이(LOOK.groundZ) 내려온 가장 낮은 점마다 · 그 전에 한 번은 떠 있었어야 한다(굴러가는 공은 한 번만)
const HOPS = new WeakMap();
function bounces(tl) {
  if (HOPS.has(tl)) return HOPS.get(tl);
  const b = tl.ball, out = [];
  // 잡거나 처리한 뒤의 공은 송구다 — 송구가 낮게 닿는 자리를 바운드로 세면 공이 아직 굴러갈 때 2루 쪽에 원이 미리 떴다(2026-11-25 r8s81 「첫 원 뒤 2루 쪽에 원이 또 생긴다 · 오류 같다」)
  const held = Math.min(Infinity, ...tl.events.filter((e) => e.kind === 'catch' || e.kind === 'field').map((e) => e.t));
  let up = true;
  for (let i = 1; i < b.length - 1 && b[i][0] < held; i++) {
    if (b[i][3] > 2 * LOOK.groundZ) up = true;
    if (up && b[i][3] <= LOOK.groundZ && b[i][3] <= b[i - 1][3] && b[i][3] <= b[i + 1][3] && b[i][0] > 0.05) {
      const dt = Math.max(1e-6, b[i][0] - b[i - 1][0]);
      out.push([b[i][0], b[i][1], b[i][2], Math.hypot(b[i][1] - b[i - 1][1], b[i][2] - b[i - 1][2]) / dt]);
      up = false;
    }
  }
  HOPS.set(tl, out);
  return out;
}

// 전력 질주 포구 — 잡기 전 dashLookS 안에 최고 속도의 dashPeak 이상으로 달렸고, 잡는 자리(1m 안)에 닿은 지 dashSlackS 안에 잡음.
// 먼저 가서 기다린 포구 · 짧게 움직인 포구는 빠진다(2026-11-25 r8 7 친구 「슬라이딩도 빠르게 움직이는 느낌 · 그 모션」 · 사용자 「슈왕」 · 확인 「맞대」).
const DASH = new WeakMap();
function dashCatches(tl) {
  if (DASH.has(tl)) return DASH.get(tl);
  const out = new Map();
  for (const e of tl.events) {
    if (e.kind !== 'catch' || e.fielder == null) continue;
    const f = tl.fielders[e.fielder - 1];
    if (!f || !(f.vmax > 0)) continue;
    const [cx, cy] = at(f.pts, e.t);
    let arrive = 0;
    for (let tt = e.t; tt >= 0; tt -= 0.02) {
      const [qx, qy] = at(f.pts, tt);
      if (Math.hypot(qx - cx, qy - cy) > 1.0) { arrive = tt + 0.02; break; }
    }
    let peak = 0;
    for (let tt = Math.max(0.02, e.t - LOOK.dashLookS); tt <= e.t; tt += 0.02) {
      const [ax, ay] = at(f.pts, tt - 0.02), [bx, by] = at(f.pts, tt);
      peak = Math.max(peak, Math.hypot(bx - ax, by - ay) / 0.02);
    }
    if (peak >= LOOK.dashPeak * f.vmax && e.t - arrive <= LOOK.dashSlackS) out.set(e.fielder, e.t);
  }
  DASH.set(tl, out);
  return out;
}

// 공이 땅에 닿는 순간들 [t, x, y] — 작은 튐까지(splashZ 위로 떴다 닿음) · 잡거나 처리하기 전만(뒤는 송구)
// 닿는 순간 그 자리에 물결 고리(2026-11-25 r8 8 친구 「땅볼도 제대로 땅볼이란 걸 알 수 있게 · 바닥 튕길 때」 · 사용자 「물수제비처럼 튕길 때 이펙트」)
const TOUCH = new WeakMap();
function touches(tl) {
  if (TOUCH.has(tl)) return TOUCH.get(tl);
  const b = tl.ball, out = [];
  const held = Math.min(Infinity, ...tl.events.filter((e) => e.kind === 'catch' || e.kind === 'field').map((e) => e.t));
  for (let i = 1; i < b.length && b[i][0] < held; i++) {
    if (b[i][3] <= LOOK.splashZ && b[i - 1][3] > LOOK.splashZ && b[i][0] > 0.05) out.push([b[i][0], b[i][1], b[i][2]]);
  }
  TOUCH.set(tl, out);
  return out;
}

function token(x, y, fill, label, alpha) {
  const r = Math.max(7, LOOK.token * S.k);
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(sx(x), sy(y), r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = Math.max(1, r * 0.12);
  ctx.strokeStyle = C.text;
  ctx.stroke();
  ctx.fillStyle = C.on;
  ctx.font = `600 ${Math.round(r * 1.05)}px ${css.getPropertyValue('--font-sans') || 'sans-serif'}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, sx(x), sy(y) + r * 0.05);
  ctx.globalAlpha = 1;
}

function draw() {
  fit();
  if (!FIELD) return;
  drawField();
  if (mark && DEV) {
    const r = Math.max(6, 1.2 * S.k);
    ctx.strokeStyle = C.chalk;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(sx(mark[0]) - r, sy(mark[1]) - r); ctx.lineTo(sx(mark[0]) + r, sy(mark[1]) + r);
    ctx.moveTo(sx(mark[0]) + r, sy(mark[1]) - r); ctx.lineTo(sx(mark[0]) - r, sy(mark[1]) + r);
    ctx.stroke();
  }
  if (!TL) return;
  const outAt = {};
  for (const e of TL.events) if (e.kind === 'out' && e.runner != null) outAt[e.runner] = e.t;
  // 타자는 자기 타석에 — 좌타 1루 쪽 · 우타 3루 쪽 boxX(그림만 · 엔진 출발점은 홈 가운데이고 좌타 이점은 lefty_first_s 시간으로 이미 있다).
  // 뛰기 시작하면 boxBlendS 동안 달리는 길로 합친다(2026-11-25 r8 9 친구 「좌타자라면 좌타 쪽으로 타자가 좀 이동하면 좋겠다 아주 약간」)
  const bats = ((SCENE && SCENE.input && (SCENE.input.input || SCENE.input)) || {}).bats;
  const boxSide = bats === 'L' ? 1 : bats === 'R' ? -1 : 0;
  for (const r of TL.runners) {
    let [x, y] = at(r.pts, t);
    if (r.id === 0 && boxSide) {
      const go = (r.pts.find((q) => Math.hypot(q[1] - r.pts[0][1], q[2] - r.pts[0][2]) > 0.05) || [Infinity])[0];
      const k = t <= go ? 1 : Math.max(0, 1 - (t - go) / LOOK.boxBlendS);
      // 실제 타석 가운데(홈 가운데에서 약 1m)지만 바둑알이 실제보다 크게 그려져 화면에선 안 보인다 — 바둑알 반지름의 boxTokenFrac 만큼은 옮긴다
      const px = Math.max(LOOK.boxX * S.k, LOOK.boxTokenFrac * Math.max(7, LOOK.token * S.k));
      x += boxSide * (px / S.k) * k;
    }
    const out = outAt[r.id] != null && t >= outAt[r.id];
    token(x, y, C.runner, RUNNER[r.id], out ? 0.35 : 1);
  }
  // 견제 · 도루처럼 타자가 안 뛰는 장면은 엔진이 타자를 안 넘긴다 — 타석에 서 있는 타자를 그린다(2026-11-25 r8 12 친구 「타자가 없대」)
  if (boxSide && !TL.runners.some((r) => r.id === 0)) {
    const px = Math.max(LOOK.boxX * S.k, LOOK.boxTokenFrac * Math.max(7, LOOK.token * S.k));
    // 폭투 · 포일로 3루 주자가 홈에 오면(홈 승부) 타자는 공이 빠진 걸 보고 자기 타석 쪽 뒤로 몇 걸음 빠진다(친구 r10b 1006 · 복창 2026-12-10 맞아 · 원칙 R40)
    const loose = SCENE && SCENE.input && SCENE.input.scene === 'loose';
    const miss = TL.events.find((e) => e.kind === 'miss');
    const home3 = TL.events.some((e) => (e.kind === 'score' || e.kind === 'touch') && e.runner === 3 && e.base === 4);
    const k = loose && miss && home3 ? Math.min(1, Math.max(0, (t - miss.t - LOOK.stepDelayS) / LOOK.stepS)) : 0;
    token(boxSide * (px / S.k + LOOK.stepSide * k), -LOOK.stepBack * k, C.runner, RUNNER[0], 1);
  }
  let plan = null;
  for (const p of TL.plans) if (p.t <= t) plan = p;
  TL.fielders.forEach((f, i) => {
    const [x, y] = at(f.pts, t);
    // 움직이는 방향(엔진 사실 · 멈추면 없음) — 몸 방향 · 시선은 엔진에 없어 그리지 않는다(사용자 2026-10-22 「이동 방향만」)
    const [px, py] = at(f.pts, Math.max(0, t - LOOK.headDt));
    const v = Math.hypot(x - px, y - py) / LOOK.headDt;
    if (t > 0 && v > LOOK.headMinV) {
      const r = Math.max(7, LOOK.token * S.k);
      const ux = (x - px) / (v * LOOK.headDt), uy = (y - py) / (v * LOOK.headDt);
      const len = r + Math.max(6, LOOK.headLen * S.k);
      ctx.strokeStyle = C.text;
      ctx.lineWidth = Math.max(1.5, LOOK.headW * S.k);
      ctx.beginPath();
      ctx.moveTo(sx(x + ux * r / S.k), sy(y + uy * r / S.k));
      ctx.lineTo(sx(x + ux * len / S.k), sy(y + uy * len / S.k));
      ctx.stroke();
    }
    // 전력 질주 포구 잔상 — 지나온 자리에 옅어지는 선수 몇 개 · 잡은 뒤 dashAfterS 동안 사라진다
    const dashT = dashCatches(TL).get(i + 1);
    if (dashT != null && t >= dashT - LOOK.dashBeforeS && t <= dashT + LOOK.dashAfterS) {
      const fade = t <= dashT ? 1 : 1 - (t - dashT) / LOOK.dashAfterS;
      const tt = Math.min(t, dashT);
      for (let k = LOOK.dashGhostN; k >= 1; k--) {
        const [gx, gy] = at(f.pts, Math.max(0, tt - k * LOOK.dashGhostDt));
        token(gx, gy, C.fielder, '', fade * 0.45 * (1 - k / (LOOK.dashGhostN + 1)));
      }
    }
    token(x, y, C.fielder, NAMES[i], 1);
    const ring = (color, w) => { ctx.strokeStyle = color; ctx.lineWidth = w; ctx.beginPath(); ctx.arc(sx(x), sy(y), Math.max(7, LOOK.token * S.k) + w + 2, 0, Math.PI * 2); ctx.stroke(); };
    // 지난 통과 뒤 움직임이 바뀐 사람 — 고리만으론 뜻을 몰랐다(친구 r3 16 실책 「원표시는 왜?」)
    if (ITEM && ITEM.changed.length < 9 && ITEM.changed.includes(i + 1)) {
      ring(C.chalk, 2);
      ctx.fillStyle = C.chalk;
      ctx.font = `700 ${Math.max(10, Math.round(0.85 * S.k))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('바뀜', sx(x), sy(y) + Math.max(7, LOOK.token * S.k) + Math.max(14, 1.6 * S.k));
    }
    if (WHO.includes(i + 1)) ring(C.error, 3);
    if (showWhy && plan && plan.roles[i]) {
      ctx.fillStyle = C.text;
      ctx.font = `600 ${Math.max(10, Math.round(0.8 * S.k))}px sans-serif`;
      ctx.textAlign = 'left';
      ctx.fillText(plan.roles[i].name || plan.roles[i].part, sx(x) + Math.max(9, 1.4 * S.k), sy(y) - Math.max(9, 1.4 * S.k));
    } else if (showParts && plan) {
      ctx.fillStyle = C.text;
      ctx.font = `600 ${Math.max(10, Math.round(0.9 * S.k))}px sans-serif`;
      ctx.textAlign = 'left';
      ctx.fillText(plan.roles[i].part, sx(x) + Math.max(9, 1.4 * S.k), sy(y) - Math.max(9, 1.4 * S.k));
    }
  });
  if (showWhy && plan && plan.reach) {
    ctx.fillStyle = C.chalk;
    ctx.font = `700 ${Math.max(11, Math.round(1.0 * S.k))}px sans-serif`;
    ctx.textAlign = 'center';
    for (let k = 1; k <= 4; k++) {
      const p = plan.reach[k];
      if (p == null) continue;
      const [x, y] = FIELD.bags[k % 4];
      ctx.fillText(`${Math.round(p * 100)}%`, sx(x), sy(y) + Math.max(16, 2.2 * S.k));
    }
  }
  // 공: 실제 자리에 그린다(높이를 화면 위로 올리면 중견 쪽 뜬공이 담장을 넘었다 돌아오는 착시 — 친구 r1 4 · 5 · 6 · 9 경계).
  // 높이 = 떨어질 자리 원이 줄어드는 정도 + 공 크기 · 속도 = 지나온 꼬리의 길이(친구 답 「높이와 그림자 · 속도에 따른 꼬리」 · 그림자는 탑다운에서 공 밑이라 뺐다).
  // 땅에 붙어 굴러가면 꼬리가 땅 자국처럼 남는다(16 · 20 경계 「땅볼인지 알기 힘듦」).
  const tb = Math.min(t, TL.ball.length ? TL.ball[TL.ball.length - 1][0] : 0);
  const [bx, by, bz] = at(TL.ball, tb);
  // 뜬 공이 떨어질 자리 — 큰 반투명 원에서 공이 내려올수록 공 크기로 줄고, 잡거나 땅에 닿으면 사라진다
  // (사용자 2026-10-22 「큰 원으로 있다가 점점 낙하할 때 공의 크기로 작아져야」 · 친구 r2-2 22 「공이 왜 뚝 떨어짐?」 · 3 「바운드된 공 잡는 느낌」)
  // 잡힌 뜬공도 떨어질 자리가 있다(TL.land = 공 길이 처음 땅에 닿는 [t, x, y]) — 없던 옛 시간표는 공 자취에서 찾는다
  const first = TL.land ? [TL.land[0], TL.land[1], TL.land[2]] : TL.ball.find((q) => q[0] > 0.15 && q[3] <= 0.05);
  const caught = TL.events.find((e) => e.kind === 'catch');
  if (first && TL.launch >= 8) {
    const gone = Math.min(first[0], caught ? caught.t : Infinity);
    if (t < gone) {
      const big = Math.max(10, LOOK.landR * S.k);
      const small = Math.max(3, LOOK.ball * S.k);
      const left = Math.max(0, (first[0] - t) / first[0]);
      const rad = small + (big - small) * left;
      ctx.fillStyle = C.land;
      ctx.globalAlpha = 0.5 + 0.25 * (1 - left);
      ctx.beginPath();
      ctx.arc(sx(first[1]), sy(first[2]), rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = C.land;
      ctx.lineWidth = Math.max(2, 0.25 * S.k);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }
  // 땅 찍는 자리 — 공이 바닥을 찍을 자리마다 파란 원이 앞 바운드(타격)부터 줄어들어 공이 닿을 때 사라진다. 원이 크면 느린 공 · 작으면 빠른 공
  // (태훈 V02 r5 1004 · 16 「땅볼인지 확실히 알려줘야 · 원이 크면 느리고 작으면 빠르다 · 튀면 또 작은 원」) — 뜬공의 첫 떨어질 자리는 위 원이 맡는다
  const hops = bounces(TL);
  const done = Math.min(caught ? caught.t : Infinity, ...TL.events.filter((e) => e.kind === 'field').map((e) => e.t));
  for (let i = 0; i < hops.length; i++) {
    const [ht, hx, hy, hv] = hops[i];
    const from = i ? hops[i - 1][0] : 0;
    if (t < from || t >= ht || t >= done || (i === 0 && first && TL.launch >= 8)) continue;
    const big = Math.max(8, LOOK.landR * S.k * Math.min(1, Math.max(0.3, (LOOK.hopSlow - hv) / (LOOK.hopSlow - LOOK.hopFast))));
    const small = Math.max(3, LOOK.ball * S.k);
    const left = (ht - t) / Math.max(1e-6, ht - from);
    ctx.fillStyle = C.land;
    ctx.globalAlpha = 0.45 + 0.25 * (1 - left);
    ctx.beginPath();
    ctx.arc(sx(hx), sy(hy), small + (big - small) * left, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  for (const [ht, hx, hy] of touches(TL)) {
    if (t < ht || t > ht + LOOK.splashS) continue;
    const k = (t - ht) / LOOK.splashS;
    ctx.strokeStyle = C.chalk;
    ctx.globalAlpha = 0.9 * (1 - k);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(sx(hx), sy(hy), Math.max(3, LOOK.ball * S.k) + LOOK.splashR * S.k * k, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  const rr = Math.max(3, (LOOK.ball + bz * LOOK.ballGrow) * S.k);
  // 완전 탑다운 — 공 점이 곧 땅 위 자리라 따로 미는 그림자는 그리지 않는다. 높이는 떨어질 자리 원(줄어드는 정도)과 공 크기로 본다
  // (사용자 2026-10-22 「그림자는 그라운드 어디에 투영되는지 알려고 쓰는 거 아니야? 너무 헷갈려」 — 비스듬한 그림자는 땅 위치가 아니라 높이 눈금이라 헷갈렸다)
  if (TL.ball.length && t < TL.ball[TL.ball.length - 1][0] + LOOK.trailStep) {
    const pts = [];
    for (let k = LOOK.trailN; k >= 0; k--) {
      const tt = tb - k * LOOK.trailStep;
      if (tt >= 0) pts.push(at(TL.ball, tt));
    }
    for (let k = 1; k < pts.length; k++) {
      const [ax, ay] = pts[k - 1], [cx, cy, cz] = pts[k];
      ctx.strokeStyle = C.chalk;
      ctx.globalAlpha = (k / pts.length) * (cz < LOOK.groundZ ? 0.6 : 0.55);
      ctx.lineWidth = Math.max(2, (cz < LOOK.groundZ ? 0.22 : 0.35) * S.k);
      ctx.beginPath();
      ctx.moveTo(sx(ax), sy(ay));
      ctx.lineTo(sx(cx), sy(cy));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  ctx.beginPath();
  ctx.arc(sx(bx), sy(by), rr, 0, Math.PI * 2);
  ctx.fillStyle = C.chalk;
  ctx.fill();
  // 포구 순간 — 잡은 사람 둘레에 퍼지는 고리(공중에서 잡음 · 친구 r2-2 4 「확실히 잡았다는 표현」)
  for (const e of TL.events) {
    if (e.kind !== 'catch' || e.fielder == null || t < e.t || t > e.t + LOOK.catchS) continue;
    const f = TL.fielders[e.fielder - 1];
    if (!f) continue;
    const [fx, fy] = at(f.pts, e.t);
    const k = (t - e.t) / LOOK.catchS;
    ctx.strokeStyle = C.chalk;
    ctx.globalAlpha = 1 - k;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(sx(fx), sy(fy), Math.max(9, LOOK.token * S.k) * (1.3 + 1.2 * k), 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  // 판정 선언 — 홈 위에 이름만: 인필드 플라이(선언 순간부터 · 타자 아웃) · 인정 2루타(튀어 담장을 넘은 순간부터)
  const CALLS = { infield_fly: '인필드 플라이', ground_rule: '인정 2루타', balk: '보크', walk: '볼넷', intentional_walk: '고의4구', hit_by_pitch: '몸에 맞는 공', interference: '타격방해', strikeout: '삼진' };
  const call = TL.events.find((e) => CALLS[e.kind] && t >= e.t && t <= TL.end_t + LOOK.errorS);
  if (call) {
    ctx.fillStyle = C.text;
    ctx.font = `800 ${Math.max(13, Math.round(1.8 * S.k))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#000';
    ctx.strokeText(CALLS[call.kind], sx(0), sy(0) + Math.max(12, 2.5 * S.k));
    ctx.fillText(CALLS[call.kind], sx(0), sy(0) + Math.max(12, 2.5 * S.k));
  }
  // 내야 다이빙 — 그 선수 아래에 「다이빙」(엔진이 몸을 던져 닿았다고 한 순간만 · 사용자 2026-10-22)
  for (const e of TL.events) {
    if (e.kind !== 'dive' || t < e.t || t > e.t + LOOK.errorS || e.fielder == null) continue;
    const f = TL.fielders.find((x) => x.id === e.fielder);
    if (!f) continue;
    const [fx, fy] = at(f.pts, t);
    const head = Math.max(9, LOOK.token * S.k);
    ctx.fillStyle = C.chalk;
    ctx.font = `800 ${Math.max(12, Math.round(1.6 * S.k))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#000';
    ctx.strokeText('다이빙', sx(fx), sy(fy) + head + 2);
    ctx.fillText('다이빙', sx(fx), sy(fy) + head + 2);
  }
  // 사건 글자 — 그 자리 위에 이름만(태훈 V05 · V01 r5): 견제(투수 위) · 세이프 · 아웃(그 루 위) · 콜(잡겠다는 야수 위) · 펜스(담장 맞은 자리)
  const word = (text, x, y, lift) => {
    ctx.fillStyle = C.chalk;
    ctx.font = `800 ${Math.max(12, Math.round(1.6 * S.k))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#000';
    ctx.strokeText(text, sx(x), sy(y) - lift);
    ctx.fillText(text, sx(x), sy(y) - lift);
  };
  const head = Math.max(9, LOOK.token * S.k) + 2;
  const posOf = (id, tt) => { const f = TL.fielders.find((x) => x.id === id); return f ? at(f.pts, tt) : null; };
  if (SCENE && SCENE.input.scene === 'pickoff') {
    const rel = TL.events.find((e) => e.kind === 'release' && e.fielder === 1);
    const p = posOf(1, t);
    if (rel && p && t >= rel.t - 0.4 && t <= rel.t + 1.0) word('견제', p[0], p[1], head);
  }
  for (const e of TL.events) {
    if ((e.kind !== 'out' && e.kind !== 'safe') || e.base == null || e.base < 1 || t < e.t || t > e.t + LOOK.errorS) continue;
    const [x, y] = FIELD.bags[e.base % 4];
    word(e.kind === 'out' ? '아웃' : '세이프', x, y, Math.max(6, LOOK.bag * S.k));
  }
  // 뜬공 · 직선타를 잡아 타자가 아웃 — 잡은 선수 머리 위에도 「아웃」(2026-11-25 r8 7 친구 「외야수가 잡아서 아웃시킬 때도 아웃 글자가」 · 확인 「응 맞대」)
  for (const e of TL.events) {
    if (e.kind !== 'out' || e.base != null || e.fielder == null || t < e.t || t > e.t + LOOK.errorS) continue;
    if (!TL.events.some((c) => c.kind === 'catch' && c.fielder === e.fielder && Math.abs(c.t - e.t) < 1e-6)) continue;
    const p = posOf(e.fielder, e.t);
    if (p) word('아웃', p[0], p[1], head);
  }
  const callAt = TL.plans.find((p) => p.roles.some((r) => r.part === 'F3'));
  const catchE = TL.events.find((e) => e.kind === 'catch');
  const catcher = catchE && posOf(catchE.fielder, t);
  // 양보는 타격 순간 정해지지만 콜은 둘이 모일 때 외친다 — 잡기 LOOK.callS 전부터
  if (callAt && catcher && t >= Math.max(callAt.t, catchE.t - LOOK.callS) && t <= catchE.t + 0.3) word('콜', catcher[0], catcher[1], head);
  const wall = TL.events.find((e) => e.kind === 'wall');
  if (wall && t >= wall.t && t <= wall.t + LOOK.errorS) {
    const [wx0, wy0] = at(TL.ball, wall.t);
    const k = (t - wall.t) / LOOK.errorS;
    ctx.strokeStyle = C.chalk;
    ctx.globalAlpha = 1 - k;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(sx(wx0), sy(wy0), Math.max(9, LOOK.token * S.k) * (1.0 + 1.5 * k), 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    word('펜스', wx0, wy0, head);
  }
  // 실책 · 실투 — 그 선수 머리 위에 빨간 느낌표(잠깐 · 사용자 2026-10-22). 첫 실책은 기록된 사람(송구 실책이면 던진 사람), 그 뒤는 놓친 사람
  let firstMiss = true;
  for (const e of TL.events) {
    if (e.kind !== 'miss') continue;
    const who = firstMiss && TL.result.error ? TL.result.error.pos : e.fielder;
    firstMiss = false;
    if (t < e.t || t > e.t + LOOK.errorS || who == null) continue;
    const f = TL.fielders[who - 1];
    if (!f) continue;
    const [fx, fy] = at(f.pts, t);
    const head = Math.max(9, LOOK.token * S.k);
    ctx.fillStyle = C.error;
    ctx.font = `900 ${Math.max(22, Math.round(3.2 * S.k))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#000';
    ctx.strokeText('!', sx(fx), sy(fy) - head - 2);
    ctx.fillText('!', sx(fx), sy(fy) - head - 2);
  }
  // 결과는 플레이가 끝난 뒤에만
  const box = $('#result');
  if (t >= TL.end_t) {
    const r = TL.result;
    const chips = [r.label, r.code].filter(Boolean);
    if (r.runs > 0) chips.push(`${r.runs}점`);
    box.innerHTML = chips.map((c) => `<span>${c}</span>`).join('');
    box.classList.remove('hide');
  } else {
    box.classList.add('hide');
  }
  if (SCENE) $('#title').textContent = t >= TL.end_t ? `${SCENE.rank}. ${SCENE.family} · ${SCENE.what || VLABEL[SCENE.variant]}` : situation(SCENE);
  $('#clock').textContent = t.toFixed(1);
  $('#scrub').value = String(Math.round((t / TL.duration) * 1000));
}

function tick(now) {
  if (playing && TL) {
    t = Math.min(TL.duration, t + ((now - last) / 1000) * rate);
    if (t >= TL.duration) setPlaying(false);
  }
  last = now;
  draw();
  requestAnimationFrame(tick);
}

function setPlaying(on) {
  playing = on;
  $('#play').textContent = on ? '❚❚' : '▶';
}

function show(input) {
  const fz = input.fence || (input.input && input.input.fence);
  FIELD = fz ? call('field_at', JSON.stringify(fz)) : FIELD0;
  const res = call('run', JSON.stringify(input));
  if (res.error) {
    console.error(res.error);
    return;
  }
  TL = res;
  t = 0;
  setPlaying(true);
  refreshV();
}

// 친구 판정(#1873) — 「이 장면」: 괜찮다 / 애매하다(질문) / 어색하다를 누르는 순간 이 브라우저에 저장된다(다시 누르면 지움 · 한 줄은 쓰는 대로 저장).
// 저장 값 = 판정 · 한 줄 · 어긴 요청(장부 id · 복사 글 「요청 R01」) · 누른 순간의 재생 시각 · 장면 지문. 「전체 복사」가 모든 장면 판정을 글로 낸다(서버 없음 — 친구가 그 글을 보낸다).
// 엔진이 바뀌어 지문이 달라지면 그 장면에 「옛 장면」이 붙는다. 변형 단추 · 장면 목록에 판정 표시(✓ 괜찮다 · ? 애매하다 · ✗ 어색하다).
const VKEY = 'playfield-verdicts-v1';
let pick = null;
function loadV() { try { return JSON.parse(localStorage.getItem(VKEY) || '{}'); } catch { return {}; } }
function saveV(v) { try { localStorage.setItem(VKEY, JSON.stringify(v)); } catch { /* 저장 못 해도 복사는 된다 */ } }
let VERD = loadV();
function sceneKey() { return placing || !TL ? null : `${ROUND ? ROUND.id + ':' : ''}${$('#scene').value}-${variant}`; }
const bare = (k) => k.replace(/^[^:]*:/, '');
// 판의 장면만(한 장면 링크 ?at= 면 그 장면만 · 복사도 그 장면만)
const inRound = (k) => (ROUND ? ROUND.items.some((it) => k === ROUND.id + ':' + it.key) : !k.includes(':'));
function fingerprint() {
  // 사건 + 움직임(0.5m · 0.1초로 반올림) — 움직임만 바뀌어도 「옛 장면」이 된다
  if (!TL) return '';
  const q = (v, s) => Math.round(v / s);
  const body = JSON.stringify([TL.events, [...TL.fielders, ...TL.runners].map((k) => k.pts.map((p) => [q(p[0], 0.1), q(p[1], 0.5), q(p[2], 0.5)]))]);
  let h = 2166136261;
  for (const c of body) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16);
}
const MARK = { ok: ' ✓', ask: ' ?', odd: ' ✗' };
const JLABEL = { ok: '괜찮다', ask: '애매하다(질문)', odd: '어색하다' };
const VLABEL = { normal: '보통', borderline: '경계', error: '실책' };
function refreshV() {
  const k = sceneKey();
  const v = k ? VERD[k] : null;
  pick = v ? v.j : null;
  $('#verdict').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.j === pick));
  if (document.activeElement !== $('#vnote')) $('#vnote').value = v ? v.note : '';
  $('#vreq').value = v && v.req ? v.req : '';
  $('#vnote').placeholder = pick === 'ask' ? '질문' : '누가 · 언제 · 무엇';
  $('#vstale').textContent = v && v.fp !== fingerprint() ? '옛 장면' : '';
  const pool = ROUND ? ROUND.items.map((it) => it.key) : SCENES.map((x) => `${x.rank}-${x.variant}`);
  $('#vcount').textContent = `${pool.filter((kk) => VERD[(ROUND ? ROUND.id + ':' : '') + kk]).length} / ${pool.length}`;
  $('#verdictBox').classList.toggle('hide', !k);
  const rank = $('#scene').value;
  $('#variant').querySelectorAll('button').forEach((b) => { const w = VERD[`${rank}-${b.dataset.v}`]; b.textContent = VLABEL[b.dataset.v] + (w ? MARK[w.j] : ''); });
  for (const o of $('#scene').options) {
    const n = Object.keys(VLABEL).filter((vv) => VERD[`${o.value}-${vv}`]).length;
    const base = o.dataset.name || (o.dataset.name = o.textContent);
    o.textContent = n ? `${base} · ${n}/3` : base;
  }
}
function verdicts() {
  $('#verdict').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    const k = sceneKey();
    if (!btn || !k) return;
    if (VERD[k] && VERD[k].j === btn.dataset.j) delete VERD[k];
    else VERD[k] = { j: btn.dataset.j, note: $('#vnote').value.trim(), at: Number(t.toFixed(1)), fp: fingerprint(), who: [...WHO], req: $('#vreq').value };
    saveV(VERD);
    refreshV();
  });
  // 어긴 요청 — 판정이 있으면 바로 저장(없으면 판정 단추를 누를 때 함께 저장 · 한 줄과 같다)
  $('#vreq').addEventListener('change', () => {
    const k = sceneKey();
    if (!k || !VERD[k]) return;
    VERD[k].req = $('#vreq').value;
    saveV(VERD);
  });
  $('#vnote').addEventListener('input', () => {
    const k = sceneKey();
    if (!k || !VERD[k]) return;
    VERD[k].note = $('#vnote').value.trim();
    saveV(VERD);
  });
  // 앞과 같음 — 이 판에서 바로 앞쪽의 마지막 지적(애매 · 어색)을 그대로 가져와 「= 2 경계와 같음」으로 적는다(친구: 비슷한 장면마다 같은 말을 또 쓰기 · 2026-10-22)
  $('#vsame').addEventListener('click', () => {
    const k = sceneKey();
    if (!k) return;
    const pool = ROUND ? ROUND.items.map((it) => it.key) : SCENES.map((x) => `${x.rank}-${x.variant}`);
    const pre = ROUND ? ROUND.id + ':' : '';
    for (let j = pool.indexOf(bare(k)) - 1; j >= 0; j--) {
      const v = VERD[pre + pool[j]];
      if (!v || v.j === 'ok') continue;
      const [r, vv] = pool[j].split('-');
      VERD[k] = { j: v.j, note: `= ${r} ${VLABEL[vv]}와 같음`, at: Number(t.toFixed(1)), fp: fingerprint(), who: v.who || [], req: v.req || '' };
      saveV(VERD);
      refreshV();
      return;
    }
  });
  $('#vcopy').addEventListener('click', async () => {
    const name = (rank) => (SCENES.find((s) => String(s.rank) === rank) || {}).family || '';
    const vname = { normal: '보통', borderline: '경계', error: '실책' };
    const text = Object.entries(VERD)
      .filter(([k]) => inRound(k))
      .map(([k, v]) => [bare(k), v])
      .sort((a, b) => parseInt(a[0], 10) - parseInt(b[0], 10))
      .map(([k, v]) => { const [rank, vv] = k.split('-'); const who = v.who && v.who.length ? ' · 누구 ' + v.who.map((p) => POSNAME[p - 1]).join('·') : ''; const req = v.req ? ' · 요청 ' + v.req : ''; return `${rank} ${name(rank)} · ${vname[vv]} · ${JLABEL[v.j]} · ${v.at}초${who}${req}${v.note ? ' · ' + v.note : ''} · ${v.fp}`; })
      .join('\n');
    const top = [ROUND ? `판 ${ROUND.id}` : '', BY ? `판정자 ${BY}` : '', `판본 ${BUILD}`].filter(Boolean).join(' · ');
    const out = `${top}\n` + text;
    try { await navigator.clipboard.writeText(out); } catch { prompt('', out); return; }
    $('#vcopy').textContent = '복사됨';
    setTimeout(() => { $('#vcopy').textContent = '전체 복사'; }, 1500);
  });
}

// 이전 · 다음 순서 = 변형 먼저(보통 1~31 → 경계 1~31 → 실책 1~31) — 친구가 보통부터 훑게 한다.
const ORDER = ['normal', 'borderline', 'error'];
function sequence() {
  if (ROUND) return ROUND.items.map((it) => { const [rank, v] = it.key.split('-'); return SCENES.find((s) => String(s.rank) === rank && s.variant === v); }).filter(Boolean);
  return ORDER.flatMap((v) => SCENES.filter((s) => s.variant === v).sort((a, b) => a.rank - b.rank));
}
function step(d) {
  const seq = sequence();
  const i = seq.findIndex((s) => String(s.rank) === $('#scene').value && s.variant === variant);
  const n = seq[(i + d + seq.length) % seq.length];
  $('#scene').value = String(n.rank);
  variant = n.variant;
  $('#variant').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === variant));
  runScene();
}

// 점수 차(공격 − 수비 · 태훈 R17 — 동점 · 역전 주자면 외야수가 조금 늦어도 홈으로 던진다)
const scoreName = (d) => (d == null ? '' : d === 0 ? '동점' : d > 0 ? `공격 ${d}점 앞섬` : `공격 ${-d}점 뒤짐`);
// 재생 중 제목은 상황만(주자 · 아웃 · 점수 · 변형) — 결과를 미리 말하지 않는다(8 경계 「설명과 다르다」 · 결과는 끝난 뒤 제목과 칩으로)
function situation(s) {
  // 투구 전후 장면(순위 201~ · #2267)은 이름이 곧 상황이다
  if (s.input.scene || s.what) return `${s.rank}. ${s.family}`;
  const r = (s.input.runners || []).map((x) => x.base).sort();
  const on = r.length ? `주자 ${r.join('·')}루` : '주자 없음';
  const sc = scoreName(s.input.score_diff);
  return `${s.rank}. ${on} · ${s.input.outs || 0}아웃${sc ? ' · ' + sc : ''} · ${VLABEL[s.variant]}`;
}

function runScene() {
  const rank = Number($('#scene').value);
  // 책임표 장면(순위 32~)은 보통만 — 없는 변형 단추는 꺼진 꼴로 두고 보통으로
  $('#variant').querySelectorAll('button').forEach((b) => { b.disabled = !SCENES.some((x) => x.rank === rank && x.variant === b.dataset.v); });
  if (!SCENES.some((x) => x.rank === rank && x.variant === variant)) {
    variant = 'normal';
    $('#variant').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === variant));
  }
  const s = SCENES.find((x) => x.rank === rank && x.variant === variant);
  if (!s) return;
  const seq = sequence();
  $('#pos').textContent = `${ROUND ? ROUND.name + ' · ' : ''}${seq.indexOf(s) + 1} / ${seq.length}`;
  SCENE = s;
  ITEM = ROUND ? ROUND.items.find((it) => it.key === `${s.rank}-${s.variant}`) || null : null;
  if (ITEM && BLIND) ITEM = { ...ITEM, prev: null, changed: [], runners: [], mention: [], reqs: [] };
  const sv = VERD[`${ROUND ? ROUND.id + ':' : ''}${s.rank}-${s.variant}`];
  WHO = sv && sv.who ? [...sv.who] : [];
  $('#prevBox').classList.toggle('hide', !(ITEM && ITEM.prev));
  if (ITEM && ITEM.prev) $('#prevNote').textContent = `${JLABEL[ITEM.prev.j]}${ITEM.prev.note ? ' · ' + ITEM.prev.note : ''}`;
  // 이 장면을 괜찮다 하면 확정되는 책임표 칸(review.json cells · #2267 진행) — 「2루수 2루 커버」처럼 이름만
  const cells = (ITEM && ITEM.cells) || [];
  $('#cellsBox').classList.toggle('hide', !cells.length);
  if (cells.length) $('#cellsNote').textContent = `${cells.length} · ${cells.map((c) => `${c.who} ${actName(c.did)}`).join(' · ')}`;
  showRequests();
  showVideos();
  const ch = ITEM ? ITEM.changed.map((p) => POSNAME[p - 1]) : [];
  // 9명이 다 바뀌었으면 고리는 뜻이 없다 — 글에 「전원」만(사용자 2026-10-22 「갑자기 선수 주변에 원이 생기는데 이거 뭐임?」)
  $('#changed').textContent = ch.length === 9 ? '바뀐 선수 전원' : ch.length ? `바뀐 선수 ${ch.join(' · ')}` : '';
  const b = s.input.ball;
  mark = b && b.aim ? [b.aim.x, b.aim.y] : null;
  show(s.input);
}

// 요청 장부(#1944 · review.json 의 reqs) — 이 장면에 걸린 요청과 상태 · 답. 판정자가 「무엇을 고쳤고 무엇을 답했는지」 장면마다 본다
// (r4 「했던 말을 계속 해야 한다 · 고친 건지 모르겠다 · 질문에 답이 없다」). 이 장면 메모에서 나온 요청 먼저, 같은 순위 다른 변형 것 다음
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
function showRequests() {
  const box = $('#reqs');
  const reqs = (ITEM && ITEM.reqs) || [];
  box.replaceChildren();
  // 판에 보이는 건 이 장면 메모에서 나온 요청만 — 같은 순위 다른 변형 것은 아래 「어긴 요청」 고르기에만(r6 판정 피로 · 사용자 2026-11-10)
  const mine = reqs.filter((q) => q.same !== false);
  box.classList.toggle('hide', !mine.length);
  if (mine.length) box.append(el('div', 'h', '요청'));
  for (const q of mine) {
    const row = el('div', 'req');
    row.append(el('span', 'rid', q.id));
    const say = el('span', 'say');
    say.append(el('span', `st st-${q.status.replace(/\s/g, '')}`, q.status), ` ${q.say}`);
    row.append(say);
    if (q.answer) row.append(el('span', 'ans', q.answer));
    box.append(row);
  }
  // 어긴 요청 고르기 — 이 장면 요청 먼저, 그 밖의 장부 요청은 아래 묶음
  const sel = $('#vreq');
  sel.replaceChildren(el('option', null, '어긴 요청'));
  sel.firstChild.value = '';
  const opt = (q) => { const o = el('option', null, `${q.id} ${q.say}`); o.value = q.id; return o; };
  reqs.forEach((q) => sel.append(opt(q)));
  const rest = LEDGER.filter((q) => !reqs.some((r) => r.id === q.id));
  if (rest.length) { const g = el('optgroup'); g.label = '다른 요청'; rest.forEach((q) => g.append(opt(q))); sel.append(g); }
  sel.classList.toggle('hide', !LEDGER.length);
}
// 책임표 행동 말 → 이름(progress.html word · examples/chart_report.rs word 와 같음)
function actName(w) {
  const base = (b) => (b === '4' ? '홈' : b + '루');
  return ({ chase: '공', relay: '중계', trail: '트레일', idle: '할 일 없음', backup: '야수 뒤 받침', hold: '공 쥠', tag: '태그업 준비', stay: '얼음', halfway: '하프웨이', run: '진루', back: '귀루' })[w]
    ?? (!w ? '' : w.startsWith('toward') ? base(w.slice(6)) + ' 쪽으로' : w.startsWith('cover') ? base(w.slice(5)) + ' 커버' : w.startsWith('backup') ? base(w.slice(6)) + ' 백업' : w.startsWith('cutoff') ? base(w.slice(6)) + ' 컷' : w);
}
// 같은 상황의 실제 MLB 플레이(Statcast 2024 · tools/playfield/videos.mjs 가 고름) — Savant 영상
function showVideos() {
  const box = $('#videos');
  const ids = (ITEM && ITEM.videos) || [];
  box.replaceChildren();
  box.classList.toggle('hide', !ids.length);
  if (!ids.length) return;
  box.append(el('span', 'h', '실제 영상'));
  ids.forEach((id, i) => {
    const a = el('a', null, String(i + 1));
    a.href = `https://baseballsavant.mlb.com/sporty-videos?playId=${encodeURIComponent(id)}`;
    a.target = '_blank';
    a.rel = 'noopener';
    box.append(a);
  });
}

function seg(id, attr, onPick) {
  const box = $(id);
  box.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    box.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === btn));
    onPick(btn.dataset[attr]);
  });
}

// 경기 보기 장면(watch-game 의 watch.json) → 놀이터 장면 목록 · 순위 base+1~
const WATCH_BASE = 1000;
function watchScenes(doc, base) {
  return doc.scenes.map((x, i) => {
    const w = x.scene;
    const on = w.bases.map((b, k) => (b ? k + 1 : 0)).filter(Boolean);
    // 인플레이 공은 놀이터 판정으로 그린다(2c 전) — 엔진 결과 이름을 붙이면 결과 칩과 어긋난다
    return { rank: base + i + 1, variant: 'normal', input: w.req, what: w.req.scene === 'in_play' ? '' : w.what, prev: x.prev || null, reqs: x.reqs || [], family: `${x.game}경기 ${w.inning}회${w.top ? '초' : '말'} · ${w.outs}아웃${(w.req.input || w.req).score_diff != null ? ' · ' + scoreName((w.req.input || w.req).score_diff) : ''} · ${on.length ? '주자 ' + on.join('·') + '루' : '주자 없음'}` };
  });
}

// 탭 — 판정 · 통계(통계는 처음 열 때 progress.html 을 읽는다 · 돌아오면 판을 다시 그린다)
function tabs() {
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const stats = b.dataset.tab === 'stats';
    $('#tabs').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    if (stats && !$('#stats').src) $('#stats').src = 'progress.html';
    $('#stats').classList.toggle('hide', !stats);
    $('#judge').classList.toggle('hide', stats);
    if (!stats) draw();
  });
}

async function boot() {
  tabs();
  const bytes = await (await fetch('playfield.wasm', { cache: 'no-cache' })).arrayBuffer();
  wasm = (await WebAssembly.instantiate(bytes, {})).instance;
  FIELD = FIELD0 = call('field');
  SCENES = call('scenes');
  // 경기 보기(#2267 · ?watch 또는 ?watch=파일): watch-game 이 쓴 한 경기의 사건 순서 장면으로 바꾼다 — 재생 중엔 상황만 · 끝나면 엔진 결과 이름
  const wq = new URLSearchParams(location.search).get('watch');
  if (wq !== null) {
    const doc = await (await fetch(wq || 'watch.json', { cache: 'no-cache' })).json();
    SCENES = watchScenes(doc, 0);
    // 경기 하나가 판 하나 — 판정은 그 경기 이름표로 저장한다(대표 장면 판정과 섞이지 않게 · 「전체 복사」 첫 줄 판 ${id})
    ROUND = { id: doc.id || `w${doc.seed}`, name: '경기', items: SCENES.map((x) => ({ key: `${x.rank}-normal`, prev: null, changed: [], runners: [], mention: [], reqs: [] })) };
  }
  // 판정 판(?round=) — 판에 watch 가 있으면 그 경기 장면을 판 뒤에 잇는다(순위 1001~ · 한 판에서 다 본다)
  let first = null;
  try {
    const id = new URLSearchParams(location.search).get('round');
    if (id) {
      const rv = await (await fetch('review.json', { cache: 'no-cache' })).json();
      ROUND = rv.rounds.find((x) => x.id === id) || null;
      LEDGER = rv.ledger || [];
      if (ROUND && ROUND.watch) {
        const ws = watchScenes(await (await fetch(ROUND.watch, { cache: 'no-cache' })).json(), WATCH_BASE);
        SCENES = SCENES.concat(ws);
        // 다시 보는 경기 장면은 지난번 판정 · 메모와 걸린 요청(답)을 싣는다(watch.json 의 prev · reqs)
        ROUND.items = ROUND.items.concat(ws.map((x) => ({ key: `${x.rank}-normal`, prev: x.prev, changed: [], runners: [], mention: [], reqs: x.reqs })));
      }
      // 한 장면 링크(?round=판&at=순위-변형): 친구와 한 장면씩 보고 결론 짓는다(사용자 2026-11-11 「링크 하나에 하나같이 판정하고 결론」) — 이전 · 다음 없이 그 장면만
      const at = new URLSearchParams(location.search).get('at');
      if (ROUND && at) {
        // at = 원칙 id(피드백 확인 판 · 장면 하나를 여러 원칙이 함께 쓴다) 또는 장면 키 — 원칙이면 판 이름표에 붙여 판정이 서로 안 덮인다(복사 첫 줄 「판 f1-R05」)
        const hit = ROUND.items.filter((it) => it.rule === at || it.key === at);
        ROUND = { ...ROUND, id: hit.length && hit[0].rule === at ? `${ROUND.id}-${at}` : ROUND.id, items: hit.slice(0, 1) };
        document.querySelectorAll('#prev, #next').forEach((x) => x.classList.add('hide'));
      }
      if (ROUND && ROUND.items.length) first = ROUND.items[0].key.split('-');
    }
  } catch { ROUND = null; }
  const sel = $('#scene');
  for (const s of SCENES.filter((x) => x.variant === 'normal')) {
    const o = document.createElement('option');
    o.value = String(s.rank);
    o.textContent = `${s.rank} ${s.family}`;
    sel.append(o);
  }
  sel.addEventListener('change', runScene);
  seg('#variant', 'v', (v) => { variant = v; runScene(); });
  seg('#rate', 'r', (r) => { rate = Number(r); });
  seg('#kind', 'k', (k) => { kind = k; });
  $('#play').addEventListener('click', () => {
    if (!TL) return;
    if (t >= TL.duration) t = 0;
    setPlaying(!playing);
  });
  $('#scrub').addEventListener('input', (e) => {
    if (!TL) return;
    setPlaying(false);
    t = (Number(e.target.value) / 1000) * TL.duration;
  });
  $('#why').addEventListener('click', (e) => {
    showWhy = !showWhy;
    e.target.classList.toggle('on', showWhy);
  });
  $('#parts').addEventListener('click', (e) => {
    showParts = !showParts;
    e.target.classList.toggle('on', showParts);
  });
  $('#place').addEventListener('click', (e) => {
    placing = !placing;
    e.target.classList.toggle('on', placing);
    $('#placeBox').classList.toggle('hide', !placing);
    $('#stage').classList.toggle('placing', placing);
    refreshV();
  });
  canvas.addEventListener('click', (e) => {
    if (!placing) {
      // 선수 점을 누르면 「누구」 표시(다시 누르면 지움) — 판정과 함께 저장된다
      if (!TL) return;
      const rc = canvas.getBoundingClientRect();
      const px = (e.clientX - rc.left) * S.dpr, py = (e.clientY - rc.top) * S.dpr;
      const rad = Math.max(7, LOOK.token * S.k) * 1.6;
      let best = null;
      TL.fielders.forEach((f, i) => { const [x, y] = at(f.pts, t); const d = Math.hypot(sx(x) - px, sy(y) - py); if (d < rad && (!best || d < best.d)) best = { d, pos: i + 1 }; });
      if (!best) return;
      WHO = WHO.includes(best.pos) ? WHO.filter((p) => p !== best.pos) : [...WHO, best.pos].sort((a, b) => a - b);
      const k = sceneKey();
      if (k && VERD[k]) { VERD[k].who = [...WHO]; saveV(VERD); }
      return;
    }
    const r = canvas.getBoundingClientRect();
    const x = wx((e.clientX - r.left) * S.dpr);
    const y = wy((e.clientY - r.top) * S.dpr);
    mark = [x, y];
    const runners = [1, 2, 3].filter((b) => $(`#r${b}`).checked).map((base) => ({ base }));
    show({ ball: { ev: Number($('#ev').value), aim: { kind, x, y } }, runners, outs: Number($('#outs').value), seed: Number($('#seed').value) });
  });
  window.addEventListener('resize', draw);
  // 친구 화면은 장면 · 이전/다음 · 판정 · 재생바 · 전체 복사뿐이다. 변형 단추 · 목록 · 배속 · 부품 번호 · 놓기는 주소 끝에 ?dev 를 붙이면 보인다.
  if (new URLSearchParams(location.search).has('dev')) document.querySelectorAll('#tools, .dev').forEach((x) => x.classList.remove('hide'));
  $('#prev').addEventListener('click', () => step(-1));
  $('#next').addEventListener('click', () => step(1));
  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select')) return;
    if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === ' ') { e.preventDefault(); $('#play').click(); }
    else if (['1', '2', '3'].includes(e.key)) $('#verdict').querySelectorAll('button')[Number(e.key) - 1].click();
  });
  if (first) { $('#scene').value = first[0]; variant = first[1]; }
  verdicts();
  runScene();
  requestAnimationFrame((now) => { last = now; tick(now); });
}

boot().catch((e) => console.error(e));
