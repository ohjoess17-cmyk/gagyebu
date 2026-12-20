/* 가계부 화면. 기록은 노션 '가계부 ver.3'(연결돼 있을 때) 또는 Supabase에 두고, 계산은 calc.js가 한다. */
(function () {
  'use strict';
  if (window.GagyebuApp) return; // 스크립트가 두 번 실행돼도 앱은 한 번만 시작한다
  const C = window.Calc;
  const A = window.Auth;
  const D = window.GagyebuData;
  const db = D.db; // 노션이 연결돼 있으면 가계부 기록은 노션으로, 나머지는 Supabase로 간다
  const $app = document.getElementById('app');
  const AUTHORS = ['지호', '은비'];
  const pad = (n) => String(n).padStart(2, '0');

  function today() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  const state = {
    me: null,          // 로그인한 사람 이름
    userId: null,
    tab: 'home',       // home | list | add | transfer | more
    sub: null,         // 더보기 안의 화면
    productId: null,
    ym: C.ymOf(today()),
    filter: '전체',
    catFilter: null,   // 내역을 한 분류로 좁혀 볼 때 그 분류 id
    day: null,         // 첫 화면 달력에서 고른 날짜
    homeSub: null,     // (예전 값) 지금은 쓰지 않음. 지출상태는 가운데 '상태' 탭
    addBack: 'list',   // 직접 입력 화면에서 '뒤로'를 누르면 돌아갈 탭
    entryType: '지출',
    data: null,
    loading: false,
  };

  // ───────────── 작은 도구 ─────────────
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    let value;
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'value') value = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'checked' || k === 'disabled') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    if (value !== undefined) el.value = value;
    return el;
  }
  const ICONS = {
    home: '<path d="M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    list: '<path d="M4 6h16M4 12h16M4 18h10"/>',
    add: '<path d="M12 5v14M5 12h14"/>',
    status: '<path d="M5 20v-7M12 20V5M19 20v-10"/>',
    transfer: '<path d="M4 8h14l-3-3M20 16H6l3 3"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  };
  function icon(name) {
    const span = h('span', { class: 'icon', 'aria-hidden': 'true' });
    span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
    return span;
  }
  const won = C.won;
  const fmtNum = (n) => Math.round(Number(n)).toLocaleString('ko-KR');
  const monthLabel = (ym) => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
  const dateLabel = (d) => {
    const w = ['일', '월', '화', '수', '목', '금', '토'][new Date(d + 'T00:00:00').getDay()];
    return `${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일 (${w})`;
  };
  const shortDate = (d) => (d ? `${d.slice(0, 4)}.${d.slice(5, 7)}.${d.slice(8, 10)}` : '-');

  let toastTimer;
  function toast(text, bad) {
    let el = document.getElementById('toast');
    if (!el) { el = h('div', { id: 'toast', role: 'status' }); document.body.append(el); }
    el.textContent = text;
    el.className = 'show' + (bad ? ' bad' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = ''; }, 2600);
  }

  function isAuthProblem(e) {
    const text = `${e && e.code} ${e && e.message} ${e && e.status}`;
    return /PGRST301|PGRST303|JWT|401|not authenticated/i.test(text);
  }
  /** 저장·불러오기를 감싸서 실패하면 알려 준다 */
  async function run(fn, okText) {
    try {
      const out = await fn();
      if (okText) toast(okText);
      return out;
    } catch (e) {
      if (isAuthProblem(e)) { toast('다시 로그인해 주세요.', true); await lock(); return undefined; }
      if (e && e.userMessage) { toast(e.userMessage, true); return undefined; }
      console.error(e);
      toast('처리하지 못했어요. 잠시 뒤 다시 해 주세요.', true);
      return undefined;
    }
  }
  const must = ({ data, error }) => { if (error) throw error; return data; };

  // ───────────── 데이터 ─────────────
  async function loadAll() {
    const prev = C.addMonths(state.ym, -1);
    const from = `${prev}-01`;
    const to = C.monthRange(state.ym).end;
    state.loading = true;
    const [members, categories, methods, fixedExpenses, products, savingsRecords, expenses, incomes, payments, notes] =
      await Promise.all([
        db.from('members').select('id,name,user_id').order('id'),
        db.from('categories').select('*').order('sort').order('name'),
        db.from('payment_methods').select('*').order('sort').order('name'),
        db.from('fixed_expenses').select('*').order('pay_day').order('name'),
        db.from('savings_products').select('*').order('created_at'),
        db.from('savings_records').select('*').order('recorded_on', { ascending: false }),
        db.from('expenses').select('*').gte('spent_on', from).lte('spent_on', to).order('spent_on', { ascending: false }).order('created_at', { ascending: false }),
        db.from('incomes').select('*').gte('received_on', from).lte('received_on', to).order('received_on', { ascending: false }),
        db.from('fixed_expense_payments').select('*').in('month', [`${prev}-01`, `${state.ym}-01`]),
        db.from('month_notes').select('*').eq('month', `${state.ym}-01`),
      ].map((q) => q.then(must)));
    state.loading = false;
    state.data = { members, categories, methods, fixedExpenses, products, savingsRecords, expenses, incomes, payments, note: notes[0] || null };
    const mine = members.find((m) => m.user_id === state.userId);
    if (!mine) { const e = new Error('not a member'); e.code = '401'; throw e; }
    state.me = mine.name;
  }
  async function reload() { await loadAll(); render(); }

  async function saveRow(table, id, values) {
    if (id) must(await db.from(table).update(values).eq('id', id));
    else must(await db.from(table).insert(values));
  }
  async function deleteRow(table, id) { must(await db.from(table).delete().eq('id', id)); }

  const catName = (id) => (state.data.categories.find((c) => c.id === id) || {}).name || '';
  const methodName = (id) => (state.data.methods.find((m) => m.id === id) || {}).name || '';
  const productName = (id) => (state.data.products.find((p) => p.id === id) || {}).name || '';

  // ───────────── 입력 양식 ─────────────
  function catOptions(kind, current) {
    return state.data.categories
      .filter((c) => c.kind === kind && (!c.archived || c.id === current))
      .map((c) => ({ value: c.id, label: c.name }));
  }
  function methodOptions(current) {
    return state.data.methods
      .filter((m) => !m.archived || m.id === current)
      .map((m) => ({ value: m.id, label: m.name }));
  }
  function productOptions(current) {
    return state.data.products
      .filter((p) => p.status === '진행중' || p.id === current)
      .map((p) => ({ value: p.id, label: p.name }));
  }

  function buildForm(fields, values) {
    const getters = {};
    const wrap = h('div', { class: 'form' });
    for (const f of fields) {
      const v = values[f.key];
      let input;
      let get;
      if (f.type === 'money') {
        input = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: f.placeholder || '0', value: v != null ? fmtNum(v) : '', class: f.big ? 'big' : '' });
        input.addEventListener('input', () => {
          const digits = input.value.replace(/[^\d]/g, '').slice(0, 13);
          input.value = digits ? Number(digits).toLocaleString('ko-KR') : '';
        });
        get = () => { const digits = input.value.replace(/[^\d]/g, ''); return digits ? Number(digits) : null; };
      } else if (f.type === 'date') {
        input = h('input', { type: 'date', value: v || '' });
        get = () => input.value || null;
      } else if (f.type === 'day') {
        input = h('input', { type: 'text', inputmode: 'numeric', maxlength: 2, placeholder: '1~31', value: v != null ? v : '' });
        get = () => {
          if (!input.value.trim()) return null;
          const n = Number(input.value);
          if (!Number.isInteger(n) || n < 1 || n > 31) { const e = new Error(`${f.label}은 1부터 31 사이로 적어 주세요.`); e.userMessage = e.message; throw e; }
          return n;
        };
      } else if (f.type === 'decimal') {
        input = h('input', { type: 'text', inputmode: 'decimal', placeholder: f.placeholder || '', value: v != null ? v : '' });
        get = () => {
          if (!input.value.trim()) return null;
          const n = Number(input.value);
          if (Number.isNaN(n)) { const e = new Error(`${f.label}은 숫자로 적어 주세요.`); e.userMessage = e.message; throw e; }
          return n;
        };
      } else if (f.type === 'select') {
        const opts = (typeof f.options === 'function' ? f.options(v) : f.options).map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
        input = h('select', {},
          f.required ? null : h('option', { value: '' }, '선택 안 함'),
          opts.map((o) => h('option', { value: o.value }, o.label)));
        input.value = v != null && opts.some((o) => o.value === v) ? v : (f.required && opts[0] ? opts[0].value : '');
        get = () => input.value || null;
      } else if (f.type === 'segment') {
        let current = v != null ? v : f.options[0];
        const buttons = f.options.map((o) => h('button', {
          type: 'button', class: 'seg' + (o === current ? ' on' : ''),
          onclick: () => {
            current = o;
            buttons.forEach((b, i) => b.classList.toggle('on', f.options[i] === o));
            if (f.onchange) f.onchange(o);
          },
        }, o));
        input = h('div', { class: 'segment' }, buttons);
        get = () => current;
      } else if (f.type === 'bool') {
        const box = h('input', { type: 'checkbox', checked: !!v });
        input = h('label', { class: 'check' }, box, h('span', {}, f.hint || ''));
        get = () => box.checked;
      } else if (f.type === 'textarea') {
        input = h('textarea', { rows: 2, value: v || '' });
        get = () => input.value.trim() || null;
      } else {
        input = h('input', { type: f.type === 'url' ? 'url' : 'text', autocomplete: 'off', placeholder: f.placeholder || '', value: v || '' });
        get = () => (f.keepEmpty ? input.value.trim() : input.value.trim() || null);
      }
      getters[f.key] = get;
      wrap.append(h('div', { class: 'field' + (f.type === 'bool' ? ' inline' : '') }, h('span', { class: 'label' }, f.label), input));
    }
    return {
      el: wrap,
      read() {
        const out = {};
        for (const f of fields) {
          const value = getters[f.key]();
          if (f.required && (value == null || value === '')) {
            const e = new Error(`${f.label}을(를) 입력해 주세요.`);
            e.userMessage = e.message;
            throw e;
          }
          out[f.key] = value;
        }
        return out;
      },
    };
  }

  // 화면 아래에서 올라오는 입력 창
  function closeSheet() {
    const el = document.getElementById('sheet');
    if (el) el.remove();
    document.body.classList.remove('sheet-open');
  }
  function openSheet(title, body, actions) {
    closeSheet();
    const sheet = h('div', { id: 'sheet', onclick: (e) => { if (e.target.id === 'sheet') closeSheet(); } },
      h('div', { class: 'sheet-card', role: 'dialog', 'aria-label': title },
        h('div', { class: 'sheet-head' },
          h('h2', {}, title),
          h('button', { type: 'button', class: 'ghost', onclick: closeSheet }, '닫기')),
        h('div', { class: 'sheet-body' }, body),
        h('div', { class: 'sheet-actions' }, actions)));
    document.body.append(sheet);
    document.body.classList.add('sheet-open');
  }

  /** 한 줄을 고치거나 새로 만드는 창 */
  function editSheet(opts) {
    const { title, table, row, defaults, before, after } = opts;
    const fields = D.fields(table, opts.fields, row);
    const form = buildForm(fields, row || defaults || {});
    const saveBtn = h('button', {
      type: 'button', class: 'primary',
      onclick: async () => {
        saveBtn.disabled = true;
        const ok = await run(async () => {
          let values = form.read();
          if (before) values = before(values);
          await saveRow(table, row && row.id, values);
          if (after) await after(values);
          return true;
        }, '저장했어요');
        saveBtn.disabled = false;
        if (ok) { closeSheet(); await run(reload); }
      },
    }, '저장');
    const delBtn = row && row.id ? h('button', {
      type: 'button', class: 'danger',
      onclick: async () => {
        if (!window.confirm('삭제할까요? 되돌릴 수 없어요.')) return;
        const ok = await run(async () => { await deleteRow(table, row.id); return true; }, '삭제했어요');
        if (ok) { closeSheet(); await run(reload); }
      },
    }, '삭제') : null;
    openSheet(title, form.el, [delBtn, saveBtn]);
  }

  // ───────────── 기록 종류별 양식 ─────────────
  const expenseFields = (kind) => [
    { key: 'amount', label: '금액', type: 'money', required: true, big: true },
    { key: 'title', label: '내용', type: 'text', keepEmpty: true, placeholder: kind === '고정변동' ? '예: 12월 전기요금' : '예: 점심' },
    { key: 'spent_on', label: '날짜', type: 'date', required: true },
    { key: 'category_id', label: '카테고리', type: 'select', options: (cur) => catOptions('지출', cur) },
    { key: 'payment_method_id', label: '결제방식', type: 'select', options: (cur) => methodOptions(cur) },
    { key: 'author', label: '작성자', type: 'segment', options: AUTHORS },
    { key: 'memo', label: '메모', type: 'textarea' },
  ];
  const incomeFields = () => [
    { key: 'amount', label: '금액', type: 'money', required: true, big: true },
    { key: 'title', label: '수입 내용', type: 'text', keepEmpty: true, placeholder: '예: 12월 월급' },
    { key: 'received_on', label: '날짜', type: 'date', required: true },
    { key: 'category_id', label: '카테고리', type: 'select', options: (cur) => catOptions('수입', cur) },
    { key: 'author', label: '작성자', type: 'segment', options: AUTHORS },
    { key: 'memo', label: '메모', type: 'textarea' },
  ];
  const SAVING_KINDS = ['납입', '이자', '만기수령', '중도해지', '일부출금'];
  const savingFields = () => [
    { key: 'product_id', label: '저축상품', type: 'select', required: true, options: (cur) => productOptions(cur) },
    { key: 'kind', label: '구분', type: 'select', required: true, options: SAVING_KINDS },
    { key: 'amount', label: '금액', type: 'money', required: true, big: true },
    { key: 'recorded_on', label: '날짜', type: 'date', required: true },
    { key: 'title', label: '내용', type: 'text', keepEmpty: true },
    { key: 'author', label: '작성자', type: 'segment', options: AUTHORS },
    { key: 'memo', label: '메모', type: 'textarea' },
  ];
  /** 만기수령·중도해지를 적으면 상품 상태도 같이 바꿀지 묻는다 */
  async function afterSavingRecord(values) {
    const next = values.kind === '만기수령' ? '만기' : values.kind === '중도해지' ? '중단' : null;
    if (!next) return;
    const product = state.data.products.find((p) => p.id === values.product_id);
    if (product && product.status === '진행중' && window.confirm(`'${product.name}' 상태를 '${next}'(으)로 바꿀까요?`)) {
      await saveRow('savings_products', product.id, { status: next });
    }
  }

  const ENTITIES = {
    fixed: {
      title: '고정지출(고정금액)', table: 'fixed_expenses', addLabel: '고정지출 추가',
      hint: () => {
        const live = state.data.fixedExpenses.filter((f) => C.fixedActiveInMonth(f, C.ymOf(today())));
        return `매달 같은 금액이 나가는 돈이에요. 지금 ${live.length}건, 한 달에 ${won(live.reduce((n, f) => n + Number(f.amount), 0))}이에요. 결제방식이 "직접 이체" 방식이면 이체 탭의 점검 목록에 올라와요.` + (D.notion ? ' 노션에서는 지출시작일의 날짜가 매달 결제일이에요.' : '');
      },
      rows: () => state.data.fixedExpenses,
      fields: () => [
        { key: 'name', label: '이름', type: 'text', required: true, placeholder: '예: 월세' },
        { key: 'amount', label: '금액', type: 'money', required: true },
        { key: 'pay_day', label: '결제일(매달 며칠)', type: 'day', required: true },
        { key: 'category_id', label: '카테고리', type: 'select', options: (cur) => catOptions('지출', cur) },
        { key: 'payment_method_id', label: '결제방식', type: 'select', options: (cur) => methodOptions(cur) },
        { key: 'start_on', label: '지출 시작일', type: 'date', required: true },
        { key: 'end_on', label: '지출 종료일 (없으면 비워 두기)', type: 'date' },
        { key: 'memo', label: '메모', type: 'textarea' },
      ],
      defaults: () => ({ start_on: `${C.ymOf(today())}-01`, pay_day: 25 }),
      line: (r) => ({
        title: r.name,
        sub: [`매달 ${r.pay_day}일`, catName(r.category_id), methodName(r.payment_method_id), r.end_on ? `${shortDate(r.end_on)}까지` : ''].filter(Boolean).join(' · '),
        right: won(r.amount),
        dim: !!(r.end_on && r.end_on < today()),
      }),
    },
    categories: {
      title: '카테고리·예산', table: 'categories', addLabel: '카테고리 추가',
      hint: () => '목표예산을 적어 두면 지출상태에서 남은 예산과 사용률이 보여요.' + (D.notion ? ' 이름에 "저축"이 들어간 카테고리는 지출이 아니라 저축으로 세요.' : ''),
      rows: () => state.data.categories,
      fields: () => [
        { key: 'name', label: '이름', type: 'text', required: true },
        { key: 'kind', label: '구분', type: 'segment', options: ['지출', '수입'] },
        { key: 'budget', label: '목표예산 (한 달)', type: 'money' },
        { key: 'saving', label: '저축으로 세기', type: 'bool', hint: '이 분류로 나간 돈은 지출이 아니라 저축으로 세요' },
        { key: 'sort', label: '정렬 순서 (작을수록 위)', type: 'money' },
        { key: 'archived', label: '숨기기', type: 'bool', hint: '입력 화면 목록에서 숨겨요' },
        { key: 'memo', label: '메모', type: 'textarea' },
      ],
      defaults: () => ({ kind: '지출', sort: 500 }),
      before: (v) => ({ ...v, sort: v.sort == null ? 0 : v.sort }),
      line: (r) => ({ title: r.name, sub: [r.saving ? '저축' : r.kind, r.archived ? '숨김' : ''].filter(Boolean).join(' · '), right: r.budget ? `예산 ${won(r.budget)}` : '', dim: r.archived }),
    },
    methods: {
      title: '결제방식', table: 'payment_methods', addLabel: '결제방식 추가',
      hint: () => (D.notion ? '이름에 "이체"가 들어간 결제방식으로 등록한 고정지출은 매달 이체했는지 점검해요.' : '"직접 이체"를 켠 결제방식으로 등록한 고정지출은 매달 이체했는지 점검해요.'),
      rows: () => state.data.methods,
      fields: () => [
        { key: 'name', label: '이름', type: 'text', required: true },
        { key: 'needs_transfer', label: '직접 이체', type: 'bool', hint: '내가 손으로 이체해야 하는 방식' },
        { key: 'sort', label: '정렬 순서 (작을수록 위)', type: 'money' },
        { key: 'archived', label: '숨기기', type: 'bool', hint: '입력 화면 목록에서 숨겨요' },
        { key: 'memo', label: '메모', type: 'textarea' },
      ],
      defaults: () => ({ sort: 500 }),
      before: (v) => ({ ...v, sort: v.sort == null ? 0 : v.sort }),
      line: (r) => ({ title: r.name, sub: [r.needs_transfer ? '직접 이체' : '자동결제', r.archived ? '숨김' : ''].filter(Boolean).join(' · '), right: '', dim: r.archived }),
    },
    wishlist: {
      title: '위시리스트', table: 'wishlist', addLabel: '위시 추가', own: true,
      fields: () => [
        { key: 'name', label: '제품명', type: 'text', required: true },
        { key: 'price', label: '금액', type: 'money' },
        { key: 'class', label: '분류', type: 'select', options: ['필요', '불필요'] },
        { key: 'priority', label: '우선순위', type: 'select', options: ['높음', '보통', '낮음'] },
        { key: 'status', label: '구매상태', type: 'select', required: true, options: ['구매전', '구매완료', '재구매'] },
        { key: 'bought_on', label: '구매일', type: 'date' },
        { key: 'link', label: '구매링크', type: 'url', placeholder: 'https://' },
        { key: 'memo', label: '메모', type: 'textarea' },
      ],
      defaults: () => ({ status: '구매전' }),
      line: (r) => ({ title: r.name, sub: [r.status, r.class, r.priority ? `우선순위 ${r.priority}` : ''].filter(Boolean).join(' · '), right: r.price != null ? won(r.price) : '', dim: r.status === '구매완료' }),
    },
    events: {
      title: '경조사', table: 'family_events', addLabel: '경조사 추가', own: true, order: ['event_on', false],
      fields: () => [
        { key: 'name', label: '이름', type: 'text', required: true },
        { key: 'kind', label: '종류', type: 'select', options: ['결혼', '부고', '돌잔치', '기타'] },
        { key: 'side', label: '누구 쪽', type: 'select', options: ['지호', '은비', '같이'] },
        { key: 'event_on', label: '날짜', type: 'date' },
        { key: 'sent', label: '보낸 금액', type: 'money' },
        { key: 'received', label: '받은 금액', type: 'money' },
        { key: 'settled', label: '정리 완료', type: 'bool', hint: '주고받은 게 정리됐어요' },
        { key: 'memo', label: '메모', type: 'textarea' },
      ],
      defaults: () => ({ event_on: today() }),
      line: (r) => ({
        title: r.name,
        sub: [r.kind, r.side ? `${r.side} 쪽` : '', r.event_on ? shortDate(r.event_on) : '', r.settled ? '정리 완료' : ''].filter(Boolean).join(' · '),
        right: [r.sent != null ? `보냄 ${won(r.sent)}` : '', r.received != null ? `받음 ${won(r.received)}` : ''].filter(Boolean).join(' / '),
        dim: r.settled,
      }),
    },
    accounts: {
      title: '통장', table: 'accounts', addLabel: '통장 추가', own: true,
      hint: '통장 이름과 역할만 적어요. 계좌번호는 적지 마세요.',
      fields: () => [
        { key: 'name', label: '통장 이름', type: 'text', required: true },
        { key: 'role', label: '역할', type: 'select', options: ['월급', '생활비', '비상금', '저축·투자', '기타'] },
        { key: 'purpose', label: '용도', type: 'text' },
        { key: 'monthly_transfer', label: '매달 이체액', type: 'money' },
        { key: 'transfer_day', label: '이체일(매달 며칠)', type: 'day' },
        { key: 'memo', label: '메모', type: 'textarea' },
      ],
      defaults: () => ({}),
      line: (r) => ({ title: r.name, sub: [r.role, r.purpose, r.transfer_day ? `매달 ${r.transfer_day}일` : ''].filter(Boolean).join(' · '), right: r.monthly_transfer != null ? won(r.monthly_transfer) : '' }),
    },
  };
  const productFields = () => [
    { key: 'name', label: '상품명', type: 'text', required: true },
    { key: 'kind', label: '종류', type: 'select', required: true, options: ['적금', '예금', '청약', '투자', '목적통장'] },
    { key: 'status', label: '상태', type: 'select', required: true, options: ['진행중', '만기', '중단'] },
    { key: 'joined_on', label: '가입일', type: 'date' },
    { key: 'matures_on', label: '만기일', type: 'date' },
    { key: 'monthly_amount', label: '월 납입액', type: 'money' },
    { key: 'target_amount', label: '목표금액', type: 'money' },
    { key: 'interest_rate', label: '이자율(%)', type: 'decimal', placeholder: '예: 3.5' },
    { key: 'memo', label: '메모', type: 'textarea' },
  ];

  // ───────────── 잠금·로그인 화면 ─────────────
  function isStandalone() {
    return window.navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }
  function renderLock(mode, message) {
    closeSheet();
    state.data = null; state.me = null; state.userId = null;
    const msg = h('p', { class: 'lock-msg' + (message ? ' bad' : '') }, message || '');
    const setBusy = (btn, busy, text) => { btn.disabled = busy; btn.textContent = text; };
    let body;
    if (!A.supported()) {
      body = h('p', { class: 'lock-msg bad' }, '이 브라우저에서는 패스키를 쓸 수 없어요. 아이폰의 사파리로 열어 주세요.');
    } else if (mode === 'register') {
      const code = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXXX-XXXXX', maxlength: 14, class: 'code' });
      const device = h('input', { type: 'text', autocomplete: 'off', placeholder: '예: 지호 아이폰', maxlength: 30 });
      const btn = h('button', {
        type: 'button', class: 'primary wide',
        onclick: async () => {
          if (!code.value.trim()) { msg.textContent = '등록 코드를 입력해 주세요.'; msg.className = 'lock-msg bad'; return; }
          setBusy(btn, true, '등록하는 중…');
          try {
            await A.register(code.value, device.value.trim() || '아이폰');
            await enter();
          } catch (e) {
            msg.textContent = e.message; msg.className = 'lock-msg bad';
            setBusy(btn, false, '이 기기 등록하기');
          }
        },
      }, '이 기기 등록하기');
      body = h('div', { class: 'lock-form' },
        h('div', { class: 'field' }, h('span', { class: 'label' }, '등록 코드'), code),
        h('div', { class: 'field' }, h('span', { class: 'label' }, '기기 이름'), device),
        btn,
        h('p', { class: 'hint' }, '등록하면 Face ID로 확인하는 패스키가 이 기기에 저장돼요. 코드는 한 번만 쓸 수 있어요.'),
        h('button', { type: 'button', class: 'link', onclick: () => renderLock('login') }, '이미 등록했어요'));
    } else {
      const btn = h('button', {
        type: 'button', class: 'primary wide',
        onclick: async () => {
          setBusy(btn, true, '확인하는 중…');
          try { await A.login('button'); await enter(); }
          catch (e) {
            msg.textContent = e.message; msg.className = 'lock-msg bad';
            setBusy(btn, false, 'Face ID로 로그인');
          }
        },
      }, 'Face ID로 로그인');
      body = h('div', { class: 'lock-form' },
        btn,
        h('button', { type: 'button', class: 'link', onclick: () => renderLock('register') }, '처음이에요 (등록 코드 입력)'),
        isStandalone() ? null : h('p', { class: 'hint' }, '사파리의 공유 버튼에서 "홈 화면에 추가"를 누르면 앱처럼 쓸 수 있어요.'));
    }
    $app.className = 'lock';
    $app.replaceChildren(h('div', { class: 'lock-card' },
      h('div', { class: 'lock-logo', 'aria-hidden': 'true' }, '₩'),
      h('h1', {}, '가계부'),
      msg, body));
  }
  async function lock(message) {
    try { await A.logout(); } catch (e) { /* 무시 */ }
    renderLock('login', message);
  }
  /** 로그인 직후: 데이터를 불러와 본 화면으로 */
  async function enter() {
    const { data } = await db.auth.getSession();
    if (!data.session) { renderLock('login'); return; }
    state.userId = data.session.user.id;
    $app.className = 'boot';
    $app.replaceChildren(h('p', { class: 'boot-text' }, '불러오는 중…'));
    try {
      await D.init();
      await loadAll();
      render();
      // 알림을 켠 폰이면 서비스 워커를 지금 파일로 맞춰 둔다 (앱이 새로 올라오면 파일 이름이 바뀐다)
      if (pushSupported() && Notification.permission === 'granted') swReady().catch(() => {});
    } catch (e) {
      console.error(e);
      if (isAuthProblem(e)) await lock('이 계정은 가계부를 볼 수 없어요.');
      else renderLock('login', '불러오지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.');
    }
  }

  // ───────────── 본 화면 ─────────────
  function setTab(tab) { state.tab = tab; state.sub = null; state.productId = null; state.homeSub = null; state.catFilter = null; render(); window.scrollTo(0, 0); }
  async function setMonth(ym) { state.ym = ym; state.day = null; await run(reload); }
  function go(patch) { Object.assign(state, { sub: null, productId: null, homeSub: null, catFilter: null }, patch); render(); window.scrollTo(0, 0); }

  function monthBar() {
    const isNow = state.ym === C.ymOf(today());
    return h('div', { class: 'monthbar' },
      h('button', { type: 'button', class: 'ghost', 'aria-label': '이전 달', onclick: () => setMonth(C.addMonths(state.ym, -1)) }, '‹'),
      h('button', { type: 'button', class: 'month' + (isNow ? '' : ' other'), onclick: () => { if (!isNow) setMonth(C.ymOf(today())); } },
        monthLabel(state.ym), isNow ? null : h('small', {}, ' 이번 달로')),
      h('button', { type: 'button', class: 'ghost', 'aria-label': '다음 달', onclick: () => setMonth(C.addMonths(state.ym, 1)) }, '›'));
  }
  const card = (title, ...kids) => h('section', { class: 'card' }, title ? h('h3', {}, title) : null, kids);
  const kv = (k, v, cls) => h('div', { class: 'kv' + (cls ? ' ' + cls : '') }, h('span', {}, k), h('b', {}, v));
  function bar(ratio, cls) {
    const fill = h('i', { class: cls || '' });
    fill.style.width = `${Math.max(0, Math.min(1, ratio || 0)) * 100}%`;
    return h('div', { class: 'bar' }, fill);
  }
  function rowItem(line, onclick) {
    return h(onclick ? 'button' : 'div', { type: onclick ? 'button' : null, class: 'row' + (line.dim ? ' dim' : ''), onclick },
      h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, line.title), line.sub ? h('div', { class: 'row-sub' }, line.sub) : null),
      line.right ? h('div', { class: 'row-right ' + (line.rightClass || '') }, line.right) : null);
  }

  /** 새 지출을 적는 창 (달력에서 고른 날짜로) */
  function addExpenseSheet(date) {
    editSheet({
      title: '지출 적기', table: 'expenses', fields: expenseFields('변동'),
      defaults: { spent_on: date, author: state.me, payment_method_id: lastMethod(state.me) },
      before: (v) => ({ ...v, kind: '변동' }),
      after: (v) => { try { if (v.payment_method_id) localStorage.setItem(`gagyebu.method.${v.author}`, v.payment_method_id); } catch (e) { /* 무시 */ } },
    });
  }
  const openExpense = (e) => editSheet({
    title: e.kind === '고정변동' ? '고정지출(변동금액) 수정' : '지출 수정', table: 'expenses', row: e,
    fields: [...expenseFields(e.kind), { key: 'checked', label: '체크', type: 'bool', hint: '확인한 지출로 표시' }],
  });
  const expenseSub = (e) => [e.kind === '고정변동' ? '고정(변동금액)' : '', e.source === 'shortcut' ? '자동 기록' : '', catName(e.category_id) || '분류 없음', methodName(e.payment_method_id), e.author].filter(Boolean).join(' · ');

  /** 한 번 눌러서 분류를 정하는 창 */
  function pickCategory(e) {
    const cats = state.data.categories.filter((c) => c.kind === '지출' && !c.archived);
    const body = h('div', { class: 'pick' }, cats.map((c) => h('button', {
      type: 'button', class: 'chip',
      onclick: async () => {
        const ok = await run(async () => { await saveRow('expenses', e.id, { category_id: c.id }); return true; }, `${c.name}(으)로 분류했어요`);
        if (ok) { closeSheet(); await run(reload); }
      },
    }, c.name)));
    openSheet('분류 고르기', [h('p', { class: 'muted' }, `${e.title || '지출'} · ${won(e.amount)}`), body], null);
  }

  /** 첫 화면 달력: 날짜마다 그날 쓴 변동지출 */
  function calendarCard(d) {
    const t = today();
    const daily = C.dailySpend(d, state.ym);
    const s = C.monthSummary(d, state.ym, t);
    const sel = state.day && C.ymOf(state.day) === state.ym ? state.day : (C.ymOf(t) === state.ym ? t : null);
    const cells = C.calendarWeeks(state.ym).flat().map((date) => {
      if (!date) return h('span', { class: 'cal-cell blank' });
      const info = daily.byDay[date];
      return h('button', {
        type: 'button',
        class: 'cal-cell' + (date === t ? ' today' : '') + (date === sel ? ' sel' : '') + (info ? ' has' : ''),
        'aria-label': `${dateLabel(date)} 변동지출 ${won(info ? info.amount : 0)}`,
        onclick: () => { state.day = date; render(); },
      },
      h('span', { class: 'cal-day' }, Number(date.slice(8))),
      h('span', { class: 'cal-amt' }, info ? C.shortWon(info.amount) : ''));
    });
    const saving = C.savingIds(d);
    const dayRows = sel ? d.expenses.filter((e) => e.spent_on === sel && e.kind === '변동' && !saving.has(e.category_id)) : [];
    const dayTotal = dayRows.reduce((n, e) => n + Number(e.amount), 0);
    return h('section', { class: 'card hero' },
      h('span', { class: 'muted' }, '이번 달 변동지출'),
      h('div', { class: 'hero-num' }, won(daily.total)),
      h('div', { class: 'muted' }, AUTHORS.map((a) => `${a} ${won(s.byAuthor[a] || 0)}`).join(' · ')),
      h('div', { class: 'cal-head' }, ['일', '월', '화', '수', '목', '금', '토'].map((w) => h('span', {}, w))),
      h('div', { class: 'cal' }, cells),
      sel ? h('div', { class: 'day-panel' },
        h('div', { class: 'day-head' },
          h('b', {}, dateLabel(sel)),
          h('span', {}, dayRows.length ? `${dayRows.length}건 · ${won(dayTotal)}` : '쓴 돈 없음')),
        dayRows.map((e) => rowItem({ title: e.title || catName(e.category_id) || '지출', sub: expenseSub(e), right: won(e.amount) }, () => openExpense(e))),
        h('button', { type: 'button', class: 'ghost wide', onclick: () => addExpenseSheet(sel) }, '＋ 이 날 지출 적기')) : null);
  }

  // ───────────── 내가 적은, 분류 없는 지출 (첫 화면 맨 위) ─────────────
  // 폰이 잠겨 있을 때 단축어가 적은 지출은 분류가 비어 있다. 로그인한 사람 것만 모아 한 번 눌러 고르게 한다.
  const SKIP_KEY = 'gagyebu.skipcat';
  function skippedIds() {
    try { const v = JSON.parse(localStorage.getItem(SKIP_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function skipCategory(e) {
    try { localStorage.setItem(SKIP_KEY, JSON.stringify([...skippedIds(), String(e.id)].slice(-300))); } catch (err) { /* 무시 */ }
    state.skipOnce = [...(state.skipOnce || []), String(e.id)];
    render();
  }
  function myUncategorized(d) {
    const gone = new Set([...skippedIds(), ...(state.skipOnce || [])]);
    return d.expenses.filter((e) => e.author === state.me && !e.category_id && !gone.has(String(e.id)));
  }
  function setCategory(e, c) {
    return run(async () => {
      await saveRow('expenses', e.id, { category_id: c.id });
      e.category_id = c.id;
      render();
    }, `${c.name}(으)로 분류했어요`);
  }
  function mineCard(d) {
    const list = myUncategorized(d);
    if (!list.length) return null;
    const cats = d.categories.filter((c) => c.kind === '지출' && !c.archived);
    const shown = state.mineAll ? list : list.slice(0, 3);
    return h('section', { class: 'card mine' },
      h('h3', {}, `분류를 고를 내 지출 ${list.length}건`),
      h('p', { class: 'muted' }, '분류를 누르면 바로 정해져요.'),
      shown.map((e) => h('div', { class: 'mine-item' },
        h('button', { type: 'button', class: 'mine-head', onclick: () => openExpense(e), 'aria-label': `${e.title || '지출'} 고치기` },
          h('span', { class: 'mine-title' }, e.title || '지출'),
          h('span', { class: 'mine-sub' }, dateLabel(e.spent_on)),
          h('b', {}, won(e.amount))),
        h('div', { class: 'chips' },
          cats.map((c) => h('button', { type: 'button', class: 'chip', onclick: () => setCategory(e, c) }, c.name)),
          h('button', { type: 'button', class: 'chip skip', onclick: () => skipCategory(e) }, '분류 없이 두기')))),
      list.length > shown.length
        ? h('button', { type: 'button', class: 'link', onclick: () => { state.mineAll = true; render(); } }, `${list.length - shown.length}건 더 보기`)
        : null);
  }

  function viewHome() {
    const d = state.data;
    const t = today();
    const s = C.monthSummary(d, state.ym, t);
    const tr = C.transferList(d, state.ym, t);
    const over = C.categoryStats(d, state.ym).filter((c) => !c.saving && c.budget && c.usage > 1);
    const stats = d.products.map((p) => C.productStats(p, d.savingsRecords, t));
    const warnings = stats.reduce((n, st) => n + st.warnings.length, 0);
    const note = h('textarea', { rows: 2, placeholder: '이번 달에 기억할 것', value: (d.note && d.note.memo) || '' });

    let transferCard;
    if (!tr.manual.length) {
      transferCard = null;
    } else if (tr.noRecord) {
      transferCard = card('직접 이체', h('p', { class: 'muted' }, '이 달은 이체 기록이 없어요.'));
    } else if (!tr.pending.length) {
      transferCard = card('직접 이체', h('p', { class: 'good' }, `✅ ${tr.manual.length}건 모두 이체했어요.`));
    } else {
      transferCard = h('button', { type: 'button', class: 'card tap' + (tr.overdue ? ' alert' : ''), onclick: () => setTab('transfer') },
        h('h3', {}, '직접 이체'),
        h('p', { class: 'strong' }, `${tr.pending.length}건 남음 · ${won(tr.pendingAmount)}`),
        h('p', { class: 'muted' }, tr.overdue ? `🔴 결제일이 지난 것이 ${tr.overdue}건 있어요` : `다음: ${tr.pending[0].fx.name} (${tr.pending[0].status.label})`));
    }

    // 맨 위 카드에서 이미 고르게 보여 준 내 것은 빼고, 남은 것(다른 사람 것, 분류 없이 두기로 한 것)만 아래에서 알린다
    const mineIds = new Set(myUncategorized(d).map((e) => e.id));
    const month = C.monthRange(state.ym);
    const restUncategorized = s.uncategorized - d.expenses.filter((e) => mineIds.has(e.id) && e.spent_on >= month.start && e.spent_on <= month.end).length;
    return [
      mineCard(d),
      monthBar(),
      calendarCard(d),
      restUncategorized > 0 ? h('button', { type: 'button', class: 'card tap', onclick: () => go({ tab: 'list', filter: '분류 없음' }) },
        h('h3', {}, '분류 없는 내역'),
        h('p', { class: 'strong' }, `${restUncategorized}건`),
        h('p', { class: 'muted' }, '눌러서 분류를 골라 주세요. 분류가 있어야 통계가 정확해요.')) : null,
      transferCard,
      card('이번 달 요약',
        kv('수입', won(s.income)),
        kv('지출', won(s.totalExpense)),
        kv('변동지출', won(s.variable), 'sub'),
        kv('고정지출 (변동금액)', won(s.fixedVariable), 'sub'),
        kv('고정지출 (고정금액)', won(s.fixedFixed), 'sub'),
        kv('저축', won(s.savingTotal)),
        s.savingsPaid ? [kv('매달 저축·예비저축', won(s.savingFixed + s.savingSpent), 'sub'), kv('저축상품 납입', won(s.savingsPaid), 'sub')] : null,
        h('hr'),
        kv('남은 돈', won(s.remaining), 'total' + (s.remaining < 0 ? ' neg' : ''))),
      h('button', { type: 'button', class: 'card tap', onclick: () => go({ tab: 'status' }) },
        h('h3', {}, '지출상태'),
        s.budgetTotal > 0 ? [
          bar(s.budgetUsed, s.budgetUsed > 1 ? 'over' : ''),
          kv('예산 대비', `${C.pct(s.budgetUsed)} 사용`),
          kv('남은 예산', won(s.budgetLeft), s.budgetLeft < 0 ? 'neg' : ''),
        ] : h('p', { class: 'muted' }, '분류에 목표예산을 적으면 남은 예산이 보여요.'),
        over.length ? h('p', { class: 'bad small' }, `예산을 넘은 분류: ${over.map((c) => c.name).join(', ')}`) : null,
        h('p', { class: 'link left' }, '분류별로 보기 ›')),
      card('저축',
        kv('이번 달 저축', won(s.savingTotal)),
        kv('이번 달 저축률', s.savingsRate == null ? '-' : C.pct(s.savingsRate)),
        d.products.length ? kv('저축 총액 (진행중 상품)', won(s.savingsTotal)) : null,
        warnings ? h('button', { type: 'button', class: 'link warn', onclick: () => { state.tab = 'more'; state.sub = 'savings'; render(); } }, `⚠️ 확인할 저축상품 ${warnings}건`) : null),
      card('이번 달 메모', note,
        h('button', {
          type: 'button', class: 'ghost right',
          onclick: () => run(async () => {
            must(await db.from('month_notes').upsert({ month: `${state.ym}-01`, memo: note.value.trim() || null }));
            await reload();
          }, '메모를 저장했어요'),
        }, '메모 저장')),
    ];
  }

  /** 지출상태: 분류마다 예산과 쓴 돈을 한눈에 (노션 ver.2의 지출상태 화면) */
  function viewStatus() {
    const d = state.data;
    const s = C.monthSummary(d, state.ym, today());
    const rows = C.categoryStats(d, state.ym).filter((c) => c.spent || c.budget);
    const spend = rows.filter((c) => !c.saving);
    const save = rows.filter((c) => c.saving);
    const methods = C.methodStats(d, state.ym).filter((m) => m.spent || m.last);
    const tile = (c) => {
      const overBudget = c.budget > 0 && c.usage > 1;
      let left;
      if (!c.budget) left = '예산 없음';
      else if (c.saving) left = c.left > 0 ? `목표까지 ${won(c.left)}` : '목표를 채웠어요';
      else left = c.left >= 0 ? `${won(c.left)} 남음` : `${won(-c.left)} 초과`;
      return h('button', { type: 'button', class: 'tile' + (overBudget && !c.saving ? ' over' : ''), onclick: () => go({ tab: 'list', filter: '전체', catFilter: c.id }) },
        h('div', { class: 'tile-name' }, c.name),
        h('div', { class: 'tile-num' }, won(c.spent)),
        bar(c.budget ? c.usage : 0, overBudget && !c.saving ? 'over' : ''),
        h('div', { class: 'tile-left' }, left),
        h('div', { class: 'tile-sub' }, c.budget ? `${c.saving ? '목표' : '예산'} ${won(c.budget)} · ${C.pct(c.usage)}` : `지난달 ${won(c.last)}`));
    };
    return [
      h('h2', { class: 'page-title' }, '지출상태'),
      monthBar(),
      card('전체',
        s.budgetTotal > 0 ? bar(s.budgetUsed, s.budgetUsed > 1 ? 'over' : '') : null,
        kv('쓴 돈', won(s.totalExpense)),
        s.budgetTotal > 0 ? [
          kv('예산 합계', won(s.budgetTotal), 'sub'),
          kv('남은 예산', won(s.budgetLeft), s.budgetLeft < 0 ? 'neg' : ''),
        ] : null),
      spend.length ? [h('h3', { class: 'section-title' }, '지출'), h('div', { class: 'tiles' }, spend.map(tile))]
        : h('p', { class: 'empty' }, '이 달에 쓴 돈이 없어요.'),
      save.length ? [h('h3', { class: 'section-title' }, '저축'), h('div', { class: 'tiles' }, save.map(tile))] : null,
      h('p', { class: 'hint' }, '쓴 돈은 변동지출과 고정지출을 모두 더한 값이에요. 칸을 누르면 그 분류의 내역이 열려요.'),
      methods.length ? card('결제방식별 사용',
        methods.map((m) => h('div', { class: 'kv' }, h('span', {}, m.name, h('small', {}, ` 지난달 ${won(m.last)}`)), h('b', {}, won(m.spent))))) : null,
    ];
  }

  // ───────────── 체크 (확인한 지출 표시) ─────────────
  /** 체크할 수 있는 지출인지. 노션을 쓸 때 고정지출(변동금액)에는 체크 칸이 없다. */
  const canCheck = (e) => D.fields('expenses', [{ key: 'checked' }], e).length > 0;
  /** 목록에서 동그라미를 눌러 바로 체크하거나 푼다 */
  function toggleCheck(e) {
    const next = !e.checked;
    return run(async () => {
      await saveRow('expenses', e.id, { checked: next });
      e.checked = next;
      render();
    });
  }

  // 캡처에서 글자를 읽는 도구(Tesseract.js). 처음 쓸 때만 내려받고, 사진은 폰 밖으로 나가지 않는다.
  let ocrWorker = null;
  function ocrConfig() {
    const m = document.querySelector('meta[name="gagyebu-ocr"]');
    if (!m || typeof Worker === 'undefined') return null;
    const abs = (v) => new URL(v, document.baseURI).href;
    const get = (k) => m.getAttribute('data-' + k);
    if (!get('main') || !get('worker') || !get('core') || !get('lang')) return null;
    return { main: abs(get('main')), worker: abs(get('worker')), core: abs(get('core')), langPath: abs(get('lang-path') || '.').replace(/\/$/, ''), lang: get('lang') };
  }
  const loadScript = (src) => new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src; el.onload = resolve; el.onerror = () => reject(new Error('script load failed'));
    document.head.append(el);
  });
  async function ocrText(files, onStep) {
    const o = ocrConfig();
    if (!o) { const e = new Error('no ocr'); e.userMessage = '이 기기에서는 사진의 글자를 읽을 수 없어요. 글을 붙여 넣어 주세요.'; throw e; }
    try {
      if (!window.Tesseract) { onStep('글자 읽는 도구를 내려받는 중이에요 (처음 한 번만)'); await loadScript(o.main); }
      if (!ocrWorker) {
        ocrWorker = await window.Tesseract.createWorker(o.lang, 1, {
          workerPath: o.worker, corePath: o.core, langPath: o.langPath, gzip: false, cacheMethod: 'none', workerBlobURL: false,
        });
      }
      let out = '';
      for (let i = 0; i < files.length; i += 1) {
        onStep(files.length > 1 ? `글자를 읽는 중이에요 (${i + 1}/${files.length})` : '글자를 읽는 중이에요');
        const r = await ocrWorker.recognize(files[i]);
        out += `${r.data.text}\n`;
      }
      return out;
    } catch (err) {
      console.error(err);
      ocrWorker = null;
      const e = new Error('ocr failed'); e.userMessage = '사진의 글자를 읽지 못했어요. 캡처에서 글을 복사해 붙여 넣어 주세요.'; throw e;
    }
  }

  /** 카드 앱 이용내역 캡처(또는 붙여 넣은 글)와 기록을 맞춰 보고, 맞는 기록을 한 번에 체크한다 */
  function openCapture() {
    const d = state.data;
    const status = h('p', { class: 'muted', role: 'status' });
    const result = h('div', { class: 'capture-result' });
    const apply = h('button', { type: 'button', class: 'primary', disabled: true }, '체크하기');
    let todo = [];
    const line = (title, sub, right) => rowItem({ title, sub, right });
    const show = (text) => {
      const items = C.parseCapture(text, { ym: state.ym });
      const res = C.matchCapture(items, d.expenses, { ym: state.ym, checkable: canCheck });
      todo = res.matched.filter((m) => !m.already).map((m) => m.expense);
      result.replaceChildren();
      if (!items.length) {
        status.textContent = '금액을 찾지 못했어요. 이용내역이 보이게 다시 캡처하거나, 캡처에서 글을 복사해 붙여 넣어 주세요.';
        apply.disabled = true; apply.textContent = '체크하기';
        return;
      }
      status.textContent = `결제 ${items.length - res.cancelled.length}건을 읽었어요. 기록과 맞는 것 ${res.matched.length}건, 기록에 없는 것 ${res.missing.length}건이에요.`;
      const itemSub = (it) => [it.date ? shortDate(it.date) : '날짜 못 읽음', it.text].filter(Boolean).join(' · ');
      result.append(
        res.matched.length ? h('section', { class: 'card list' }, h('h3', {}, `기록과 맞는 결제 ${res.matched.length}건`),
          res.matched.map((m) => line(m.expense.title || catName(m.expense.category_id) || '지출',
            [shortDate(m.expense.spent_on), m.item.text, m.already ? '이미 체크됨' : ''].filter(Boolean).join(' · '), won(m.item.amount)))) : '',
        res.missing.length ? h('section', { class: 'card list' }, h('h3', {}, `기록에 없는 결제 ${res.missing.length}건`),
          res.missing.map((it) => line(it.text || '결제', itemSub(it), won(it.amount))),
          h('p', { class: 'hint pad' }, '내역에 빠졌거나, 금액이나 날짜가 다르게 적힌 것일 수 있어요. 글자를 잘못 읽었을 수도 있으니 캡처와 견줘 봐 주세요.')) : '',
        res.cancelled.length ? h('p', { class: 'hint' }, `취소된 결제 ${res.cancelled.length}건은 맞춰 보지 않았어요.`) : '');
      apply.disabled = !todo.length;
      apply.textContent = todo.length ? `${todo.length}건 체크하기` : '새로 체크할 것이 없어요';
    };
    const file = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'file', 'aria-label': '카드 이용내역 캡처 고르기' });
    file.addEventListener('change', async () => {
      const files = [...(file.files || [])];
      if (!files.length) return;
      result.replaceChildren(); apply.disabled = true;
      const text = await run(() => ocrText(files, (t) => { status.textContent = t; }));
      if (text === undefined) { status.textContent = '사진의 글자를 읽지 못했어요. 캡처에서 글을 복사해 아래에 붙여 넣어 주세요.'; return; }
      show(text);
    });
    const pasted = h('textarea', { rows: '4', placeholder: '캡처에서 글을 복사해 여기에 붙여 넣어도 돼요', 'aria-label': '캡처에서 복사한 글' });
    const byText = h('button', { type: 'button', class: 'ghost', onclick: () => {
      if (!pasted.value.trim()) { toast('붙여 넣은 글이 없어요.', true); return; }
      show(pasted.value);
    } }, '붙여 넣은 글로 찾기');
    apply.addEventListener('click', async () => {
      const list = todo.slice();
      if (!list.length) return;
      apply.disabled = true;
      const ok = await run(async () => {
        for (const e of list) { await saveRow('expenses', e.id, { checked: true }); e.checked = true; }
        return true;
      }, `${list.length}건을 체크했어요`);
      if (ok) closeSheet();
      render();
    });
    openSheet('캡처로 체크', h('div', { class: 'capture' },
      h('p', { class: 'muted' }, '카드 앱의 이용내역 화면을 캡처해서 고르면, 금액과 날짜가 같은 기록을 찾아 한 번에 체크해요. 사진은 이 폰 안에서만 읽고 밖으로 보내지 않아요.'),
      file, pasted, byText, status, result), [apply]);
  }

  function viewList() {
    const d = state.data;
    const inMonth = (date) => C.ymOf(date) === state.ym;
    const items = [];
    for (const e of d.expenses) {
      if (!inMonth(e.spent_on)) continue;
      items.push({
        date: e.spent_on, created: e.created_at, type: '지출', author: e.author, amount: -e.amount, cat: e.category_id || '',
        title: e.title || catName(e.category_id) || '지출',
        sub: expenseSub(e),
        open: () => openExpense(e),
        pick: e.category_id ? null : () => pickCategory(e),
        exp: canCheck(e) ? e : null,
      });
    }
    for (const i of d.incomes) {
      if (!inMonth(i.received_on)) continue;
      items.push({
        date: i.received_on, created: i.created_at, type: '수입', author: i.author, amount: i.amount, cat: i.category_id || '',
        title: i.title || catName(i.category_id) || '수입',
        sub: ['수입', catName(i.category_id), i.author].filter(Boolean).join(' · '),
        open: () => editSheet({ title: '수입 수정', table: 'incomes', row: i, fields: incomeFields() }),
      });
    }
    for (const r of d.savingsRecords) {
      if (!inMonth(r.recorded_on)) continue;
      items.push({
        date: r.recorded_on, created: r.created_at, type: '저축', author: r.author, amount: r.amount, neutral: true, cat: null,
        title: r.title || `${productName(r.product_id)} ${r.kind}`,
        sub: ['저축', productName(r.product_id), r.kind, r.author].filter(Boolean).join(' · '),
        open: () => editSheet({ title: '저축 기록 수정', table: 'savings_records', row: r, fields: savingFields(), after: afterSavingRecord }),
      });
    }
    const noCat = items.filter((i) => i.pick).length;
    const filters = ['전체', '지출', '수입', '저축', ...AUTHORS];
    if (noCat || state.filter === '분류 없음') filters.splice(1, 0, '분류 없음');
    const unchecked = items.filter((i) => i.exp && !i.exp.checked).length;
    if (items.some((i) => i.exp)) filters.splice(1, 0, '체크 안 함');
    const byCat = state.catFilter != null;
    const shown = items
      .filter((i) => !byCat || i.cat === state.catFilter)
      .filter((i) => state.filter === '전체' || i.type === state.filter || i.author === state.filter || (state.filter === '분류 없음' && i.pick) || (state.filter === '체크 안 함' && i.exp && !i.exp.checked))
      .sort((a, b) => b.date.localeCompare(a.date) || String(b.created).localeCompare(String(a.created)));
    const groups = [];
    for (const item of shown) {
      const last = groups[groups.length - 1];
      if (last && last.date === item.date) last.items.push(item);
      else groups.push({ date: item.date, items: [item] });
    }
    const total = (type) => shown.filter((i) => i.type === type).reduce((n, i) => n + Math.abs(i.amount), 0);
    const fixedLive = d.fixedExpenses.filter((f) => C.fixedActiveInMonth(f, state.ym));
    const fixedOfCat = byCat ? fixedLive.filter((f) => (f.category_id || '') === state.catFilter) : [];
    const fixedSum = (list) => list.reduce((n, f) => n + Number(f.amount), 0);
    const openFixed = (f) => editSheet({ title: '고정지출(고정금액) 수정', table: 'fixed_expenses', row: f, fields: ENTITIES.fixed.fields() });
    const row = (i) => {
      const item = rowItem({
        title: i.title, sub: i.sub,
        right: (i.neutral ? '' : i.amount > 0 ? '+' : '-') + won(Math.abs(i.amount)),
        rightClass: i.neutral ? 'neutral' : i.amount > 0 ? 'pos' : '',
      }, i.open);
      const check = i.exp ? h('button', {
        type: 'button', class: 'check' + (i.exp.checked ? ' on' : ''), 'aria-pressed': i.exp.checked ? 'true' : 'false',
        'aria-label': `${i.title} ${i.exp.checked ? '체크 풀기' : '체크하기'}`, onclick: () => toggleCheck(i.exp),
      }, '✓') : null;
      return i.pick || check ? h('div', { class: 'with-link' }, check, item,
        i.pick ? h('button', { type: 'button', class: 'ghost small', onclick: i.pick }, '분류') : null) : item;
    };
    const checkable = shown.filter((i) => i.exp);
    const checkedShown = checkable.filter((i) => i.exp.checked).length;
    return [
      monthBar(),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'ghost', onclick: () => openAdd('list') }, '＋ 직접 적기'),
        h('button', { type: 'button', class: 'ghost', onclick: openCapture }, '캡처로 체크')),
      byCat ? h('button', { type: 'button', class: 'chip on clear', onclick: () => { state.catFilter = null; render(); } },
        `${state.catFilter ? catName(state.catFilter) : '분류 없음'}만 보는 중 ✕`) : null,
      h('div', { class: 'chips' }, filters.map((f) => h('button', {
        type: 'button', class: 'chip' + (state.filter === f ? ' on' : ''),
        onclick: () => { state.filter = f; render(); },
      }, f === '분류 없음' ? `분류 없음 ${noCat}` : f === '체크 안 함' ? `체크 안 함 ${unchecked}` : f))),
      shown.length ? h('p', { class: 'muted sum' }, [`${shown.length}건`, total('지출') ? `지출 ${won(total('지출'))}` : '', total('수입') ? `수입 ${won(total('수입'))}` : '', checkable.length ? `체크 ${checkedShown}/${checkable.length}` : ''].filter(Boolean).join(' · ')) : null,
      groups.length ? groups.map((g) => h('section', { class: 'card list' },
        h('h3', {}, dateLabel(g.date),
          h('small', {}, ' ' + won(g.items.filter((i) => i.type === '지출').reduce((n, i) => n - i.amount, 0)))),
        g.items.map(row))) : h('p', { class: 'empty' }, state.filter === '분류 없음' ? '분류 없는 내역이 없어요.' : state.filter === '체크 안 함' ? '체크 안 한 지출이 없어요.' : '이 달에 적은 내역이 없어요.'),
      fixedOfCat.length ? h('section', { class: 'card list' },
        h('h3', {}, '매달 나가는 고정지출', h('small', {}, ' ' + won(fixedSum(fixedOfCat)))),
        fixedOfCat.map((f) => rowItem({ title: f.name, sub: `매달 ${f.pay_day}일 · ${methodName(f.payment_method_id) || '결제방식 없음'}`, right: won(f.amount) }, () => openFixed(f)))) : null,
      !byCat && fixedLive.length && (state.filter === '전체' || state.filter === '지출') ? card(null,
        h('p', { class: 'muted' }, `고정지출(고정금액) ${fixedLive.length}건, ${won(fixedSum(fixedLive))}은 매달 자동으로 더해져요. 이체 탭에서 볼 수 있어요.`)) : null,
    ];
  }

  /** 직접 입력 화면 열기. from = 돌아갈 탭 */
  function openAdd(from) { state.addBack = from || 'list'; setTab('add'); }
  function lastMethod(author) {
    try { return localStorage.getItem(`gagyebu.method.${author}`) || null; } catch (e) { return null; }
  }
  function viewAdd() {
    const types = ['지출', '고정(변동금액)', '수입', '저축'];
    const type = state.entryType;
    const t = today();
    const date = C.ymOf(t) === state.ym ? t : `${state.ym}-01`;
    let fields; let table; let defaults; let after; let before;
    if (type === '수입') {
      fields = incomeFields(); table = 'incomes';
      defaults = { received_on: date, author: state.me };
    } else if (type === '저축') {
      fields = savingFields(); table = 'savings_records';
      defaults = { recorded_on: date, author: state.me, kind: '납입' };
      after = afterSavingRecord;
    } else {
      const kind = type === '지출' ? '변동' : '고정변동';
      fields = expenseFields(kind); table = 'expenses';
      defaults = { spent_on: date, author: state.me, payment_method_id: lastMethod(state.me) };
      before = (v) => ({ ...v, kind });
      after = (v) => { try { if (v.payment_method_id) localStorage.setItem(`gagyebu.method.${v.author}`, v.payment_method_id); } catch (e) { /* 무시 */ } };
    }
    const addBar = backBar('직접 입력', () => setTab(state.addBack || 'list'));
    if (type === '저축' && !productOptions().length) {
      return [
        addBar,
        h('div', { class: 'chips' }, types.map((x) => h('button', { type: 'button', class: 'chip' + (x === type ? ' on' : ''), onclick: () => { state.entryType = x; render(); } }, x))),
        h('p', { class: 'empty' }, '진행중인 저축상품이 없어요. 더보기 → 저축 상품에서 먼저 만들어 주세요.'),
      ];
    }
    fields = D.fields(table, fields, null);
    const form = buildForm(fields, defaults);
    const btn = h('button', {
      type: 'button', class: 'primary wide',
      onclick: async () => {
        btn.disabled = true;
        const ok = await run(async () => {
          let values = form.read();
          if (before) values = before(values);
          await saveRow(table, null, values);
          if (after) await after(values);
          return true;
        }, '저장했어요');
        btn.disabled = false;
        if (ok) await run(reload);
      },
    }, '저장');
    return [
      addBar,
      h('div', { class: 'chips' }, types.map((x) => h('button', {
        type: 'button', class: 'chip' + (x === type ? ' on' : ''),
        onclick: () => { state.entryType = x; render(); },
      }, x))),
      type === '고정(변동금액)' ? h('p', { class: 'hint' }, '전기요금처럼 매달 나가지만 금액이 달라지는 지출이에요.') : null,
      h('section', { class: 'card' }, form.el, btn),
    ];
  }

  /** 보낼 돈 한 사람 몫에 들어간 내역 (신용카드·현금으로 나눠서). 지출 줄을 누르면 고치는 창이 열린다. */
  function openOwe(r, ym) {
    const line = (it) => {
      if (it.fixed) {
        return rowItem({
          title: it.fixed.name || '고정지출',
          sub: [shortDate(it.date), '고정지출', catName(it.fixed.category_id)].filter(Boolean).join(' · '),
          right: won(it.amount),
        });
      }
      const e = it.expense;
      return rowItem({
        title: e.title || catName(e.category_id) || '지출',
        sub: [shortDate(it.date), catName(e.category_id), e.kind === '고정변동' ? '고정지출(변동금액)' : '', e.checked ? '체크됨' : ''].filter(Boolean).join(' · '),
        right: won(it.amount),
      }, () => openExpense(e));
    };
    const part = (way, label, amount) => {
      const items = r.items.filter((it) => it.way === way);
      return items.length
        ? h('section', { class: 'card list' }, h('h3', {}, `${label} ${items.length}건 · ${won(amount)}`), items.map(line))
        : null;
    };
    openSheet(`${r.name}에게 보낼 돈`, h('div', { class: 'owe-detail' },
      h('p', { class: 'muted' }, `${monthLabel(ym)}에 신용카드와 현금으로 쓴 내역이에요.`),
      kv('합계', won(r.total), 'total'),
      r.items.length ? null : h('p', { class: 'hint' }, '들어간 내역이 없어요.'),
      part('card', '신용카드', r.card),
      part('cash', '현금', r.cash),
      r.items.some((it) => it.expense) ? h('p', { class: 'hint' }, '지출 줄을 누르면 고칠 수 있어요.') : null), []);
  }

  function viewTransfer() {
    const d = state.data;
    const t = today();
    const tr = C.transferList(d, state.ym, t);
    const month = `${state.ym}-01`;
    const ref = C.ymOf(t) === state.ym ? t : (state.ym < C.ymOf(t) ? C.monthRange(state.ym).end : month);
    const toggle = (item) => run(async () => {
      if (item.payment) await deleteRow('fixed_expense_payments', item.payment.id);
      else must(await db.from('fixed_expense_payments').insert({ fixed_expense_id: item.fx.id, month, paid_on: ref, paid_by: state.me }));
      await reload();
    }, item.payment ? '이체 표시를 지웠어요' : '이체했다고 표시했어요');
    const todo = tr.manual.filter((i) => i.status.state !== 'done');
    const markAll = () => {
      if (!window.confirm(`남은 ${todo.length}건을 모두 이체했다고 표시할까요?`)) return;
      run(async () => {
        must(await db.from('fixed_expense_payments').insert(todo.map((i) => ({ fixed_expense_id: i.fx.id, month, paid_on: ref, paid_by: state.me }))));
        await reload();
      }, '모두 이체했다고 표시했어요');
    };
    const transferRow = (item) => {
      const st = item.status;
      return h('div', { class: 'row transfer ' + st.state },
        h('div', { class: 'row-main' },
          h('div', { class: 'row-title' }, item.fx.name, h('small', {}, ' ' + won(item.fx.amount))),
          h('div', { class: 'row-sub' },
            [`매달 ${item.fx.pay_day}일`, methodName(item.fx.payment_method_id) || '결제방식 없음', catName(item.fx.category_id)].filter(Boolean).join(' · '),
            item.payment ? ` · ${shortDate(item.payment.paid_on)} ${item.payment.paid_by}` : ''),
          h('div', { class: 'status' }, st.label)),
        st.manual && st.state !== 'rest' ? h('button', {
          type: 'button', class: item.payment ? 'ghost' : 'primary small', onclick: () => toggle(item),
        }, item.payment ? '취소' : '이체함') : null);
    };
    const savings = d.products
      .map((p) => ({ p, st: C.productStats(p, d.savingsRecords, ref) }))
      .filter((x) => x.st.monthStatus);
    const paySaving = (x) => run(async () => {
      must(await db.from('savings_records').insert({
        product_id: x.p.id, kind: '납입', amount: x.p.monthly_amount, recorded_on: ref, title: '', author: state.me,
      }));
      await reload();
    }, '납입을 기록했어요');
    // 공용통장에서 사람별로 보낼 돈: 지난달에 각자 신용카드와 현금으로 쓴 돈
    const prevYm = C.addMonths(state.ym, -1);
    const owe = C.reimburse(d, prevYm);
    const soFar = C.reimburse(d, state.ym);
    const oweCard = card('공용통장에서 보낼 돈',
      owe.known ? [
        h('p', { class: 'muted' }, `${monthLabel(prevYm)}에 신용카드와 현금으로 쓴 돈이에요.`),
        owe.rows.map((r) => h('button', {
          type: 'button', class: 'row owe', 'aria-label': `${r.name}에게 보낼 돈 내역 보기`, onclick: () => openOwe(r, prevYm),
        },
          h('div', { class: 'row-main' },
            h('div', { class: 'row-title' }, `${r.name}에게`),
            h('div', { class: 'row-sub' }, `카드 ${won(r.card)} + 현금 ${won(r.cash)} · ${r.items.length}건`)),
          h('div', { class: 'row-right' }, won(r.total), h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')))),
        kv('보낼 돈 합계', won(owe.total), 'total'),
        owe.total > 0 ? h('p', { class: 'hint' }, '이름 줄을 누르면 그 돈에 들어간 내역이 보여요.') : null,
        owe.total === 0 ? h('p', { class: 'hint' }, `${monthLabel(prevYm)}에 카드나 현금으로 적힌 기록이 없어요.`) : null,
        owe.noMethod ? h('p', { class: 'hint' }, `${monthLabel(prevYm)} 기록 가운데 결제방식이 비어 있는 ${owe.noMethod}건(${won(owe.noMethodAmount)})은 빠져 있어요.`) : null,
        h('p', { class: 'hint' }, `${monthLabel(state.ym)} 지금까지: ` + (soFar.rows.map((r) => `${r.name} ${won(r.total)}`).join(' · ') || '기록 없음') + ' (다음 달에 보낼 돈)'),
        soFar.total > 0 ? h('div', { class: 'btn-row' }, soFar.rows.filter((r) => r.items.length).map((r) => h('button', {
          type: 'button', class: 'ghost small', onclick: () => openOwe(r, state.ym),
        }, `${r.name} 이번 달 내역`))) : null,
        soFar.noMethod ? h('p', { class: 'hint' }, `${monthLabel(state.ym)} 기록 가운데 결제방식이 비어 있는 ${soFar.noMethod}건(${won(soFar.noMethodAmount)})은 빠져 있어요. 내역에서 결제방식을 넣으면 합쳐져요.`) : null,
      ] : h('p', { class: 'muted' }, '결제방식에 "신용카드(이름)"이나 "현금"으로 시작하는 이름이 있으면 여기에 합계가 나와요.'));
    let head;
    if (tr.noRecord) head = h('p', { class: 'muted' }, '이 달은 이체 기록이 없어요. 이체했다면 눌러서 표시할 수 있어요.');
    else if (tr.pending.length) head = h('p', { class: tr.overdue ? 'bad' : 'strong' }, `${tr.pending.length}건 남음 · ${won(tr.pendingAmount)}`);
    else head = h('p', { class: 'good' }, '✅ 모두 이체했어요');
    return [
      monthBar(),
      oweCard,
      card('직접 이체할 고정지출',
        tr.manual.length ? [
          head,
          bar(tr.manualAmount ? tr.doneAmount / tr.manualAmount : 0),
          kv('이체한 돈', `${won(tr.doneAmount)} (${tr.done.length}건)`, 'sub'),
          kv('이번 달 이체할 돈 합계', `${won(tr.manualAmount)} (${tr.manual.length}건)`, 'sub'),
          todo.length > 1 ? h('button', { type: 'button', class: 'ghost wide', onclick: markAll }, `남은 ${todo.length}건 한 번에 표시`) : null,
        ] : h('p', { class: 'muted' }, '직접 이체할 고정지출이 없어요. 더보기 → 고정지출에서 결제방식을 "계좌이체"처럼 직접 이체하는 방식으로 등록하면 여기에 나와요.')),
      todo.length ? h('section', { class: 'card list' }, h('h3', {}, '아직 이체 안 한 것'), todo.map(transferRow)) : null,
      tr.done.length ? h('section', { class: 'card list' }, h('h3', {}, '이체한 것'), tr.done.map(transferRow)) : null,
      tr.auto.length ? h('section', { class: 'card list' }, h('h3', {}, '자동으로 결제되는 고정지출'), tr.auto.map(transferRow)) : null,
      tr.rest.length ? h('section', { class: 'card list' }, h('h3', {}, '쉬는 항목 (0원)'), tr.rest.map(transferRow),
        h('p', { class: 'hint pad' }, '금액이 0원이라 이체할 목록에서 뺐어요. 더보기 → 고정지출에서 금액을 넣으면 다시 올라와요.')) : null,
      savings.length ? card('저축 납입',
        savings.map((x) => h('div', { class: 'row transfer ' + (x.st.monthStatus === 'done' ? 'done' : 'upcoming') },
          h('div', { class: 'row-main' },
            h('div', { class: 'row-title' }, x.p.name, h('small', {}, ' ' + won(x.p.monthly_amount))),
            h('div', { class: 'status' }, x.st.monthStatus === 'done' ? `✅ 이번 달 납입함 (${won(x.st.paidThisMonth)})`
              : x.st.monthStatus === 'partial' ? `일부만 납입 (${won(x.st.paidThisMonth)})` : '아직 납입 기록이 없어요')),
          x.st.monthStatus === 'done' ? null : h('button', { type: 'button', class: 'primary small', onclick: () => paySaving(x) }, '납입 기록')))) : null,
    ];
  }

  // ───────────── 더보기 ─────────────
  const backBar = (title, onback) => h('div', { class: 'backbar' },
    h('button', { type: 'button', class: 'ghost', onclick: onback || (() => { state.sub = null; state.productId = null; render(); }) }, '‹ 뒤로'),
    h('h2', {}, title));

  async function viewEntity(key) {
    const ent = ENTITIES[key];
    let rows;
    if (ent.own) {
      const [col, asc] = ent.order || ['created_at', false];
      rows = must(await db.from(ent.table).select('*').order(col, { ascending: asc, nullsFirst: false }));
    } else rows = ent.rows();
    const open = (row) => editSheet({ title: row ? `${ent.title} 수정` : ent.addLabel, table: ent.table, row, defaults: ent.defaults(), fields: ent.fields(), before: ent.before });
    return [
      backBar(ent.title),
      ent.hint ? h('p', { class: 'hint' }, typeof ent.hint === 'function' ? ent.hint() : ent.hint) : null,
      h('button', { type: 'button', class: 'primary wide', onclick: () => open(null) }, '＋ ' + ent.addLabel),
      rows.length ? h('section', { class: 'card list' }, rows.map((r) => {
        const line = ent.line(r);
        const item = rowItem(line, () => open(r));
        if (key === 'wishlist' && r.link && /^https:\/\//.test(r.link)) {
          return h('div', { class: 'with-link' }, item, h('a', { href: r.link, target: '_blank', rel: 'noopener noreferrer' }, '링크'));
        }
        return item;
      })) : h('p', { class: 'empty' }, '아직 없어요.'),
    ];
  }

  function viewSavings() {
    const d = state.data;
    const t = today();
    const openProduct = (row) => editSheet({ title: row ? '저축상품 수정' : '저축상품 추가', table: 'savings_products', row, defaults: { kind: '적금', status: '진행중', joined_on: t }, fields: productFields() });
    if (state.productId) {
      const p = d.products.find((x) => x.id === state.productId);
      if (!p) { state.productId = null; return viewSavings(); }
      const st = C.productStats(p, d.savingsRecords, t);
      const records = d.savingsRecords.filter((r) => r.product_id === p.id);
      return [
        backBar(p.name, () => { state.productId = null; render(); }),
        st.warnings.map((w) => h('p', { class: 'warnbox' }, '⚠️ ' + w)),
        card(`${p.kind} · ${p.status}`,
          kv('현재 잔액', won(st.balance)),
          st.target ? [bar(st.progress), kv('달성률', `${C.pct(st.progress)} (목표 ${won(st.target)})`)] : null,
          kv('누적 납입', won(st.paid)),
          kv('받은 이자', won(st.interest)),
          kv('출금액', won(st.withdrawn)),
          st.finalProfit != null ? kv('최종 수익', won(st.finalProfit), st.finalProfit < 0 ? 'neg' : '') : null,
          p.monthly_amount ? kv('월 납입액', won(p.monthly_amount)) : null,
          p.interest_rate != null ? kv('이자율', `${p.interest_rate}%`) : null,
          p.joined_on ? kv('가입일', shortDate(p.joined_on), 'sub') : null,
          p.matures_on ? kv('만기일', shortDate(p.matures_on) + (st.daysLeft != null ? ` (${st.daysLeft >= 0 ? st.daysLeft + '일 남음' : -st.daysLeft + '일 지남'})` : ''), 'sub') : null,
          st.monthlyNeeded != null ? kv('목표까지 월 필요액', won(st.monthlyNeeded), 'sub') : null,
          p.memo ? h('p', { class: 'muted' }, p.memo) : null),
        h('div', { class: 'btn-row' },
          h('button', { type: 'button', class: 'primary', onclick: () => editSheet({ title: '저축 기록 추가', table: 'savings_records', defaults: { product_id: p.id, kind: '납입', recorded_on: t, author: state.me, amount: p.monthly_amount }, fields: savingFields(), after: afterSavingRecord }) }, '＋ 기록 추가'),
          h('button', { type: 'button', class: 'ghost', onclick: () => openProduct(p) }, '상품 수정')),
        records.length ? h('section', { class: 'card list' }, h('h3', {}, '기록'), records.map((r) => rowItem({
          title: r.title || r.kind, sub: [shortDate(r.recorded_on), r.kind, r.author].join(' · '), right: won(r.amount), rightClass: 'neutral',
        }, () => editSheet({ title: '저축 기록 수정', table: 'savings_records', row: r, fields: savingFields(), after: afterSavingRecord })))) : h('p', { class: 'empty' }, '아직 기록이 없어요.'),
      ];
    }
    const rows = d.products.map((p) => ({ p, st: C.productStats(p, d.savingsRecords, t) }));
    const total = rows.filter((x) => x.p.status === '진행중').reduce((s, x) => s + x.st.balance, 0);
    return [
      backBar('저축 상품'),
      card(null, kv('저축 총액 (진행중 상품)', won(total)),
        h('p', { class: 'muted' }, '만기수령·중도해지로 받은 돈은 수입에 다시 적지 않아요. 일부출금은 상태를 진행중으로 둬요.')),
      h('button', { type: 'button', class: 'primary wide', onclick: () => openProduct(null) }, '＋ 저축상품 추가'),
      rows.length ? rows.map((x) => h('button', { type: 'button', class: 'card tap' + (x.st.closed ? ' dim' : ''), onclick: () => { state.productId = x.p.id; render(); window.scrollTo(0, 0); } },
        h('div', { class: 'cat-head' }, h('span', {}, x.p.name, h('small', {}, ` ${x.p.kind} · ${x.p.status}`)), h('b', {}, won(x.st.balance))),
        x.st.target ? bar(x.st.progress) : null,
        h('div', { class: 'cat-sub' },
          [x.st.target ? `달성률 ${C.pct(x.st.progress)}` : '',
            x.st.monthStatus === 'done' ? '이번 달 납입함' : x.st.monthStatus ? '이번 달 납입 전' : '',
            x.st.daysLeft != null && x.st.daysLeft >= 0 ? `만기까지 ${x.st.daysLeft}일` : '',
            x.st.finalProfit != null ? `최종 수익 ${won(x.st.finalProfit)}` : ''].filter(Boolean).join(' · ')),
        x.st.warnings.map((w) => h('div', { class: 'warn' }, '⚠️ ' + w)))) : h('p', { class: 'empty' }, '아직 저축상품이 없어요.'),
    ];
  }

  // ───────────── 폰 알림 (분류를 안 고른 지출 알려 주기) ─────────────
  // 아이폰에서는 홈 화면에 추가한 앱에서만 된다 (iOS 16.4 이상). 알림은 이 폰이 서버에 "구독"을 맡겨 두면 온다.
  const pushSupported = () => !!(navigator.serviceWorker && window.PushManager && window.Notification);
  function swPath() {
    const m = document.querySelector('meta[name="gagyebu-sw"]');
    return (m && m.dataset.src) || null;
  }
  let swReg = null;
  async function swReady() {
    if (!pushSupported() || !swPath()) return null;
    if (!swReg) swReg = await navigator.serviceWorker.register(swPath());
    return swReg;
  }
  async function pushCall(body) {
    const cfg = window.GAGYEBU_CONFIG;
    const { data } = await db.auth.getSession();
    const token = data.session && data.session.access_token;
    if (!token) { const e = new Error('not authenticated'); e.code = '401'; throw e; }
    let res;
    try {
      res = await fetch(`${cfg.supabaseUrl}/functions/v1/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: cfg.supabaseKey, Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
    } catch (err) {
      const e = new Error('network'); e.userMessage = '인터넷 연결을 확인하고 다시 해 주세요.'; throw e;
    }
    const out = await res.json().catch(() => ({}));
    if (res.status === 401) { const e = new Error('not authenticated'); e.code = '401'; throw e; }
    if (!res.ok) { const e = new Error(out.error || 'push failed'); e.userMessage = out.message || '처리하지 못했어요. 잠시 뒤 다시 해 주세요.'; throw e; }
    return out;
  }
  const keyBytes = (b64u) => {
    const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64u.length % 4)) % 4);
    return Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  };
  /** 이 폰의 알림이 켜져 있는지 (폰의 구독이 있고, 서버에도 내 이름으로 적혀 있는지) */
  async function pushState() {
    if (!pushSupported() || !swPath()) return { supported: false };
    try {
      const reg = await swReady();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (!sub || Notification.permission !== 'granted') return { supported: true, on: false, denied: Notification.permission === 'denied' };
      const out = await pushCall({ op: 'status', endpoint: sub.endpoint });
      return { supported: true, on: !!out.on };
    } catch (e) {
      console.error(e);
      return { supported: true, on: false };
    }
  }
  async function pushOn() {
    // 허락 창은 버튼을 누른 바로 그때 띄워야 한다 (아이폰 규칙). 그래서 다른 일보다 먼저 묻는다.
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      const e = new Error('denied'); e.userMessage = '알림이 허용되지 않았어요. 아이폰 설정 > 알림 > 가계부에서 켤 수 있어요.'; throw e;
    }
    const reg = await swReady();
    await navigator.serviceWorker.ready;
    const { key } = await pushCall({ op: 'key' });
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    await pushCall({ op: 'subscribe', endpoint: sub.endpoint });
  }
  async function pushOff() {
    const reg = await swReady();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!sub) return;
    await pushCall({ op: 'unsubscribe', endpoint: sub.endpoint });
    await sub.unsubscribe();
  }
  function pushCard(st) {
    const about = h('p', { class: 'muted' }, '단축어가 지출을 적었는데 분류를 고르지 않고 넘어가면(폰이 잠겨 있을 때처럼) 조금 뒤 이 폰으로 알려 줘요. 알림을 누르면 앱이 열리고, 첫 화면 맨 위에서 바로 고를 수 있어요. 사람마다 자기 폰에서 한 번 켜요.');
    if (!st.supported) {
      return card('폰 알림', about, h('p', { class: 'hint' }, '이 화면에서는 알림을 켤 수 없어요. 아이폰 홈 화면에 추가한 가계부 앱에서 열어 주세요.'));
    }
    return card('폰 알림', about,
      kv('이 폰', st.on ? '켜짐' : '꺼짐'),
      st.denied ? h('p', { class: 'hint' }, '아이폰 설정 > 알림 > 가계부에서 알림을 허용한 뒤 다시 켜 주세요.') : null,
      h('div', { class: 'btn-row' },
        st.on
          ? [
            h('button', { type: 'button', class: 'ghost', onclick: () => run(async () => { await pushCall({ op: 'test' }); }, '시험 알림을 보냈어요. 곧 폰에 떠요') }, '시험 알림 보내기'),
            h('button', { type: 'button', class: 'danger small', onclick: async () => { await run(pushOff, '알림을 껐어요'); render(); } }, '알림 끄기'),
          ]
          : h('button', { type: 'button', class: 'primary small', onclick: async () => { await run(pushOn, '알림을 켰어요'); render(); } }, '이 폰에서 알림 켜기')));
  }

  async function viewSettings() {
    const d = state.data;
    const pushSt = await pushState();
    const passkeys = must(await db.from('passkeys').select('id,device_name,created_at,last_used_at').order('created_at'));
    const codeBox = h('div', { class: 'codebox', hidden: true });
    const makeCode = (member) => run(async () => {
      const out = await A.createInvite(member.id);
      const exp = new Date(out.expires_at);
      codeBox.hidden = false;
      codeBox.replaceChildren(
        h('span', { class: 'muted' }, `${out.member_name} 등록 코드`),
        h('div', { class: 'code-text' }, out.code),
        h('p', { class: 'hint' }, `${exp.getMonth() + 1}월 ${exp.getDate()}일 ${pad(exp.getHours())}:${pad(exp.getMinutes())}까지 한 번만 쓸 수 있어요. 새 기기에서 앱을 열고 "처음이에요"를 눌러 입력해요. 이 화면을 벗어나면 코드를 다시 볼 수 없어요.`),
        h('button', {
          type: 'button', class: 'ghost',
          onclick: async () => { try { await navigator.clipboard.writeText(out.code); toast('코드를 복사했어요'); } catch (e) { toast('복사하지 못했어요. 직접 적어 주세요.', true); } },
        }, '코드 복사'));
    });
    const shortcutKeys = must(await db.from('shortcut_tokens').select('id,created_at,last_used_at'));
    const myKey = shortcutKeys[0] || null;
    const keyBox = h('div', { class: 'codebox', hidden: true });
    const copyBtn = (label, value, done) => h('button', {
      type: 'button', class: 'ghost',
      onclick: async () => { try { await navigator.clipboard.writeText(value); toast(done); } catch (e) { toast('복사하지 못했어요. 길게 눌러 복사해 주세요.', true); } },
    }, label);
    const makeKey = () => run(async () => {
      if (myKey && !window.confirm('새 열쇠를 만들면 지금 단축어에 넣어 둔 열쇠는 못 쓰게 돼요. 만들까요?')) return;
      const out = await A.createShortcutToken();
      keyBox.hidden = false;
      keyBox.replaceChildren(
        h('span', { class: 'muted' }, `${out.member_name} 단축어 열쇠`),
        h('div', { class: 'key-text' }, out.token),
        copyBtn('열쇠 복사', out.token, '열쇠를 복사했어요'),
        h('span', { class: 'muted' }, '보낼 주소'),
        h('div', { class: 'key-text' }, A.recordUrl()),
        copyBtn('주소 복사', A.recordUrl(), '주소를 복사했어요'),
        h('p', { class: 'hint' }, '이 화면을 벗어나면 열쇠를 다시 볼 수 없어요. 열쇠로는 지출을 넣기만 할 수 있고, 가계부를 읽을 수는 없어요.'));
    });
    // 초기 단축어 설정: 누르면 열쇠까지 들어간 '단축어 만들기 글'을 만들어 준다. 알림을 받을 앱은 단축어를 만들 때 고른다.
    const guideBox = h('div', { class: 'codebox', hidden: true });
    const makeGuide = () => run(async () => {
      if (myKey && !window.confirm('새 열쇠를 만들어 글에 넣어요. 지금 단축어에 넣어 둔 열쇠는 못 쓰게 돼요. 만들까요?')) return;
      const out = await A.createShortcutToken();
      const guide = C.shortcutGuide({ url: A.recordUrl(), token: out.token });
      const guideText = h('div', { class: 'key-text' }, guide);
      guideText.style.whiteSpace = 'pre-wrap';
      guideText.style.textAlign = 'left';
      guideBox.hidden = false;
      guideBox.replaceChildren(
        h('span', { class: 'muted' }, `${out.member_name} 단축어 만들기 글`),
        guideText,
        copyBtn('글 복사', guide, '글을 복사했어요'),
        h('p', { class: 'hint' }, '단축어 앱에서 새 단축어를 만들 때 이 글을 붙여 넣어요. 만들면서 알림을 받을 앱을 고를 때, 쓰는 카드 앱과 은행 앱을 모두 골라 주세요. 이 화면을 벗어나면 글을 다시 볼 수 없어요.'));
    });
    // 노션 연결: 토큰은 여기서 서버로만 보내고, 앱에는 남기지 않는다
    const st = D.status || {};
    const tokenInput = h('input', { type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: '노션 API 토큰 붙여 넣기', 'aria-label': '노션 API 토큰' });
    const afterNotionChange = async (text) => { toast(text); await run(reload); };
    const connectBtn = h('button', {
      type: 'button', class: 'primary small',
      onclick: async () => {
        const value = tokenInput.value.trim();
        if (!value) { toast('토큰을 붙여 넣어 주세요.', true); return; }
        connectBtn.disabled = true; connectBtn.textContent = '확인하는 중…';
        const out = await run(() => D.connect(value));
        tokenInput.value = '';
        connectBtn.disabled = false; connectBtn.textContent = '연결';
        if (out) await afterNotionChange(out.ready ? '노션에 연결했어요' : '토큰은 저장했지만 노션 사용이 꺼져 있어요');
      },
    }, '연결');
    const counts = st.counts;
    const notionCard = card('노션 연결',
      h('p', { class: 'muted' }, D.notion
        ? "지출·수입·고정지출·카테고리·결제방식을 노션 '가계부 ver.3'에서 읽고 써요. 노션에서 고친 것도 앱을 열면 그대로 보여요."
        : "노션 '가계부 ver.3'을 저장소로 쓰려면 노션에서 만든 연결의 API 토큰을 한 번 넣어 주세요. 토큰은 서버에만 보관되고 다시 보여 주지 않아요."),
      kv('상태', D.notion ? '연결됨' : (st.connected ? '연결 정보는 있지만 쓰지 않는 중' : '연결 안 됨')),
      D.notion && counts ? h('p', { class: 'hint' }, `마지막 점검: 이번 달 변동지출 ${counts.variable}건, 고정지출 ${counts.fixed}건, 카테고리 ${counts.categories}개를 읽었어요.`) : null,
      st.connected
        ? h('div', { class: 'btn-row' },
          h('button', {
            type: 'button', class: 'ghost',
            onclick: async () => { const out = await run(() => D.recheck()); if (out) await afterNotionChange('노션 연결을 다시 확인했어요'); else render(); },
          }, '다시 점검'),
          h('button', {
            type: 'button', class: 'danger small',
            onclick: async () => {
              if (!window.confirm('노션 연결을 끊을까요? 노션에 적힌 기록은 그대로 남고, 앱은 노션을 읽지 않게 돼요.')) return;
              const out = await run(() => D.disconnect());
              if (out) await afterNotionChange('노션 연결을 끊었어요');
            },
          }, '연결 끊기'))
        : [h('div', { class: 'field' }, h('span', { class: 'label' }, 'API 토큰'), tokenInput), h('div', { class: 'btn-row' }, connectBtn)]);
    return [
      backBar('설정'),
      notionCard,
      card('초기 단축어 설정',
        h('p', { class: 'muted' }, '처음 단축어를 만들 때 써요. 누르면 열쇠까지 들어간 글이 나와요. 복사해서 단축어 앱에 붙여 넣고, 알림을 받을 카드 앱과 은행 앱을 모두 고르면 돼요.'),
        h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'primary small', onclick: makeGuide }, '단축어 글 만들기')),
        guideBox),
      card('단축어 연결',
        h('p', { class: 'muted' }, '아이폰 단축어가 카드 알림을 받아 지출을 자동으로 적을 때 쓰는 열쇠예요. 사람마다 하나씩 만들어요.'),
        kv('내 열쇠', myKey ? `만듦 ${shortDate(myKey.created_at)}${myKey.last_used_at ? ' · 마지막 사용 ' + shortDate(myKey.last_used_at) : ' · 아직 안 씀'}` : '없음'),
        h('div', { class: 'btn-row' },
          h('button', { type: 'button', class: 'ghost', onclick: makeKey }, myKey ? '새 열쇠로 바꾸기' : '열쇠 만들기'),
          myKey ? h('button', {
            type: 'button', class: 'danger small',
            onclick: async () => {
              if (!window.confirm('열쇠를 지울까요? 단축어 자동 기록이 멈춰요.')) return;
              await run(async () => { await A.deleteShortcutToken(); }, '열쇠를 지웠어요');
              render();
            },
          }, '열쇠 지우기') : null),
        keyBox),
      pushCard(pushSt),
      card('로그인', kv('지금 로그인한 사람', state.me),
        h('p', { class: 'muted' }, '로그인이 이 폰에 남아 있어서 앱을 열면 바로 가계부가 떠요. 로그아웃하면 다음에 열 때 Face ID를 물어요.')),
      card('이 계정의 패스키',
        passkeys.map((p) => h('div', { class: 'row' },
          h('div', { class: 'row-main' },
            h('div', { class: 'row-title' }, p.device_name || '기기'),
            h('div', { class: 'row-sub' }, `등록 ${shortDate(p.created_at)}${p.last_used_at ? ' · 마지막 사용 ' + shortDate(p.last_used_at) : ''}`)),
          passkeys.length > 1 ? h('button', {
            type: 'button', class: 'danger small',
            onclick: async () => {
              if (!window.confirm('이 패스키를 지울까요? 그 기기에서는 다시 등록해야 해요.')) return;
              await run(async () => { await A.deletePasskey(p.id); }, '패스키를 지웠어요');
              render();
            },
          }, '삭제') : null))),
      card('기기 등록 코드 만들기',
        h('p', { class: 'muted' }, '다른 사람이나 새 기기를 등록할 때 쓰는 일회용 코드예요. 새로 만들면 그 사람의 예전 코드는 못 쓰게 돼요.'),
        h('div', { class: 'btn-row' }, d.members.map((m) => h('button', { type: 'button', class: 'ghost', onclick: () => makeCode(m) }, `${m.name}용 코드`))),
        codeBox),
      h('button', { type: 'button', class: 'danger wide', onclick: () => lock() }, '로그아웃'),
    ];
  }

  function viewMore() {
    const d = state.data;
    const menu = [
      ['add', '직접 입력', '지출·수입·저축'],
      ['savings', '저축 상품', `${d.products.filter((p) => p.status === '진행중').length}개 진행중`],
      ['fixed', '고정지출(고정금액)', `${d.fixedExpenses.length}건`],
      ['categories', '카테고리·예산', ''],
      ['methods', '결제방식', ''],
      ['wishlist', '위시리스트', ''],
      ['events', '경조사', ''],
      ['accounts', '통장', ''],
      ['settings', '설정', state.me],
    ];
    return [
      h('h2', { class: 'page-title' }, '더보기'),
      h('section', { class: 'card list' }, menu.map(([key, title, right]) => rowItem({ title, right: (right ? right + ' ' : '') + '›', rightClass: 'neutral' }, () => {
        if (key === 'add') openAdd('more');
        else { state.sub = key; render(); window.scrollTo(0, 0); }
      }))),
    ];
  }

  let renderSeq = 0;
  async function render() {
    if (!state.data) return;
    const seq = ++renderSeq;
    let content;
    try {
      if (state.tab === 'home') content = viewHome();
      else if (state.tab === 'status') content = viewStatus();
      else if (state.tab === 'list') content = viewList();
      else if (state.tab === 'add') content = viewAdd();
      else if (state.tab === 'transfer') content = viewTransfer();
      else if (state.sub === 'savings') content = viewSavings();
      else if (state.sub === 'settings') content = await viewSettings();
      else if (state.sub) content = await viewEntity(state.sub);
      else content = viewMore();
    } catch (e) {
      console.error(e);
      if (isAuthProblem(e)) { await lock('다시 로그인해 주세요.'); return; }
      content = [h('p', { class: 'empty' }, '화면을 불러오지 못했어요. 잠시 뒤 다시 해 주세요.')];
    }
    if (seq !== renderSeq) return;
    const tabs = [['home', '홈'], ['list', '내역'], ['status', '상태'], ['transfer', '이체'], ['more', '더보기']];
    const onTab = state.tab === 'add' ? (state.addBack || 'list') : state.tab; // 직접 입력 중에는 들어온 탭을 켜 둔다
    const pending = C.transferList(state.data, C.ymOf(today()), today()).pending.length;
    $app.className = 'main';
    $app.replaceChildren(
      h('main', { class: 'content' }, content),
      h('nav', { class: 'tabbar' }, tabs.map(([key, label]) => h('button', {
        type: 'button', class: 'tab' + (onTab === key ? ' on' : ''),
        'aria-current': onTab === key ? 'page' : null, onclick: () => setTab(key),
      }, icon(key), h('span', {}, label), key === 'transfer' && pending ? h('em', { class: 'badge' }, pending) : null))));
  }

  // ───────────── 시작 ─────────────
  let booted = false;
  async function boot() {
    if (booted) return; // 시작은 한 번만
    booted = true;
    const cfg = window.GAGYEBU_CONFIG;
    if (!cfg || /^__/.test(cfg.supabaseUrl)) {
      $app.className = 'lock';
      $app.replaceChildren(h('div', { class: 'lock-card' }, h('h1', {}, '가계부'), h('p', { class: 'lock-msg' }, '아직 서버 연결이 설정되지 않았어요.')));
      return;
    }
    db.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && state.data) renderLock('login');
    });
    const { data } = await db.auth.getSession();
    if (data.session) { await enter(); return; }
    renderLock('login');
    // 이미 등록한 기기라면 열자마자 Face ID를 한 번만 물어본다. 브라우저가 막으면 버튼으로 하면 된다.
    if (A.supported() && A.everRegistered()) {
      // 화면이 실제로 보일 때만 묻는다 (보이지 않는 상태에서 미리 묻지 않게)
      if (document.visibilityState === 'hidden') {
        await new Promise((resolve) => {
          const on = () => {
            if (document.visibilityState === 'hidden') return;
            document.removeEventListener('visibilitychange', on);
            resolve();
          };
          document.addEventListener('visibilitychange', on);
        });
      }
      // 그 사이 버튼으로 이미 들어왔거나 다른 화면으로 갔으면 묻지 않는다
      const btn = $app.querySelector('.lock-form button.primary');
      if (state.data || state.userId || !btn || btn.disabled) return;
      btn.disabled = true; btn.textContent = '확인하는 중…';
      try { await A.login('auto'); await enter(); }
      catch (e) {
        if (btn.isConnected) { btn.disabled = false; btn.textContent = 'Face ID로 로그인'; }
      }
    }
  }
  // 다른 앱에 갔다가 돌아오면 새로 불러온다 (단축어가 그 사이 적은 지출이 바로 보이게)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !state.data || state.loading) return;
    if (document.querySelector('#sheet')) return; // 입력 중이면 건드리지 않는다
    reload().catch((e) => { if (isAuthProblem(e)) lock('다시 로그인해 주세요.'); });
  });
  window.GagyebuApp = { state, render, reload, boot };
  boot();
})();
