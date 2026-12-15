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

  /** 월별 결산 */
  function monthSummary(d, ym, today) {
    const exp = d.expenses.filter((e) => inMonth(e.spent_on, ym));
    const variableRows = exp.filter((e) => e.kind === '변동');
    const variable = sum(variableRows, 'amount');
    const fixedVariable = sum(exp.filter((e) => e.kind === '고정변동'), 'amount');
    const fixedFixed = sum(d.fixedExpenses.filter((f) => fixedActiveInMonth(f, ym)), 'amount');
    const income = sum(d.incomes.filter((i) => inMonth(i.received_on, ym)), 'amount');
    const savingsPaid = sum(d.savingsRecords.filter((r) => r.kind === '납입' && inMonth(r.recorded_on, ym)), 'amount');
    const totalExpense = variable + fixedVariable + fixedFixed;
    const remaining = income - totalExpense - savingsPaid;
    const budgetTotal = sum(d.categories.filter((c) => c.kind === '지출' && !c.archived), 'budget');
    const byAuthor = {};
    for (const e of variableRows) byAuthor[e.author] = (byAuthor[e.author] || 0) + num(e.amount);
    const savingsTotal = d.products
      .filter((p) => p.status === '진행중')
      .reduce((s, p) => s + productStats(p, d.savingsRecords, today || `${ym}-01`).balance, 0);
    return {
      ym, income, variable, fixedVariable, fixedFixed, totalExpense, savingsPaid, remaining,
      savingsRate: income > 0 ? savingsPaid / income : null,
      budgetTotal,
      budgetUsed: budgetTotal > 0 ? totalExpense / budgetTotal : null,
      budgetLeft: budgetTotal > 0 ? budgetTotal - totalExpense : null,
      byAuthor, savingsTotal,
    };
  }

  function spendBy(d, ym, key) {
    const out = {};
    const add = (id, amount) => { const k = id || ''; out[k] = (out[k] || 0) + num(amount); };
    for (const e of d.expenses) if (inMonth(e.spent_on, ym)) add(e[key], e.amount);
    for (const f of d.fixedExpenses) if (fixedActiveInMonth(f, ym)) add(f[key], f.amount);
    return out;
  }

  /** 카테고리별 이번달·지난달 지출, 남은 예산, 사용률 (세 가지 지출을 모두 합친다) */
  function categoryStats(d, ym) {
    const now = spendBy(d, ym, 'category_id');
    const prev = spendBy(d, addMonths(ym, -1), 'category_id');
    const rows = d.categories
      .filter((c) => c.kind === '지출' && (!c.archived || now[c.id] || prev[c.id]))
      .map((c) => {
        const spent = now[c.id] || 0;
        const budget = num(c.budget);
        return {
          id: c.id, name: c.name, spent, last: prev[c.id] || 0, budget,
          left: budget > 0 ? budget - spent : null,
          usage: budget > 0 ? spent / budget : null,
        };
      });
    if (now[''] || prev['']) {
      rows.push({ id: '', name: '카테고리 없음', spent: now[''] || 0, last: prev[''] || 0, budget: 0, left: null, usage: null });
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
   */
  function transferStatus(fx, method, payment, ym, today) {
    const manual = !!(method && method.needs_transfer);
    const due = payDateInMonth(fx, ym);
    const daysLeft = dayDiff(today, due);
    if (manual) {
      if (payment) return { manual, due, daysLeft, state: 'done', label: '✅ 이번 달 이체함' };
      if (daysLeft < 0) return { manual, due, daysLeft, state: 'overdue', label: `🔴 이체 안 함 (${-daysLeft}일 지남)` };
      if (daysLeft === 0) return { manual, due, daysLeft, state: 'today', label: '🟠 오늘 직접 이체' };
      return { manual, due, daysLeft, state: 'upcoming', label: `${daysLeft}일 뒤 직접 이체` };
    }
    if (daysLeft <= 0) return { manual, due, daysLeft, state: 'paid', label: '결제됨' };
    return { manual, due, daysLeft, state: 'upcoming', label: `${daysLeft}일 뒤 결제` };
  }

  /** 그 달의 고정지출 목록과 상태, 직접 이체가 남은 건수·금액 */
  function transferList(d, ym, today) {
    const methodById = Object.fromEntries(d.methods.map((m) => [m.id, m]));
    const month = `${ym}-01`;
    const items = d.fixedExpenses
      .filter((f) => fixedActiveInMonth(f, ym))
      .map((f) => {
        const payment = d.payments.find((p) => p.fixed_expense_id === f.id && p.month === month) || null;
        const status = transferStatus(f, methodById[f.payment_method_id], payment, ym, today);
        return { fx: f, payment, status };
      })
      .sort((a, b) => a.status.due.localeCompare(b.status.due) || a.fx.name.localeCompare(b.fx.name));
    const manual = items.filter((i) => i.status.manual);
    const pending = manual.filter((i) => i.status.state !== 'done');
    return {
      items, manual, auto: items.filter((i) => !i.status.manual), pending,
      pendingAmount: pending.reduce((s, i) => s + num(i.fx.amount), 0),
      overdue: pending.filter((i) => i.status.state === 'overdue').length,
    };
  }

  const won = (n) => (n == null || Number.isNaN(Number(n)) ? '-' : Math.round(Number(n)).toLocaleString('ko-KR') + '원');
  const pct = (r) => (r == null ? '-' : Math.round(r * 100) + '%');

  return {
    ymOf, daysInMonth, monthRange, addMonths, dayDiff, fixedActiveInMonth, payDateInMonth,
    productStats, monthSummary, categoryStats, methodStats, transferStatus, transferList, won, pct,
  };
});
