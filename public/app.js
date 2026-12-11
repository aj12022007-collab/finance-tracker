/* ==========================================================
   Personal Finance Tracker - shared JavaScript
   Users sign up / log in, and all data is stored per user in the
   Flask + SQLite backend (server.py). This file talks to it with fetch().
   ========================================================== */
(function () {
  'use strict';

  /* ---------- Constants ---------- */
  const CATS = ['Food', 'Transport', 'Shopping', 'Bills', 'Health', 'Entertainment', 'Education', 'Other'];
  const COLORS = {
    Food: '#0f9d8a', Transport: '#3b82f6', Shopping: '#f59e0b', Bills: '#ef4444',
    Health: '#8b5cf6', Entertainment: '#ec4899', Education: '#14b8a6', Other: '#64748b'
  };
  const WARN_AT = 80; // warn when 80% of the budget is used
  const PAGES = [
    ['dashboard', '📊', 'Dashboard', 'dashboard.html'],
    ['add', '➕', 'Add Expense', 'add-expense.html'],
    ['expenses', '🧾', 'Expenses', 'expenses.html'],
    ['budget', '🎯', 'Budget', 'budget.html'],
    ['reports', '📈', 'Reports', 'reports.html'],
    ['export', '💾', 'Export / Backup', 'export.html'],
    ['about', 'ℹ️', 'About / Help', 'about.html']
  ];

  /* ---------- Small helpers ---------- */
  const $ = (s, r) => (r || document).querySelector(s);
  const pad = n => String(n).padStart(2, '0');
  const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const todayISO = () => iso(new Date());
  const money = n => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const monthOf = d => d.slice(0, 7);
  const monthLabel = m => { const p = m.split('-'); return new Date(p[0], p[1] - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' }); };
  const sum = list => list.reduce((s, e) => s + e.amount, 0);
  const setText = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
  const badge = c => '<span class="badge" style="background:' + (COLORS[c] || COLORS.Other) + '">' + esc(c) + '</span>';

  /* ---------- Server API + in-memory state ---------- */
  const state = { user: null, expenses: [], budget: 12000, hasBackup: false };

  async function api(method, url, body) {
    const opt = { method: method, credentials: 'same-origin', headers: { 'X-Requested-With': 'pft' } };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(url, opt); } catch (e) { throw new Error('Cannot reach the server. Is server.py running?'); }
    let data = {};
    try { data = await res.json(); } catch (e) { /* empty body */ }
    if (res.status === 401 && url !== '/api/login' && url !== '/api/signup') {
      location.href = 'index.html';              // session expired -> back to login
      throw new Error('Please log in.');
    }
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }
  async function loadAll() {
    const d = await api('GET', '/api/data');
    state.user = d.user; state.expenses = d.expenses; state.budget = Number(d.budget) || 0; state.hasBackup = d.hasBackup;
  }
  const getExp = () => state.expenses;
  const getBudget = () => state.budget;

  function toast(msg, isError) {
    let t = document.getElementById('toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.className = 'show' + (isError ? ' error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = ''; }, 2800);
  }

  function budgetState(pct) {
    if (pct >= 100) return { cls: 'danger', text: '⚠️ Budget exceeded! You have spent more than your monthly limit.' };
    if (pct >= WARN_AT) return { cls: 'warn', text: '⚠️ Warning: you have used ' + pct.toFixed(0) + '% of your monthly budget.' };
    return { cls: 'ok', text: '✅ You are within your budget. Keep it up!' };
  }
  function fillBudgetUI(barId, msgId, spent, budget) {
    const pct = budget ? (spent / budget) * 100 : 0;
    const st = budgetState(pct);
    const bar = document.getElementById(barId);
    if (bar) { bar.className = 'progress ' + (st.cls === 'ok' ? '' : st.cls); bar.firstElementChild.style.width = Math.min(pct, 100) + '%'; }
    const msg = document.getElementById(msgId);
    if (msg) { msg.className = 'alert ' + st.cls; msg.textContent = st.text; }
    return pct;
  }

  function categoryTotals(list) {
    const t = {};
    CATS.forEach(c => { t[c] = 0; });
    list.forEach(e => { t[e.category] = (t[e.category] || 0) + e.amount; });
    return t;
  }
  function categoryRows(totals, total) {
    const rows = Object.keys(totals).filter(c => totals[c] > 0).sort((a, b) => totals[b] - totals[a]);
    if (!rows.length) return '<p class="muted">No spending recorded yet.</p>';
    return rows.map(c => {
      const pct = total ? (totals[c] / total) * 100 : 0;
      return '<div class="cat-row"><span class="dot" style="background:' + COLORS[c] + '"></span>' +
        '<span class="name">' + esc(c) + '</span>' +
        '<span class="bar"><span style="width:' + pct + '%;background:' + COLORS[c] + '"></span></span>' +
        '<span class="amt">' + money(totals[c]) + '</span></div>';
    }).join('');
  }

  /* ---------- Charts (Chart.js, loaded from CDN) ---------- */
  const charts = {};
  function drawChart(id, cfg) {
    const el = document.getElementById(id);
    if (!el) return;
    if (typeof Chart === 'undefined') {
      el.parentElement.innerHTML = '<p class="muted">Chart could not load. Please check your internet connection.</p>';
      return;
    }
    if (charts[id]) charts[id].destroy();
    charts[id] = new Chart(el, cfg);
  }
  function doughnut(id, totals) {
    const labels = Object.keys(totals).filter(c => totals[c] > 0);
    drawChart(id, {
      type: 'doughnut',
      data: { labels: labels, datasets: [{ data: labels.map(c => totals[c]), backgroundColor: labels.map(c => COLORS[c]), borderWidth: 2 }] },
      options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: 'bottom' } } }
    });
  }

  /* ---------- Page shell (sidebar, menu button, user chip) ---------- */
  function shell(page) {
    const side = document.getElementById('sidebar');
    if (!side) return;
    const user = state.user;
    side.innerHTML =
      '<div class="brand"><span class="brand-logo">💰</span><span>Finance Tracker</span></div>' +
      '<nav class="nav">' + PAGES.map(p =>
        '<a href="' + p[3] + '" class="' + (p[0] === page ? 'active' : '') + '"><span>' + p[1] + '</span>' + p[2] + '</a>').join('') + '</nav>' +
      '<div class="side-foot"><div>Signed in as<br><strong>' + esc(user ? user.name : 'Guest') + '</strong></div>' +
      '<button id="logoutBtn">Log out</button></div>';
    const chip = document.getElementById('userChip');
    if (chip) chip.textContent = '👤 ' + (user ? user.name : 'Guest');
    const menu = document.getElementById('menuBtn');
    if (menu) menu.addEventListener('click', () => side.classList.toggle('open'));
    document.addEventListener('click', e => {
      if (side.classList.contains('open') && !side.contains(e.target) && e.target !== menu) side.classList.remove('open');
    });
    document.getElementById('logoutBtn').addEventListener('click', async () => {
      try { await api('POST', '/api/logout'); } catch (e) { /* ignore */ }
      location.href = 'index.html';
    });
  }

  /* ==========================================================
     PAGES: Login (index.html) and Sign up (signup.html)
     ========================================================== */
  function showFormError(id, msg) { const el = document.getElementById(id); if (el) el.textContent = msg || ''; }
  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

  function wireShowPassword() {
    const box = document.getElementById('showPw');
    if (!box) return;
    box.addEventListener('change', () => {
      document.querySelectorAll('input[data-pw]').forEach(i => { i.type = box.checked ? 'text' : 'password'; });
    });
  }

  function landing() {                          // login
    const form = document.getElementById('loginForm');
    wireShowPassword();
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const email = form.elements.email.value.trim(), password = form.elements.password.value;
      if (!EMAIL_RE.test(email)) { showFormError('loginErr', 'Enter a valid email address.'); return; }
      if (!password) { showFormError('loginErr', 'Enter your password.'); return; }
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true; showFormError('loginErr', '');
      try {
        await api('POST', '/api/login', { email: email, password: password });
        location.href = 'dashboard.html';
      } catch (ex) { showFormError('loginErr', ex.message); btn.disabled = false; }
    });
  }

  function signup() {
    const form = document.getElementById('signupForm');
    wireShowPassword();
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const f = form.elements;
      const name = f.name.value.trim(), email = f.email.value.trim(), pw = f.password.value, pw2 = f.confirm.value;
      let msg = '';
      if (name.length < 2) msg = 'Please enter your name (at least 2 characters).';
      else if (!EMAIL_RE.test(email)) msg = 'Enter a valid email address.';
      else if (pw.length < 8) msg = 'Password must be at least 8 characters.';
      else if (pw !== pw2) msg = 'Passwords do not match.';
      if (msg) { showFormError('signupErr', msg); return; }
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true; showFormError('signupErr', '');
      try {
        await api('POST', '/api/signup', { name: name, email: email, password: pw });
        location.href = 'dashboard.html';
      } catch (ex) { showFormError('signupErr', ex.message); btn.disabled = false; }
    });
  }

  /* ==========================================================
     PAGE: Dashboard
     ========================================================== */
  function dashboard() {
    const all = getExp(), m = monthOf(todayISO());
    const cur = all.filter(e => monthOf(e.date) === m);
    const total = sum(cur), budget = getBudget();
    setText('monthName', monthLabel(m));
    setText('statTotal', money(total));
    setText('statCount', cur.length + ' transaction' + (cur.length === 1 ? '' : 's'));
    setText('statAvg', money(cur.length ? total / cur.length : 0));
    const day = new Date().getDate();
    setText('statDaily', money(total / day) + ' per day');
    setText('statBudget', money(budget));
    const pct = fillBudgetUI('budBar', 'budMsg', total, budget);
    setText('budPct', pct.toFixed(0) + '% used · ' + money(Math.max(budget - total, 0)) + ' left');

    const recent = all.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
    document.getElementById('recentBody').innerHTML = recent.length ? recent.map(e =>
      '<tr><td>' + esc(e.date) + '</td><td class="desc">' + esc(e.description) + '</td><td>' + badge(e.category) + '</td><td class="num">' + money(e.amount) + '</td></tr>'
    ).join('') : '<tr><td colspan="4" class="empty">No expenses yet. Add your first one!</td></tr>';

    const totals = categoryTotals(cur);
    document.getElementById('catList').innerHTML = categoryRows(totals, total);
    doughnut('catChart', totals);
  }

  /* ==========================================================
     PAGE: Add / Edit Expense
     ========================================================== */
  function addExpense() {
    const form = document.getElementById('expForm');
    const catSel = document.getElementById('fCat');
    catSel.innerHTML = '<option value="">Select category</option>' + CATS.map(c => '<option>' + c + '</option>').join('');
    const dateEl = document.getElementById('fDate');
    dateEl.max = todayISO();
    dateEl.value = todayISO();

    const editId = new URLSearchParams(location.search).get('id');
    let editing = null;
    if (editId) {
      editing = getExp().find(e => e.id === editId);
      if (editing) {
        setText('formTitle', 'Edit Expense');
        document.getElementById('submitBtn').textContent = 'Save Changes';
        dateEl.value = editing.date;
        document.getElementById('fAmount').value = editing.amount;
        catSel.value = editing.category;
        document.getElementById('fDesc').value = editing.description;
      }
    }

    function setErr(id, msg) {
      const field = document.getElementById(id).closest('.field');
      field.classList.toggle('invalid', !!msg);
      field.querySelector('.error').textContent = msg || '';
      return !msg;
    }
    function validate() {
      const date = dateEl.value, amount = document.getElementById('fAmount').value.trim();
      const cat = catSel.value, desc = document.getElementById('fDesc').value.trim();
      let ok = true;
      ok = setErr('fDate', !date ? 'Date is required.' : date > todayISO() ? 'Date cannot be in the future.' : '') && ok;
      const n = Number(amount);
      ok = setErr('fAmount', amount === '' ? 'Amount is required.' : isNaN(n) || n <= 0 ? 'Enter a number greater than 0.' : n > 10000000 ? 'Amount is too large.' : '') && ok;
      ok = setErr('fCat', cat ? '' : 'Please choose a category.') && ok;
      ok = setErr('fDesc', desc.length < 3 ? 'Description must be at least 3 characters.' : desc.length > 100 ? 'Keep it under 100 characters.' : '') && ok;
      return ok;
    }
    ['fDate', 'fAmount', 'fCat', 'fDesc'].forEach(id => document.getElementById(id).addEventListener('input', validate));

    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (!validate()) { toast('Please fix the highlighted fields.', true); return; }
      const rec = {
        date: dateEl.value,
        amount: Math.round(Number(document.getElementById('fAmount').value) * 100) / 100,
        category: catSel.value,
        description: document.getElementById('fDesc').value.trim()
      };
      const btn = document.getElementById('submitBtn');
      btn.disabled = true;
      try {
        if (editing) await api('PUT', '/api/expenses/' + encodeURIComponent(editing.id), rec);
        else await api('POST', '/api/expenses', rec);
        toast(editing ? 'Expense updated.' : 'Expense added.');
        setTimeout(() => { location.href = 'expenses.html'; }, 700);
      } catch (ex) { toast(ex.message, true); btn.disabled = false; }
    });
  }

  /* ==========================================================
     PAGE: Expenses (search, filter, edit, delete)
     ========================================================== */
  function expenses() {
    const sel = document.getElementById('fCatSel');
    sel.innerHTML = '<option value="">All categories</option>' + CATS.map(c => '<option>' + c + '</option>').join('');
    const ids = ['q', 'fCatSel', 'dFrom', 'dTo', 'minA', 'maxA'];
    const val = id => document.getElementById(id).value.trim();

    function render() {
      const q = val('q').toLowerCase(), cat = val('fCatSel'), from = val('dFrom'), to = val('dTo');
      const min = val('minA') === '' ? null : Number(val('minA')), max = val('maxA') === '' ? null : Number(val('maxA'));
      const all = getExp();
      const list = all.filter(e =>
        (!q || e.description.toLowerCase().includes(q) || e.category.toLowerCase().includes(q)) &&
        (!cat || e.category === cat) && (!from || e.date >= from) && (!to || e.date <= to) &&
        (min === null || e.amount >= min) && (max === null || e.amount <= max)
      ).sort((a, b) => b.date.localeCompare(a.date));
      setText('resultInfo', 'Showing ' + list.length + ' of ' + all.length + ' transactions');
      setText('totalInfo', 'Total: ' + money(sum(list)));
      document.getElementById('tbody').innerHTML = list.length ? list.map(e =>
        '<tr><td>' + esc(e.date) + '</td><td class="desc">' + esc(e.description) + '</td><td>' + badge(e.category) + '</td>' +
        '<td class="num">' + money(e.amount) + '</td><td><div class="actions">' +
        '<a class="btn secondary small" href="add-expense.html?id=' + encodeURIComponent(e.id) + '">Edit</a>' +
        '<button class="btn danger small" data-del="' + esc(e.id) + '">Delete</button></div></td></tr>'
      ).join('') : '<tr><td colspan="5" class="empty">No matching expenses found.</td></tr>';
    }
    ids.forEach(id => document.getElementById(id).addEventListener('input', render));
    document.getElementById('resetBtn').addEventListener('click', () => { ids.forEach(id => { document.getElementById(id).value = ''; }); render(); });
    document.getElementById('tbody').addEventListener('click', async e => {
      const id = e.target.getAttribute('data-del');
      if (!id) return;
      if (confirm('Delete this expense? (A backup of the previous data is kept so you can undo once.)')) {
        try {
          await api('DELETE', '/api/expenses/' + encodeURIComponent(id));
          state.expenses = state.expenses.filter(x => x.id !== id);
          state.hasBackup = true;
          toast('Expense deleted.');
          render();
        } catch (ex) { toast(ex.message, true); }
      }
    });
    render();
  }

  /* ==========================================================
     PAGE: Budget
     ========================================================== */
  function budget() {
    const m = monthOf(todayISO());
    const input = document.getElementById('budInput');
    input.value = getBudget();
    setText('bMonth', monthLabel(m));

    function paint() {
      const b = getBudget(), cur = getExp().filter(e => monthOf(e.date) === m), spent = sum(cur);
      setText('bBudget', money(b));
      setText('bSpent', money(spent));
      setText('bRemain', money(Math.max(b - spent, 0)));
      const pct = fillBudgetUI('bBar', 'bAlert', spent, b);
      setText('bPct', pct.toFixed(1) + '% of the budget used');
      document.getElementById('bCatList').innerHTML = categoryRows(categoryTotals(cur), spent);
    }
    document.getElementById('budForm').addEventListener('submit', async e => {
      e.preventDefault();
      const v = Number(input.value);
      const err = document.getElementById('budErr');
      if (input.value.trim() === '' || isNaN(v) || v <= 0 || v > 100000000) { err.textContent = 'Enter a valid budget greater than 0.'; return; }
      err.textContent = '';
      try {
        await api('PUT', '/api/budget', { budget: v });
        state.budget = v;
        toast('Monthly budget saved.');
        paint();
      } catch (ex) { toast(ex.message, true); }
    });
    paint();
  }

  /* ==========================================================
     PAGE: Reports
     ========================================================== */
  function reports() {
    const all = getExp();
    const months = Array.from(new Set(all.map(e => monthOf(e.date)).concat(monthOf(todayISO())))).sort();
    const sel = document.getElementById('monthSel');
    sel.innerHTML = months.slice().reverse().map(m => '<option value="' + m + '">' + monthLabel(m) + '</option>').join('');

    function paint() {
      const m = sel.value, list = all.filter(e => monthOf(e.date) === m), total = sum(list);
      setText('rTotal', money(total));
      setText('rCount', String(list.length));
      setText('rAvg', money(list.length ? total / list.length : 0));
      if (list.length) {
        const hi = list.reduce((a, b) => (b.amount > a.amount ? b : a)), lo = list.reduce((a, b) => (b.amount < a.amount ? b : a));
        setText('rHigh', money(hi.amount)); setText('rHighSub', hi.description);
        setText('rLow', money(lo.amount)); setText('rLowSub', lo.description);
      } else {
        setText('rHigh', '—'); setText('rHighSub', 'No data'); setText('rLow', '—'); setText('rLowSub', 'No data');
      }
      const totals = categoryTotals(list);
      const rows = Object.keys(totals).filter(c => totals[c] > 0).sort((a, b) => totals[b] - totals[a]);
      document.getElementById('catTable').innerHTML = rows.length ? rows.map(c =>
        '<tr><td>' + badge(c) + '</td><td class="num">' + money(totals[c]) + '</td><td class="num">' + (total ? (totals[c] / total * 100).toFixed(1) : 0) + '%</td></tr>'
      ).join('') : '<tr><td colspan="3" class="empty">No expenses in this month.</td></tr>';
      drawChart('catBarChart', {
        type: 'bar',
        data: { labels: rows, datasets: [{ label: 'Spent (₹)', data: rows.map(c => totals[c]), backgroundColor: rows.map(c => COLORS[c]), borderRadius: 6 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } }
      });
    }
    sel.addEventListener('change', paint);
    paint();

    const trend = months.map(m => sum(all.filter(e => monthOf(e.date) === m)));
    drawChart('trendChart', {
      type: 'line',
      data: { labels: months.map(monthLabel), datasets: [{ label: 'Monthly spending (₹)', data: trend, borderColor: '#0f9d8a', backgroundColor: 'rgba(15,157,138,.15)', fill: true, tension: .3, pointRadius: 5 }] },
      options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } }
    });
  }

  /* ==========================================================
     PAGE: Export / Backup
     ========================================================== */
  function csvCell(v) {
    let s = String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;       // stop spreadsheet formula injection
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 500);
  }
  function validRecord(e) {
    return e && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && typeof e.amount === 'number' && e.amount > 0 &&
      typeof e.category === 'string' && typeof e.description === 'string';
  }

  function exportPage() {
    function info() {
      setText('countInfo', getExp().length + ' expenses stored in your account.');
      document.getElementById('btnRestoreAuto').disabled = !state.hasBackup;
    }
    info();

    document.getElementById('btnCsv').addEventListener('click', () => {
      const list = getExp().slice().sort((a, b) => a.date.localeCompare(b.date));
      if (!list.length) { toast('Nothing to export yet.', true); return; }
      const rows = [['Date', 'Amount', 'Category', 'Description']].concat(list.map(e => [e.date, e.amount, e.category, e.description]));
      download('expenses-' + todayISO() + '.csv', '\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
      toast('CSV downloaded.');
    });

    document.getElementById('btnBackup').addEventListener('click', () => {
      const data = { app: 'personal-finance-tracker', version: 1, exported: new Date().toISOString(), budget: getBudget(), expenses: getExp() };
      download('finance-backup-' + todayISO() + '.json', JSON.stringify(data, null, 2), 'application/json');
      toast('Backup file downloaded.');
    });

    document.getElementById('restoreFile').addEventListener('change', ev => {
      const file = ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const data = JSON.parse(reader.result);
          if (!data || !Array.isArray(data.expenses) || !data.expenses.every(validRecord)) throw new Error('bad');
          if (!confirm('Restore ' + data.expenses.length + ' expenses? Your current data will be replaced (a backup is kept).')) { ev.target.value = ''; return; }
          await api('POST', '/api/restore', { expenses: data.expenses, budget: Number(data.budget) || 0 });
          await loadAll();
          toast('Backup restored successfully.');
          info();
        } catch (err) { toast('Invalid backup file. Nothing was changed.', true); }
        ev.target.value = '';
      };
      reader.readAsText(file);
    });

    document.getElementById('btnRestoreAuto').addEventListener('click', async () => {
      if (!state.hasBackup) return;
      if (confirm('Go back to the data as it was before your last change?')) {
        try {
          await api('POST', '/api/restore-previous');
          await loadAll();
          toast('Previous version restored.');
          info();
        } catch (ex) { toast(ex.message, true); }
      }
    });

    document.getElementById('btnClear').addEventListener('click', async () => {
      if (confirm('Delete ALL expenses? A backup of the current data is kept so you can undo this once.')) {
        try {
          await api('POST', '/api/clear');
          await loadAll();
          toast('All expenses cleared.');
          info();
        } catch (ex) { toast(ex.message, true); }
      }
    });
  }

  /* ---------- Start ---------- */
  document.addEventListener('DOMContentLoaded', async () => {
    const page = document.body.getAttribute('data-page');
    const isAuthPage = page === 'landing' || page === 'signup';

    if (isAuthPage) {
      // already logged in? skip straight to the dashboard
      try { await api('GET', '/api/me'); location.href = 'dashboard.html'; return; } catch (e) { /* not logged in */ }
      (page === 'landing' ? landing : signup)();
      return;
    }

    try { await loadAll(); }                    // 401 here redirects to the login page
    catch (e) { if (e.message !== 'Please log in.') document.body.insertAdjacentHTML('afterbegin', '<p style="padding:20px;color:#b91c1c">' + esc(e.message) + '</p>'); return; }

    shell(page);
    const routes = { dashboard: dashboard, add: addExpense, expenses: expenses, budget: budget, reports: reports, export: exportPage };
    if (routes[page]) routes[page]();
  });
})();
