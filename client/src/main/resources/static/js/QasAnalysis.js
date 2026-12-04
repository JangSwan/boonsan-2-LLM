/**
 * QasAnalysis (화면, boundary): QAS 시험 기록을 직접 들여다보는 분석 화면 (운영자용).
 * 결론을 대신 내리지 않는다. 기록을 고르고, 종류·합격선 초과·통계 기준으로 거르고, 시간축에서 구간을 끌어 선택해
 * 그 구간의 요청을 목록과 요소별 시간으로 본다. 맨 위 판정 근거는 QAS 기준마다 합격선·측정값·넘긴 요청 수를 보여 준다. 요청 한 건을 고르면 구간별 시각과 서버 로그를 찾는 명령이 나온다.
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
    this.f = { kind: 'all', over: false, stat: 'p95', crit: null };   // crit: 판정 근거에서 고른 기준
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
    this.sel = null; this.picked = null; this.rows = 30; this.f.crit = null;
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
  /** 거른 요청. 판정 표에서 고른 기준은 요청 목록에만 건다 (요소별 소요 시간과 점 그래프는 그대로 둔다). */
  filtered(forList) {
    const run = this.run;
    let list = this.byKind(run.traces);
    if (this.f.over) list = list.filter((t) => this.Q.over(t, run.mode, run.endedAt));
    const crit = this.f.crit && this.Q.criteria(run).rows.find((r) => r.key === this.f.crit);
    if (crit && forList) list = list.filter(crit.hit);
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
    this.renderTable(this.filtered(true));
    this.renderDetail();
  }

  /** 통과·초과 원 그래프. 초과 조각은 12시에서 시작하고 살짝 빼낸다. */
  pie(c) {
    const R = 80, cx = 129, cy = 120, total = c.good + c.bad, ang = total ? Math.min(c.bad / total, 1) * 2 * Math.PI : 0, mid = ang / 2;
    const P = (r, t, dx, dy) => [cx + (dx || 0) + r * Math.sin(t), cy + (dy || 0) - r * Math.cos(t)];
    const arc = (r, t0, t1, dx, dy) => { const p = P(r, t0, dx, dy), q = P(r, t1, dx, dy); return `M${p[0].toFixed(2)} ${p[1].toFixed(2)} A${r} ${r} 0 ${t1 - t0 > Math.PI ? 1 : 0} 1 ${q[0].toFixed(2)} ${q[1].toFixed(2)}`; };
    const wedge = (t0, t1, dx, dy) => `M${(cx + (dx || 0)).toFixed(2)} ${(cy + (dy || 0)).toFixed(2)} L${arc(R, t0, t1, dx, dy).slice(1)} Z`;
    const defs = `<defs><radialGradient id="pie-good" cx="38%" cy="30%" r="80%"><stop offset="0" stop-color="#cfe58c"/><stop offset=".55" stop-color="#a9c95a"/><stop offset="1" stop-color="#86ab35"/></radialGradient>
      <linearGradient id="pie-bad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e0623f"/><stop offset="1" stop-color="#ab331d"/></linearGradient>
      <filter id="pie-sh" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="5" stdDeviation="6" flood-color="#4a5a12" flood-opacity=".22"/></filter></defs>`;
    const gap = 0.038, full = 2 * Math.PI - 0.0001, ox = c.bad ? 6 * Math.sin(mid) : 0, oy = c.bad ? -6 * Math.cos(mid) : 0;
    let o = '<g filter="url(#pie-sh)">';
    if (!c.bad || !c.good) {
      o += `<circle cx="${cx}" cy="${cy}" r="${R}" fill="url(#pie-${c.bad ? 'bad' : 'good'})"/></g><circle cx="${cx}" cy="${cy}" r="${R + 9}" fill="none" stroke="${c.bad ? 'var(--brick)' : '#7f9f24'}" stroke-width="3"/>`;
    } else {
      o += `<path d="${wedge(ang, full)}" fill="url(#pie-good)" stroke="#fbf7ea" stroke-width="2.5" stroke-linejoin="round"/>
        <path d="${wedge(0, ang, ox, oy)}" fill="url(#pie-bad)" stroke="#fbf7ea" stroke-width="2.5" stroke-linejoin="round"/></g>
        <path d="${arc(R + 9, ang + gap, full - gap)}" fill="none" stroke="#7f9f24" stroke-width="3" stroke-linecap="round"/>`
        + (ang > 2.4 * gap ? `<path d="${arc(R + 9, gap, ang - gap, ox, oy)}" fill="none" stroke="var(--brick)" stroke-width="3" stroke-linecap="round"/>` : '');
    }
    // 큰 쪽 이름과 건수는 원 안 아래쪽에, 초과는 조각에서 꼬리표로
    const inside = c.bad > c.good ? [c.badName, c.bad, '#fbf7ea', '#fbf7ea'] : [c.goodName, c.good, '#4a6412', '#2c3a0a'];
    o += `<text x="${cx}" y="${cy + 24}" text-anchor="middle" font-size="13" font-weight="700" fill="${inside[2]}">${inside[0]}</text>
      <text x="${cx}" y="${cy + 54}" text-anchor="middle" font-size="30" font-weight="800" fill="${inside[3]}">${inside[1]}<tspan font-size="16" dx="2">건</tspan></text>`;
    if (c.bad && c.good && c.bad <= c.good) {
      const p = P(R - 12, Math.min(mid, 0.9), ox, oy), qx = Math.min(p[0] + 30, 186), qy = p[1] - 20;
      o += `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3" fill="#fbf7ea"/><path d="M${p[0].toFixed(1)} ${p[1].toFixed(1)} L${qx.toFixed(1)} ${qy.toFixed(1)} L${(qx + 16).toFixed(1)} ${qy.toFixed(1)}" fill="none" stroke="var(--brick)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        <text x="${(qx + 21).toFixed(1)}" y="${(qy - 6).toFixed(1)}" font-size="13" font-weight="700" fill="var(--brick)">${c.badName}</text>
        <text x="${(qx + 21).toFixed(1)}" y="${(qy + 17).toFixed(1)}" font-size="23" font-weight="800" fill="var(--brick)">${c.bad}<tspan font-size="13" dx="1">건</tspan></text>`;
    }
    return `<svg viewBox="0 0 258 222" class="pie" role="img" aria-label="${c.goodName} ${c.good}건, ${c.badName} ${c.bad}건">${defs}${o}</svg>`;
  }

  /** 긴 입력 순번 안내를 요청 하나에 선 하나로. 부하 생성기 기준과 서버 기준을 같은 눈금에 나란히 둔다. */
  ackStrips() {
    const Q = this.Q, run = this.run, lim = Q.slo.qas1.ackMs;
    const of = (traces) => traces.filter((t) => Q.kind(t) === 'long').map((t) => Q.segs(t).ack).filter((v) => v != null).sort((a, b) => a - b);
    const rows = [];
    if (run.official) rows.push(['부하 생성기 기준', '보낸 순간부터', of(run.official.traces)]);
    if (run.source === 'loadtest-csv') rows.push(['부하 생성기 기준', '보낸 순간부터', of(run.traces)]);
    else rows.push(['서버 기준', 'Front Gateway가 받은 순간부터', of(run.traces)]);
    const sc = Math.max(lim * 1.5, ...rows.map((r) => (r[2].length ? r[2][r[2].length - 1] * 1.05 : 0)));
    const sec = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(2) + '초');
    const line = `<em style="left:${(lim / sc * 100).toFixed(2)}%"><span>합격선 ${lim / 1000}초</span></em>`;
    return rows.filter((r) => r[2].length).map(([name, note, v]) => {
      const over = v.filter((x) => x > lim).length;
      return `<div class="srow"><div><b>${name}</b><span>${note}</span></div>
        <div class="strip2">${v.map((x) => `<i class="${x > lim ? 'o' : ''}" style="left:${(x / sc * 100).toFixed(2)}%"></i>`).join('')}${line}</div>
        <div class="t"><b class="${over ? 'bad' : ''}">P95 ${sec(Q.pq(v, 0.95))}</b><span>초과 ${over}건</span></div></div>`;
    }).join('') + `<div class="axis">${Q.ticks(sc / 1000, 3).map((v) => `<span style="left:${(v * 1000 / sc * 100).toFixed(2)}%">${v}초</span>`).join('')}</div>`;
  }

  /** 판정: 왼쪽부터 판정, 기준 표(줄을 누르면 그 기준을 넘긴 요청만 아래 목록에 남는다), 원 그래프. */
  renderSummary() {
    const Q = this.Q, run = this.run, J = Q.judged(run), c = Q.criteria(J), o = this.other ? Q.criteria(Q.judged(this.other)) : null;
    const official = !!run.official || run.source === 'loadtest-csv', qas2 = run.mode === 'qas2';
    const st = run.settings || {}, s = Q.summary(run.traces, run.mode, run.endedAt, run.startedAt, run.warmupSec);
    const rows = c.rows.map((r) => `<tr data-crit="${r.key}" class="${r.n ? 'ng' : ''}${this.f.crit === r.key ? ' sel' : ''}">
        <td class="nm">${r.name}${r.key === 'ack' ? `<span class="arr">${this.f.crit === r.key ? '▾' : '▸'}</span>` : ''}</td><td>${r.target}건</td><td>${r.limit}</td><td>${r.value}</td><td class="n">${r.n}건</td></tr>`).join('');
    this.$('summary').innerHTML = `<header><h2>판정 · ${qas2 ? 'QAS 2 평시' : 'QAS 1 폭주'}</h2>${official ? '' : '<small class="temp">잠정 · 서버에서 잰 값</small>'}</header>
      <div class="jg">
        <div class="jv"><b class="${c.pass ? 'good' : 'bad'}">${c.pass ? '합격' : '불합격'}</b><strong class="${c.pass ? 'good' : 'bad'}">${c.pct.toFixed(c.pctDigits)}<i>%</i></strong>
          <span>${c.total}</span><span>${c.limit}</span>${o ? `<span class="cmp">비교 ${o.pass ? '합격' : '불합격'} ${o.pct.toFixed(o.pctDigits)}%</span>` : ''}</div>
        <table class="jt"><thead><tr><th>기준</th><th>대상</th><th>합격선</th><th>측정값</th><th>넘긴 요청</th></tr></thead><tbody>${rows}</tbody></table>
        ${this.pie(c)}
      </div>
      ${!qas2 && this.f.crit === 'ack' ? `<div class="two-strips">${this.ackStrips()}</div>` : ''}`;
    const item = (label, value, warn) => `<span class="${warn ? 'warn' : ''}">${label} <b>${value == null || value === '' ? '—' : value}</b></span>`;
    this.$('conf').innerHTML = item('요청', `${s.n}건 (짧은 질문 ${s.shortAll} · 긴 입력 ${s.longAll})`) + item('엔진', st.engine, st.engine && st.engine !== 'real')
      + item('워커', st.workers == null ? (s.workers.length ? s.workers.length + '대' : null) : st.workers + '대') + item('모델 단계', st.stage) + item('동시 실행 상한', st.cap)
      + item('유형별 인출', st.typedPull == null ? null : st.typedPull ? '켬' : '끔');
    this.$('summary').onclick = (e) => {
      const tr = e.target.closest('tr[data-crit]');
      if (tr) { this.f.crit = this.f.crit === tr.dataset.crit ? null : tr.dataset.crit; this.rows = 30; this.render(); }
    };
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
    const grid = 'var(--trk)';
    const lane = (i, title, sub, ymax, body, unit) => {
      let o = el('text', { x: 0, y: ys[i] + 15, 'font-size': 13, 'font-weight': 700, fill: 'var(--ink)' }, title)
        + el('text', { x: 0, y: ys[i] + 32, 'font-size': 11, fill: 'var(--sub)' }, sub);
      for (const v of Q.ticks(ymax, 2)) {
        const y = ys[i] + H - (v / ymax) * H;
        o += el('line', { x1: L, x2: W - R, y1: y, y2: y, stroke: grid }) + el('text', { x: L - 7, y: y + 4, 'text-anchor': 'end', 'font-size': 10.5, fill: 'var(--sub)' }, v + (unit || ''));
      }
      return o + body;
    };
    const bw = Math.max(1.5, PW / NB - 3);
    // 1. 요청 수
    const c1max = Math.max(4, ...bins.map((b) => b.length));
    let b1 = '';
    bins.forEach((b, i) => {
      let y = ys[0] + H;
      for (const [k, c] of [['short', 'var(--limed)'], ['long', 'var(--orgd)']]) {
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
    const b2 = areaOf(ws, 1, c2max, 'var(--limed)') + areaOf(wl, 1, c2max, 'var(--orgd)');
    // 3. 실행 중 (지표가 있으면 실행 중 수와 상한, 없으면 답변 생성 중인 수)
    let b3, c3max, title3, sub3;
    const series = run.series || [];
    if (series.length > 1) {
      const cap = Math.max(...series.map((s) => s.cap));
      c3max = Math.max(cap * 1.2, ...series.map((s) => s.active), 4);
      const d = series.filter((s) => s.t / 1000 <= tmax).map((s, k) => (k ? 'L' : 'M') + X(s.t / 1000).toFixed(1) + ' ' + (ys[2] + H - (s.active / c3max) * H).toFixed(1)).join(' ');
      const yc = ys[2] + H - (cap / c3max) * H;
      b3 = el('path', { d, fill: 'none', stroke: 'var(--ink)', 'stroke-width': 2.4 })
        + (cap > 0 ? el('line', { x1: L, x2: W - R, y1: yc, y2: yc, stroke: 'var(--brick)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }) + el('text', { x: W - R - 4, y: yc - 6, 'text-anchor': 'end', 'font-size': 11, 'font-weight': 700, fill: 'var(--brick)' }, '상한 ' + cap) : '');
      title3 = '실행 중'; sub3 = 'lease 수';
    } else {
      const gen = Array.from({ length: NB + 1 }, (_, i) => traces.filter((t) => t.relayedAt > 0 && t.relayedAt <= at(i) && !(t.doneAt > 0 && t.doneAt <= at(i))).length);
      c3max = Math.max(4, ...gen);
      b3 = areaOf(gen, 2, c3max, 'var(--ink)');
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
      const parts = p.has ? p.segs.map((v, k) => [v || 0, `var(--s${k + 1})`]) : [[p.total, 'var(--s1)']];
      for (const [v, c] of parts) {
        const h = (v / 1000 / c4max) * H;
        b4 += el('rect', { x: (X(i * step) + 1.5).toFixed(1), y: (y - h).toFixed(1), width: bw.toFixed(1), height: Math.max(h, .6).toFixed(1), fill: c }); y -= h;
      }
    });
    const ysl = ys[3] + H - (line / c4max) * H;
    b4 += el('line', { x1: L, x2: W - R, y1: ysl, y2: ysl, stroke: 'var(--brick)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }) + el('text', { x: L + 6, y: ysl - 6, 'font-size': 11, 'font-weight': 700, fill: 'var(--brick)' }, `합격선 ${line}초`);

    let o = '';
    for (const v of Q.ticks(tmax, 8)) {
      o += el('line', { x1: X(v), x2: X(v), y1: 4, y2: TH - 26, stroke: grid }) + el('text', { x: X(v), y: TH - 6, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--sub)' }, v + 's');
    }
    if (this.sel) o += el('rect', { x: X(this.sel[0]), y: 2, width: Math.max(2, X(this.sel[1]) - X(this.sel[0])), height: TH - 30, rx: 6, fill: 'var(--limed)', 'fill-opacity': .12, stroke: 'var(--limed)', 'stroke-opacity': .9, 'stroke-dasharray': '5 4' });
    const statName = { p50: 'P50', p95: 'P95', max: '최대' }[this.f.stat];
    o += lane(0, qas2 ? '보낸 요청' : '첫 토큰 수신', `건 / ${step}초`, c1max, b1)
      + lane(1, '첫 토큰 대기', '요청 수', c2max, b2)
      + lane(2, title3, sub3, c3max, b3)
      + lane(3, '요소별 소요', `${statName} · 초`, c4max, b4, 's');
    if (this.cursorT != null) o += el('line', { x1: X(this.cursorT), x2: X(this.cursorT), y1: 2, y2: TH - 28, stroke: 'var(--ink)', 'stroke-width': 1.5 });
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

  /** 점 그래프. QAS 1은 종류마다 합격선이 달라서(30초 · 180초) 세로를 "합격선 대비 %"로 맞춘다. */
  renderScatter(list) {
    const Q = this.Q, el = Q.el, run = this.run, qas2 = run.mode === 'qas2';
    const yOf = (t) => (qas2 ? Q.segs(t).total / 1000 : Q.segs(t).total / Q.limitOf(t, 'qas1') * 100);
    const pts = list.filter((t) => t.relayedAt > 0).map((t) => ({ id: t.requestId, x: qas2 ? (t.createdAt - run.startedAt) / 1000 : t.initialPosition, y: yOf(t), long: Q.kind(t) === 'long', over: !!t.failed || Q.segs(t).total > Q.limitOf(t, run.mode) }));
    this.$('scatter-title').textContent = qas2 ? '보낸 시각 × 첫 토큰' : '대기 순번 × 첫 토큰 (합격선 대비)';
    const W = 420, H = 300, l = 44, r = 8, t = 20, b = 26, pw = W - l - r, ph = H - t - b;
    const line = qas2 ? Q.slo.qas2.ttftMs / 1000 : 100, unit = qas2 ? 's' : '%';
    const ymax = Math.max(line * 1.25, ...pts.map((p) => p.y * 1.06)), xmax = Math.max(qas2 ? 30 : 50, ...pts.map((p) => p.x * 1.02));
    const X = (v) => l + (v / xmax) * pw, Y = (v) => t + ph - (Math.min(v, ymax) / ymax) * ph;
    let o = '';
    for (const v of Q.ticks(ymax, 4)) o += el('line', { x1: l, x2: W - r, y1: Y(v), y2: Y(v), stroke: 'var(--trk)' }) + el('text', { x: l - 6, y: Y(v) + 4, 'text-anchor': 'end', 'font-size': 10.5, fill: 'var(--sub)' }, v + unit);
    for (const v of Q.ticks(xmax, 4)) o += el('text', { x: X(v), y: H - 8, 'text-anchor': 'middle', 'font-size': 10.5, fill: 'var(--sub)' }, qas2 ? v + 's' : v);
    for (const p of pts) {
      const on = p.id === this.picked;
      o += el('circle', { cx: X(p.x).toFixed(1), cy: Y(p.y).toFixed(1), r: on ? 6 : p.over ? 3.6 : 2.8, 'data-id': p.id, fill: p.over ? 'var(--brick)' : p.long ? 'var(--orgd)' : 'var(--limed)', 'fill-opacity': .85, stroke: on ? 'var(--ink)' : null, 'stroke-width': on ? 2 : null, style: 'cursor:pointer' });
    }
    o += el('line', { x1: l, x2: W - r, y1: Y(line), y2: Y(line), stroke: 'var(--brick)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' })
      + el('text', { x: l + 6, y: Y(line) - 6, 'font-size': 11, 'font-weight': 700, fill: 'var(--brick)' }, qas2 ? '합격선 3초' : '합격선 (짧은 질문 30초 · 긴 입력 180초)');
    const box = this.$('scatter');
    box.innerHTML = pts.length ? el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '요청별 첫 토큰 시간' }, o) : '<div class="empty">조건에 맞는 요청이 없습니다</div>';
    box.onclick = (e) => { const id = e.target.getAttribute && e.target.getAttribute('data-id'); if (id) { this.picked = id; this.$('list').open = true; this.render(); } };
  }

  /** 요소별 소요 시간: 요청이 지나가는 요소 순서대로, 종류별로 한 줄씩. QAS 1은 그 아래에 긴 입력 순번 안내와 합격선. */
  renderDist(list) {
    const Q = this.Q, run = this.run, stat = this.f.stat, statName = { p50: 'P50', p95: 'P95', max: '최대' }[stat];
    const got = list.filter((t) => t.relayedAt > 0);
    const sec = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(ms < 10000 ? 2 : 1) + '초');
    const kinds = [['short', '짧은 질문'], ['long', '긴 입력']].map(([k, name]) => {
      const of = got.filter((t) => Q.kind(t) === k);
      return { k, name, n: of.length, segs: Q.segKeys.map((key) => Q.stat(of.map((t) => Q.segs(t)[key]), stat)), total: Q.stat(of.map((t) => Q.segs(t).total), stat),
        limit: run.mode === 'qas2' ? Q.slo.qas2.ttftMs : k === 'long' ? Q.slo.qas1.longMs : Q.slo.qas1.shortMs };
    }).filter((r) => r.n);
    const scale = Math.max(1, ...kinds.map((r) => Math.max(r.total || 0, r.segs.reduce((a, v) => a + (v || 0), 0))));
    const chips = ['이용자', ...Q.segNames, '이용자'].map((n, i) => (i === 0 || i === 5 ? `<span class="who">${n}</span>` : `<span class="el"><i style="background:var(--s${i})"></i>${n}</span>`)).join('<span class="ar">→</span>');
    const bar = (parts, sc) => parts.map(([v, color]) => `<i style="flex:${Math.max(0, (v || 0) / sc).toFixed(4)} 1 0;background:${color}"></i>`).join('')
      + `<i style="flex:${Math.max(0, 1 - parts.reduce((a, p) => a + (p[0] || 0), 0) / sc).toFixed(4)} 1 0;background:transparent;min-width:0"></i>`;
    const leg = (parts) => parts.map(([v, color, name]) => `<span><i style="background:${color}"></i>${name} ${sec(v)}</span>`).join('');
    const rows = kinds.map((r) => {
      const parts = r.segs.map((v, i) => [v, `var(--s${i + 1})`, '①②③④'[i]]), has = r.segs.some((v) => v != null);
      return `<div class="el-row"><div class="k"><b>${r.name}</b><span>${r.n}건</span></div>
        <div>${has ? `<div class="ebar">${bar(parts, scale)}</div><div class="eleg">${leg(parts)}</div>` : '<div class="none">이 기록에는 구간별 시각이 없습니다 (부하 생성기 CSV는 전체 시간만 있음)</div>'}</div>
        <div class="t"><b class="${r.total > r.limit ? 'bad' : ''}">${sec(r.total)}</b><span>전체 ${statName} · 합격선 ${r.limit / 1000}초</span></div></div>`;
    }).join('');
    // 긴 입력 순번 안내: Front Gateway에 닿기 전(부하 생성기 값 - 서버 값) + 큐 적재까지 + 복제 확인·순번 응답까지
    let ackRow = '';
    const longs = run.traces.filter((t) => Q.kind(t) === 'long'), lim = Q.slo.qas1.ackMs;
    const server = longs.map((t) => Q.segs(t).ack).filter((v) => v != null);
    if (run.mode === 'qas1' && server.length) {
      const csv = run.source === 'loadtest-csv', hatch = 'repeating-linear-gradient(135deg,#8f8972 0 3px,#d8d2bd 3px 6px)';
      const client = run.official ? run.official.traces.filter((t) => Q.kind(t) === 'long').map((t) => Q.segs(t).ack).filter((v) => v != null) : csv ? server : null;
      const pS = Q.stat(server, stat), pC = client ? Q.stat(client, stat) : null, total = pC != null ? pC : pS;
      const admit = Q.stat(longs.map((t) => Q.segs(t).s1), stat);
      const reply = Q.stat(longs.map((t) => (t.ackAt > 0 && t.enqueuedAt > 0 ? Math.max(0, t.ackAt - t.enqueuedAt) : null)), stat);
      const parts = csv ? [[total, 'var(--s1)', '보낸 순간 → 순번 안내']]
        : [...(run.official ? [[Math.max(0, pC - pS), hatch, '이용자 → Front Gateway']] : []),
          [admit, 'var(--s1)', 'Front Gateway → Queue Broker 적재'], [reply, 'var(--s2)', '복제 확인 → 순번 응답']];
      const sc = Math.max(lim * 1.25, total * 1.05, parts.reduce((a, p) => a + (p[0] || 0), 0) * 1.05);
      ackRow = `<div class="el-row"><div class="k"><b>긴 입력 순번 안내</b><span>${longs.length}건</span></div>
        <div><div class="ebar ack">${bar(parts, sc)}<em style="left:${(lim / sc * 100).toFixed(2)}%"><span>합격선 ${lim / 1000}초</span></em></div><div class="eleg">${leg(parts)}</div></div>
        <div class="t"><b class="${total > lim ? 'bad' : ''}">${sec(total)}</b><span>전체 ${statName} · 합격선 ${lim / 1000}초</span></div></div>`;
    }
    this.$('dist-note').textContent = `${statName} · 서버에서 잰 값 · 조각을 더해도 전체 ${statName}와 같지는 않다`;
    this.$('dist').innerHTML = `<div class="el-flow">${chips}</div>${rows || '<div class="empty">첫 토큰을 받은 요청이 없습니다</div>'}${ackRow}`;
  }

  renderTable(list) {
    const Q = this.Q, run = this.run;
    const val = { id: (t) => t.requestId, kind: (t) => Q.kind(t), tok: (t) => t.inputTokens, pos: (t) => t.initialPosition, total: (t) => Q.segs(t).total, ack: (t) => Q.segs(t).ack, s2: (t) => Q.segs(t).s2, worker: (t) => t.workerId || '' };
    const get = val[this.sort.key];
    const sorted = [...list].sort((a, b) => {
      const x = get(a), y = get(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * this.sort.dir;
    });
    const scale = Math.max(1, ...list.map((t) => Q.segs(t).total || 0));
    const head = [['id', '요청'], ['kind', '종류'], ['tok', '입력 tok'], ['pos', '대기 순번'], ['ack', '순번 안내'], ['total', '첫 토큰'], [null, '요소별 ① ② ③ ④'], ['s2', '② Queue Broker 대기'], ['worker', '워커']]
      .map(([k, label]) => `<th${k ? ` data-sort="${k}"` : ''}>${label}${k === this.sort.key ? (this.sort.dir < 0 ? ' ▼' : ' ▲') : ''}</th>`).join('');
    const body = sorted.slice(0, this.rows).map((t) => {
      const s = Q.segs(t), over = Q.over(t, run.mode, run.endedAt);
      const wf = s.s2 != null
        ? Q.segKeys.map((k, i) => `<i style="width:${((s[k] || 0) / scale * 100).toFixed(2)}%;background:var(--s${i + 1})"></i>`).join('')
        : `<i style="width:${((s.total || 0) / scale * 100).toFixed(2)}%;background:var(--s1)"></i>`;
      return `<tr data-id="${Q.esc(t.requestId)}" class="${t.requestId === this.picked ? 'sel' : ''}"><td>${Q.esc(t.requestId.slice(0, 8))}</td>
        <td style="font-family:var(--sans)">${Q.kind(t) === 'long' ? '긴 입력' : '짧은 질문'}</td><td>${t.inputTokens}</td><td>${t.initialPosition}</td><td class="${run.mode === 'qas1' && Q.kind(t) === 'long' && s.ack > Q.slo.qas1.ackMs ? 'bad' : ''}">${Q.sec(s.ack)}</td>
        <td class="${over ? 'bad' : ''}" style="font-weight:700">${t.failed ? '실패' : s.total == null ? '대기 중' : Q.sec(s.total)}</td>
        <td style="width:40%"><div class="wf">${wf}</div></td><td>${Q.sec(s.s2)}</td><td>${Q.esc(t.workerId || '—')}</td></tr>`;
    }).join('');
    this.$('list-note').textContent = `${list.length}건 · 눌러서 펼치기 / 접기`;
    this.$('table-note').textContent = `${list.length}건${this.sel || this.f.over || this.f.crit || this.f.kind !== 'all' ? ' (걸러 봄)' : ''} 중 ${Math.min(this.rows, list.length)}건 · 열 이름을 눌러 정렬`;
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
      .map(([n, who, at]) => `<dt>${n}</dt><dd style="text-align:left;color:var(--sub)">${Q.esc(who)}</dd><dd>${off(at)}</dd>`).join('');
    const wf = s.s2 != null ? Q.segKeys.map((k, i) => `<i style="width:${((s[k] || 0) / total * 100).toFixed(2)}%;background:var(--d${i + 1})"></i>`).join('') : '<i style="width:100%;background:var(--s1)"></i>';
    const real = /^[0-9a-f-]{20,}$/i.test(t.requestId);
    box.innerHTML = `<div class="row" style="justify-content:space-between;align-items:baseline"><b style="font-size:16px">${Q.kind(t) === 'long' ? '긴 입력' : '짧은 질문'} · ${t.inputTokens} tok</b>
        <span class="mono" style="font-size:11.5px;color:var(--sub)">대기 순번 ${t.initialPosition} · 첫 토큰 ${Q.sec(s.total)}${t.engine ? ' · ' + Q.esc(t.engine) : ''}</span></div>
      <div class="wf">${wf}</div>
      <div class="mono" style="font-size:12px;color:var(--sub)">${s.s2 != null ? Q.segKeys.map((k, i) => `${Q.segNames[i]} ${Q.sec(s[k])}`).join(' · ') : '이 기록에는 구간별 시각이 없습니다 (부하 생성기 CSV)'}</div>
      <dl>${rows}</dl>
      ${real ? `<div class="mono" style="font-size:11.5px;color:var(--sub)">서버 로그에서 이 요청 찾기 (서버에서 실행)</div><code>docker compose logs --no-color | grep ${Q.esc(t.requestId)}</code>` : ''}`;
  }
}

window.addEventListener('DOMContentLoaded', () => new QasAnalysis(document));
