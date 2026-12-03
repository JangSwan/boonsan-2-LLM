/**
 * QasMonitor (화면, boundary): QAS 1·2 실시간 화면. 부하가 걸리는 동안 요청마다 점이 찍히고, 합격선 대비 숫자와
 * 요청이 지나가는 길(런타임 뷰의 요소와 연결선)의 구간별 시간이 바뀌는 것을 보여 준다.
 * 판단 규칙은 두지 않는다. Front Gateway의 요청별 구간 기록과 Monitoring 지표를 읽어 그리기만 한다.
 * 시험은 새 요청이 들어오면 자동으로 시작하고, 모든 요청이 끝나면 자동으로 저장한다 (분석 화면에서 다시 연다).
 */
class QasMonitor {
  constructor(root) {
    this.Q = window.QAS;
    this.root = root;
    this.$ = (id) => root.querySelector('#' + id);
    this.mode = localStorage.getItem('qas.mode') === 'qas2' ? 'qas2' : 'qas1';
    this.seen = new Map();      // 서버에서 읽은 모든 기록 (requestId → trace)
    this.cursor = 0;            // 증분 조회 위치 (updatedAt)
    this.armedAt = null;        // 이 시각 이후에 접수된 요청부터 새 시험으로 본다 (서버 시계)
    this.skew = 0;              // 서버 시계 - 브라우저 시계
    this.run = null;            // 진행 중이거나 방금 끝난 시험
    this.metrics = null;
    this.swap = null;
    this.tick = 0;

    root.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => this.setMode(b.dataset.mode)));
    this.$('start').addEventListener('click', () => this.arm());
    this.$('stop').addEventListener('click', () => this.finish());
    this.$('warmup').value = this.Q.warmupSec();
    this.$('warmup').addEventListener('input', () => {
      const v = Number(this.$('warmup').value);
      if (this.$('warmup').value !== '' && v >= 0) { localStorage.setItem('qas.warmup', v); this.render(); }
    });
    this.setMode(this.mode);
    this.loop();
    setInterval(() => this.loop(), 1000);
  }

  now() { return Date.now() + this.skew; }

  setMode(mode) {
    this.mode = mode;
    localStorage.setItem('qas.mode', mode);
    this.root.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    if (this.run && !this.run.endedAt) this.run.mode = mode;
    this.$('warmup-field').hidden = mode !== 'qas2';
    this.render();
  }

  /** 새 시험을 기다린다: 지금 이후에 접수되는 요청부터 모은다. */
  arm() {
    if (this.run && !this.run.endedAt) this.finish();
    this.run = null;
    this.armedAt = this.now();
    this.render();
  }

  async loop() {
    this.tick++;
    const [fresh, metrics] = await Promise.all([this.Q.traces(this.cursor), this.Q.metrics()]);
    if (metrics) this.metrics = metrics;
    if (this.tick % 5 === 1) this.swap = await this.Q.swapStatus();
    if (fresh && fresh.length) {
      let latest = this.cursor;
      for (const t of fresh) { this.seen.set(t.requestId, t); latest = Math.max(latest, t.updatedAt); }
      this.skew = latest - Date.now();
      this.cursor = latest;
    }
    if (fresh && this.armedAt == null) {
      // 화면을 열기 전에 끝난 요청은 시험으로 보지 않는다
      this.armedAt = Math.max(0, ...[...this.seen.values()].map((t) => t.createdAt));
    }
    this.advance();
    this.render();
  }

  /** 시험의 시작·진행·끝을 판단한다. */
  advance() {
    if (this.armedAt == null) return;
    if (!this.run || this.run.endedAt) {
      const incoming = [...this.seen.values()].filter((t) => t.createdAt > this.armedAt);
      if (!incoming.length) return;
      const startedAt = Math.min(...incoming.map((t) => t.createdAt));
      this.run = { v: 1, id: 'run-' + startedAt, name: '', mode: this.mode, startedAt, endedAt: 0, traces: [], series: [], settings: {} };
      this.armedAt = startedAt - 1;
    }
    const run = this.run;
    run.traces = [...this.seen.values()].filter((t) => t.createdAt >= run.startedAt).sort((a, b) => a.createdAt - b.createdAt);
    const m = this.metrics || {};
    run.series.push({
      t: this.now() - run.startedAt, q: m['queue.length'] || 0, qs: m['queue.length.short'] || 0, ql: m['queue.length.long'] || 0,
      active: m['queue.active-leases'] || 0, cap: m['queue.concurrency-cap'] || 0,
    });
    run.settings = this.Q.settingsOf(this.metrics, this.swap, run.traces);
    const lastChange = Math.max(...run.traces.map((t) => t.updatedAt));
    const allDone = run.traces.every((t) => t.doneAt > 0);
    if (allDone && this.now() - lastChange > 6000) this.finish();
  }

  /** 시험을 끝내고 브라우저에 저장한다. */
  finish() {
    const run = this.run;
    if (!run || run.endedAt || !run.traces.length) return;
    run.endedAt = Math.max(...run.traces.map((t) => t.doneAt || t.relayedAt || t.updatedAt));
    run.name = this.defaultName(run);
    run.warmupSec = this.Q.warmupSec();
    run.headline = this.Q.headline(run);
    this.saved = this.Q.saveRun(run);
    this.armedAt = Math.max(...run.traces.map((t) => t.createdAt));
  }

  defaultName(run) {
    const s = run.settings || {};
    const pull = s.typedPull == null ? '' : s.typedPull ? ' · 유형별 인출 켬' : ' · 유형별 인출 끔';
    return (run.mode === 'qas2' ? 'QAS 2 평시' : 'QAS 1 폭주') + pull;
  }

  // ---------- 그리기 ----------
  render() {
    const Q = this.Q, run = this.run, live = !!(run && !run.endedAt);
    const now = live ? this.now() : run ? run.endedAt : this.now();
    const traces = run ? run.traces : [];
    const sum = Q.summary(traces, this.mode, now, run ? run.startedAt : 0);
    this.renderHeader(run, live, now);
    this.renderSettings(run, sum);
    // 부하를 기다리는 동안에는 준비 상태만 보이고, 시험이 시작되면 그래프로 바꾼다
    this.$('idle').hidden = !!run;
    this.$('running').hidden = !run;
    if (!run) return;
    this.renderKpis(sum, traces.length);
    this.renderScatter(traces, run, now);
    this.renderQueue(run);
    this.renderPath(traces, sum);
  }

  renderHeader(run, live, now) {
    const el = this.$('live');
    el.classList.toggle('on', live);
    const sec = run ? Math.max(0, Math.round((now - run.startedAt) / 1000)) : 0;
    const mmss = String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
    el.lastChild.textContent = live ? ' 시험 중 ' + mmss : run ? ' 끝 · ' + mmss + (this.saved === false ? ' · 저장 실패' : ' · 저장됨') : ' 부하를 기다리는 중';
    this.$('stop').hidden = !live;
  }

  renderSettings(run, sum) {
    const s = this.Q.settingsOf(this.metrics, this.swap, run ? run.traces : []);
    const mock = s.engine && s.engine !== 'real';
    const pull = s.typedPull == null ? '—' : s.typedPull ? '켬 (짧은 줄 · 긴 줄)' : '끔 (한 줄)';
    const item = (label, value, warn) => `<span class="${warn ? 'warn' : ''}">${label} <b>${value == null ? '—' : value}</b></span>`;
    this.$('settings').innerHTML = item('워커', s.workers == null ? null : s.workers + '대') + item('모델 단계', s.stage) + item('동시 실행 상한', s.cap)
      + item('유형별 인출', pull) + (s.engine ? item('엔진', s.engine, mock) : '')
      + (run ? item('입력', `${sum.n}건 (짧은 질문 ${sum.shortAll} · 긴 입력 ${sum.longAll})`) : '');
    const row = (label, value, warn) => `<dt>${label}</dt><dd class="${warn ? 'warn' : ''}">${value == null ? '확인 안 됨' : value}</dd>`;
    this.$('checks').innerHTML = row('응답하는 워커', s.workers == null ? null : s.workers + '대', !s.workers)
      + row('모델 단계', s.stage) + row('동시 실행 상한', s.cap) + row('유형별 대기열 인출', pull);
  }

  renderKpis(s, n) {
    const Q = this.Q, slo = Q.slo;
    const kv = (label, value, rule, bad, big) =>
      `<div class="kv${big ? ' big' : ''}"><span>${label}</span><b class="${value === '—' || bad == null ? '' : bad ? 'bad' : 'good'}">${value}</b><span class="slo">${rule}</span></div>`;
    const v = (x, f) => (n && x != null ? f(x) : '—');
    let html;
    if (this.mode === 'qas2') {
      html = kv('3초 안에 답이 시작된 비율', v(s.judged ? s.withinPct : null, (x) => x.toFixed(1) + '%'), `기준 ${slo.qas2.withinPct}% 이상 · 판정 ${s.judged}건 (워밍업 ${s.warmupSec}초 제외)`, s.withinPct < slo.qas2.withinPct, true)
        + kv('첫 토큰 P95 · 전체', v(s.allP95, (x) => Q.sec(x)), '기준 3초 안', s.allP95 > slo.qas2.ttftMs)
        + kv('첫 토큰 P95 · 짧은 질문', v(s.shortP95, (x) => Q.sec(x)), `${s.short}건`, s.shortP95 > slo.qas2.ttftMs)
        + kv('첫 토큰 P95 · 긴 입력', v(s.longP95, (x) => Q.sec(x)), `${s.long}건`, s.longP95 > slo.qas2.ttftMs);
    } else {
      html = kv('기한을 넘겼거나 실패한 요청', v(s.overPct, (x) => x.toFixed(1) + '%'), `${s.over}건 / ${s.judged}건 · 기준 ${slo.qas1.overPct}% 이하`, s.overPct > slo.qas1.overPct, true)
        + kv('짧은 질문 · 가장 늦은 첫 토큰', v(s.shortMax, (x) => Q.sec(x)), '기준 30초 안', s.shortMax > slo.qas1.shortMs)
        + kv('긴 입력 · 순번 안내 P95', v(s.ackLongP95, (x) => Q.sec(x)), '기준 1초 안', s.ackLongP95 > slo.qas1.ackMs)
        + kv('긴 입력 · 가장 늦은 첫 토큰', v(s.longMax, (x) => Q.sec(x)), '기준 180초 안', s.longMax > slo.qas1.longMs);
    }
    html += kv('첫 토큰을 받은 요청', `${s.received} / ${s.n}`, s.failed ? `실패 ${s.failed}건` : '실패 없음', null);
    this.$('kpis').innerHTML = html;
  }

  renderScatter(traces, run, now) {
    const Q = this.Q, el = Q.el, qas2 = this.mode === 'qas2';
    const pts = traces.filter((t) => t.relayedAt > 0).map((t) => ({
      x: qas2 ? (t.createdAt - run.startedAt) / 1000 : t.initialPosition, y: Q.segs(t).total / 1000,
      long: Q.kind(t) === 'long', over: Q.over(t, this.mode, now),
    }));
    this.$('scatter-title').textContent = qas2 ? '요청 하나하나의 첫 토큰 시간 · 보낸 시각별' : '요청 하나하나의 첫 토큰 시간 · 대기 순번별';
    this.$('scatter-note').textContent = qas2 ? '가로: 시험 시작 후 보낸 시각(초) · 세로: 첫 토큰까지 걸린 시간' : '가로: 접수했을 때 받은 대기 순번 · 세로: 첫 토큰까지 걸린 시간';
    const W = 900, H = 318, l = 56, r = 18, t = 12, b = 30, pw = W - l - r, ph = H - t - b;
    const line = qas2 ? Q.slo.qas2.ttftMs / 1000 : Q.slo.qas1.shortMs / 1000;
    const ymax = Math.max(line * 1.3, ...pts.map((p) => p.y * 1.08));
    const xmax = Math.max(qas2 ? 30 : 50, ...pts.map((p) => p.x * 1.02));
    const X = (v) => l + (v / xmax) * pw, Y = (v) => t + ph - (Math.min(v, ymax) / ymax) * ph;
    let o = el('rect', { x: l, y: t, width: pw, height: Y(line) - t, fill: 'var(--hot)', 'fill-opacity': .10 });
    for (const v of Q.ticks(ymax, 5)) {
      o += el('line', { x1: l, x2: W - r, y1: Y(v), y2: Y(v), stroke: 'rgba(245,239,223,.12)' })
        + el('text', { x: l - 9, y: Y(v) + 4, 'text-anchor': 'end', 'font-size': 12.5, fill: 'var(--dsub)' }, v + 's');
    }
    for (const v of Q.ticks(xmax, 6)) {
      o += el('text', { x: X(v), y: H - 10, 'text-anchor': 'middle', 'font-size': 12.5, fill: 'var(--dsub)' }, qas2 ? v + 's' : v);
    }
    if (qas2 && run) {
      const w = Q.warmupSec();
      o += el('rect', { x: l, y: t, width: Math.min(w, xmax) / xmax * pw, height: ph, fill: 'rgba(245,239,223,.07)' })
        + el('text', { x: l + 6, y: t + ph - 8, 'font-size': 11.5, fill: 'var(--dsub)' }, '워밍업 (판정 제외)');
    }
    for (const p of pts) {
      o += el('circle', { cx: X(p.x).toFixed(1), cy: Y(p.y).toFixed(1), r: p.over ? 5 : 3.6, fill: p.over ? 'var(--hot)' : p.long ? 'var(--org)' : 'var(--lime)', 'fill-opacity': p.over ? 1 : .8 });
    }
    o += el('line', { x1: l, x2: W - r, y1: Y(line), y2: Y(line), stroke: 'var(--hot)', 'stroke-width': 2.5, 'stroke-dasharray': '9 6' })
      + el('text', { x: W - r - 6, y: Y(line) - 9, 'text-anchor': 'end', 'font-size': 14, 'font-weight': 700, fill: 'var(--hot)' },
        qas2 ? '합격선 3초' : '합격선 · 짧은 질문 30초');
    this.$('scatter').innerHTML = pts.length ? el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '요청별 첫 토큰 시간' }, o)
      : '<div class="empty">부하가 들어오면 요청이 첫 토큰을 받을 때마다 점이 하나씩 찍힙니다</div>';
  }

  renderQueue(run) {
    const Q = this.Q, el = Q.el, series = run ? run.series : [];
    if (series.length < 2) { this.$('queue').innerHTML = '<div class="empty">시험이 시작되면 대기열과 실행 중 수가 그려집니다</div>'; return; }
    const W = 420, H = 232, l = 40, r = 10, t = 10, b = 26, pw = W - l - r, ph = H - t - b;
    const typed = series.some((s) => s.ql > 0), cap = Math.max(...series.map((s) => s.cap));
    const tmax = Math.max(10, series[series.length - 1].t / 1000), ymax = Math.max(cap * 1.15, ...series.map((s) => s.q), 10);
    const X = (v) => l + (v / tmax) * pw, Y = (v) => t + ph - (v / ymax) * ph;
    const path = (key) => series.map((s, i) => (i ? 'L' : 'M') + X(s.t / 1000).toFixed(1) + ' ' + Y(s[key]).toFixed(1)).join(' ');
    let o = '';
    for (const v of Q.ticks(ymax, 4)) o += el('line', { x1: l, x2: W - r, y1: Y(v), y2: Y(v), stroke: 'var(--trk)' }) + el('text', { x: l - 6, y: Y(v) + 4, 'text-anchor': 'end', 'font-size': 11, fill: 'var(--sub)' }, v);
    for (const v of Q.ticks(tmax, 5)) o += el('text', { x: X(v), y: H - 7, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--sub)' }, v + 's');
    const area = (key, color) => el('path', { d: `${path(key)} L${X(tmax).toFixed(1)} ${Y(0)} L${X(0)} ${Y(0)} Z`, fill: color, 'fill-opacity': .18 }) + el('path', { d: path(key), fill: 'none', stroke: color, 'stroke-width': 2.2 });
    o += typed ? area('qs', 'var(--limed)') + area('ql', 'var(--orgd)') : area('q', 'var(--limed)');
    o += el('path', { d: path('active'), fill: 'none', stroke: 'var(--ink)', 'stroke-width': 2 });
    if (cap > 0) o += el('line', { x1: l, x2: W - r, y1: Y(cap), y2: Y(cap), stroke: 'var(--brick)', 'stroke-dasharray': '5 4' }) + el('text', { x: W - r - 3, y: Y(cap) - 5, 'text-anchor': 'end', 'font-size': 11, 'font-weight': 700, fill: 'var(--brick)' }, '상한 ' + cap);
    this.$('queue').innerHTML = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '대기 중 요청 수와 실행 중 수' }, o);
    this.$('queue-legend').innerHTML = (typed
      ? '<span><i style="background:var(--limed)"></i>짧은 줄</span><span><i style="background:var(--orgd)"></i>긴 줄</span>'
      : '<span><i style="background:var(--limed)"></i>대기 (한 줄)</span>') + '<span><i style="background:var(--ink)"></i>실행 중</span>';
  }

  renderPath(traces, sum) {
    const Q = this.Q, m = this.metrics || {}, got = traces.filter((t) => t.relayedAt > 0);
    const p95 = Q.segKeys.map((k) => Q.pq(got.map((t) => Q.segs(t)[k]), 0.95));
    const hot = p95.every((v) => v == null) ? -1 : p95.indexOf(Math.max(...p95.map((v) => v || 0)));
    const edge = (i, label) => `<div class="edge${i === hot ? ' hot' : ''}"><span>${label}</span><u></u><b>${Q.sec(p95[i])}</b></div>`;
    const typed = m['queue.typed-pull'] === 1, qs = m['queue.length.short'] || 0, ql = m['queue.length.long'] || 0, q = m['queue.length'] || 0;
    const waiting = traces.filter((t) => !(t.relayedAt > 0) && !t.failed);
    const wShort = waiting.filter((t) => Q.kind(t) === 'short').length, wLong = waiting.length - wShort;
    const blocks = (n, cls, unit) => Array(Math.min(40, Math.ceil(n / unit))).fill(cls ? `<i class="${cls}"></i>` : '<i></i>').join('');
    const unit = Math.max(1, Math.ceil(Math.max(q, 1) / 36));
    let lanes;
    if (typed) {
      lanes = `<span class="lane-t">짧은 줄 ${qs}건</span><div class="lane">${blocks(qs, '', unit)}</div><span class="lane-t">긴 줄 ${ql}건</span><div class="lane">${blocks(ql, 'l', unit)}</div>`;
    } else {
      // 한 줄: 도착 순서대로 섞여 있다. 아직 첫 토큰을 못 받은 요청의 비율로 섞어 그린다
      const total = Math.min(40, Math.ceil(q / unit)), longEvery = wLong > 0 ? Math.max(2, Math.round((wShort + wLong) / wLong)) : 0;
      let cells = '';
      for (let i = 0; i < total; i++) cells += longEvery && i % longEvery === 0 ? '<i class="l"></i>' : '<i></i>';
      lanes = `<span class="lane-t">한 줄 · 도착 순서대로 ${q}건</span><div class="lane">${cells}</div>`;
    }
    const cap = m['queue.concurrency-cap'] || 0, active = m['queue.active-leases'] || 0, workers = m['workers.responding'];
    this.$('path').innerHTML =
      `<div class="node"><b>이용자</b><small>보낸 질문</small><strong>${sum.n}</strong></div>` + edge(0, '① 접수')
      + `<div class="node"><b>Front Gateway</b><small>순번 안내</small><strong>${traces.filter((t) => t.ackAt > 0).length}</strong></div>`
      + `<div class="node q"><b>Queue Broker</b><small>공용 대기열${typed ? ' · 유형별 인출' : ''}</small>${lanes}</div>` + edge(1, '② 대기열 대기')
      + `<div class="node"><b>Worker ${workers == null ? '' : workers + '대'}</b><small>실행 중 / 상한</small><strong>${active} / ${cap || '—'}</strong><div class="slots"><u style="width:${cap ? Math.min(100, active / cap * 100) : 0}%"></u></div></div>`
      + edge(2, '③ 워커 처리') + edge(3, '④ 전달')
      + `<div class="node"><b>이용자</b><small>첫 토큰 받음</small><strong>${sum.received} / ${sum.n}</strong></div>`;
  }
}

window.addEventListener('DOMContentLoaded', () => new QasMonitor(document));
