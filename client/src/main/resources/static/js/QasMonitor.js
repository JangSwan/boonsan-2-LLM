/**
 * QasMonitor (화면, boundary): QAS 1·2 실시간 화면. 부하가 걸리는 동안 요청마다 점이 찍히고, 합격선 대비 숫자가 바뀌며,
 * 아래에는 워커가 Queue Broker의 대기열에서 요청을 가져가는 모습(QasPullView)을 보여 준다. 구간별 시간은 분석 화면에 있다.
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
    this.officialTries = 0;     // 시험이 끝난 뒤 부하 생성기 결과를 찾아본 횟수
    this.tick = 0;
    this.pull = new QasPullView(this.$('pull'), this.Q);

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
    await this.attachOfficial();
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

  /**
   * 시험이 끝나면 부하 생성기가 남긴 결과를 찾아 붙인다 (공식 판정). 같은 시험의 결과인지는 시작 시각으로 맞춰 본다.
   * 못 찾으면 서버에서 잰 값(잠정)으로 남는다.
   */
  async attachOfficial() {
    const run = this.run;
    if (!run || !run.endedAt || run.official || this.officialTries >= 90) return;
    this.officialTries++;
    const r = await this.Q.loadtestResult();
    if (!r || this.run !== run || Math.abs(r.summary.startedAt - run.startedAt) > 15000) return;
    run.official = r;
    run.mode = r.summary.mode === 'qas2' ? 'qas2' : 'qas1';
    if (run.mode === 'qas2') run.warmupSec = r.warmupSec;
    run.name = this.defaultName(run);
    run.headline = this.Q.headline(run);
    this.saved = this.Q.saveRun(run);
    if (this.mode !== run.mode) this.setMode(run.mode);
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
    this.officialTries = 0;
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
    // 부하가 없어도 화면은 그대로 둔다 (지표는 계속 읽으므로 워커 상태가 보인다)
    this.renderVerdict(run, sum, now);
    this.renderScatter(traces, run, now);
    this.pull.update(traces, this.metrics, this.mode, now);
  }

  renderHeader(run, live, now) {
    const el = this.$('live');
    el.classList.toggle('on', live);
    const sec = run ? Math.max(0, Math.round((now - run.startedAt) / 1000)) : 0;
    const mmss = String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
    el.lastChild.textContent = live ? ' 시험 중 ' + mmss : run ? ' 끝 · ' + mmss + (this.saved === false ? ' · 저장 실패' : ' · 저장됨') : ' 대기';
    this.$('stop').hidden = !live;
  }

  renderSettings(run, sum) {
    const s = this.Q.settingsOf(this.metrics, this.swap, run ? run.traces : []);
    const mock = s.engine && s.engine !== 'real';
    const pull = s.typedPull == null ? '—' : s.typedPull ? '켬 (짧은 줄 · 긴 줄)' : '끔 (한 줄)';
    const item = (label, value, warn) => `<span class="${warn ? 'warn' : ''}">${label} <b>${value == null ? '—' : value}</b></span>`;
    this.$('settings').innerHTML = (run ? item('입력', `${sum.n}건 (짧은 질문 ${sum.shortAll} · 긴 입력 ${sum.longAll})`) : '')
      + item('워커', s.workers == null ? null : s.workers + '대') + item('모델 단계', s.stage) + item('동시 실행 상한', s.cap)
      + item('유형별 인출', pull) + (s.engine ? item('엔진', s.engine, mock) : '');
  }

  /**
   * 왼쪽: 판정. 시험 중에는 서버에서 잰 값으로 잠정 표시하고, 끝나서 부하 생성기 결과가 붙으면 그 판정(터미널과 같은 숫자)으로 바꾼다.
   * 기준마다 한 줄씩, 오른쪽 끝이 그 기준을 넘긴 요청 수다.
   */
  renderVerdict(run, s, now) {
    const Q = this.Q, n = run ? run.traces.length : 0, official = !!(run && run.official), qas2 = this.mode === 'qas2';
    const base = run ? { mode: this.mode, traces: run.traces, startedAt: run.startedAt, endedAt: now, warmupSec: qas2 ? Q.warmupSec() : 0 }
      : { mode: this.mode, traces: [], startedAt: 0, endedAt: now, warmupSec: 0 };
    const c = Q.criteria(official ? Q.judged(run) : base);
    const pending = !n || (qas2 && !official && !s.judged);
    // QAS 2 시험 중: 95%를 한 번 찍은 뒤 그 아래로 내려가 있는 동안 판정 칸에 경보를 켠다 (다시 올라오거나 시험이 끝나면 끈다)
    if (run && qas2 && !pending && c.pass) run.reached95 = true;
    const alarm = qas2 && !pending && !c.pass && !!run && !run.endedAt && !!run.reached95;
    this.$('verdict').classList.toggle('alarm', alarm);
    this.$('verdict').innerHTML = `<span class="src${official ? '' : ' temp'}">${official ? '공식 판정' : '잠정'}</span>
      <span class="lab">${qas2 ? '3초 안에 답이 시작된 요청' : '기한을 넘겼거나 실패한 요청'}</span>
      <div class="vd"><b class="hero${!pending && c.pct.toFixed(c.pctDigits).length > 3 ? ' wide' : ''} ${pending || (!official && !qas2) ? 'none' : c.pass ? 'good' : 'bad'}">${pending ? '—' : c.pct.toFixed(c.pctDigits) + '<i>%</i>'}</b>
        ${official ? `<b class="word ${c.pass ? 'good' : 'bad'}">${c.pass ? '합격' : '불합격'}</b>` : ''}</div>
      <span class="sub">${c.total} · ${c.limit}${qas2 ? ` · 워밍업 ${official ? run.official.warmupSec : s.warmupSec}초 제외` : ''}</span>`;
    const rows = c.rows.map((r) => `<div class="r"><i class="dot ${!n ? '' : r.n && !r.sum ? 'bad' : 'good'}"></i>
      <span class="n">${r.name}<small>${r.limit} · ${r.target}건</small></span><span class="v2">${n ? r.value.split(' · ')[0] : ''}</span>
      <b class="cnt ${r.n && !r.sum ? 'bad' : ''}">${n ? r.n + '건' : '—'}</b></div>`).join('');
    const live = run && !run.endedAt, pct = s.n ? (s.received / s.n) * 100 : 0;
    this.$('crit').innerHTML = rows
      + (live ? `<div class="prog"><span>첫 토큰을 받은 요청</span><b>${s.received} / ${s.n}</b><u><i style="width:${pct.toFixed(1)}%"></i></u></div>` : '');
  }

  renderScatter(traces, run, now) {
    const Q = this.Q, el = Q.el, qas2 = this.mode === 'qas2', box = this.$('scatter');
    const pts = traces.filter((t) => t.relayedAt > 0).map((t) => ({
      // QAS 1은 종류마다 합격선이 달라서(짧은 질문 30초 · 긴 입력 180초) 세로를 "합격선 대비 %"로 맞춘다
      x: qas2 ? (t.createdAt - run.startedAt) / 1000 : t.initialPosition, y: qas2 ? Q.segs(t).total / 1000 : Q.segs(t).total / Q.limitOf(t, 'qas1') * 100,
      long: Q.kind(t) === 'long', over: !!t.failed || Q.segs(t).total > Q.limitOf(t, this.mode),
    }));
    this.$('scatter-title').textContent = qas2 ? '요청 하나하나의 첫 토큰 시간 (보낸 순서대로)' : '요청 하나하나의 첫 토큰 시간 (합격선 대비 · 줄 선 순서대로)';
    const W = Math.max(480, box.clientWidth), H = Math.max(280, box.clientHeight), l = 52, r = 16, t = 14, b = 40, pw = W - l - r, ph = H - t - b;
    const line = qas2 ? Q.slo.qas2.ttftMs / 1000 : 100, unit = qas2 ? '초' : '%';
    const ymax = Math.max(line * 1.18, ...pts.map((p) => p.y * 1.08));
    const xmax = Math.max(qas2 ? 30 : 50, ...pts.map((p) => p.x * 1.02));
    const X = (v) => l + (v / xmax) * pw, Y = (v) => t + ph - (Math.min(v, ymax) / ymax) * ph;
    let o = '';
    for (const v of Q.ticks(ymax, 4)) {
      o += el('line', { x1: l, x2: W - r, y1: Y(v), y2: Y(v), stroke: 'var(--trk)' })
        + el('text', { x: l - 10, y: Y(v) + 4, 'text-anchor': 'end', 'font-size': 13, fill: 'var(--sub)' }, v + unit);
    }
    for (const v of Q.ticks(xmax, 5)) {
      o += el('text', { x: X(v), y: H - 18, 'text-anchor': 'middle', 'font-size': 13, fill: 'var(--sub)' }, qas2 ? v + '초' : v);
    }
    o += el('text', { x: W - r, y: H - 2, 'text-anchor': 'end', 'font-size': 12, fill: 'var(--sub)' }, qas2 ? '시험 시작 후 보낸 시각 →' : '접수했을 때 받은 대기 순번 →');
    if (qas2 && run) {
      const w = Q.warmupSec();
      o += el('rect', { x: l, y: t, width: Math.min(w, xmax) / xmax * pw, height: ph, fill: 'rgba(44,42,32,.05)' })
        + el('text', { x: l + 8, y: t + 18, 'font-size': 12, fill: 'var(--sub)' }, '워밍업 (판정 제외)');
    }
    for (const p of pts) {
      o += el('circle', { cx: X(p.x).toFixed(1), cy: Y(p.y).toFixed(1), r: p.over ? 5 : 3.4, fill: p.over ? 'var(--brick)' : p.long ? 'var(--orgd)' : 'var(--limed)', 'fill-opacity': p.over ? 1 : .78 });
    }
    o += el('line', { x1: l, x2: W - r, y1: Y(line), y2: Y(line), stroke: 'var(--brick)', 'stroke-width': 2, 'stroke-dasharray': '8 6' })
      + el('text', { x: l + 8, y: Y(line) - 9, 'font-size': 14, 'font-weight': 700, fill: 'var(--brick)' },
        qas2 ? '합격선 3초' : '합격선 (짧은 질문 30초 · 긴 입력 180초)');
    box.innerHTML = pts.length ? el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '요청별 첫 토큰 시간' }, o)
      : '<div class="empty">요청이 첫 토큰을 받을 때마다 점이 하나씩 찍힙니다</div>';
  }
}

window.addEventListener('DOMContentLoaded', () => new QasMonitor(document));
