/**
 * 답변 월 (시연 도구, EA 화면 아님): 타일마다 서로 다른 질문을 보내고, 순번 안내 → 첫 토큰 → 답변이
 * 동시에 흘러나오는 모습을 보여 준다. 답이 끝나면 잠시 뒤 다음 질문을 보낸다. 업무 판단은 하지 않는다.
 *
 * 세 가지로 돈다.
 * - 시작(화면의 단추, 기본): 서버에 아무것도 보내지 않는 연출이다. WallShow.js에 넣어 둔 질문과 답을 타일마다 흘려 보여 준다.
 *   부하 생성기로 측정하는 동안 측정에 영향을 주지 않고 답이 동시에 흘러나오는 모습을 보이려는 것이다.
 *   측정값처럼 보일 숫자(첫 토큰 시간, 요청 ID)는 지어내지 않고 비워 둔다.
 * - 보기(wall.html?watch): 부하 생성기가 결과 폴더에 적는 loadtest-live.json(진행 중인 요청 24건)을 읽어 보여 준다. 서버에 보내지 않는다.
 * - 직접 보내기(wall.html?start): 타일마다 이 화면이 직접 질문을 보낸다. 부하 생성기와 같이 켜면 측정이 흔들린다.
 */
const WALL_QUESTIONS = [
  '대한민국의 수도는 어디이고, 그 도시의 특징을 두 문장으로 알려줘.',
  '사과와 배의 차이를 세 가지로 정리해줘.',
  '17 곱하기 23은 얼마야? 계산 과정도 보여줘.',
  '좋은 아침 습관 세 가지를 추천해줘.',
  '파이썬과 자바의 차이를 짧게 설명해줘.',
  '고양이가 상자를 좋아하는 이유를 설명해줘.',
  '비가 오는 날 실내에서 할 수 있는 활동 다섯 가지를 알려줘.',
  '광합성을 초등학생에게 설명하듯 말해줘.',
  '소프트웨어 아키텍처에서 품질 속성이 무엇인지 설명해줘.',
  '큐(queue)와 스택(stack)의 차이를 예시와 함께 알려줘.',
  '지구에서 달까지의 거리는 대략 얼마야?',
  '시험 전날 효과적으로 복습하는 방법을 알려줘.',
  '김치찌개를 맛있게 끓이는 요령을 세 가지 알려줘.',
  'HTTP와 HTTPS의 차이를 한 문단으로 설명해줘.',
  '봄, 여름, 가을, 겨울을 각각 한 단어로 표현해줘.',
  '1부터 10까지 더하면 얼마야?',
  '운동을 꾸준히 하는 팁을 알려줘.',
  '로드 밸런서가 하는 일을 쉽게 설명해줘.',
  '바다가 파란 이유를 설명해줘.',
  '영어 공부를 시작하는 사람에게 조언 한마디 해줘.',
  '캐시(cache)가 무엇인지 비유를 들어 설명해줘.',
  '여행 짐을 쌀 때 빠뜨리기 쉬운 물건을 알려줘.',
  '"감사합니다"를 영어, 일본어, 중국어로 알려줘.',
  '좋은 팀 프로젝트 회의를 위한 규칙 세 가지를 제안해줘.',
  '컴퓨터의 CPU와 GPU는 어떻게 다른지 설명해줘.',
  '하루에 물을 얼마나 마시는 게 좋은지 알려줘.',
  '짧은 응원 메시지를 하나 써줘.',
  '장애 복구 시간(RTO)이 무엇인지 설명해줘.',
  '책을 빨리 읽는 방법이 있을까?',
  '3, 5, 8, 13 다음 숫자는 무엇이고 왜 그런지 알려줘.',
  '가을에 가볼 만한 국내 여행지를 세 곳 추천해줘.',
  '대기열(queue)에서 순번을 안내하는 것이 왜 중요한지 설명해줘.',
];

/** 보고서의 긴 입력(약 4,000토큰): 대화 누적·문서 붙여넣기를 흉내 낸 본문 */
const WALL_LONG = '다음은 지난 회의 기록입니다. 서비스 이용자가 늘면서 응답 지연과 대기열 관리가 중요해졌고, '
  .repeat(90) + '\n위 기록을 세 문장으로 요약해줘.';

class AnswerTile {
  constructor(wall, index, baseUrl) {
    this.wall = wall;
    this.index = index;
    this.el = document.createElement('article');
    this.el.className = 'tile';
    this.el.innerHTML = '<header><b class="q"></b><span class="st"></span></header><div class="a"></div><footer class="m"></footer>';
    this.q = this.el.querySelector('.q');
    this.st = this.el.querySelector('.st');
    this.a = this.el.querySelector('.a');
    this.m = this.el.querySelector('.m');
    this.host = new URL(baseUrl).host;
    this.sse = new SseClient(baseUrl, (e) => this.onEvent(e));
    this.round = 0;
  }

  async run() {
    while (this.wall.running) {
      const long = this.wall.mixLong.checked && Math.random() < 0.2;
      const question = long ? WALL_LONG : WALL_QUESTIONS[(this.index * 7 + this.round++) % WALL_QUESTIONS.length];
      await this.ask(question, long);
      if (this.wall.running) await new Promise((r) => setTimeout(r, 1500));
    }
  }

  async ask(question, long) {
    this.q.textContent = long ? `[긴 입력 약 4,000토큰] ${question.slice(-16)}` : question;
    this.a.textContent = '';
    this.el.dataset.kind = 'pending';
    this.setStatus('접수 중');
    this.started = performance.now();
    this.first = null;
    this.tokens = 0;
    this.requestId = '';
    this.closed = false;
    this.wall.change('running', +1);
    try {
      await this.sse.open(question);
      if (!this.closed) this.end('연결 닫힘', 'failed');
    } catch (e) {
      if (!this.closed) this.end('연결 실패', 'failed');
    }
  }

  onEvent(event) {
    if (event.name === 'position') {
      this.setStatus(`대기 ${event.data.position}번째`);
    } else if (event.name === 'token') {
      const c = event.data;
      if (this.first === null) {
        this.first = performance.now() - this.started;
        this.requestId = c.requestId.slice(0, 8);
        this.el.dataset.kind = 'streaming';
        this.setStatus('생성 중');
        this.wall.recordFirst(this.first);
      }
      this.tokens += 1;
      this.a.textContent += c.token;
      this.a.scrollTop = this.a.scrollHeight;
      this.meta();
      if (c.isLast) this.end('완료', 'done');
    } else if (event.name === 'failure') {
      this.a.textContent = event.data.message || '요청을 처리하지 못했습니다.';
      this.end('실패', 'failed');
    }
  }

  end(text, kind) {
    if (this.closed) return;
    this.closed = true;
    this.sse.close();
    this.el.dataset.kind = kind;
    this.setStatus(text);
    this.meta();
    this.wall.change('running', -1);
    if (kind !== 'stopped') this.wall.change(kind === 'done' ? 'done' : 'failed', +1);
  }

  meta() {
    const first = this.first === null ? '–' : `${(this.first / 1000).toFixed(2)}초`;
    this.m.textContent = `#${this.index + 1} · ${this.host} · 요청 ${this.requestId || '–'} · 첫 토큰 ${first} · 토큰 ${this.tokens}`;
  }

  setStatus(text) {
    this.st.textContent = text;
  }
}

/** 보기 타일: 부하 생성기가 적어 준 요청 한 건의 상태를 그대로 보여 준다. 글자는 1초 사이에 이어서 나오게 풀어 쓴다. */
class ViewTile {
  constructor(index) {
    this.index = index;
    this.el = document.createElement('article');
    this.el.className = 'tile';
    this.el.innerHTML = '<header><b class="q"></b><span class="st"></span></header><div class="a"></div><footer class="m"></footer>';
    this.q = this.el.querySelector('.q');
    this.st = this.el.querySelector('.st');
    this.a = this.el.querySelector('.a');
    this.m = this.el.querySelector('.m');
    this.key = null;
    this.target = '';
    this.shown = 0;
    this.el.dataset.kind = 'pending';
    this.st.textContent = '빈 칸';
  }

  /** 1초마다 새 상태를 받는다. */
  update(item) {
    if (!item) return;
    if (item.index !== this.key) {
      this.key = item.index; this.target = ''; this.shown = 0; this.a.textContent = '';
      const kind = item.kind === 'short' ? '짧은 질문' : '긴 입력';
      this.q.textContent = `${item.label || '#' + item.index} · ${kind} ${item.inputTokens.toLocaleString()}토큰`;
    }
    this.target = item.answer || '';
    this.state = item.state;
    this.el.dataset.kind = { waiting: 'pending', streaming: 'streaming', done: 'done', failed: 'failed' }[item.state] || 'pending';
    this.st.textContent = item.state === 'waiting' ? (item.position > 0 ? `대기 ${item.position}번째` : '접수 중')
      : item.state === 'streaming' ? '생성 중' : item.state === 'done' ? '완료' : '실패';
    const first = item.firstTokenMs >= 0 ? `${(item.firstTokenMs / 1000).toFixed(2)}초` : '–';
    this.m.textContent = `#${this.index + 1} · 부하 생성기 요청 ${item.index} · 첫 토큰 ${first}`;
  }

  /** 화면을 그릴 때마다 조금씩 더 보인다 (받은 글자를 약 1초에 걸쳐 따라잡는다). */
  tick(dt) {
    if (this.shown >= this.target.length) return;
    const left = this.target.length - this.shown;
    this.shown = Math.min(this.target.length, this.shown + Math.max(1, Math.ceil(left * Math.min(1, dt / 900))));
    this.a.textContent = this.target.slice(0, this.shown);
    this.a.scrollTop = this.a.scrollHeight;
  }
}

/** 연출 타일: 넣어 둔 질문과 답을 접수 → 대기 → 생성 중 → 완료 순서로 흘려 보여 준다. 서버에 연결하지 않는다. */
class ShowTile {
  constructor(wall, index) {
    this.wall = wall;
    this.index = index;
    this.el = document.createElement('article');
    this.el.className = 'tile';
    this.el.innerHTML = '<header><b class="q"></b><span class="st"></span></header><div class="a"></div><footer class="m"></footer>';
    this.q = this.el.querySelector('.q');
    this.st = this.el.querySelector('.st');
    this.a = this.el.querySelector('.a');
    this.m = this.el.querySelector('.m');
    this.round = 0;
  }

  async run() {
    const list = window.WALL_SHOW || [], sleep = (ms) => new Promise((r) => setTimeout(r, ms)), on = () => this.wall.showing && this.live;
    this.live = true;
    while (on() && list.length) {
      const [question, answer] = list[(this.index * 7 + this.round++ * 11) % list.length];
      this.q.textContent = question;
      this.a.textContent = '';
      this.m.textContent = `#${this.index + 1}`;
      this.el.dataset.kind = 'pending';
      this.st.textContent = '접수 중';
      this.wall.change('running', +1);
      await sleep(250 + Math.random() * 350);
      if (on() && Math.random() < 0.35) {
        for (let n = 1 + Math.floor(Math.random() * 4); n >= 1 && on(); n--) { this.st.textContent = `대기 ${n}번째`; await sleep(260 + Math.random() * 300); }
      }
      if (!on()) { this.wall.change('running', -1); return; }
      this.el.dataset.kind = 'streaming';
      this.st.textContent = '생성 중';
      let tokens = 0;
      for (let i = 0; i < answer.length && on();) {
        const n = 1 + Math.floor(Math.random() * 3);
        this.a.textContent += answer.slice(i, i + n);
        i += n; tokens++;
        this.a.scrollTop = this.a.scrollHeight;
        this.m.textContent = `#${this.index + 1} · 토큰 ${tokens}`;
        await sleep(28 + Math.random() * 42);
      }
      this.wall.change('running', -1);
      if (!on()) return;
      this.el.dataset.kind = 'done';
      this.st.textContent = '완료';
      this.wall.change('done', +1);
      await sleep(1600 + Math.random() * 1800);
    }
  }

  end() { this.live = false; }
}

class AnswerWall {
  constructor(root) {
    this.root = root;
    this.grid = root.querySelector('#wall');
    this.mixLong = root.querySelector('#mix-long');
    this.startButton = root.querySelector('#start');
    this.stopButton = root.querySelector('#stop');
    this.counts = { running: 0, done: 0, failed: 0 };
    this.firsts = [];
    this.running = false;
    this.startButton.addEventListener('click', () => this.start());
    this.stopButton.addEventListener('click', () => this.stop());
    this.watchButton = root.querySelector('#watch');
    this.watchButton.addEventListener('click', () => this.watch());
    this.showButton = root.querySelector('#show');
    this.showButton.addEventListener('click', () => this.show());
  }

  // ---------- 연출: 넣어 둔 질문과 답을 흘려 보여 준다 (서버에 보내지 않는다) ----------
  show() {
    const n = Number(this.root.querySelector('#tiles').value) || 24;
    this.grid.innerHTML = '';
    this.counts = { running: 0, done: 0, failed: 0 };
    this.firsts = [];
    this.render();
    this.showing = true;
    this.showButton.hidden = true;
    this.stopButton.hidden = false;
    this.root.querySelectorAll('[data-measured]').forEach((e) => { e.hidden = true; });   // 첫 토큰 시간은 지어내지 않는다
    this.tiles = Array.from({ length: n }, (_, i) => new ShowTile(this, i));
    this.tiles.forEach((t, i) => {
      this.grid.appendChild(t.el);
      setTimeout(() => { if (this.showing) t.run(); }, i * 130);
    });
  }

  // ---------- 보기: 부하 생성기가 보낸 요청을 본다 (서버에 보내지 않는다) ----------
  watch() {
    const n = Number(this.root.querySelector('#tiles').value) || 24;
    this.grid.innerHTML = '';
    this.viewTiles = Array.from({ length: n }, (_, i) => new ViewTile(i));
    this.viewTiles.forEach((t) => this.grid.appendChild(t.el));
    this.watching = true;
    this.showButton.hidden = true;
    this.stopButton.hidden = false;
    this.root.querySelectorAll('[data-measured]').forEach((e) => { e.hidden = false; });
    this.lastUpdatedAt = 0;
    this.staleTicks = 0;
    const poll = async () => {
      if (!this.watching) return;
      try {
        const res = await fetch('loadtest-live.json?t=' + Date.now(), { cache: 'no-store' });
        if (res.ok) this.onLive(await res.json()); else this.onLive(null);
      } catch (_) { this.onLive(null); }
      if (this.watching) this.pollTimer = setTimeout(poll, 1000);
    };
    poll();
    let last = performance.now();
    const frame = (now) => {
      if (!this.watching) return;
      const dt = now - last; last = now;
      this.viewTiles.forEach((t) => t.tick(dt));
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  onLive(live) {
    const $ = (id) => this.root.querySelector(id);
    if (!live) return;
    // 파일이 더 바뀌지 않으면 부하 생성기가 끝났거나 멈춘 것이다
    this.staleTicks = live.updatedAt === this.lastUpdatedAt ? this.staleTicks + 1 : 0;
    this.lastUpdatedAt = live.updatedAt;
    const idle = !live.running || this.staleTicks >= 4;
    const bySlot = new Map((live.items || []).map((it) => [it.slot, it]));
    this.viewTiles.forEach((t, i) => t.update(bySlot.get(i)));
    $('#s-running').textContent = idle ? 0 : live.inFlight;
    $('#s-done').textContent = Math.max(0, live.finished - live.failed);
    $('#s-failed').textContent = live.failed;
    $('#s-avg').textContent = live.firstAvgMs >= 0 ? `${(live.firstAvgMs / 1000).toFixed(2)}초` : '–';
    $('#s-max').textContent = live.firstMaxMs >= 0 ? `${(live.firstMaxMs / 1000).toFixed(2)}초` : '–';
  }

  note(text) { this.root.querySelector('.wall-note').textContent = text; }

  /**
   * 같은 주소로는 브라우저가 동시에 6개까지만 연결하므로, 같은 서버를 가리키는 다른 이름으로 나눠 보낸다.
   * - 로컬: localhost, 127.0.0.1
   * - 클라우드(공인 IP a.b.c.d): IP 그대로, EC2 공개 DNS(ec2-a-b-c-d.<리전>.compute.amazonaws.com),
   *   a.b.c.d.nip.io, w2.a.b.c.d.nip.io (nip.io는 이름 속 IP를 그대로 돌려주는 공개 DNS)
   * 이름이 실제로 닿는지는 start()에서 확인하고, 닿는 이름 수 × 6개까지 타일을 띄운다.
   * 주소 목록은 ?hosts=이름1,이름2 로 직접 줄 수도 있다.
   */
  candidateUrls() {
    const base = new URL(window.LLM_CONFIG.frontGatewayUrl);
    const port = base.port;
    const make = (host) => `${base.protocol}//${host}${port ? ':' + port : ''}`;
    const given = new URLSearchParams(location.search).get('hosts');
    if (given) return given.split(',').map((h) => make(h.trim())).filter(Boolean);
    const h = base.hostname;
    if (h === 'localhost' || h === '127.0.0.1') return [make('localhost'), make('127.0.0.1')];
    if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
      const region = window.LLM_CONFIG.awsRegion || 'ap-northeast-2';
      return [make(h), make(`ec2-${h.replace(/\./g, '-')}.${region}.compute.amazonaws.com`),
        make(`${h}.nip.io`), make(`w2.${h}.nip.io`)];
    }
    return [base.origin];
  }

  /** 각 이름이 2초 안에 닿는지 확인한다 (no-cors 요청이라 응답 내용은 보지 않고 연결만 본다). */
  async reachableUrls() {
    const urls = this.candidateUrls();
    const ok = await Promise.all(urls.map(async (u) => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 2000);
      try {
        await fetch(u + '/actuator/health', { mode: 'no-cors', signal: ctl.signal, cache: 'no-store' });
        return true;
      } catch (_) {
        return false;
      } finally {
        clearTimeout(timer);
      }
    }));
    const reachable = urls.filter((_, i) => ok[i]);
    return reachable.length ? reachable : [urls[0]];
  }

  async start() {
    this.startButton.disabled = true;
    const urls = await this.reachableUrls();
    this.startButton.disabled = false;
    const max = urls.length * 6;
    const n = Math.min(Number(this.root.querySelector('#tiles').value) || max, max);
    this.root.querySelector('.wall-note').textContent =
      `브라우저는 같은 주소로 동시에 6개까지만 연결하므로, 같은 서버의 다른 이름 ${urls.length}개(${urls.map((u) => new URL(u).hostname).join(', ')})로 나눠 타일 ${n}개를 띄운다. ` +
      '더 큰 부하는 부하 생성기(scripts/loadtest)로 함께 건다.';
    this.grid.innerHTML = '';
    this.counts = { running: 0, done: 0, failed: 0 };
    this.firsts = [];
    this.render();
    this.running = true;
    this.showButton.hidden = true;
    this.stopButton.hidden = false;
    this.root.querySelectorAll('[data-measured]').forEach((e) => { e.hidden = false; });
    this.tiles = Array.from({ length: n }, (_, i) => new AnswerTile(this, i, urls[Math.floor(i / 6) % urls.length]));
    this.tiles.forEach((t, i) => {
      this.grid.appendChild(t.el);
      setTimeout(() => t.run(), i * 150);
    });
  }

  stop() {
    this.running = false;
    this.watching = false;
    this.showing = false;
    clearTimeout(this.pollTimer);
    this.showButton.hidden = false;
    this.stopButton.hidden = true;
    this.counts.running = 0;
    (this.tiles || []).forEach((t) => t.end('멈춤', 'stopped'));
  }

  change(key, delta) {
    this.counts[key] += delta;
    this.render();
  }

  recordFirst(ms) {
    this.firsts.push(ms);
    this.render();
  }

  render() {
    const $ = (id) => this.root.querySelector(id);
    $('#s-running').textContent = this.counts.running;
    $('#s-done').textContent = this.counts.done;
    $('#s-failed').textContent = this.counts.failed;
    if (this.firsts.length) {
      const avg = this.firsts.reduce((a, b) => a + b, 0) / this.firsts.length;
      $('#s-avg').textContent = `${(avg / 1000).toFixed(2)}초`;
      $('#s-max').textContent = `${(Math.max(...this.firsts) / 1000).toFixed(2)}초`;
    } else {
      $('#s-avg').textContent = '–';
      $('#s-max').textContent = '–';
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const wall = new AnswerWall(document);
  // 시연용 바로 보기: wall.html?watch&tiles=24 · 직접 보내기로 바로 시작: wall.html?start&tiles=24&long (주소 직접 지정: &hosts=이름1,이름2)
  const p = new URLSearchParams(location.search);
  if (p.has('tiles')) {
    // 닿는 이름이 모자라면 start()가 닿는 이름 수 × 6개로 줄인다
    const tiles = document.querySelector('#tiles');
    tiles.value = p.get('tiles');
    if (!tiles.value) tiles.value = tiles.options[tiles.options.length - 1].value;
  }
  if (p.has('long')) wall.mixLong.checked = true;
  if (p.has('start')) wall.start();
  else if (p.has('watch')) wall.watch();
  else if (!p.has('idle')) wall.show();   // 그냥 열면 연출을 바로 시작한다 (멈춘 채로 열기: wall.html?idle)
});
