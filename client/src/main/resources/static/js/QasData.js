/**
 * QasData: QAS 검증 화면(실시간 QasMonitor, 분석 QasAnalysis)이 함께 쓰는 자료 처리.
 * - Front Gateway의 요청별 구간 기록(TraceResponse)과 Monitoring 지표를 읽는다.
 * - 구간: ① 접수 = enqueuedAt - createdAt, ② 대기열 대기 = pulledAt - enqueuedAt,
 *         ③ 워커 처리 = firstTokenAt - pulledAt, ④ 전달 = relayedAt - firstTokenAt, 전체 = relayedAt - createdAt
 * - 합격선 판정, 통계, 시험 기록(브라우저 저장·파일 내려받기·불러오기)을 맡는다.
 */
(function () {
  const cfg = window.LLM_CONFIG;

  const Q = {
    /** 이 토큰 수 이상이면 긴 입력으로 본다 (broker 유형별 인출의 기준과 같은 값). */
    longTokens: cfg.longThresholdTokens || 2000,
    slo: {
      qas1: { shortMs: 30000, longMs: 180000, ackMs: 1000, overPct: 0.1 },
      qas2: { ttftMs: 3000, withinPct: 95, warmupSec: 20 },
    },
    segNames: ['① 접수', '② 대기열 대기', '③ 워커 처리', '④ 전달'],
    segKeys: ['s1', 's2', 's3', 's4'],

    kind(t) { return t.inputTokens >= Q.longTokens ? 'long' : 'short'; },

    /** 구간 시간(ms). 아직 지나지 않았거나 기록이 없는 구간은 null. 서버 간 시계 차로 음수가 나오면 0으로 본다. */
    segs(t) {
      const d = (a, b) => (a > 0 && b > 0 ? Math.max(0, a - b) : null);
      return {
        s1: d(t.enqueuedAt, t.createdAt), s2: d(t.pulledAt, t.enqueuedAt),
        s3: d(t.firstTokenAt, t.pulledAt), s4: d(t.relayedAt, t.firstTokenAt),
        total: d(t.relayedAt, t.createdAt), ack: d(t.ackAt, t.createdAt),
      };
    },

    /** 이 요청이 합격선을 넘겼는가. 첫 토큰을 아직 못 받은 요청은 지금까지 기다린 시간으로 본다. */
    over(t, mode, now) {
      if (t.failed) return true;
      const s = Q.segs(t);
      const waited = s.total != null ? s.total : Math.max(0, (now || t.doneAt || t.updatedAt || t.createdAt) - t.createdAt);
      if (mode === 'qas2') return waited > Q.slo.qas2.ttftMs;
      const long = Q.kind(t) === 'long';
      if (waited > (long ? Q.slo.qas1.longMs : Q.slo.qas1.shortMs)) return true;
      return long && s.ack != null && s.ack > Q.slo.qas1.ackMs;
    },

    pq(values, q) {
      const a = values.filter((v) => v != null).sort((x, y) => x - y);
      if (!a.length) return null;
      return a[Math.min(a.length - 1, Math.max(0, Math.ceil(q * a.length) - 1))];
    },
    stat(values, which) {
      if (which === 'max') { const a = values.filter((v) => v != null); return a.length ? Math.max(...a) : null; }
      return Q.pq(values, which === 'p50' ? 0.5 : 0.95);
    },
    sec(ms, digits) {
      if (ms == null) return '—';
      return (ms / 1000).toFixed(digits == null ? (ms < 10000 ? 2 : 1) : digits) + 's';
    },
    esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); },

    /** QAS 2 워밍업 길이(초): 부하 생성기의 --warmup-sec와 같게 둔다. 화면에서 바꾸면 브라우저에 기억한다. */
    warmupSec() {
      const v = Number(localStorage.getItem('qas.warmup'));
      return Number.isFinite(v) && v >= 0 && localStorage.getItem('qas.warmup') != null ? v : Q.slo.qas2.warmupSec;
    },

    /** 요약 통계. QAS 2는 시작 후 warmupSec 안에 보낸 요청을 판정에서 뺀다. */
    summary(traces, mode, now, runStart, warmupSec) {
      const warm = mode === 'qas2' ? (warmupSec == null ? Q.warmupSec() : warmupSec) * 1000 : 0;
      const judged = traces.filter((t) => t.createdAt - runStart >= warm);
      const of = (k) => judged.filter((t) => Q.kind(t) === k);
      const tot = (list) => list.map((t) => Q.segs(t).total);
      const overs = judged.filter((t) => Q.over(t, mode, now));
      const got = judged.filter((t) => t.relayedAt > 0);
      const within = got.filter((t) => Q.segs(t).total <= Q.slo.qas2.ttftMs).length;
      const span = judged.length ? (Math.max(...judged.map((t) => t.relayedAt || t.createdAt)) - Math.min(...judged.map((t) => t.createdAt))) / 1000 : 0;
      return {
        n: traces.length, judged: judged.length, received: traces.filter((t) => t.relayedAt > 0).length,
        short: of('short').length, long: of('long').length,
        shortAll: traces.filter((t) => Q.kind(t) === 'short').length, longAll: traces.filter((t) => Q.kind(t) === 'long').length,
        warmupSec: warm / 1000,
        over: overs.length, overShort: overs.filter((t) => Q.kind(t) === 'short').length,
        overPct: judged.length ? (overs.length / judged.length) * 100 : 0,
        withinPct: judged.length ? (within / judged.length) * 100 : 0,
        shortP50: Q.pq(tot(of('short')), 0.5), shortP95: Q.pq(tot(of('short')), 0.95), shortMax: Q.stat(tot(of('short')), 'max'),
        longP50: Q.pq(tot(of('long')), 0.5), longP95: Q.pq(tot(of('long')), 0.95), longMax: Q.stat(tot(of('long')), 'max'),
        allP95: Q.pq(tot(judged), 0.95),
        ackLongP95: Q.pq(of('long').map((t) => Q.segs(t).ack), 0.95),
        failed: judged.filter((t) => t.failed).length,
        throughput: span > 0 ? got.length / span : 0,
        engines: [...new Set(traces.map((t) => t.engine).filter(Boolean))],
        workers: [...new Set(traces.map((t) => t.workerId).filter(Boolean))].sort(),
      };
    },

    // ---------- 서버에서 읽기 ----------
    async getJson(url) {
      try { const r = await fetch(url); return r.ok ? await r.json() : null; } catch (_) { return null; }
    },
    traces(updatedAfter) { return Q.getJson(`${cfg.frontGatewayUrl}/api/front-gateway/traces?updatedAfter=${updatedAfter || 0}`); },
    async metrics() {
      const list = await Q.getJson(`${cfg.monitoringUrl}/api/monitoring/metrics`);
      if (!list) return null;
      const m = {};
      for (const x of list) m[x.name] = x.value;
      return m;
    },
    swapStatus() { return Q.getJson(`${cfg.modelManagerUrl}/api/model-manager/swaps/status`); },

    /** 지표에서 시험 때 적용된 설정을 뽑는다. */
    settingsOf(m, swap, traces) {
      const engines = [...new Set((traces || []).map((t) => t.engine).filter(Boolean))];
      return {
        typedPull: m ? m['queue.typed-pull'] === 1 : null,
        cap: m ? m['queue.concurrency-cap'] : null,
        workers: m ? m['workers.responding'] : null,
        stage: swap ? swap.activeStage : null,
        engine: engines.length ? engines.join('+') : null,
      };
    },

    // ---------- 시험 기록 ----------
    runs() { try { return JSON.parse(localStorage.getItem('qas.runs') || '[]'); } catch (_) { return []; } },
    loadRun(id) { try { return JSON.parse(localStorage.getItem('qas.run.' + id)); } catch (_) { return null; } },
    /** 브라우저에 저장한다. 공간이 모자라면 오래된 기록부터 지운다. */
    saveRun(run) {
      let index = Q.runs().filter((r) => r.id !== run.id);
      index.unshift({ id: run.id, name: run.name, mode: run.mode, startedAt: run.startedAt, n: run.traces.length, headline: run.headline });
      for (;;) {
        try {
          localStorage.setItem('qas.run.' + run.id, JSON.stringify(run));
          localStorage.setItem('qas.runs', JSON.stringify(index));
          return true;
        } catch (_) {
          const old = index.pop();
          if (!old || old.id === run.id) return false;
          try { localStorage.removeItem('qas.run.' + old.id); } catch (__) { return false; }
        }
      }
    },
    deleteRun(id) {
      try {
        localStorage.removeItem('qas.run.' + id);
        localStorage.setItem('qas.runs', JSON.stringify(Q.runs().filter((r) => r.id !== id)));
      } catch (_) { /* 저장소를 못 쓰면 지울 것도 없다 */ }
    },
    download(name, text, type) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: type || 'application/json' }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    },
    /** 요청별 기록을 CSV로 (엑셀에서 열어 직접 계산해 볼 수 있게). 시간은 ms. */
    toCsv(run) {
      const head = 'requestId,kind,inputTokens,sentAtMs,initialPosition,ackMs,s1AdmitMs,s2QueueMs,s3WorkerMs,s4RelayMs,firstTokenMs,doneMs,workerId,engine,failed,overSlo';
      const rows = run.traces.map((t) => {
        const s = Q.segs(t), v = (x) => (x == null ? '' : Math.round(x));
        return [t.requestId, Q.kind(t), t.inputTokens, t.createdAt - run.startedAt, t.initialPosition, v(s.ack), v(s.s1), v(s.s2), v(s.s3), v(s.s4),
          v(s.total), t.doneAt > 0 ? t.doneAt - t.createdAt : '', t.workerId || '', t.engine || '', t.failed, Q.over(t, run.mode, run.endedAt)].join(',');
      });
      return [head, ...rows].join('\n');
    },
    /** 파일 내용을 시험 기록으로 읽는다: 이 화면이 내려받은 JSON, 또는 부하 생성기(LoadTest --csv)의 CSV. */
    parseFile(name, text) {
      const trimmed = text.trim();
      if (trimmed.startsWith('{')) {
        const run = JSON.parse(trimmed);
        if (!Array.isArray(run.traces)) throw new Error('시험 기록 파일이 아닙니다 (traces 없음)');
        return run;
      }
      const lines = trimmed.split(/\r?\n/);
      const h = lines[0].split(',');
      const col = (n) => h.indexOf(n);
      const need = ['kind', 'sentAtMs', 'firstTokenMs'];
      if (need.some((n) => col(n) < 0)) throw new Error('열 이름이 맞지 않습니다. LoadTest의 --csv 파일인지 확인하세요');
      const base = 1000;   // 0은 "기록 없음"이라 시각을 0에서 띄운다
      const num = (c, n) => (col(n) < 0 || c[col(n)] === '' ? -1 : Number(c[col(n)]));
      const traces = lines.slice(1).map((line) => {
        const c = line.split(',');
        const sent = base + num(c, 'sentAtMs'), ft = num(c, 'firstTokenMs'), pos = num(c, 'positionMs'), done = num(c, 'doneMs');
        const kind = c[col('kind')];
        let tokens = num(c, 'inputTokens');
        if (tokens < 0) tokens = kind === 'short' ? 300 : 4000;
        if (kind !== 'short' && tokens < Q.longTokens) tokens = Q.longTokens;
        return {
          requestId: 'Q' + c[col('index')], versionTag: null, inputTokens: tokens, createdAt: sent,
          ackAt: pos >= 0 ? sent + pos : 0, initialPosition: Math.max(0, num(c, 'initialPosition')),
          enqueuedAt: 0, pulledAt: 0, firstTokenAt: 0, relayedAt: ft >= 0 ? sent + ft : 0,
          doneAt: done >= 0 ? sent + done : 0, workerId: null, engine: null,
          failed: col('failed') >= 0 && c[col('failed')] === 'true', updatedAt: 0,
        };
      });
      const starts = traces.map((t) => t.createdAt);
      const burst = Math.max(...starts) - Math.min(...starts) < 3000;
      const run = {
        v: 1, id: 'csv-' + Date.now(), name: name.replace(/\.csv$/i, ''), mode: burst ? 'qas1' : 'qas2',
        startedAt: Math.min(...starts), endedAt: Math.max(...traces.map((t) => t.doneAt || t.relayedAt || t.createdAt)),
        settings: {}, traces, series: [], source: 'loadtest-csv',
      };
      return run;
    },
    headline(run) {
      const s = Q.summary(run.traces, run.mode, run.endedAt, run.startedAt, run.warmupSec);
      return run.mode === 'qas2' ? `3초 이내 ${s.withinPct.toFixed(1)}%` : `초과 ${s.overPct.toFixed(1)}%`;
    },

    // ---------- SVG ----------
    el(tag, attrs, inner) {
      let s = '<' + tag;
      for (const k in attrs) if (attrs[k] != null) s += ` ${k}="${attrs[k]}"`;
      return inner == null ? s + '/>' : s + '>' + inner + '</' + tag + '>';
    },
    /** 보기 좋은 눈금 값. */
    ticks(max, count) {
      if (!(max > 0)) return [0];
      const raw = max / (count || 4), pow = Math.pow(10, Math.floor(Math.log10(raw)));
      const step = [1, 2, 2.5, 5, 10].map((x) => x * pow).find((x) => x >= raw);
      const out = [];
      for (let v = 0; v <= max + 1e-9; v += step) out.push(Math.round(v * 1000) / 1000);
      return out;
    },
  };

  window.QAS = Q;
})();
