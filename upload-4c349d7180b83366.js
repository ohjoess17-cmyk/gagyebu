/* 데이터 길잡이. 노션이 연결돼 있으면 지출·수입·고정지출·카테고리·결제방식을 노션 '가계부 ver.3'에서 읽고 쓰고,
   아니면 예전처럼 Supabase에서 읽고 쓴다. 노션에는 서버의 중간 다리를 거쳐서만 닿는다 (노션 토큰은 앱에 없다). */
(function () {
  'use strict';
  if (window.GagyebuData) return;
  const A = window.Auth;
  const cfg = window.GAGYEBU_CONFIG || {};
  // 노션에 있는 표와, 그 표에서 노션에 칸이 있는 값들
  const FIELDS = {
    expenses: ['amount', 'title', 'spent_on', 'category_id', 'payment_method_id', 'author', 'checked'],
    incomes: ['amount', 'title', 'received_on'],
    fixed_expenses: ['name', 'amount', 'pay_day', 'category_id', 'payment_method_id', 'start_on'],
    fixed_expense_payments: [],
    categories: ['name', 'budget'],
    payment_methods: ['name'],
  };
  const D = { notion: false, status: null };

  async function call(body) {
    const { data } = await A.client.auth.getSession();
    const token = data.session && data.session.access_token;
    if (!token) { const e = new Error('not authenticated'); e.code = '401'; throw e; }
    let res;
    try {
      res = await fetch(`${cfg.supabaseUrl}/functions/v1/notion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: cfg.supabaseKey, Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
    } catch (err) {
      const e = new Error('network'); e.userMessage = '인터넷 연결을 확인하고 다시 해 주세요.'; throw e;
    }
    const out = await res.json().catch(() => ({}));
    if (res.status === 401) { const e = new Error('not authenticated'); e.code = '401'; throw e; }
    if (!res.ok) { const e = new Error(out.error || 'relay failed'); e.userMessage = out.message || '처리하지 못했어요. 잠시 뒤 다시 해 주세요.'; throw e; }
    return out;
  }

  // 같은 순간에 나온 요청은 한 번에 묶어 보낸다 (화면을 열 때 여러 표를 한꺼번에 읽는다)
  let queue = [];
  function enqueue(q) {
    return new Promise((resolve) => {
      queue.push({ q, resolve });
      if (queue.length === 1) Promise.resolve().then(flush);
    });
  }
  async function flush() {
    const items = queue;
    queue = [];
    try {
      const out = await call({ op: 'batch', queries: items.map((i) => i.q) });
      items.forEach((i, n) => {
        const r = (out.results || [])[n] || { data: null, error: { message: 'no result' } };
        if (r.error) r.error.userMessage = r.error.message;
        i.resolve(r);
      });
    } catch (e) {
      items.forEach((i) => i.resolve({ data: null, error: e }));
    }
  }

  // supabase-js와 같은 모양으로 쓰는 요청 (앱이 쓰는 만큼만)
  class Query {
    constructor(table) { this.q = { table, op: 'select', filters: [], orders: [] }; }
    select() { return this; }
    insert(v) { this.q.op = 'insert'; this.q.values = v; return this; }
    update(v) { this.q.op = 'update'; this.q.values = v; return this; }
    upsert(v) { this.q.op = 'upsert'; this.q.values = v; return this; }
    delete() { this.q.op = 'delete'; return this; }
    eq(c, v) { this.q.filters.push(['eq', c, v]); return this; }
    gte(c, v) { this.q.filters.push(['gte', c, v]); return this; }
    lte(c, v) { this.q.filters.push(['lte', c, v]); return this; }
    in(c, v) { this.q.filters.push(['in', c, v]); return this; }
    order(c, o) { this.q.orders.push([c, !(o && o.ascending === false)]); return this; }
    then(resolve, reject) { return enqueue(this.q).then(resolve, reject); }
  }

  D.db = {
    get auth() { return A.client.auth; },
    from(table) { return D.notion && FIELDS[table] ? new Query(table) : A.client.from(table); },
  };
  /** 로그인 직후 한 번: 노션이 연결돼 있는지 서버에 묻는다 */
  D.init = async function () {
    const s = await call({ op: 'status' });
    D.status = s;
    D.notion = !!s.ready;
    return s;
  };
  /** 노션을 쓸 때는 노션에 칸이 없는 입력란을 보여 주지 않는다 */
  D.fields = function (table, fields, row) {
    if (!D.notion || !FIELDS[table]) return fields;
    const fixedVar = table === 'expenses' && row && row.kind === '고정변동';
    return fields.filter((f) => FIELDS[table].includes(f.key) && !(fixedVar && f.key === 'checked'));
  };
  D.usesNotion = (table) => D.notion && !!FIELDS[table];
  /** 노션 토큰을 서버에 맡긴다. 서버가 노션에 닿는지 점검한 뒤에만 저장한다. */
  D.connect = async function (token) { const s = await call({ op: 'set_token', token }); D.status = s; D.notion = !!s.ready; return s; };
  D.recheck = async function () { const s = await call({ op: 'check' }); D.status = s; D.notion = !!s.ready; return s; };
  D.disconnect = async function () { const s = await call({ op: 'disconnect' }); D.status = s; D.notion = false; return s; };
  window.GagyebuData = D;
})();
