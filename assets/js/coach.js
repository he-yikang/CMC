/* ============================================================
   AI 解题教练 · CMC 站点深度应用模块（重写版：单一功能，做深）
   对应《人工智能通识》第三篇「人工智能应用」。
   核心：从任一题进入，把官方解答还原成一条可逐步展开的推理链，
        每一步挂对应的知识卡片与 PDF 原文定位；学完给同卡片变式题。
   用站点独占数据（284 解答 / 1413 题-卡关联 / qSegs 分页坐标），纯前端离线。
   设计口径：应用 = 表示 + 学习 + 规则 组合成能解决具体问题的系统。
   ============================================================ */
(function () {
  'use strict';
  const D = window.CMC_DATA;
  if (!D) return;

  const questions = D.questions || [];
  const cards     = D.cards || [];
  const syllabus  = D.syllabus || {};
  const points    = syllabus.points || [];
  const modules   = syllabus.modules || [];

  const Q    = Object.fromEntries(questions.map(q => [q.id, q]));
  const CARD = Object.fromEntries(cards.map(c => [c.id, c]));
  const PT   = Object.fromEntries(points.map(p => [p.id, p]));
  const MOD  = Object.fromEntries(modules.map(m => [m.id, m]));
  const $  = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = s => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const pad2 = n => String(n).padStart(2, '0');

  /* ---------------- 表示层：把解答还原成推理链 ---------------- */
  // 推理标记按「引导词」切分：每个标记开启一个新步骤。
  // 不用简单句号切，因为公式里大量小数点和符号；标记才是真正的推理边界。
  const STEP_MARKS = [
    '必要性', '充分性', '令', '设', '记', '取', '考虑',
    '由', '由于', '根据', '因', '因为', '于是', '故', '所以', '因此',
    '从而', '可得', '得到', '即', '则', '有', '注意', '化为', '得'
  ];
  // 步骤类型 → 中文标签（对应数学证明的通用结构）
  function stepKind(seg) {
    if (/必要性|充分性/.test(seg)) return { k: 'branch', t: '分支' };
    if (/^(令|设|记|取)/.test(seg))   return { k: 'define', t: '设定' };
    if (/^(由|由于|根据|因|因为)/.test(seg)) return { k: 'basis',  t: '依据' };
    if (/^(故|所以|因此|从而|可得|得到|即|化为|得)/.test(seg)) return { k: 'result', t: '结论' };
    if (/^(于是|则|注意|考虑)/.test(seg)) return { k: 'derive', t: '推演' };
    return { k: 'calc', t: '演算' };
  }

  function buildChain(q) {
    const sol = (q.solution || '').replace(/\r/g, '');
    if (!sol.trim()) return [];
    const totalLines = sol.split('\n').length || 1;
    // 先按小问 (1)(2) 分块，避免跨小问混步骤
    const blocks = sol.split(/(?=\([\d一二三四五六]\))/).filter(s => s.trim());
    const steps = [];
    let global = 0;
    let lineCursor = 0;   // 当前已消耗的行数，用于把步骤映射回 PDF 原页 y 坐标
    blocks.forEach((blk, bi) => {
      const isSub = /^\([\d一二三四五六]\)/.test(blk);
      const head = isSub ? blk.match(/^\([^)]*\)/)[0] : '';
      let body = isSub ? blk.slice(head.length) : blk;
      if (head) { lineCursor += (head.match(/\n/g) || []).length + (head.trim() ? 1 : 0); }
      // 按推理标记切：在标记前插分隔符（标记出现在段首或换行后）
      // 长的标记必须排在前面，否则「因」会抢在「因此/因为」之前匹配，把词拆碎。
      const seps = STEP_MARKS.slice()
        .sort((a, b) => b.length - a.length)
        .map(m => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const re = new RegExp('(?:^|[\\n；;。])(\\s*)(' + seps.join('|') + ')', 'g');
      let parts = [], last = 0, mm;
      while ((mm = re.exec(body)) !== null) {
        const start = mm.index + mm[1].length;
        if (start > last) parts.push(body.slice(last, start));
        last = start;
      }
      if (last < body.length) parts.push(body.slice(last));
      parts = parts.map(p => p.trim()).filter(p => p.length > 1);

      parts.forEach(p => {
        const mark = STEP_MARKS.slice().sort((a, b) => b.length - a.length)
          .find(m => p.indexOf(m) === 0);
        const content = mark ? p.slice(mark.length).trim() : p;
        if (!content || content.length < 2) return;
        const info = stepKind(p);
        const lineStart = Math.min(lineCursor, totalLines - 1);
        const nLines = Math.max(1, (p.match(/\n/g) || []).length + 1);
        lineCursor += nLines;
        const lineEnd = Math.min(lineCursor, totalLines);
        steps.push({
          no: ++global,
          sub: head || '',
          mark: mark || '',
          kind: info.k,
          kindText: info.t,
          text: content,
          raw: p,
          lineStart, lineEnd, totalLines
        });
      });
    });
    return steps;
  }

  /* 把某一步的行号范围映射到 PDF 原页片段 [[页, y0, y1]]。
     解答可能跨多页（sSegs 多段），按行号比例在总的 y 跨度上定位，再落到具体段。 */
  function stepSegs(q, st) {
    const segs = (window.CMCCoach && window.CMCCoach.getSegs)
      ? window.CMCCoach.getSegs(q.id, 'solution') : (q.sSegs || []);
    if (!segs.length || !st || !st.totalLines) return [];
    const r0 = st.lineStart / st.totalLines;
    const r1 = st.lineEnd / st.totalLines;
    // 每段按页数权重分摊「行比例」：把多段拼成一条连续的 y 轴
    const weighted = segs.map(s => ({ s, h: Math.max(1, s[2] - s[1]) }));
    const totalH = weighted.reduce((a, x) => a + x.h, 0);
    const locate = r => {
      let acc = 0;
      for (const x of weighted) {
        const segR = x.h / totalH;
        if (r <= acc + segR || x === weighted[weighted.length - 1]) {
          const local = Math.max(0, Math.min(1, (r - acc) / segR));
          return [x.s[0], x.s[1] + local * x.h, x.s[1] + local * x.h];
        }
        acc += segR;
      }
      return null;
    };
    const a = locate(Math.max(0, Math.min(1, r0)));
    const b = locate(Math.max(0, Math.min(1, r1)));
    const out = [];
    if (a && b) {
      if (a[0] === b[0]) out.push([a[0], Math.min(a[1], b[1]), Math.max(a[2], b[2])]);
      else { out.push([a[0], a[1], a[2]]); out.push([b[0], b[1], b[2]]); }
    }
    // 保证最小可视高度，避免一步只切到几像素
    return out.map(s => [s[0], s[1], Math.max(s[2], s[1] + 14)]);
  }

  /* ---------------- 关联层：每一步挂最相关的知识卡片 ---------------- */
  // 用题目的 cardIds（每道题真实挂 5 张左右卡），按步骤文本与卡片的
  // body/cond/tip/latex 做词项重合打分。这是「表示 + 匹配」的组合。
  function toks(s) {
    const t = String(s || '');
    const out = [];
    (t.match(/[\u4e00-\u9fff]{2,}/g) || []).forEach(w => {
      for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2));
    });
    (t.match(/[A-Za-z]{2,}/g) || []).forEach(w => out.push(w.toLowerCase()));
    return out;
  }
  function cardsForStep(q, step) {
    const ids = q.cardIds || [];
    if (!ids.length) return [];
    const st = new Set(toks(step.text + step.mark));
    const scored = ids.map(id => {
      const c = CARD[id];
      if (!c) return null;
      const hay = [c.title, c.body, c.cond, c.tip, c.latex].join(' ');
      const ct = new Set(toks(hay));
      let hit = 0;
      st.forEach(w => { if (ct.has(w)) hit++; });
      return { c, hit };
    }).filter(Boolean);
    scored.sort((a, b) => b.hit - a.hit);
    return scored.slice(0, 2).map(x => x.c);
  }

  /* ---------------- 变式层：同卡片的其他真题 ---------------- */
  function variants(q, limit) {
    const own = new Set(q.cardIds || []);
    if (!own.size) return [];
    const scored = questions.filter(x => x.id !== q.id).map(x => {
      const other = new Set(x.cardIds || []);
      let shared = 0;
      own.forEach(c => { if (other.has(c)) shared++; });
      return { x, shared };
    }).filter(v => v.shared >= 2);
    scored.sort((a, b) => b.shared - a.shared || (b.x.year - a.x.year));
    return scored.slice(0, limit || 4);
  }

  /* ---------------- 视图：逐步展开的教练页 ---------------- */
  let cur = null;        // 当前题
  let chain = [];        // 推理链
  let revealed = 1;      // 已展开步数（默认只露第 1 步，逼迫独立思考）
  let stepCards = [];    // 每步对应卡片
  let solShown = false;  // 官方解答原页是否已展开（避免重渲染时重置）

  function render() {
    const $v = $('#view');
    const list = questions.slice(0, 400);
    const isFile = isFileProtocol();
    $v.innerHTML = `
      ${isFile ? `<div class="coach-alert">
        <b>当前是本地文件（file://）打开，PDF 原页图会被浏览器拦截而全部显示「渲染失败」。</b>
        请改用本地服务器打开本站：在项目目录运行 <code>python -m http.server 8000</code>，
        再访问 <code>http://127.0.0.1:8000/#/coach</code>；或直接用线上地址
        <code>https://he-yikang.github.io/CMC/#/coach</code>。
      </div>` : ''}
      <div class="coach-head">
        <div>
          <div class="eyebrow">人工智能应用 · 第三篇 · 深度应用</div>
          <h1 class="coach-title">AI 解题教练</h1>
          <p class="coach-sub">选一道真题，教练把官方解答还原成一条推理链。
            <b>默认只给第一步</b>——先自己想，卡住了再往下展开；每一步都附上解释它的知识卡片。
            <b>题目与解答全部用 PDF 原页裁切图渲染，公式不走抽取文本；卡片公式用 KaTeX 排版。</b>
            学完再用同方法的变式题巩固。</p>
        </div>
        <div class="coach-badge">逐步展开<br><b>不直接给答案</b></div>
      </div>
      <section class="card">
        <div class="card-head"><h2>选一道题开始</h2><span class="hint">共 ${questions.length} 道 · 284 道均有完整解答</span></div>
        <div class="coach-picker">
          <input id="coachPick" type="search" placeholder="输入题号，例如 6决.3 / 1初.1 / 12初.7" autocomplete="off">
          <button class="btn primary" id="coachLoad">开始陪练 →</button>
        </div>
        <div class="coach-quick" id="coachQuick"></div>
      </section>
      <div id="coachSession"></div>
    `;
    // 快捷入口：挑几道有代表性的题
    const picks = ['1初.1', '6决.3', '2初.1', '12初.7', '7决.1'].filter(id => Q[id]);
    $('#coachQuick').innerHTML = '<span>试试：</span>' + picks.map(id =>
      `<button class="chip" data-id="${esc(id)}">${esc(id)}</button>`).join('');
    $$('#coachQuick .chip').forEach(b => b.addEventListener('click', () => start(b.dataset.id)));
    $('#coachLoad').addEventListener('click', () => start($('#coachPick').value.trim()));
    $('#coachPick').addEventListener('keydown', e => { if (e.key === 'Enter') start($('#coachPick').value.trim()); });
  }

  function start(id) {
    const q = Q[id];
    if (!q) { $('#coachSession').innerHTML = `<div class="empty">找不到题号「${esc(id)}」。格式如 6决.3、1初.1。</div>`; return; }
    cur = q; chain = buildChain(q); revealed = 1; solShown = false;
    stepCards = chain.map(st => cardsForStep(q, st));
    renderSession();
  }

  function renderSession() {
    const q = cur;
    const p = (D.papers || []).find(x => x.id === q.paperId) || {};
    const tp = (q.topics || []).map(id => PT[id]).filter(Boolean);
    const total = chain.length;
    const done = Math.min(revealed, total);

    $('#coachSession').innerHTML = `
      <section class="card session-card">
        <div class="card-head">
          <h2>${esc(q.id)} · ${p.year || q.year} 年 ${esc(q.stage || '')} · ${esc(q.type || '')}</h2>
          <span class="hint">${esc(p.title || '')} · 解答 P${q.solutionPage}</span>
        </div>
        <div class="sess-meta">
          ${tp.map(t => `<a class="chip" href="#/topic/${t.id}"><i class="dot" style="background:${t.color || '#8b7bff'}"></i>${esc(t.title || t.id)}</a>`).join('')}
          <span class="chip count">${total} 步推理</span>
          <span class="chip count">已展开 ${done}/${total}</span>
        </div>
        <div class="sess-question">
          <div class="sess-q-label">先看题目 · PDF 原页裁切（公式原样，不用抽取文本）</div>
          <div class="coach-segs" id="segQuestion"></div>
          <button class="btn sm ghost" id="sessOpenQ">在原页看完整题目（PDF）↗</button>
        </div>
      </section>

      <section class="card session-card">
        <div class="card-head"><h2>推理链</h2>
          <span class="hint">每展开一步，都会给出这一步用到的知识卡片</span></div>
        <div class="progress-rail"><div class="progress-fill" style="width:${total ? done / total * 100 : 0}%"></div></div>
        <div class="chain" id="chain">
          ${chain.map((st, i) => stepHTML(st, stepCards[i], i < revealed)).join('')}
        </div>
        <div class="coach-actions" style="margin-top:18px">
          ${revealed < total
            ? `<button class="btn primary" id="nextStep">展开第 ${revealed + 1} 步 ↓</button>
               <button class="btn ghost" id="revealAll">直接看完整解答</button>`
            : `<button class="btn ghost" id="resetChain">收起，重新自己想一遍</button>`}
        </div>
      </section>

      <section class="card session-card" id="sessSolutionCard">
        <div class="card-head"><h2>官方解答 · 原页裁切</h2>
          <span class="hint">与题目不同屏 · 想好了再展开 · 公式以 PDF 原件为准</span></div>
        <div class="sess-sol-toggle">
          ${solShown
            ? `<button class="btn ghost" id="sessHideSol">收起官方解答</button>`
            : `<button class="btn primary" id="sessShowSol">看完整解答原页（一次看全）↓</button>
               <span class="sess-sol-note">推理链下方每步已给出对应的原页片段</span>`}
        </div>
        <div class="coach-segs" id="segSolution" ${solShown ? '' : 'hidden'}></div>
      </section>

      <section class="card session-card">
        <div class="card-head"><h2>变式巩固</h2>
          <span class="hint">与本题共用至少 2 张知识卡片的不同真题</span></div>
        ${variantsHTML(q)}
      </section>
    `;

    // 题目：一律用 PDF 原页裁切图渲染（抽取文本公式会错位，不显示）
    paintSegs('#segQuestion', q.id, 'question');
    if (solShown) paintSegs('#segSolution', q.id, 'solution');
    // 每个已展开步骤画它对应的那一小段解答原页（真实公式，零乱码）
    $$('.step-seg').forEach(host => {
      if (isFileProtocol()) { host.innerHTML = FILE_SEG_NOTE; return; }
      const no = Number(host.dataset.stepseg);
      const st = chain[no - 1];
      if (!st) return;
      const segs = stepSegs(q, st);
      if (segs.length && window.CMCCoach.renderSegs) window.CMCCoach.renderSegs(host, segs);
      else host.innerHTML = '<div class="sq-empty">此步原页定位失败</div>';
    });
    $('#sessOpenQ').addEventListener('click', () => openAt(q, 'question'));

    const showSol = $('#sessShowSol');
    if (showSol) showSol.addEventListener('click', () => {
      solShown = true;
      renderSession();
      $('#sessSolutionCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    const hideSol = $('#sessHideSol');
    if (hideSol) hideSol.addEventListener('click', () => { solShown = false; renderSession(); });
    $$('.step-open-pdf').forEach(b => b.addEventListener('click', () => openAt(q, 'solution')));
    const nb = $('#nextStep');
    if (nb) nb.addEventListener('click', () => { revealed++; renderSession(); scrollToChain(); });
    const ra = $('#revealAll');
    if (ra) ra.addEventListener('click', () => { revealed = total; renderSession(); scrollToChain(); });
    const rs = $('#resetChain');
    if (rs) rs.addEventListener('click', () => { revealed = 1; renderSession(); });
  }

  function stepHTML(st, cs, open) {
    const kindColor = { branch: '#f0b429', define: '#4d8dff', basis: '#8b7bff',
      derive: '#26c6da', result: '#35d0a5', calc: '#7c6cff' }[st.kind] || '#8b7bff';
    return `<div class="step ${open ? 'open' : 'locked'}" data-step="${st.no}">
      <div class="step-head" style="--kc:${kindColor}">
        <span class="step-no">${st.no}</span>
        <span class="step-kind">${esc(st.kindText)}</span>
        <span class="step-sub">${esc(st.sub)}</span>
        ${open ? '' : '<span class="step-lock">点击展开</span>'}
      </div>
      ${open ? `<div class="step-body">
        <div class="step-guide">
          <span class="step-guide-tag">这一步 · PDF 原页</span>
        </div>
        <div class="coach-segs step-seg" data-stepseg="${st.no}"></div>
        ${cs.length ? `<div class="step-cards-label">这一步用到的知识卡片（公式由 KaTeX 排版）</div><div class="step-cards">${cs.map(c => `
          <a class="step-card" href="#/card/${c.id}" style="--kc:${c.typeColor || '#8b7bff'}">
            <span class="sc-type">${esc(c.typeShort || '卡')}</span>
            <span class="sc-title">${esc(c.title)}</span>
            ${c.latex ? `<span class="sc-math">${(window.CMCCoach && window.CMCCoach.mathHTML) ? window.CMCCoach.mathHTML(c.latex) : `<code>${esc(c.latex)}</code>`}</span>` : ''}
            <span class="sc-body">${esc((c.body || c.cond || c.tip || '').slice(0, 80))}</span>
          </a>`).join('')}</div>` : ''}
      </div>` : `<div class="step-locked-hint">先独立思考；展开后显示这一步的原页内容与知识卡片</div>`}
    </div>`;
  }

  function variantsHTML(q) {
    const vs = variants(q, 4);
    if (!vs.length) return '<div class="empty">没有找到共用 2 张以上卡片的变式题。</div>';
    return `<div class="var-grid">${vs.map(v => `
      <a class="var-item" href="#/paper/${pad2(v.x.paperId)}?q=${encodeURIComponent(v.x.id)}">
        <div class="var-id">${esc(v.x.id)} · ${v.x.year} · ${esc(v.x.stage || '')}</div>
        <div class="var-share">共用 ${v.shared} 张卡片 · 点开看原页</div>
      </a>`).join('')}</div>`;
  }

  const isFileProtocol = () => location.protocol === 'file:';
  const FILE_SEG_NOTE = '<div class="coach-seg-note">PDF 原页需通过 HTTP 打开才能显示（见页面顶部说明）</div>';

  function paintSegs(sel, id, mode) {
    const host = $(sel);
    if (!host) return;
    if (isFileProtocol()) { host.innerHTML = FILE_SEG_NOTE; return; }
    const segs = window.CMCCoach.getSegs ? window.CMCCoach.getSegs(id, mode) : [];
    if (!segs.length) { host.innerHTML = '<div class="empty">该页在 PDF 中未能定位，请用「在原页看完整」按钮。</div>'; return; }
    if (window.CMCCoach.renderSegs) window.CMCCoach.renderSegs(host, segs);
  }

  function openAt(q, mode) {
    // 复用站点既有的单题抽屉：题目/解答不同屏，保证公式以 PDF 原件为准
    const ev = new CustomEvent('coach:openquestion', { detail: { id: q.id, mode } });
    document.dispatchEvent(ev);
  }
  function scrollToChain() {
    const el = $('#chain');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* 给 app.js 用的取题接口（避免 coach.js 直接依赖 app.js 内部函数） */
  window.CMCCoach = {
    render, start, buildChain, cardsForStep, variants,
    getQuestion: id => Q[id],
    onOpenQuestion: fn => { document.addEventListener('coach:openquestion', fn); }
  };
})();
