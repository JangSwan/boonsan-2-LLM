/**
 * QasAnalysis (화면, boundary): QAS 시험 기록을 직접 들여다보는 분석 화면 (운영자용).
 * 결론을 대신 내리지 않는다. 기록을 고르고, 종류·합격선 초과·통계 기준으로 거르고, 시간축에서 구간을 끌어 선택해
 * 그 구간의 요청을 목록과 구간별 시간으로 본다. 요청 한 건을 고르면 구간별 시각과 서버 로그를 찾는 명령이 나온다.
 * 기록은 실시간 화면이 저장한 것, 지금 서버에 남아 있는 것, 파일(이 화면의 JSON, 부하 생성기의 CSV)에서 읽는다.
 */
class QasAnalysis {
  constructor(root) {
    this.Q = window.QAS;
    this.$ = (id) => root.querySelector('#' + id);
    this.root = root;
    this.run = null;
    this.other = null;                 // 비교 대상
    this.imported = [];                // 이번에 파일로 불러온 기록
    this.f = { kind: 'all', over: false, stat: 'p95' };
    this.sel = null;                   // 시간축에서 고른 구간 [t0, t1] (초)
    this.cursorT = null;
    this.sort = { key: 'total', dir: -1 };
    this.picked = null;                // 고른 요청 ID
    this.rows = 30;

    for (const group of ['kind', 'over', 'stat']) {
      root.querySelectorAll(`[data-${group}]`).forEach((b) => b.addEventListener('click', () => {
        const v = b.dataset[group];
        this.f[group] = group === 'over' ? v === '1' : v;
        this.rows = 30;
        this.render();
      }));
    }
    this.$('run').addEventListener('change', () => this.open(this.$('run').value));
    this.$('other').addEventListener('change', () => { this.other = this.find(this.$('other').value); this.render(); });
    this.$('file').addEventListener('change', (e) => this.importFiles(e.target.files));
    this.$('import').addEventListener('click', () => this.$('file').click());
    this.$('save-json').addEventListener('click', () => this.run && this.Q.download(this.fileName('json'), JSON.stringify(this.run)));
    this.$('save-csv').addEventListener('click', () => this.run && this.Q.download(this.fileName('csv'), this.Q.toCsv(this.run), 'text/csv'));
    this.$('clear').addEventListener('click', () => { this.sel = null; this.render(); });
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => { e.preventDefault(); this.importFiles(e.dataTransfer.files); });
    this.refreshList().then(() => this.open(this.$('run').value));
  }

  fileName(ext) { return (this.run.name || 'qas-run').replace(/[^\w가-힣.-]+/g, '_') + '.' + ext; }

  /** 기록 목록: 저장된 시험, 이번에 불러온 파일, 지금 서버에 남아 있는 기록. */
  async refreshList(selectId) {
    const stamp = (ms) => { const d = new Date(ms); return ms > 1e11 ? `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '파일'; };
    const items = [
      ...this.imported.map((r) => ({ id: r.id, label: `${r.name} · ${this.Q.headline(r)} · 파일` })),
      ...this.Q.runs().map((r) => ({ id: r.id, label: `${r.name} · ${stamp(r.startedAt)} · ${r.headline || r.n + '건'}` })),
      { id: 'server', label: '지금 서버에 남아 있는 기록 전체' },
    ];
    const options = items.map((i) => `<option value="${this.Q.esc(i.id)}">${this.Q.esc(i.label)}</option>`).join('');
    this.$('run').innerHTML = options;
    this.$('other').innerHTML = '<option value="">없음</option>' + options;
    if (selectId) this.$('run').value = selectId;
  }

  find(id) {
    if (!id) return null;
    return this.imported.find((r) => r.id === id) || this.Q.loadRun(id);
  }

  async open(id) {
    this.sel = null; this.picked = null; this.rows = 30;
    if (id === 'server') {
      const traces = (await this.Q.traces(0)) || [];
      const [m, swap] = await Promise.all([this.Q.metrics(), this.Q.swapStatus()]);
      const starts = traces.map((t) => t.createdAt);
      this.run = traces.length ? {
        v: 1, id: 'server', name: '서버 기록', mode: localStorage.getItem('qas.mode') === 'qas2' ? 'qas2' : 'qas1',
        startedAt: Math.min(...starts), endedAt: Math.max(...traces.map((t) => t.doneAt || t.relayedAt || t.updatedAt)),
        traces, series: [], settings: this.Q.settingsOf(m, swap, traces),
      } : null;
    } else {
      this.run = this.find(id);
    }
    this.render();
  }

  async importFiles(files) {
    for (const file of files || []) {
      try {
        const run = this.Q.parseFile(file.name, await file.text());
        run.id = run.id + '-' + this.imported.length;
        this.imported.unshift(run);
        await this.refreshList(run.id);
        await this.open(run.id);
      } catch (e) {
        this.$('notice').textContent = `${file.name}: 읽지 못했습니다 (${e.message})`;
      }
    }
    this.$('file').value = '';
  }

  // ---------- 거르기 ----------
  /** 시간축 기준 시각(초): QAS 1은 첫 토큰을 받은 시각, QAS 2는 보낸 시각. */
  tOf(t) {
    const at = this.run.mode === 'qas2' ? t.createdAt : (t.relayedAt || 0);
    return at > 0 ? (at - this.run.startedAt) / 1000 : null;
  }
  byKind(traces) { return this.f.kind === 'all' ? traces : traces.filter((t) => this.Q.kind(t) === this.f.kind); }
  filtered() {
    const run = this.run;
    let list = this.byKind(run.traces);
    if (this.f.over) list = list.filter((t) => this.Q.over(t, run.mode, run.endedAt));
    if (this.sel) list = list.filter((t) => { const x = this.tOf(t); return x != null && x >= this.sel[0] && x < this.sel[1]; });
    return list;
  }

  // ---------- 그리기 ----------
  render() {
    const run = this.run;
    this.root.querySelectorAll('[data-kind]').forEach((b) => b.classList.toggle('on', b.dataset.kind === this.f.kind));
    this.root.querySelectorAll('[data-over]').forEach((b) => b.classList.toggle('on', (b.dataset.over === '1') === this.f.over));
    this.root.querySelectorAll('[data-stat]').forEach((b) => b.classList.toggle('on', b.dataset.stat === this.f.stat));
    this.$('content').hidden = !run;
    this.$('nothing').hidden = !!run;
    if (!run) return;
    const list = this.filtered();
    const selTag = this.$('sel');
    selTag.hidden = !this.sel;
    this.$('clear').hidden = !this.sel;
    if (this.sel) selTag.textContent = `선택 구간 ${this.sel[0].toFixed(0)}s–${this.sel[1].toFixed(0)}s · ${list.length}건`;
    this.renderSummary();
    this.renderTimeline();
    this.renderScatter(list);
    this.renderDist(list);
    this.renderTable(list);
    this.renderDetail();
  }

  renderSummary() {
    const Q = this.Q, run = this.run;
    const col = (r) => {
      const s = Q.summary(r.traces, r.mode, r.endedAt, r.startedAt, r.warmupSec), st = r.settings || {};
      return { s, st, r };
    };
    const a = col(run), b = this.other ? col(this.other) : null;
    const kv = (label, get, bad, big) => {
      const va = get(a), vb = b ? get(b) : null;
      return `<div class="kv${big === true ? ' big' : big ? ' ' + big : ''}"><span>${label}</span><b class="${bad && bad(a) ? 'bad' : ''}">${va}</b>${b ? `<span class="slo">비교 ${vb}</span>` : ''}</div>`;
    };
    const qas2 = run.mode === 'qas2';
    const trio = (x, k) => `${Q.sec(x.s[k + 'P50'], 1)} / ${Q.sec(x.s[k + 'P95'], 1)} / ${Q.sec(x.s[k + 'Max'], 1)}`;
    this.$('summary').innerHTML =
      (qas2
        ? kv('3초 이내 첫 토큰', (x) => x.s.withinPct.toFixed(1) + '%', (x) => x.s.withinPct < Q.slo.qas2.withinPct, true)
        : kv('SLO 초과', (x) => `${x.s.over}건 · ${x.s.overPct.toFixed(1)}%`, (x) => x.s.overPct > Q.slo.qas1.overPct, true))
      + kv('요청', (x) => `${x.s.n}`, null, true)
      + kv('짧은 질문 TTFT · P50 / P95 / 최대', (x) => trio(x, 'short'), null, 'mid')
      + kv('긴 입력 TTFT · P50 / P95 / 최대', (x) => trio(x, 'long'), null, 'mid')
      + '<div class="grow"></div>'
      + kv('엔진', (x) => x.st.engine || '—', (x) => x.st.engine && x.st.engine !== 'real')
      + kv('워커', (x) => (x.st.workers == null ? (x.s.workers.length || '—') : x.st.workers))
      + kv('단계', (x) => x.st.stage || '—')
      + kv('상한', (x) => (x.st.cap == null ? '—' : x.st.cap))
      + kv('유형별 인출', (x) => (x.st.typedPull == null ? '—' : x.st.typedPull ? '켬' : '끔'));
  }

  /** 시간축: 같은 시각을 세로로 맞춘 네 줄. 끌어서 구간을 고른다. */
  renderTimeline() {
    const Q = this.Q, el = Q.el, run = this.run, qas2 = run.mode === 'qas2';
    const traces = this.byKind(run.traces);
    const dur = Math.max(10, (run.endedAt - run.startedAt) / 1000);
    const step = [1, 2, 5, 10, 20, 30, 60].find((x) => dur / x <= 48) || 120;
    const NB = Math.ceil(dur / step), tmax = NB * step;
    const W = 900, L = 104, R = 16, PW = W - L - R, H = 96, G = 24;
    const X = (t) => L + (t / tmax) * PW;
    const ys = [8, 8 + (H + G), 8 + 2 * (H + G), 8 + 3 * (H + G)], TH = ys[3] + H + 28;
    const bins = Array.from({ length: NB }, () => []);
    for (const t of traces) { const x = this.tOf(t); if (x != null && x >= 0) bins[Math.min(NB - 1, Math.floor(x / step))].push(t); }
    const grid = 'rgba(245,239,223,.10)';
    const lane = (i, title, sub, ymax, body, unit) => {
      let o = el('text', { x: 0, y: ys[i] + 15, 'font-size': 13, 'font-weight': 700, fill: 'var(--iv)' }, title)
        + el('text', { x: 0, y: ys[i] + 32, 'font-size': 11, fill: 'var(--dsub)' }, sub);
      for (const v of Q.ticks(ymax, 2)) {
        const y = ys[i] + H - (v / ymax) * H;
        o += el('line', { x1: L, x2: W - R, y1: y, y2: y, stroke: grid }) + el('text', { x: L - 7, y: y + 4, 'text-anchor': 'end', 'font-size': 10.5, fill: 'var(--dsub)' }, v + (unit || ''));
      }
      return o + body;
    };
    const bw = Math.max(1.5, PW / NB - 3);
    // 1. 요청 수
    const c1max = Math.max(4, ...bins.map((b) => b.length));
    let b1 = '';
    bins.forEach((b, i) => {
      let y = ys[0] + H;
      for (const [k, c] of [['short', 'var(--lime)'], ['long', 'var(--org)']]) {
        const h = (b.filter((t) => Q.kind(t) === k).length / c1max) * H;
        if (h > 0) { b1 += el('rect', { x: (X(i * step) + 1.5).toFixed(1), y: (y - h).toFixed(1), width: bw.toFixed(1), height: h.toFixed(1), rx: 2, fill: c }); y -= h + 1; }
      }
    });
    // 2. 첫 토큰을 기다리는 요청 수
    const at = (i) => run.startedAt + i * step * 1000;
    const waitOf = (k) => Array.from({ length: NB + 1 }, (_, i) => traces.filter((t) => Q.kind(t) === k && t.createdAt <= at(i) && !(t.relayedAt > 0 && t.relayedAt <= at(i))).length);
    const ws = waitOf('short'), wl = waitOf('long'), c2max = Math.max(4, ...ws, ...wl);
    const linePath = (arr, i, ymax) => arr.map((v, k) => (k ? 'L' : 'M') + X(k * step).toFixed(1) + ' ' + (ys[i] + H - (Math.min(v, ymax) / ymax) * H).toFixed(1)).join(' ');
    const areaOf = (arr, i, ymax, c) => el('path', { d: `${linePath(arr, i, ymax)} L${X(tmax).toFixed(1)} ${ys[i] + H} L${X(0)} ${ys[i] + H} Z`, fill: c, 'fill-opacity': .2 }) + el('path', { d: linePath(arr, i, ymax), fill: 'none', stroke: c, 'stroke-width': 2.4 });
    const b2 = areaOf(ws, 1, c2max, 'var(--lime)') + areaOf(wl, 1, c2max, 'var(--org)');
    // 3. 실행 중 (지표가 있으면 실행 중 수와 상한, 없으면 답변 생성 중인 수)
    let b3, c3max, title3, sub3;
    const series = run.series || [];
    if (series.length > 1) {
      const cap = Math.max(...series.map((s) => s.cap));
      c3max = Math.max(cap * 1.2, ...series.map((s) => s.active), 4);
      const d = series.filter((s) => s.t / 1000 <= tmax).map((s, k) => (k ? 'L' : 'M') + X(s.t / 1000).toFixed(1) + ' ' + (ys[2] + H - (s.active / c3max) * H).toFixed(1)).join(' ');
      const yc = ys[2] + H - (cap / c3max) * H;
      b3 = el('path', { d, fill: 'none', stroke: 'var(--iv)', 'stroke-width': 2.4 })
        + (cap > 0 ? el('line', { x1: L, x2: W - R, y1: yc, y2: yc, stroke: 'var(--hot)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }) + el('text', { x: W - R - 4, y: yc - 6, 'text-anchor': 'end', 'font-size': 11, 'font-weight': 700, fill: 'var(--hot)' }, '상한 ' + cap) : '');
      title3 = '실행 중'; sub3 = 'lease 수';
    } else {
      const gen = Array.from({ length: NB + 1 }, (_, i) => traces.filter((t) => t.relayedAt > 0 && t.relayedAt <= at(i) && !(t.doneAt > 0 && t.doneAt <= at(i))).length);
      c3max = Math.max(4, ...gen);
      b3 = areaOf(gen, 2, c3max, 'var(--iv)');
      title3 = '답변 생성 중'; sub3 = '첫 토큰~완료';
    }
    // 4. 구간별 소요 (고른 통계)
    const line = (qas2 ? Q.slo.qas2.ttftMs : Q.slo.qas1.shortMs) / 1000;
    const per = bins.map((b) => {
      const segs = Q.segKeys.map((k) => Q.stat(b.map((t) => Q.segs(t)[k]), this.f.stat));
      return { segs, total: Q.stat(b.map((t) => Q.segs(t).total), this.f.stat), has: segs.some((v) => v != null) };
    });
    const c4max = Math.max(line * 1.25, ...per.map((p) => (p.total || 0) / 1000));
    let b4 = '';
    per.forEach((p, i) => {
      if (p.total == null) return;
      let y = ys[3] + H;
      const parts = p.has ? p.segs.map((v, k) => [v || 0, `var(--d${k + 1})`]) : [[p.total, 'var(--d4)']];
      for (const [v, c] of parts) {
        const h = (v / 1000 / c4max) * H;
        b4 += el('rect', { x: (X(i * step) + 1.5).toFixed(1), y: (y - h).toFixed(1), width: bw.toFixed(1), height: Math.max(h, .6).toFixed(1), fill: c }); y -= h;
      }
    });
    const ysl = ys[3] + H - (line / c4max) * H;
    b4 += el('line', { x1: L, x2: W - R, y1: ysl, y2: ysl, stroke: 'var(--hot)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }) + el('text', { x: L + 6, y: ysl - 6, 'font-size': 11, 'font-weight': 700, fill: 'var(--hot)' }, `SLO ${line}s`);

    let o = '';
    for (const v of Q.ticks(tmax, 8)) {
      o += el('line', { x1: X(v), x2: X(v), y1: 4, y2: TH - 26, stroke: grid }) + el('text', { x: X(v), y: TH - 6, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--dsub)' }, v + 's');
    }
    if (this.sel) o += el('rect', { x: X(this.sel[0]), y: 2, width: Math.max(2, X(this.sel[1]) - X(this.sel[0])), height: TH - 30, rx: 6, fill: 'var(--lime)', 'fill-opacity': .10, stroke: 'var(--lime)', 'stroke-opacity': .7, 'stroke-dasharray': '5 4' });
    const statName = { p50: 'P50', p95: 'P95', max: '최대' }[this.f.stat];
    o += lane(0, qas2 ? '보낸 요청' : '첫 토큰 수신', `건 / ${step}초`, c1max, b1)
      + lane(1, '첫 토큰 대기', '요청 수', c2max, b2)
      + lane(2, title3, sub3, c3max, b3)
      + lane(3, '구간별 소요', `${statName} · 초`, c4max, b4, 's');
    if (this.cursorT != null) o += el('line', { x1: X(this.cursorT), x2: X(this.cursorT), y1: 2, y2: TH - 28, stroke: 'var(--iv)', 'stroke-width': 1.5 });
    const box = this.$('timeline');
    box.innerHTML = el('svg', { viewBox: `0 0 ${W} ${TH}`, class: 'brush', role: 'img', 'aria-label': '시간축에 맞춘 네 가지 그래프' }, o);
    this.$('timeline-note').textContent = (qas2 ? '기준 시각: 요청을 보낸 시각' : '기준 시각: 첫 토큰을 받은 시각') + ' · 끌어서 구간 선택';

    // 커서 값
    const read = this.$('readout');
    if (this.cursorT != null) {
      const i = Math.min(NB - 1, Math.max(0, Math.floor(this.cursorT / step))), p = per[i];
      read.hidden = false;
      read.textContent = `t = ${(i * step)}–${(i + 1) * step}s · ${bins[i].length}건 · 대기 ${ws[i] + wl[i]} · `
        + (p.has ? Q.segKeys.map((k, n) => `${'①②③④'[n]} ${Q.sec(p.segs[n], 1)}`).join(' ') : `전체 ${Q.sec(p.total, 1)}`);
    } else {
      read.hidden = true;
    }

    // 끌어서 선택
    const svg = box.firstChild;
    const toT = (e) => { const r = svg.getBoundingClientRect(); return Math.max(0, Math.min(tmax, ((e.clientX - r.left) / r.width * W - L) / PW * tmax)); };
    svg.addEventListener('pointerdown', (e) => {
      const t0 = toT(e);
      const move = (ev) => { const t1 = toT(ev); if (Math.abs(t1 - t0) > tmax / 200) { this.sel = [Math.min(t0, t1), Math.max(t0, t1)]; this.dragging = true; } };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        if (!this.dragging) this.sel = null;
        this.dragging = false; this.rows = 30;
        this.render();
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
    svg.addEventListener('pointermove', (e) => {
      const t = toT(e);
      // 커서와 끄는 중의 선택 표시는 시간축만 다시 그린다 (목록과 분포는 놓았을 때 한 번)
      if (this.dragging) { this.cursorT = t; this.renderTimeline(); return; }
      if (this.cursorT == null || Math.floor(t / step) !== Math.floor(this.cursorT / step)) { this.cursorT = t; this.renderTimeline(); }
    });
    svg.addEventListener('pointerleave', () => { if (this.cursorT != null && !this.dragging) { this.cursorT = null; this.renderTimeline(); } });
  }

  renderScatter(list) {
    const Q = this.Q, el = Q.el, run = this.run, qas2 = run.mode === 'qas2';
    const pts = list.filter((t) => t.relayedAt > 0).map((t) => ({ id: t.requestId, x: qas2 ? (t.createdAt - run.startedAt) / 1000 : t.initialPosition, y: Q.segs(t).total / 1000, long: Q.kind(t) === 'long', over: Q.over(t, run.mode, run.endedAt) }));
    this.$('scatter-title').textContent = qas2 ? '보낸 시각 × TTFT' : '대기 순번 × TTFT';
    const W = 420, H = 250, l = 40, r = 8, t = 8, b = 26, pw = W - l - r, ph = H - t - b;
    const line = (qas2 ? Q.slo.qas2.ttftMs : Q.slo.qas1.shortMs) / 1000;
    const ymax = Math.max(line * 1.25, ...pts.map((p) => p.y * 1.06)), xmax = Math.max(qas2 ? 30 : 50, ...pts.map((p) => p.x * 1.02));
    const X = (v) => l + (v / xmax) * pw, Y = (v) => t + ph - (Math.min(v, ymax) / ymax) * ph;
    let o = '';
    for (const v of Q.ticks(ymax, 4)) o += el('line', { x1: l, x2: W - r, y1: Y(v), y2: Y(v), stroke: 'var(--trk)' }) + el('text', { x: l - 6, y: Y(v) + 4, 'text-anchor': 'end', 'font-size': 10.5, fill: 'var(--sub)' }, v + 's');
    for (const v of Q.ticks(xmax, 4)) o += el('text', { x: X(v), y: H - 8, 'text-anchor': 'middle', 'font-size': 10.5, fill: 'var(--sub)' }, qas2 ? v + 's' : v);
    for (const p of pts) {
      const on = p.id === this.picked;
      o += el('circle', { cx: X(p.x).toFixed(1), cy: Y(p.y).toFixed(1), r: on ? 6 : p.over ? 3.6 : 2.8, 'data-id': p.id, fill: p.over ? 'var(--brick)' : p.long ? 'var(--orgd)' : 'var(--limed)', 'fill-opacity': .85, stroke: on ? 'var(--ink)' : null, 'stroke-width': on ? 2 : null, style: 'cursor:pointer' });
    }
    o += el('line', { x1: l, x2: W - r, y1: Y(line), y2: Y(line), stroke: 'var(--brick)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' });
    const box = this.$('scatter');
    box.innerHTML = pts.length ? el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '요청별 첫 토큰 시간' }, o) : '<div class="empty">조건에 맞는 요청이 없습니다</div>';
    box.onclick = (e) => { const id = e.target.getAttribute && e.target.getAttribute('data-id'); if (id) { this.picked = id; this.render(); } };
  }

  renderDist(list) {
    const Q = this.Q, got = list.filter((t) => t.relayedAt > 0);
    const rows = [...Q.segKeys, 'total'].map((k) => {
      const v = got.map((t) => Q.segs(t)[k]);
      return { k, p50: Q.pq(v, 0.5), p95: Q.pq(v, 0.95), max: Q.stat(v, 'max') };
    });
    const scale = Math.max(1, ...rows.map((r) => r.max || 0));
    const names = [...Q.segNames, '전체'];
    this.$('dist').innerHTML = rows.map((r, i) => {
      const c = i < 4 ? `var(--s${i + 1})` : 'var(--ink)';
      if (r.max == null) return `<div class="seg"><span class="nm"><i style="background:${c}"></i>${names[i]}</span><span></span><span class="val">기록 없음</span></div>`;
      return `<div class="seg"${i === 4 ? ' style="border-top:1.5px solid var(--ink);margin-top:6px;padding-top:12px"' : ''}><span class="nm"><i style="background:${c}"></i>${names[i]}</span>
        <div class="bar"><u style="left:${(r.p50 / scale * 100).toFixed(1)}%;width:${Math.max(1.5, (r.max - r.p50) / scale * 100).toFixed(1)}%;background:${c}"></u><em style="left:${(r.p95 / scale * 100).toFixed(1)}%;background:${c}"></em></div>
        <span class="val">${Q.sec(r.p50, 1)} · ${Q.sec(r.p95, 1)} · ${Q.sec(r.max, 1)}</span></div>`;
    }).join('');
  }

  renderTable(list) {
    const Q = this.Q, run = this.run;
    const val = { id: (t) => t.requestId, kind: (t) => Q.kind(t), tok: (t) => t.inputTokens, pos: (t) => t.initialPosition, total: (t) => Q.segs(t).total, s2: (t) => Q.segs(t).s2, worker: (t) => t.workerId || '' };
    const get = val[this.sort.key];
    const sorted = [...list].sort((a, b) => {
      const x = get(a), y = get(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * this.sort.dir;
    });
    const scale = Math.max(1, ...list.map((t) => Q.segs(t).total || 0));
    const head = [['id', '요청'], ['kind', '종류'], ['tok', '입력 tok'], ['pos', '대기 순번'], ['total', 'TTFT'], [null, '구간 ① ② ③ ④'], ['s2', '② 대기'], ['worker', '워커']]
      .map(([k, label]) => `<th${k ? ` data-sort="${k}"` : ''}>${label}${k === this.sort.key ? (this.sort.dir < 0 ? ' ▼' : ' ▲') : ''}</th>`).join('');
    const body = sorted.slice(0, this.rows).map((t) => {
      const s = Q.segs(t), over = Q.over(t, run.mode, run.endedAt);
      const wf = s.s2 != null
        ? Q.segKeys.map((k, i) => `<i style="width:${((s[k] || 0) / scale * 100).toFixed(2)}%;background:var(--s${i + 1})"></i>`).join('')
        : `<i style="width:${((s.total || 0) / scale * 100).toFixed(2)}%;background:var(--s1)"></i>`;
      return `<tr data-id="${Q.esc(t.requestId)}" class="${t.requestId === this.picked ? 'sel' : ''}"><td>${Q.esc(t.requestId.slice(0, 8))}</td>
        <td style="font-family:var(--sans)">${Q.kind(t) === 'long' ? '긴 입력' : '짧은 질문'}</td><td>${t.inputTokens}</td><td>${t.initialPosition}</td>
        <td class="${over ? 'bad' : ''}" style="font-weight:700">${t.failed ? '실패' : s.total == null ? '대기 중' : Q.sec(s.total)}</td>
        <td style="width:40%"><div class="wf">${wf}</div></td><td>${Q.sec(s.s2)}</td><td>${Q.esc(t.workerId || '—')}</td></tr>`;
    }).join('');
    this.$('table-note').textContent = `${list.length}건${this.sel || this.f.over || this.f.kind !== 'all' ? ' (걸러 봄)' : ''} 중 ${Math.min(this.rows, list.length)}건 · 열 이름을 눌러 정렬`;
    this.$('table').innerHTML = `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
      + (list.length > this.rows ? `<div class="more"><button type="button" class="btn" id="more">더 보기 (${list.length - this.rows}건 남음)</button></div>` : '');
    this.$('table').onclick = (e) => {
      const th = e.target.closest('th[data-sort]');
      if (th) { const k = th.dataset.sort; this.sort = { key: k, dir: this.sort.key === k ? -this.sort.dir : -1 }; this.render(); return; }
      if (e.target.id === 'more') { this.rows += 50; this.render(); return; }
      const tr = e.target.closest('tr[data-id]');
      if (tr) { this.picked = tr.dataset.id; this.render(); }
    };
  }

  renderDetail() {
    const Q = this.Q, run = this.run, t = run.traces.find((x) => x.requestId === this.picked), box = this.$('detail');
    if (!t) { box.innerHTML = '<div class="empty">목록이나 점 그래프에서 요청을 고르면 그 한 건의 구간별 시각이 나옵니다</div>'; return; }
    const s = Q.segs(t), total = s.total || 1;
    const off = (at) => (at > 0 ? '+' + ((at - t.createdAt) / 1000).toFixed(3) + 's' : '—');
    const rows = [['질문 접수', 'Front Gateway', t.createdAt], ['큐에 적재', 'Queue Broker', t.enqueuedAt], ['순번 안내 가능', 'Front Gateway', t.ackAt],
      ['워커가 꺼냄', t.workerId || 'Worker', t.pulledAt], ['첫 토큰 생성', t.workerId || 'Worker', t.firstTokenAt], ['첫 토큰 전달', 'Front Gateway', t.relayedAt], ['답변 끝', 'Front Gateway', t.doneAt]]
      .map(([n, who, at]) => `<dt>${n}</dt><dd style="text-align:left;color:var(--dsub)">${Q.esc(who)}</dd><dd>${off(at)}</dd>`).join('');
    const wf = s.s2 != null ? Q.segKeys.map((k, i) => `<i style="width:${((s[k] || 0) / total * 100).toFixed(2)}%;background:var(--d${i + 1})"></i>`).join('') : '<i style="width:100%;background:var(--d4)"></i>';
    const real = /^[0-9a-f-]{20,}$/i.test(t.requestId);
    box.innerHTML = `<div class="row" style="justify-content:space-between;align-items:baseline"><b style="font-size:16px">${Q.kind(t) === 'long' ? '긴 입력' : '짧은 질문'} · ${t.inputTokens} tok</b>
        <span class="mono" style="font-size:11.5px;color:var(--dsub)">대기 순번 ${t.initialPosition} · TTFT ${Q.sec(s.total)}${t.engine ? ' · ' + Q.esc(t.engine) : ''}</span></div>
      <div class="wf">${wf}</div>
      <div class="mono" style="font-size:12px;color:var(--dsub)">${s.s2 != null ? Q.segKeys.map((k, i) => `${Q.segNames[i]} ${Q.sec(s[k])}`).join(' · ') : '이 기록에는 구간별 시각이 없습니다 (부하 생성기 CSV)'}</div>
      <dl>${rows}</dl>
      ${real ? `<div class="mono" style="font-size:11.5px;color:var(--dsub)">서버 로그에서 이 요청 찾기 (서버에서 실행)</div><code>docker compose logs --no-color | grep ${Q.esc(t.requestId)}</code>` : ''}`;
  }
}

window.addEventListener('DOMContentLoaded', () => new QasAnalysis(document));
