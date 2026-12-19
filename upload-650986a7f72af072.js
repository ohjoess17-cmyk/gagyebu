/* 가계부 계산: 노션 가계부 ver.3의 수식·롤업을 앱 안에서 다시 계산한다. 화면과 분리된 순수 함수만 둔다. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Calc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const pad = (n) => String(n).padStart(2, '0');
  const num = (v) => Number(v) || 0;
  const sum = (rows, key) => rows.reduce((s, r) => s + num(r[key]), 0);

  function ymOf(dateStr) { return String(dateStr).slice(0, 7); }
  function daysInMonth(ym) {
    const [y, m] = ym.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }
  function monthRange(ym) {
    const days = daysInMonth(ym);
    return { start: `${ym}-01`, end: `${ym}-${pad(days)}`, days };
  }
  function addMonths(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
  }
  function dayDiff(from, to) {
    return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
  }
  const inMonth = (dateStr, ym) => ymOf(dateStr) === ym;

  /** 고정지출(고정금액)이 그 달에 살아 있는지: 시작일 ≤ 월말, 종료일이 없거나 ≥ 월초 */
  function fixedActiveInMonth(fx, ym) {
    const { start, end } = monthRange(ym);
    if (fx.start_on && fx.start_on > end) return false;
    if (fx.end_on && fx.end_on < start) return false;
    return true;
  }
  /** 결제일이 그 달 날짜 수보다 크면 말일로 당긴다 (예: 31일 결제 → 2월 28일) */
  function payDateInMonth(fx, ym) {
    const day = Math.min(num(fx.pay_day) || 1, daysInMonth(ym));
    return `${ym}-${pad(day)}`;
  }

  /** 저축상품 하나의 잔액·수익·달성률·점검 */
  function productStats(product, records, today) {
    const mine = records.filter((r) => r.product_id === product.id);
    const by = (kind) => sum(mine.filter((r) => r.kind === kind), 'amount');
    const paid = by('납입');
    const interest = by('이자');
    const partial = by('일부출금');
    const matured = by('만기수령');
    const cancelled = by('중도해지');
    const received = matured + cancelled;
    const withdrawn = partial + received;
    const closed = product.status === '만기' || product.status === '중단';
    const balance = closed ? 0 : paid + interest - partial;
    const finalProfit = closed && received > 0 ? received + partial - paid : null;
    const target = num(product.target_amount);
    const progress = target > 0 ? balance / target : null;
    const ym = ymOf(today);
    const paidThisMonth = sum(mine.filter((r) => r.kind === '납입' && inMonth(r.recorded_on, ym)), 'amount');
    let daysLeft = null, monthsLeft = null, monthlyNeeded = null;
    if (product.matures_on && !closed) {
      daysLeft = dayDiff(today, product.matures_on);
      const [ty, tm] = ym.split('-').map(Number);
      const [my, mm] = ymOf(product.matures_on).split('-').map(Number);
      monthsLeft = Math.max((my - ty) * 12 + (mm - tm), 0);
      if (target > 0) {
        const gap = Math.max(target - balance, 0);
        monthlyNeeded = monthsLeft > 0 ? Math.ceil(gap / monthsLeft) : gap;
      }
    }
    const warnings = [];
    if (product.status === '진행중' && product.matures_on && product.matures_on < today) {
      warnings.push('만기일이 지났는데 아직 진행중이에요');
    }
    if (closed && received === 0) {
      warnings.push(`${product.status} 상태인데 수령 기록이 없어요`);
    }
    let monthStatus = null;
    if (!closed && num(product.monthly_amount) > 0) {
      monthStatus = paidThisMonth >= num(product.monthly_amount) ? 'done'
        : paidThisMonth > 0 ? 'partial' : 'todo';
    }
    return {
      paid, interest, partial, received, withdrawn, balance, finalProfit, target, progress,
      paidThisMonth, monthStatus, daysLeft, monthsLeft, monthlyNeeded, warnings, closed,
    };
  }

  /** 저축으로 세는 분류(categories.saving)의 id 모음 */
  function savingIds(d) {
    return new Set(d.categories.filter((c) => c.saving).map((c) => c.id));
  }

  /**
   * 월별 결산.
   * 지출 = 변동 + 고정(변동금액) + 고정(고정금액). 단, "저축으로 세는 분류"로 나간 돈은 지출이 아니라 저축에 넣는다.
   * 저축 = 저축 분류의 고정지출 + 저축 분류로 적은 지출 + 저축상품 납입.
   */
  function monthSummary(d, ym, today) {
    const saving = savingIds(d);
    const isSaving = (row) => saving.has(row.category_id);
    const exp = d.expenses.filter((e) => inMonth(e.spent_on, ym));
    const spend = exp.filter((e) => !isSaving(e));
    const variableRows = spend.filter((e) => e.kind === '변동');
    const variable = sum(variableRows, 'amount');
    const fixedVariable = sum(spend.filter((e) => e.kind === '고정변동'), 'amount');
    const activeFixed = d.fixedExpenses.filter((f) => fixedActiveInMonth(f, ym));
    const fixedFixed = sum(activeFixed.filter((f) => !isSaving(f)), 'amount');
    const savingFixed = sum(activeFixed.filter(isSaving), 'amount');
    const savingSpent = sum(exp.filter(isSaving), 'amount');
    const income = sum(d.incomes.filter((i) => inMonth(i.received_on, ym)), 'amount');
    const savingsPaid = sum(d.savingsRecords.filter((r) => r.kind === '납입' && inMonth(r.recorded_on, ym)), 'amount');
    const savingTotal = savingFixed + savingSpent + savingsPaid;
    const totalExpense = variable + fixedVariable + fixedFixed;
    const remaining = income - totalExpense - savingTotal;
    const budgetTotal = sum(d.categories.filter((c) => c.kind === '지출' && !c.archived && !c.saving), 'budget');
    const byAuthor = {};
    for (const e of variableRows) byAuthor[e.author] = (byAuthor[e.author] || 0) + num(e.amount);
    const savingsTotal = d.products
      .filter((p) => p.status === '진행중')
      .reduce((s, p) => s + productStats(p, d.savingsRecords, today || `${ym}-01`).balance, 0);
    return {
      ym, income, variable, fixedVariable, fixedFixed, totalExpense, remaining,
      savingsPaid, savingFixed, savingSpent, savingTotal,
      savingsRate: income > 0 ? savingTotal / income : null,
      budgetTotal,
      budgetUsed: budgetTotal > 0 ? totalExpense / budgetTotal : null,
      budgetLeft: budgetTotal > 0 ? budgetTotal - totalExpense : null,
      byAuthor, savingsTotal,
      uncategorized: exp.filter((e) => !e.category_id).length,
      entryCount: exp.length,
    };
  }

  /** 날짜별 변동지출 합계 (첫 화면 달력용). 저축 분류로 적은 것은 뺀다. */
  function dailySpend(d, ym) {
    const saving = savingIds(d);
    const byDay = {};
    let max = 0; let total = 0;
    for (const e of d.expenses) {
      if (e.kind !== '변동' || !inMonth(e.spent_on, ym) || saving.has(e.category_id)) continue;
      const day = byDay[e.spent_on] || (byDay[e.spent_on] = { amount: 0, count: 0 });
      day.amount += num(e.amount); day.count += 1; total += num(e.amount);
      if (day.amount > max) max = day.amount;
    }
    return { byDay, max, total };
  }

  /** 달력 한 달치: 일요일부터 시작하는 주 단위 배열. 빈 칸은 null, 날짜 칸은 'YYYY-MM-DD' */
  function calendarWeeks(ym) {
    const [y, m] = ym.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const days = daysInMonth(ym);
    const cells = [];
    for (let i = 0; i < first; i += 1) cells.push(null);
    for (let day = 1; day <= days; day += 1) cells.push(`${ym}-${pad(day)}`);
    while (cells.length % 7) cells.push(null);
    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
    return weeks;
  }

  /** 달력 칸에 넣는 짧은 금액: 1만 원 미만은 그대로, 그 이상은 만 단위 (12.3만) */
  function shortWon(n) {
    const v = Math.round(num(n));
    if (v < 10000) return v.toLocaleString('ko-KR');
    const man = Math.round(v / 1000) / 10;
    return `${man.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}만`;
  }

  function spendBy(d, ym, key, only) {
    const out = {};
    const add = (id, amount) => { const k = id || ''; out[k] = (out[k] || 0) + num(amount); };
    if (only !== 'fixed') for (const e of d.expenses) if (inMonth(e.spent_on, ym)) add(e[key], e.amount);
    if (only !== 'entries') for (const f of d.fixedExpenses) if (fixedActiveInMonth(f, ym)) add(f[key], f.amount);
    return out;
  }

  /**
   * 카테고리별 이번달·지난달 지출, 남은 예산, 사용률 (세 가지 지출을 모두 합친다).
   * fixed = 그중 고정지출(고정금액) 몫, saving = 저축으로 세는 분류인지.
   */
  function categoryStats(d, ym) {
    const now = spendBy(d, ym, 'category_id');
    const fixed = spendBy(d, ym, 'category_id', 'fixed');
    const prev = spendBy(d, addMonths(ym, -1), 'category_id');
    const rows = d.categories
      .filter((c) => c.kind === '지출' && (!c.archived || now[c.id] || prev[c.id]))
      .map((c) => {
        const spent = now[c.id] || 0;
        const budget = num(c.budget);
        return {
          id: c.id, name: c.name, saving: !!c.saving, spent, fixed: fixed[c.id] || 0, last: prev[c.id] || 0, budget,
          left: budget > 0 ? budget - spent : null,
          usage: budget > 0 ? spent / budget : null,
        };
      });
    if (now[''] || prev['']) {
      rows.push({ id: '', name: '분류 없음', saving: false, spent: now[''] || 0, fixed: fixed[''] || 0, last: prev[''] || 0, budget: 0, left: null, usage: null });
    }
    return rows;
  }

  /** 결제방식별 이번달·지난달 사용액 */
  function methodStats(d, ym) {
    const now = spendBy(d, ym, 'payment_method_id');
    const prev = spendBy(d, addMonths(ym, -1), 'payment_method_id');
    return d.methods
      .filter((m) => !m.archived || now[m.id] || prev[m.id])
      .map((m) => ({ id: m.id, name: m.name, spent: now[m.id] || 0, last: prev[m.id] || 0 }));
  }

  /**
   * 고정지출(고정금액) 한 건의 그 달 결제 상태.
   * 직접 이체(결제방식에 needs_transfer 표시): 이체 기록이 있으면 완료, 결제일이 지났으면 안 함, 아니면 n일 뒤.
   * 자동결제: 결제일이 됐으면 결제됨, 아니면 n일 뒤 결제.
   * 금액이 0원이면 쉬는 항목으로 보고 이체할 목록에서 뺀다.
   */
  function transferStatus(fx, method, payment, ym, today) {
    const manual = !!(method && method.needs_transfer);
    const due = payDateInMonth(fx, ym);
    const daysLeft = dayDiff(today, due);
    if (!(num(fx.amount) > 0)) return { manual, due, daysLeft, state: 'rest', label: '0원이라 이번 달은 쉬어요' };
    if (manual) {
      if (payment) return { manual, due, daysLeft, state: 'done', label: '✅ 이번 달 이체함' };
      if (daysLeft < 0) return { manual, due, daysLeft, state: 'overdue', label: `🔴 이체 안 함 (${-daysLeft}일 지남)` };
      if (daysLeft === 0) return { manual, due, daysLeft, state: 'today', label: '🟠 오늘 직접 이체' };
      return { manual, due, daysLeft, state: 'upcoming', label: `${daysLeft}일 뒤 직접 이체` };
    }
    if (daysLeft <= 0) return { manual, due, daysLeft, state: 'paid', label: '결제됨' };
    return { manual, due, daysLeft, state: 'upcoming', label: `${daysLeft}일 뒤 결제` };
  }

  /**
   * 그 달의 고정지출 목록과 상태, 직접 이체가 남은 건수·금액.
   * 지난 달인데 이체 기록이 하나도 없으면(앱을 쓰기 전의 달) "안 함"으로 몰지 않고 기록 없음으로 둔다.
   */
  function transferList(d, ym, today) {
    const methodById = Object.fromEntries(d.methods.map((m) => [m.id, m]));
    const month = `${ym}-01`;
    const noRecord = ym < ymOf(today) && !d.payments.some((p) => p.month === month);
    const items = d.fixedExpenses
      .filter((f) => fixedActiveInMonth(f, ym))
      .map((f) => {
        const payment = d.payments.find((p) => p.fixed_expense_id === f.id && p.month === month) || null;
        let status = transferStatus(f, methodById[f.payment_method_id], payment, ym, today);
        if (noRecord && status.manual && status.state === 'overdue') status = { ...status, state: 'unknown', label: '이체 기록 없음' };
        return { fx: f, payment, status };
      })
      .sort((a, b) => a.status.due.localeCompare(b.status.due) || a.fx.name.localeCompare(b.fx.name));
    const live = items.filter((i) => i.status.state !== 'rest');
    const manual = live.filter((i) => i.status.manual);
    const done = manual.filter((i) => i.status.state === 'done');
    const pending = noRecord ? [] : manual.filter((i) => i.status.state !== 'done');
    const amount = (list) => list.reduce((s, i) => s + num(i.fx.amount), 0);
    return {
      items, manual, auto: live.filter((i) => !i.status.manual), pending, done, noRecord,
      rest: items.filter((i) => i.status.state === 'rest'),
      manualAmount: amount(manual), doneAmount: amount(done),
      pendingAmount: amount(pending),
      overdue: pending.filter((i) => i.status.state === 'overdue').length,
    };
  }

  /**
   * 공용통장에서 사람별로 보내 줄 돈: 그 달(ym)에 각자 신용카드와 현금으로 쓴 돈.
   * 카드 = 이름에 "신용카드"가 들어간 결제방식. 주인은 이름 안의 사람 이름으로 알아본다 (예: 신용카드(지호)).
   *        변동지출 + 고정지출(변동금액) + 그 달에 살아 있는 고정지출(고정금액)을 모두 센다. 노션 결제방식의 "이전달 총사용"과 같은 셈법.
   * 현금 = 이름이 "현금"으로 시작하는 결제방식. 적은 사람(작성자)에게 돌려준다.
   * 주인을 모르는 카드는 결제방식 이름으로, 작성자가 없는 현금은 "작성자 없음"으로 따로 보여 준다.
   * 결제방식이 비어 있는 기록은 어디에도 넣지 않고 건수와 금액(noMethod, noMethodAmount)만 알려 준다.
   * 사람마다 items 에 그 돈을 이루는 줄을 날짜 순으로 담는다:
   *   { way: 'card'|'cash', amount, date, expense(지출 기록) 또는 fixed(고정지출) }. 화면에서 눌러 내역을 볼 때 쓴다.
   */
  function reimburse(d, ym) {
    const names = (d.members || []).map((m) => m.name).filter(Boolean);
    const cardOwner = {}; const cash = new Set();
    for (const m of d.methods || []) {
      const name = String(m.name || '').trim();
      if (name.includes('신용카드')) cardOwner[m.id] = names.find((n) => name.includes(n)) || name;
      else if (name.startsWith('현금')) cash.add(m.id);
    }
    const rows = new Map();
    const row = (name) => {
      if (!rows.has(name)) rows.set(name, { name, card: 0, cash: 0, total: 0, cardCount: 0, cashCount: 0, items: [] });
      return rows.get(name);
    };
    for (const n of names) row(n);
    const addCard = (id, amount, item) => {
      const r = row(cardOwner[id]); r.card += num(amount); r.cardCount += 1;
      r.items.push({ way: 'card', amount: num(amount), ...item });
    };
    let noMethod = 0; let noMethodAmount = 0;
    for (const e of d.expenses || []) {
      if (!inMonth(e.spent_on, ym)) continue;
      if (!e.payment_method_id) { noMethod += 1; noMethodAmount += num(e.amount); continue; }
      if (cardOwner[e.payment_method_id]) addCard(e.payment_method_id, e.amount, { date: e.spent_on, expense: e });
      else if (cash.has(e.payment_method_id)) {
        const r = row(e.author || '작성자 없음'); r.cash += num(e.amount); r.cashCount += 1;
        r.items.push({ way: 'cash', amount: num(e.amount), date: e.spent_on, expense: e });
      }
    }
    for (const f of d.fixedExpenses || []) {
      if (cardOwner[f.payment_method_id] && fixedActiveInMonth(f, ym) && num(f.amount) > 0) {
        addCard(f.payment_method_id, f.amount, { date: payDateInMonth(f, ym), fixed: f });
      }
    }
    const list = [...rows.values()]
      .map((r) => ({ ...r, total: r.card + r.cash, items: r.items.slice().sort((a, b) => String(a.date).localeCompare(String(b.date))) }))
      .filter((r) => names.includes(r.name) || r.total > 0);
    return {
      ym, rows: list,
      card: sum(list, 'card'), cash: sum(list, 'cash'), total: sum(list, 'total'),
      known: Object.keys(cardOwner).length > 0 || cash.size > 0,
      noMethod, noMethodAmount,
    };
  }

  /**
   * 카드 앱 이용내역 캡처에서 읽은 글(또는 붙여 넣은 글)에서 결제 줄을 뽑는다.
   * 돌려주는 값: [{ amount, date('YYYY-MM-DD' 또는 null), text(가게 이름쯤), cancel }]
   * 날짜는 "12.19", "12/19", "12월 19일", "2026.12.19" 모양을 읽는다. 해가 없으면 보고 있는 달(ym)에 맞춘다.
   * 합계·한도·누적처럼 결제 한 건이 아닌 줄은 건너뛴다.
   */
  function parseCapture(text, opts) {
    const ref = (opts && opts.ym) || '';
    const [refY, refM] = ref ? ref.split('-').map(Number) : [new Date().getFullYear(), new Date().getMonth() + 1];
    const valid = (m, d) => m >= 1 && m <= 12 && d >= 1 && d <= 31;
    const withYear = (m, d) => `${m > refM + 1 ? refY - 1 : refY}-${pad(m)}-${pad(d)}`;
    const findDate = (line) => {
      let m = line.match(/(20\d{2})\s?[.\-/년]\s?(\d{1,2})\s?[.\-/월]\s?(\d{1,2})/);
      if (m && valid(+m[2], +m[3])) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
      m = line.match(/(\d{1,2})\s?월\s?(\d{1,2})\s?일/);
      if (m && valid(+m[1], +m[2])) return withYear(+m[1], +m[2]);
      m = line.match(/(?:^|[^\d.,/])(\d{1,2})\s?[./]\s?(\d{1,2})(?![\d,.]|\s?%)/);
      if (m && valid(+m[1], +m[2])) return withYear(+m[1], +m[2]);
      return null;
    };
    const SKIP = /이용\s?금액|결제\s?예정|합계|총\s?\d|총액|한도|잔액|누적|포인트|할인|적립|청구|연회비|이용\s?가능/;
    const AMOUNT = /([-−–]\s?)?(\d{1,3}(?:,\d{3})+|\d+(?=\s?원))\s?(원)?/g;
    const lines = String(text || '').split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const items = [];
    let lastDate = null;
    let lastText = '';
    lines.forEach((line, idx) => {
      const date = findDate(line);
      if (date) lastDate = date;
      if (SKIP.test(line)) return;
      // 날짜 부분은 금액으로 읽지 않게 지운 뒤 금액을 찾는다
      const body = line.replace(/20\d{2}\s?[.\-/년]\s?\d{1,2}\s?[.\-/월]\s?\d{1,2}\s?일?/g, ' ').replace(/\d{1,2}\s?월\s?\d{1,2}\s?일/g, ' ').replace(/\d{1,2}:\d{2}(:\d{2})?/g, ' ');
      let found = null;
      for (const m of body.matchAll(AMOUNT)) {
        const amount = Number(m[2].replace(/,/g, ''));
        if (!(amount > 0)) continue;
        if (!m[3] && !m[2].includes(',')) continue;
        found = { amount, minus: !!m[1], at: m.index };
      }
      if (!found) {
        if (!date && !/^[\d\s:.·ㆍ/()\-]+$/.test(line) && !/일시불|개월|취소|승인/.test(line)) lastText = line;
        return;
      }
      const name = body.slice(0, found.at).replace(/^\s*\d{1,2}\s?[./]\s?\d{1,2}\s*(\([^)]*\))?/, '').replace(/[·ㆍ|]+$/g, '').trim();
      items.push({
        amount: found.amount, date: lastDate, dateBefore: !!lastDate, line: idx,
        text: (name || lastText || '').slice(0, 40),
        cancel: found.minus || /취소/.test(line),
      });
      lastText = '';
    });
    // 결제 줄 바로 아래에 날짜가 오는 모양(가게·금액 다음 줄에 날짜)도 읽는다:
    // 첫 결제 줄 위에 날짜가 없고, 결제 줄마다 다음 결제 줄 전에 날짜가 나오면 그 날짜를 쓴다.
    const dateAfter = items.map((it, n) => {
      const end = n + 1 < items.length ? items[n + 1].line : lines.length;
      for (let i = it.line + 1; i < end && i <= it.line + 2; i += 1) { const d = findDate(lines[i]); if (d) return d; }
      return null;
    });
    const afterStyle = items.length > 0 && !items[0].dateBefore && dateAfter.filter(Boolean).length >= Math.ceil(items.length * 0.6);
    return items.map((it, n) => {
      const next = n + 1 < items.length ? items[n + 1].line : lines.length;
      const cancelNear = lines.slice(it.line + 1, Math.min(next, it.line + 2)).some((l) => /취소/.test(l));
      return {
        amount: it.amount,
        date: afterStyle ? (dateAfter[n] || null) : it.date,
        text: it.text,
        cancel: it.cancel || cancelNear,
      };
    });
  }

  /**
   * 캡처에서 뽑은 결제 줄을 기록과 맞춘다. 금액이 같아야 하고, 날짜가 있으면 같은 날을 먼저, 없으면 사흘 안에서 가장 가까운 날을 고른다.
   * 날짜를 못 읽은 줄은 보고 있는 달(ym)의 기록에서 금액만으로 맞춘다. 기록 하나는 한 번만 쓴다. 취소 줄은 맞추지 않는다.
   * 돌려주는 값: { matched: [{ item, expense, already }], missing: [item], cancelled: [item] }
   */
  function matchCapture(items, expenses, opts) {
    const ym = opts && opts.ym;
    const ok = (opts && opts.checkable) || (() => true);
    const pool = (expenses || []).filter((e) => ok(e));
    const used = new Set();
    const matched = []; const missing = []; const cancelled = [];
    for (const item of items || []) {
      if (item.cancel) { cancelled.push(item); continue; }
      const same = pool.filter((e) => !used.has(e) && num(e.amount) === item.amount);
      let best = null; let bestScore = Infinity;
      for (const e of same) {
        let score;
        if (item.date) {
          const gap = Math.abs(dayDiff(item.date, e.spent_on));
          if (gap > 3) continue;
          score = gap * 10;
        } else {
          if (ym && !inMonth(e.spent_on, ym)) continue;
          score = 5;
        }
        if (e.checked) score += 1;
        if (score < bestScore) { best = e; bestScore = score; }
      }
      if (best) { used.add(best); matched.push({ item, expense: best, already: !!best.checked }); }
      else missing.push(item);
    }
    return { matched, missing, cancelled };
  }

  /**
   * 단축어 앱에 붙여 넣는 '만들기 글'. 열쇠를 채워서 돌려준다 (먼저 적고 묻기 방식).
   * 앱 이름을 주지 않으면(보통) 알림을 받을 카드·은행 앱을 단축어를 만들 때 모두 고르라고 적는다.
   * 앱 이름을 주면 그 앱들을 실행 조건으로 적는다.
   */
  function shortcutGuide({ url, token, cardApp, bankApp } = {}) {
    const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    const apps = [clean(cardApp), clean(bankApp)].filter(Boolean);
    const to = clean(url);
    const key = clean(token);
    if (!to || !key) return '';
    const when = apps.length === 2
      ? `${apps[0]} 앱이나 ${apps[1]} 앱에서 알림을 받으면 바로 실행. 실행 전에 묻지 않게 하고, 두 앱 가운데 어느 쪽 알림이 와도 이 단축어 하나가 실행되게 해 줘.`
      : apps.length === 1
        ? `${apps[0]} 앱에서 알림을 받으면 바로 실행. 실행 전에 묻지 않게 해 줘.`
        : '앱에서 알림을 받으면 바로 실행. 어떤 앱의 알림을 받을지는 지금 나에게 물어봐 줘. 내가 쓰는 카드 앱과 은행 앱을 모두 고를 거야. 여러 앱을 고를 수 있게 하고, 고른 앱 가운데 어느 쪽 알림이 와도 이 단축어 하나가 실행되게 해 줘. 실행 전에 묻지 않게 해 줘.';
    return [
      '아래처럼 동작하는 단축어를 만들어 줘.',
      `실행 조건: ${when}`,
      `1. ${to} 로 POST 요청을 JSON으로 보내. 내용은 token(${key}), text(받은 알림의 본문), ask(참).`,
      '2. 받은 답에서 question과 choices를 꺼내.',
      '3. choices가 없으면 여기서 단축어를 끝내.',
      '4. "목록에서 선택"으로 choices를 보여 주고, 안내 글은 question으로 해.',
      `5. 같은 주소로 POST 요청을 JSON으로 한 번 더 보내. 내용은 token(${key}), text(같은 알림 본문), category(고른 항목).`,
    ].join('\n');
  }

  const won = (n) => (n == null || Number.isNaN(Number(n)) ? '-' : Math.round(Number(n)).toLocaleString('ko-KR') + '원');
  const pct = (r) => (r == null ? '-' : Math.round(r * 100) + '%');

  return {
    ymOf, daysInMonth, monthRange, addMonths, dayDiff, fixedActiveInMonth, payDateInMonth,
    productStats, monthSummary, categoryStats, methodStats, transferStatus, transferList, won, pct,
    savingIds, dailySpend, calendarWeeks, shortWon, shortcutGuide, reimburse, parseCapture, matchCapture,
  };
});
