/**
 * QasPullView (화면, boundary): 실시간 화면 아래의 "가져가는 모습" 그림.
 * - Queue Broker 경계 안에 공용 대기열을 점(요청 하나 = 점 하나)으로 그린다. 유형별 인출이 꺼져 있으면 통로 하나,
 *   켜져 있으면 같은 경계 안에서 짧은 질문 통로와 긴 입력 통로로 나눠 보인다 (broker SharedQueue의 인출 규칙).
 * - 워커는 여유(빈 슬롯)가 있을 때만 가져간다 (C2 크레딧 pull). 워커 → 대기열 화살표가 먼저 나가고 그 수만큼 점이 넘어간다.
 * - QAS 2(평시)에서는 워커 안을 시간 기준 분할(T3)이 보이게 그린다: 읽히는 중인 긴 입력이 줄 서 있고(읽은 만큼 차오른다),
 *   짧은 질문이 그 줄을 뛰어넘어 먼저 답을 시작한다. 전부 그리지 않고 워커당 긴 입력 세 건, 짧은 질문 몇 건만 보인다.
 * 판단 규칙은 두지 않는다. QasMonitor가 1초마다 넘겨주는 요청 기록과 Monitoring 지표를 그리기만 한다.
 *
 * 그림의 한계: 워커가 어떤 요청을 가져갔는지는 첫 토큰이 나올 때 알려진다(구간 계측). 그래서 첫 토큰 전인 요청은
 * 워커별 실행 수(지표)에 맞춰 긴 입력·짧은 질문 비율로 나눠 칠한다. 대기열 길이와 워커별 실행 수·여유는 지표 그대로다.
 * QAS 2 그림도 같다: 답이 시작되는 순간(첫 토큰)은 기록 그대로이고, 그 전에 긴 입력이 어느 워커에 있는지와 차오르는 속도는 어림이다.
 */
class QasPullView {
  constructor(canvas, Q) {
    this.Q = Q;
    this.cv = canvas;
    this.g = canvas.getContext('2d');
    const css = getComputedStyle(document.documentElement);
    const v = (name, fallback) => (css.getPropertyValue(name) || '').trim() || fallback;
    this.c = { ink: v('--ink', '#2c2a20'), lime: v('--limed', '#7f9f24'), org: v('--orgd', '#d9793a'), red: v('--brick', '#b83a22'),
      sub: 'rgba(44,42,32,.55)', hair: 'rgba(44,42,32,.2)' };
    this.sans = getComputedStyle(document.body).fontFamily;
    this.mono = v('--mono', 'monospace');
    this.longMax = (window.LLM_CONFIG || {}).longMaxPerWorker || 10;
    this.s = { typed: false, queue: [], workers: [], sent: 0, received: 0 };
    this.pos = new Map();      // 대기 중인 점의 현재 위치 (requestId → {x, y, ly})
    this.moves = [];           // 이동 중인 점
    this.pulses = [];          // 워커 → 대기열 화살표
    this.shown = new Map();    // 워커 막대의 현재 표시 값 (부드럽게 따라간다)
    this.rr = 0;
    this.mode = 'qas1';
    this.q2 = { caps: [], hops: [], seen: new Set(), ready: false, dur: 2000 };   // QAS 2 워커 안 그림의 상태
    requestAnimationFrame((t) => this.frame(t));
  }

  /** 1초마다 새 상태를 받는다. */
  update(traces, metrics, mode, now) {
    const Q = this.Q, m = metrics || {}, typed = m['queue.typed-pull'] === 1;
    this.mode = mode === 'qas2' ? 'qas2' : 'qas1';
    const alive = (t) => !t.failed && !(t.doneAt > 0);
    const waiting = traces.filter((t) => alive(t) && !(t.pulledAt > 0)).sort((a, b) => (a.enqueuedAt || a.createdAt) - (b.enqueuedAt || b.createdAt));
    const youngest = (list, n) => (n == null ? list : n <= 0 ? [] : list.slice(-n));
    const isLong = (t) => Q.kind(t) === 'long';
    // 아직 워커가 알려지지 않은 요청 가운데 나중에 들어온 쪽이 대기열에 남아 있다
    const queued = typed
      ? [...youngest(waiting.filter((t) => !isLong(t)), m['queue.length.short']), ...youngest(waiting.filter(isLong), m['queue.length.long'])]
      : youngest(waiting, m['queue.length']);
    const inQueue = new Set(queued.map((t) => t.requestId));
    const starting = waiting.filter((t) => !inQueue.has(t.requestId));          // 가져갔지만 첫 토큰 전
    const longShare = starting.length ? starting.filter(isLong).length / starting.length : 0;
    const ids = Object.keys(m).map((k) => (k.match(/^worker\.(.+)\.sessions$/) || [])[1]).filter(Boolean).sort();
    const prev = new Map(this.s.workers.map((w) => [w.id, w]));
    const workers = ids.map((id) => {
      const known = traces.filter((t) => t.workerId === id && t.pulledAt > 0 && alive(t));
      const sessions = Math.max(m[`worker.${id}.sessions`] || 0, 0), free = Math.max(m[`worker.${id}.free-slots`] || 0, 0);
      const knownLong = Math.min(sessions, known.filter(isLong).length), knownShort = Math.min(sessions - knownLong, known.length - known.filter(isLong).length);
      const rest = Math.max(0, sessions - knownLong - knownShort);
      const long = knownLong + rest * longShare;
      return { id, sessions, free, long, short: sessions - long, gained: Math.max(0, sessions - (prev.has(id) ? prev.get(id).sessions : sessions)) };
    });
    // 붉은 점: 지금까지 기다린 시간만으로 이미 합격선을 넘긴 요청
    const limit = (t) => (mode === 'qas2' ? Q.slo.qas2.ttftMs : isLong(t) ? Q.slo.qas1.longMs : Q.slo.qas1.shortMs);
    const queue = queued.map((t) => ({ id: t.requestId, long: isLong(t), bad: now - t.createdAt > limit(t) }));
    const t0 = performance.now(), sent = traces.length, received = traces.filter((t) => t.relayedAt > 0).length;
    // 대기열에서 빠진 점은 워커로 보낸다. 받는 워커는 실행 수가 늘어난 쪽부터.
    const leaving = this.s.queue.filter((d) => !inQueue.has(d.id) && this.pos.has(d.id));
    if (leaving.length && workers.length) {
      const want = workers.map((w) => w.gained), groups = workers.map(() => []);
      for (const d of leaving) {
        let k = want.findIndex((n) => n > 0);
        if (k < 0) k = this.rr++ % workers.length; else want[k]--;
        groups[k].push(d);
      }
      groups.forEach((list, k) => {
        if (!list.length) return;
        this.pulses.push({ k, n: list.length, t0 });
        list.slice(0, 60).forEach((d, i) => { const p = this.pos.get(d.id); this.moves.push({ kind: 'in', k, d, from: [p.x, p.y], ly: p.ly, t0: t0 + 460 + i * 9 }); });
      });
    }
    for (const d of leaving) this.pos.delete(d.id);
    for (const id of [...this.pos.keys()]) if (!inQueue.has(id)) this.pos.delete(id);
    const out = Math.min(14, Math.max(0, received - this.s.received));
    for (let i = 0; i < out && workers.length; i++) this.moves.push({ kind: 'out', k: i % workers.length, t0: t0 + i * 60 });
    if (this.mode === 'qas2') this.updateSlicing(traces, starting.filter(isLong), workers, t0, sent < this.s.sent);
    this.s = { typed, queue, workers, sent, received };
  }

  /**
   * QAS 2 워커 안 그림의 재료를 고른다.
   * 긴 입력: 대기열에서 빠졌고 첫 토큰 전인 것을 줄에 세운다(워커는 첫 토큰 때 알려지므로 그 전에는 덜 찬 워커에 둔다). 첫 토큰이 오면 내보낸다.
   * 짧은 질문: 이번에 첫 토큰이 온 것 가운데 워커당 몇 건만 뛰어넘는 점으로 보인다.
   */
  updateSlicing(traces, reading, workers, t0, restarted) {
    const Q = this.Q, q = this.q2, n = workers.length;
    if (restarted) { q.caps = []; q.hops = []; q.seen = new Set(); q.ready = false; }
    if (!n) return;
    const kOf = (id) => workers.findIndex((w) => w.id === id);
    const known = traces.filter((t) => Q.kind(t) === 'long' && Q.segs(t).s3 != null).slice(-40).map((t) => Q.segs(t).s3);
    if (known.length) q.dur = Math.max(600, Q.stat(known, 'p50'));
    const byId = new Map(traces.map((t) => [t.requestId, t]));
    for (const c of q.caps) { const t = byId.get(c.id); if (!c.exitAt && (!t || t.relayedAt > 0 || t.failed || t.doneAt > 0)) c.exitAt = t0; }
    q.caps = q.caps.filter((c) => !c.exitAt || t0 - c.exitAt < 400);
    for (const t of reading) {
      if (q.caps.some((c) => c.id === t.requestId)) continue;
      const count = workers.map((_, k) => q.caps.filter((c) => c.k === k && !c.exitAt).length), k = count.indexOf(Math.min(...count));
      q.caps.push({ id: t.requestId, k, t0, x: null });
    }
    // 첫 화면(이미 끝난 기록)에서는 뛰어넘는 점을 한꺼번에 쏟지 않는다
    const fresh = traces.filter((t) => t.relayedAt > 0 && !q.seen.has(t.requestId));
    for (const t of fresh) q.seen.add(t.requestId);
    if (q.ready) {
      const per = workers.map(() => 0);
      for (const t of fresh) {
        if (Q.kind(t) === 'long') continue;
        let k = kOf(t.workerId); if (k < 0) k = this.rr++ % n;
        if (per[k] >= 5) continue;
        q.hops.push({ k, t0: t0 + per[k]++ * 190, dur: 950 });
      }
    }
    q.ready = true;
  }

  // ---------- 배치 (가로 1138 기준 좌표) ----------
  lanes() {
    const cy = 125;
    return this.s.typed ? [{ cy: cy - 42, rows: 6, p: 7, f: (d) => !d.long }, { cy: cy + 48, rows: 4, p: 9, f: (d) => d.long }] : [{ cy, rows: 8, p: 8, f: () => true }];
  }

  /** 가로 배치. QAS 2는 대기열이 거의 비므로 Queue Broker를 줄이고 워커를 넓힌다. */
  layout() {
    const BX = 96, OX = 1052, BW = this.mode === 'qas2' ? 270 : 514, JX = BX + BW + 62, WX = JX + 44;
    return { BX, BW, QX1: BX + BW - 24, JX, WX, WW: OX - 36 - WX, OX };
  }

  geo(k) {
    const n = Math.max(1, this.s.workers.length), big = n <= 2, q2 = this.mode === 'qas2';
    const h = big ? (q2 ? 100 : 86) : Math.min(40, (214 - (n - 1) * 6) / n), gap = big ? (q2 ? 14 : 22) : 6;
    const y = 125 - (n * h + (n - 1) * gap) / 2 + k * (h + gap);
    const L = this.layout();
    return { x: L.WX, y, h, w: L.WW, cy: y + h / 2, big, bx: L.WX + (big ? 72 : 96), bw: big ? 214 : 190, bh: big ? 24 : Math.min(14, h - 12) };
  }

  frame(time) {
    const cv = this.cv, w = cv.clientWidth;
    if (w > 0) {
      const dpr = window.devicePixelRatio || 1, W = 1138, H = 250;
      if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(w * dpr * H / W); }
      this.g.setTransform(cv.width / W, 0, 0, cv.width / W, 0, 0);
      this.draw(time, W, H);
    }
    requestAnimationFrame((t) => this.frame(t));
  }

  draw(now, W, H) {
    const g = this.g, c = this.c, s = this.s, CY = 125, BY = 18, BH = 214, { BX, BW, QX1, JX, OX, WX } = this.layout();
    const TX0 = BX + 44, SX = BX + 22, EX = BX + BW - 12;
    const txt = (t, x, y, font, color, align) => { g.font = font; g.fillStyle = color || c.ink; g.textAlign = align || 'left'; g.textBaseline = 'middle'; g.fillText(t, x, y); };
    const line = (pts, color, width) => { g.strokeStyle = color || c.ink; g.lineWidth = width || 1.3; g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.stroke(); };
    const dot = (x, y, r, color) => { g.fillStyle = color; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
    const num = (n) => String(n), sans = (wt, px) => `${wt} ${px}px ${this.sans}`, mono = (wt, px) => `${wt} ${px}px ${this.mono}`;
    g.clearRect(0, 0, W, H);

    // 들어오는 선
    line([[0, CY], [SX, CY]]);
    txt(num(s.sent), 14, CY - 16, mono(700, 15)); txt('요청', 14, CY + 15, sans(600, 11), c.sub);

    // Queue Broker 경계와 그 안의 대기 통로
    g.strokeStyle = c.ink; g.lineWidth = 1.3; g.strokeRect(BX + .5, BY + .5, BW, BH);
    txt('Queue Broker', BX + 12, BY + 15, sans(700, 12));
    const lanes = this.lanes();
    if (lanes.length > 1) { line([[SX, lanes[0].cy], [SX, lanes[1].cy]]); line([[EX, lanes[0].cy], [EX, lanes[1].cy]]); }
    for (const L of lanes) {
      const h = L.rows * L.p + 10, y = L.cy - h / 2, list = s.queue.filter(L.f), room = Math.floor((QX1 - TX0 - 14) / L.p) * L.rows;
      line([[SX, L.cy], [TX0, L.cy]]); line([[QX1, L.cy], [EX, L.cy]]);
      g.fillStyle = 'rgba(255,253,247,.8)'; g.beginPath(); g.roundRect(TX0, y, QX1 - TX0, h, 6); g.fill(); g.strokeStyle = c.ink; g.lineWidth = 1.4; g.stroke();
      g.fillStyle = c.ink; g.fillRect(TX0 - 2, L.cy - 6, 3, 12); g.fillRect(QX1 - 1, L.cy - 6, 3, 12);
      g.strokeStyle = c.hair; g.lineWidth = 1;
      for (let n = 50; n / L.rows * L.p < QX1 - TX0 - 16; n += 50) { const x = QX1 - 8 - n / L.rows * L.p; g.beginPath(); g.moveTo(x, y + h); g.lineTo(x, y + h + 5); g.stroke(); }
      list.slice(0, room).forEach((d, i) => {
        const tx = QX1 - 9 - Math.floor(i / L.rows) * L.p, ty = y + 5 + (i % L.rows) * L.p + L.p / 2;
        let p = this.pos.get(d.id);
        if (!p) { p = { x: TX0 - 30, y: L.cy }; this.pos.set(d.id, p); }
        p.x += (tx - p.x) * .16; p.y += (ty - p.y) * .3; p.ly = L.cy;
        dot(Math.max(p.x, TX0 + 5), p.y, d.long ? Math.min(3.2, L.p / 2 - .6) : 2.3, d.bad ? c.red : d.long ? c.org : c.lime);
      });
      if (list.length > room) txt('+' + (list.length - room), TX0 + 8, y + h + 10, mono(700, 11));
    }
    line([[EX, CY], [BX + BW, CY]]);

    // 연결선: 워커가 당겨 간다
    const N = s.workers.length;
    line([[BX + BW, CY], [JX, CY]]);
    s.workers.forEach((w, k) => { const m = this.geo(k); line([[JX, CY], [JX, m.cy], [m.x, m.cy]]); line([[m.x + m.w, m.cy], [OX, m.cy], [OX, CY]]); });
    txt('← pull', (BX + BW + JX) / 2, CY - 13, mono(700, 11), c.ink, 'center');
    line([[OX, CY], [1098, CY]]); g.fillStyle = c.ink; g.beginPath(); g.moveTo(1104, CY); g.lineTo(1096, CY - 4.5); g.lineTo(1096, CY + 4.5); g.fill();
    txt(num(s.received), 1128, CY - 16, mono(700, 15), c.ink, 'right'); txt('답 시작', 1128, CY + 15, sans(600, 11), c.sub, 'right');
    if (!N) txt('워커 지표를 기다리는 중', WX, CY, sans(500, 12), c.sub);

    // 워커: 여유(빈 슬롯)와 처리 중인 요청의 구성
    s.workers.forEach((w, k) => {
      const m = this.geo(k), cap = Math.max(1, w.sessions + w.free);
      const sh = this.shown.get(w.id) || { long: 0, short: 0 };
      sh.long += (w.long - sh.long) * .12; sh.short += (w.short - sh.short) * .12; this.shown.set(w.id, sh);
      const stuck = w.free === 0 && w.long / cap >= .9;
      g.strokeStyle = stuck ? c.red : c.ink; g.lineWidth = 1.3; g.strokeRect(m.x + .5, m.y + .5, m.w, m.h);
      const name = /(\d+)$/.test(w.id) ? 'Worker ' + w.id.match(/(\d+)$/)[1] : w.id;
      const by = m.big ? m.cy + 18 - m.bh / 2 : m.cy - m.bh / 2, segs = Math.min(cap, 64), sw = m.bw / segs;
      if (m.big && this.mode === 'qas2') {
        txt(name, m.x + 10, m.y + 15, sans(700, 12));
        txt(`처리 중 ${w.sessions} / ${cap}`, m.x + m.w - 10, m.y + 15, sans(600, 11), c.sub, 'right');
        this.drawSlicing(now, k, m);
        return;
      }
      if (m.big) {
        txt(name, m.x + 10, m.y + 15, sans(700, 12));
        txt('여유', m.x + 10, m.cy + 18, sans(600, 11), c.sub); txt(num(w.free), m.x + 38, m.cy + 18, mono(700, 20), w.free ? c.ink : c.red);
        txt(`처리 중 ${w.sessions} / ${cap}`, m.bx + m.bw, m.y + 15, sans(600, 11), c.sub, 'right');
      } else {
        txt(name, m.x + 8, m.cy, sans(700, 11)); txt(num(w.free), m.x + 86, m.cy, mono(700, 13), w.free ? c.ink : c.red, 'right');
      }
      const nl = sh.long / cap * segs, na = (sh.long + sh.short) / cap * segs;
      for (let i = 0; i < segs; i++) { g.fillStyle = i + .5 < nl ? c.org : i + .5 < na ? c.lime : c.hair; g.fillRect(m.bx + i * sw, by, Math.max(1, sw - 1), m.bh); }
      if (s.typed && cap > this.longMax) {
        const nx = m.bx + this.longMax / cap * m.bw - .5; g.fillStyle = c.ink; g.fillRect(nx - .5, by - 4, 1.5, m.bh + 8);
        if (m.big) txt(num(this.longMax), nx, by - 11, mono(700, 10), c.ink, 'center');
      }
    });

    // 당김 화살표 (워커 → 대기열)
    const along = (pts, f) => {
      const len = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1])); let d = f * len.reduce((a, b) => a + b, 0);
      for (let i = 0; i < len.length; i++) { if (d <= len[i] || i === len.length - 1) { const q = len[i] ? Math.min(1, d / len[i]) : 1; return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * q, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * q, pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]]; } d -= len[i]; }
      return [pts[0][0], pts[0][1], 1, 0];
    };
    this.pulses = this.pulses.filter((p) => {
      if (p.k >= N) return false;
      const m = this.geo(p.k), f = (now - p.t0) / 460; if (f >= 1) return false;
      const [x, y, dx, dy] = along([[m.x, m.cy], [JX, m.cy], [JX, CY], [BX + BW, CY]], Math.max(0, f));
      g.save(); g.translate(x, y); g.rotate(Math.atan2(dy, dx)); g.fillStyle = c.ink; g.beginPath(); g.moveTo(19, 0); g.lineTo(10, -6); g.lineTo(10, 6); g.fill(); g.restore();
      g.font = mono(700, 11); const tw = g.measureText(num(p.n)).width + 10;
      g.fillStyle = c.ink; g.beginPath(); g.roundRect(x - tw / 2, y - 8, tw, 16, 3); g.fill(); txt(num(p.n), x, y + .5, mono(700, 11), '#f5efdf', 'center');
      return true;
    });
    // 이동 중인 점
    this.moves = this.moves.filter((mv) => {
      if (mv.k >= N) return false;
      if (now < mv.t0) return true;
      const m = this.geo(mv.k);
      const pts = mv.kind === 'in' ? [mv.from, [QX1, mv.ly], [EX, mv.ly], [EX, CY], [JX, CY], [JX, m.cy], [m.bx + 8, m.cy]] : [[m.x + m.w, m.cy], [OX, m.cy], [OX, CY], [1098, CY]];
      if (!mv.dur) mv.dur = pts.slice(1).reduce((a, p, i) => a + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0) / .7;
      const f = Math.min(1, (now - mv.t0) / mv.dur), [x, y] = along(pts, f);
      if (mv.kind === 'in') dot(x, y, mv.d.long ? 3.2 : 2.3, mv.d.bad ? c.red : mv.d.long ? c.org : c.lime); else dot(x, y, 1.4, c.ink);
      return f < 1;
    });
  }

  /** QAS 2 워커 안: 줄 선 긴 입력(읽은 만큼 차오름)과 그 줄을 뛰어넘는 짧은 질문. */
  drawSlicing(now, k, m) {
    const g = this.g, c = this.c, q = this.q2;
    const xl = m.x + 16, xr = m.x + m.w - 20, base = m.cy + 12, GAP = (xr - xl - 30) / 3, CW = Math.min(124, GAP - 40), CH = 16;
    g.strokeStyle = c.hair; g.lineWidth = 1; g.beginPath(); g.moveTo(xl, base + CH / 2 + 4); g.lineTo(xr, base + CH / 2 + 4); g.stroke();
    g.strokeStyle = c.ink; g.lineWidth = 1.3; g.beginPath(); g.moveTo(xr, base - 20); g.lineTo(xr, base + CH / 2 + 4); g.stroke();
    g.save(); g.beginPath(); g.rect(m.x + 1, m.y + 24, m.w - 2, m.h - 25); g.clip();
    const caps = q.caps.filter((x) => x.k === k).sort((a, b) => a.t0 - b.t0).slice(0, 3), shown = [];
    caps.forEach((cap, i) => {
      const tx = xr - 30 - CW - i * GAP;
      cap.x = cap.x == null ? tx - 60 : cap.x + (tx - cap.x) * .12;
      const born = Math.min(1, Math.abs(tx - cap.x) < 1 ? 1 : 1 - Math.min(1, Math.abs(tx - cap.x) / 60) * (cap.seen ? 0 : 1)); if (Math.abs(tx - cap.x) < 2) cap.seen = true;
      const out = cap.exitAt ? Math.min(1, (now - cap.exitAt) / 350) : 0, x = cap.x + out * 80, y = base - CH / 2;
      const fill = cap.exitAt ? 1 : Math.min(.94, Math.max(0, (now - cap.t0) / q.dur));
      g.globalAlpha = (1 - out) * born;
      g.beginPath(); g.roundRect(x, y, CW, CH, CH / 2); g.fillStyle = 'rgba(217,121,58,.18)'; g.fill();
      g.save(); g.beginPath(); g.roundRect(x, y, CW, CH, CH / 2); g.clip(); g.fillStyle = c.org; g.fillRect(x, y, CW * fill, CH); g.restore();
      g.beginPath(); g.roundRect(x, y, CW, CH, CH / 2); g.strokeStyle = c.org; g.lineWidth = 1.4; g.stroke();
      g.globalAlpha = 1;
      if (!cap.exitAt) shown.push(x + CW / 2);
    });
    const lift = (x) => shown.reduce((a, cx) => { const dx = Math.abs(x - cx), r = CW / 2 + 22; return dx < r ? Math.max(a, (CH + 12) * Math.cos(dx / r * Math.PI / 2)) : a; }, 0);
    q.hops = q.hops.filter((h) => now < h.t0 + h.dur);
    for (const h of q.hops) {
      if (h.k !== k || now < h.t0) continue;
      const p = (now - h.t0) / h.dur, X = (f) => xl + f * (xr + 22 - xl);
      g.strokeStyle = 'rgba(127,159,36,.35)'; g.lineWidth = 2; g.beginPath();
      for (let n = 0; n <= 6; n++) { const f = Math.max(0, p - n * .012), x = X(f); if (n) g.lineTo(x, base - lift(x)); else g.moveTo(x, base - lift(x)); }
      g.stroke();
      g.fillStyle = c.lime; g.beginPath(); g.arc(X(p), base - lift(X(p)), 4, 0, 7); g.fill();
    }
    g.restore();
  }
}
