'use strict';
const root = document.getElementById('app');
const toastEl = document.getElementById('toast');
let me = null;
let importCache = null;
let importCacheExp = null;
let panelCleanup = null;

function toast(msg) {
  toastEl.textContent = msg; toastEl.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { toastEl.hidden = true; }, 3600);
}
function csrfFromCookie() {
  const item = document.cookie.split('; ').find(x => x.startsWith('tiktunnel_csrf='));
  return item ? decodeURIComponent(item.slice('tiktunnel_csrf='.length)) : '';
}
function timedFetch(path, opts = {}, ms = 9000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(path, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}
async function api(path, opts = {}, refreshed = false) {
  const o = { credentials: 'same-origin', headers: {}, ...opts };
  o.headers = { ...o.headers };
  if (opts.body) o.headers['Content-Type'] = 'application/json';
  const csrf = sessionStorage.getItem('csrf') || csrfFromCookie();
  if (csrf) o.headers['x-csrf-token'] = csrf;
  const r = await timedFetch(path, o);
  let d = {};
  try { d = await r.json(); } catch { d = {}; }
  if (!r.ok) {
    if (r.status === 401 && d.error === 'unauthorized' && !path.startsWith('/api/auth/') && !refreshed) {
      const fresh = await timedFetch('/api/auth/me', { credentials: 'same-origin' }, 5000).then(x => x.json()).catch(() => ({}));
      if (fresh.ok && fresh.csrf) {
        sessionStorage.setItem('csrf', fresh.csrf);
        return api(path, opts, true);
      }
      sessionStorage.clear(); location.href = '/';
    }
    throw new Error(d.error || `HTTP ${r.status}`);
  }
  return d;
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function gb(n) { return (Number(n || 0) / 1e9).toFixed(2) + ' GB'; }
function fmtClock(ts) {
  const d = new Date(ts);
  return Number.isFinite(d.getTime()) ? d.toLocaleTimeString('vi-VN', { hour12: false }) : '';
}
function bytesText(n, available) { return available === false ? '—' : gb(n); }
function rateText(n, available, unavailable) {
  if (available === false) return unavailable || '—';
  return speedText(n);
}
function speedText(n) {
  let v = Number(n || 0);
  if (v <= 0) return '0 B/s';
  // Decimal SI, consistent with gb() (1e9) and the MB charts (/1e6).
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return v.toFixed(v >= 100 ? 0 : 1) + ' ' + units[i];
}
function mbpsText(n) { return Number(n || 0).toFixed(n >= 100 ? 0 : 1); }
function chartColors() {
  const s = getComputedStyle(document.documentElement);
  const get = (k, fallback) => (s.getPropertyValue(k).trim() || fallback);
  return {
    a: get('--chart-a', '#4f8cff'),
    b: get('--chart-b', '#35d399'),
    grid: get('--chart-grid', '#25344a66'),
    tick: get('--chart-tick', '#8798ad')
  };
}
function copy(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toast('Đã copy')).catch(() => toast('Copy thất bại'));
    return;
  }
  // Safari over plain HTTP has no Clipboard API; fall back to a hidden field.
  try {
    const el = document.createElement('textarea');
    el.value = String(text);
    el.style.position = 'fixed'; el.style.opacity = '0';
    document.body.appendChild(el); el.select();
    const ok = document.execCommand('copy');
    el.remove();
    toast(ok ? 'Đã copy' : 'Copy thất bại');
  } catch { toast('Copy thất bại'); }
}
function randomId() {
  if (crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '');
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
const CLIENT_VERSION = '2.3.7';
function deviceId() {
  let id = localStorage.getItem('tiktunnel_device_id');
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    id = randomId() + randomId().slice(0, 16);
    localStorage.setItem('tiktunnel_device_id', id);
  }
  return id;
}
function agentHash(ua) {
  const fnv = (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h.toString(16).padStart(8, '0');
  };
  return fnv(ua) + fnv(ua.split('').reverse().join(''));
}
function deviceProfile() {
  const ua = navigator.userAgent || '';
  const hints = navigator.userAgentData || {};
  const brand = (hints.brands || []).map((b) => b.brand).find((b) => !/Not.?A.?Brand/i.test(b));
  const browser = brand || (ua.match(/(Edg|OPR|Chrome|Firefox|Safari)\/[\d.]+/) || [])[1] || 'Browser';
  const platform = hints.platform || (/iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Android/i.test(ua) ? 'Android'
    : /Windows/i.test(ua) ? 'Windows'
    : /Mac OS X/i.test(ua) ? 'macOS'
    : /Linux/i.test(ua) ? 'Linux' : 'Unknown');
  const kind = /iPad|Tablet/i.test(ua) ? 'tablet'
    : /iPhone|Android/i.test(ua) ? 'mobile' : 'desktop';
  return { name: `${platform} · ${browser}`.slice(0, 40), platform, kind,
    agent_hash: agentHash(ua), client_version: CLIENT_VERSION };
}
function registerCurrentDevice(id) {
  return api('/api/friend/devices/register', {
    method: 'POST', body: JSON.stringify({ id, ...deviceProfile() })
  }).catch(() => {});
}
function openDeepLink(url) {
  const a = document.createElement('a');
  a.href = url; a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
}
function skeleton(n = 3) {
  return `<div class="skeleton-wrap">${Array.from({ length: n }, () => '<div class="skeleton"></div>').join('')}</div>`;
}
function emptyState(msg, sub = '') { return `<div class="empty"><div class="empty-icon">○</div><b>${esc(msg)}</b>${sub ? `<p class="sub">${esc(sub)}</p>` : ''}</div>`; }
function errorState(msg) { return `<div class="empty error"><div class="empty-icon">!</div><b>Không tải được dữ liệu</b>
  <p class="sub">${esc(msg)}</p><button class="ghost small" id="retry-load">Thử lại</button></div>`; }
function statusPill(status) {
  const map = { active: ['ok', 'Active'], idle: ['warn', 'Idle'], offline: ['', 'Offline'], unknown: ['warn', 'Unknown'] };
  const [cls, label] = map[status] || map.unknown;
  return `<span class="pill ${cls}">${label}</span>`;
}
function connectionPill(st, l = {}) {
  if (!st) return `<span class="pill ${l.active ? 'ok' : l.tunnel_open ? 'warn' : ''}" id="ov-status">${l.active ? 'Đang truyền dữ liệu' : l.tunnel_open ? 'Đã mở tunnel, chưa có traffic' : 'Không có lưu lượng VPN'}</span>`;
  const cls = st.state === 'connected' ? 'ok' : st.state === 'connection_failed' ? 'bad'
    : st.state === 'reconnecting' ? 'warn' : 'info';
  return `<span class="pill ${cls}" id="ov-status" title="${esc(st.cause || '')}">${esc(st.label)}</span>`;
}
function modal(title, body, confirmText, onConfirm) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal"><h2>${esc(title)}</h2><div class="modal-body">${body}</div>
    <div class="row end"><button class="ghost" id="modal-cancel">Hủy</button><button id="modal-ok">${esc(confirmText)}</button></div></div>`;
  document.body.appendChild(wrap);
  wrap.querySelector('#modal-cancel').onclick = () => wrap.remove();
  wrap.querySelector('#modal-ok').onclick = async () => { await onConfirm(); wrap.remove(); };
  wrap.onclick = (e) => { if (e.target === wrap) wrap.remove(); };
}
const TAB_META = {
  'Overview': ['◈', 'Tổng quan'], 'Connection': ['⟡', 'Kết nối'], 'Data Usage': ['▤', 'Dung lượng'], 'Routing': ['⇄', 'Định tuyến'],
  'Network Test': ['⚡', 'Đo tốc độ'], 'Diagnostics': ['◎', 'Chẩn đoán'], 'Devices': ['▣', 'Thiết bị'],
  'Research': ['◐', 'Nghiên cứu'], 'Shadowrocket': ['⇩', 'Shadowrocket'], 'Experimental': ['✦', 'Thử nghiệm'],
  'Settings': ['⚙', 'Cài đặt'], 'Users': ['♙', 'Tài khoản'], 'Quota': ['◫', 'Hạn mức'],
  'Monitoring': ['▥', 'Giám sát'], 'Network': ['⌁', 'Mạng'], 'Security': ['⛨', 'Bảo mật'],
  'Gaming': ['◇', 'Gaming'], 'Servers': ['▤', 'Servers'], 'Logs': ['≡', 'Logs']
};
function tabLabel(k) { return (TAB_META[k] || ['•', k])[1]; }
function shell(title) {
  const theme = localStorage.getItem('tiktunnel_theme') === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  const initial = String(me?.username || '?').slice(0, 1).toUpperCase();
  return `<div class="layout">
    <aside class="sidebar" id="sidebar">
      <div class="brand"><span class="brand-mark">T</span><span><b>TikTunnl</b><small>CONTROL CENTER</small></span></div>
      <div class="side-label">Workspace</div>
      <nav class="side-nav" id="tabs"></nav>
      <div class="side-foot">
        <div class="user-mini"><span class="avatar">${esc(initial)}</span><span><b>${esc(me?.display_name || me?.username || '')}</b><span>${esc(me?.role || '')}</span></span></div>
        <button class="ghost small" id="theme-toggle">${theme === 'light' ? '◐ Dark mode' : '☀ Light mode'}</button>
        <button class="ghost small" id="logout">↪ Đăng xuất</button>
      </div>
    </aside>
    <div class="main"><header class="topbar">
      <button class="ghost icon-btn menu-btn" id="menu-toggle" title="Menu">☰</button>
      <div class="crumb"><small>TikTunnl / ${esc(me?.role || '')}</small><b id="page-title">${esc(title)}</b></div>
      <div class="top-actions">
        <span class="live-chip" id="live-chip">LIVE</span>
        <button class="ghost small" id="notif-btn" title="Thông báo">🔔 <span class="badge" id="notif-badge" hidden>0</span></button>
        <button class="ghost icon-btn" id="clear-cache" title="Tải lại không dùng cache">↻</button>
      </div>
      <div class="notif-panel" id="notif-panel" hidden></div>
    </header><main id="panel"></main></div></div>
    <div class="sidebar-backdrop" id="sidebar-backdrop"></div>`;
}
let notifTimer = null;
let notifOutside = null;
function notificationsHtml(d) {
  const rows = d.items.map((n) => `<div class="notif-item ${n.read_at ? '' : 'unread'}">
    <b>${esc(n.title)}</b><span class="sub">${esc(n.type)} · ${esc(n.ts.slice(5, 16))}</span>
    <p>${esc(n.body)}</p></div>`).join('');
  return `<div class="notif-head"><b>Thông báo</b><button class="ghost small" id="notif-read">Đã đọc tất cả</button></div>
    ${rows || '<p class="sub">Chưa có thông báo.</p>'}`;
}
async function refreshNotifications() {
  const badge = document.getElementById('notif-badge');
  if (!badge) return;
  try {
    const d = await api('/api/notifications?limit=20');
    badge.textContent = String(d.unread);
    badge.hidden = d.unread === 0;
    const panel = document.getElementById('notif-panel');
    if (panel && !panel.hidden) {
      panel.innerHTML = notificationsHtml(d);
      const read = document.getElementById('notif-read');
      if (read) read.onclick = async () => {
        try { await api('/api/notifications/read', { method: 'POST', body: '{}' }); await refreshNotifications(); toast('Đã đánh dấu đã đọc'); }
        catch (e) { toast(e.message); }
      };
    }
  } catch {}
}
function bindShell() {
  const notifBtn = document.getElementById('notif-btn');
  const notifPanel = document.getElementById('notif-panel');
  notifBtn.onclick = async () => {
    notifPanel.hidden = !notifPanel.hidden;
    if (!notifPanel.hidden) { notifPanel.innerHTML = skeleton(2); await refreshNotifications(); }
  };
  if (notifOutside) document.removeEventListener('click', notifOutside);
  notifOutside = (e) => {
    if (!notifPanel.hidden && !notifPanel.contains(e.target) && e.target !== notifBtn && !notifBtn.contains(e.target)) notifPanel.hidden = true;
  };
  document.addEventListener('click', notifOutside);
  refreshNotifications();
  clearInterval(notifTimer);
  notifTimer = setInterval(refreshNotifications, 30000);
  document.getElementById('theme-toggle').onclick = () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    localStorage.setItem('tiktunnel_theme', next); document.documentElement.dataset.theme = next;
    document.getElementById('theme-toggle').textContent = next === 'light' ? '◐ Dark mode' : '☀ Light mode';
  };
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const closeSidebar = () => { sidebar.classList.remove('open'); backdrop.classList.remove('show'); };
  document.getElementById('menu-toggle').onclick = () => { sidebar.classList.add('open'); backdrop.classList.add('show'); };
  backdrop.onclick = closeSidebar;
  document.getElementById('clear-cache').onclick = () => { location.href = location.pathname + '?r=' + Date.now(); };
  document.getElementById('logout').onclick = async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
    sessionStorage.clear(); location.href = '/';
  };
}
function mount(title, builders, initial) {
  root.innerHTML = shell(title);
  bindShell();
  const nav = document.getElementById('tabs');
  nav.innerHTML = Object.keys(builders).map(k => {
    const [icon, label] = TAB_META[k] || ['•', k];
    return `<button data-tab="${k}"><span class="tab-icon">${icon}</span><span>${esc(label)}</span></button>`;
  }).join('');
  let showSeq = 0;
  async function show(name) {
    const seq = ++showSeq;
    if (panelCleanup) { panelCleanup(); panelCleanup = null; }
    const chip = document.getElementById('live-chip');
    if (chip) { chip.classList.remove('off'); chip.textContent = '—'; chip.title = ''; delete chip.dataset.lastUpdate; }
    const titleEl = document.getElementById('page-title');
    if (titleEl) titleEl.textContent = tabLabel(name);
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebar-backdrop').classList.remove('show');
    const panel = document.getElementById('panel');
    panel.innerHTML = skeleton();
    let timeoutTimer = null;
    try {
      const { html, after } = await Promise.race([
        builders[name](),
        new Promise((_, reject) => {
          timeoutTimer = setTimeout(() => reject(new Error('request_timeout')), 12000);
        })
      ]);
      if (seq !== showSeq) return;
      panel.innerHTML = html;
      if (after) after();
    } catch (e) {
      if (seq !== showSeq) return;
      panel.innerHTML = errorState(e.message === 'request_timeout' ? 'Yêu cầu quá thời gian chờ' : e.message);
      const retry = document.getElementById('retry-load');
      if (retry) retry.onclick = () => show(name);
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
    }
  }
  nav.querySelectorAll('button').forEach(b => b.onclick = () => show(b.dataset.tab));
  show(initial);
}

async function authScreen() {
  root.innerHTML = `<div class="center"><span class="brand-mark" style="width:52px;height:52px;font-size:24px">T</span>
    <h1>TikTunnel Control</h1><p class="sub">Đăng nhập để tiếp tục</p>
    <div class="card" style="width:100%;max-width:380px"><form id="f">
      <label>Username</label><input id="u" autocomplete="username" required>
      <label>Password</label><input id="p" type="password" autocomplete="current-password" required>
      <button style="width:100%;margin-top:16px" type="submit">Sign In</button></form></div></div>`;
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const d = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({
        username: document.getElementById('u').value, password: document.getElementById('p').value }) });
      if (d.mfa_required) return showMfaScreen(d.ticket);
      sessionStorage.setItem('csrf', d.csrf);
      location.href = d.role === 'admin' ? '/admin' : '/friend';
    } catch (err) { toast(err.message); }
  };
}

function showMfaScreen(ticket) {
  root.innerHTML = `<div class="center"><span class="brand-mark" style="width:52px;height:52px;font-size:24px">T</span>
    <h1>Xác thực 2 bước</h1><p class="sub">Nhập mã 6 chữ số từ app xác thực.</p>
    <div class="card" style="width:100%;max-width:380px"><form id="mf">
      <label>Mã xác thực</label><input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
      <button style="width:100%;margin-top:16px" type="submit">Xác nhận</button>
      <button type="button" class="ghost" style="width:100%;margin-top:8px" id="mfa-back">Quay lại</button></form></div></div>`;
  document.getElementById('mf').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const d = await api('/api/auth/mfa', { method: 'POST', body: JSON.stringify({ ticket, code: document.getElementById('code').value.trim() }) });
      sessionStorage.setItem('csrf', d.csrf);
      location.href = d.role === 'admin' ? '/admin' : '/friend';
    } catch (err) { toast(err.message); }
  };
  document.getElementById('mfa-back').onclick = () => authScreen();
}

function gaugeHtml() {
  return `<div class="gauge-box"><svg viewBox="0 0 200 124" class="gauge" aria-hidden="true">
    <path d="M20 110 A80 80 0 0 1 180 110" fill="none" stroke="var(--line)" stroke-width="12" stroke-linecap="round"/>
    <path id="gauge-arc" d="M20 110 A80 80 0 0 1 180 110" fill="none" stroke="var(--accent)" stroke-width="12" stroke-linecap="round" stroke-dasharray="251.3" stroke-dashoffset="251.3"/>
    <line id="gauge-needle" x1="100" y1="110" x2="100" y2="42" stroke="var(--fg)" stroke-width="3" stroke-linecap="round" transform="rotate(-90 100 110)"/>
    <circle cx="100" cy="110" r="5" fill="var(--fg)"/></svg>
    <div class="gauge-value"><b id="gauge-num">0.0</b><span>Mbps</span></div></div>`;
}
function setGauge(mbps, label = '') {
  const pct = Math.max(0, Math.min(1, Number(mbps || 0) / 100));
  const arc = document.getElementById('gauge-arc');
  if (arc) {
    arc.style.strokeDashoffset = String(251.3 * (1 - pct));
    arc.style.stroke = pct > 0.8 ? 'var(--err)' : pct > 0.5 ? 'var(--warn)' : 'var(--accent)';
    document.getElementById('gauge-needle').setAttribute('transform', `rotate(${-90 + 180 * pct} 100 110)`);
  }
  if (label) document.getElementById('gauge-num').textContent = mbpsText(mbps);
}

function liveChart(id, labels) {
  const el = document.getElementById(id);
  if (!el || !window.Chart) return null;
  const c = chartColors();
  return new Chart(el, { type: 'line', data: { labels: [], datasets: (labels || [
    { label: 'Download', color: c.a }, { label: 'Upload', color: c.b }
  ]).map(x => ({ label: x.label, data: [], borderColor: x.color, backgroundColor: x.color + '22', tension: .32, pointRadius: 0, borderWidth: 2, fill: false })) },
    options: { responsive: true, animation: false, interaction: { intersect: false },
      plugins: { legend: { display: false } },
      scales: { x: { grid: { display: false }, ticks: { color: c.tick, maxTicksLimit: 6 } },
        y: { beginAtZero: true, grid: { color: c.grid }, ticks: { color: c.tick } } } } });
}
function pushLiveChart(chart, values, max = 45, label = '') {
  if (!chart) return;
  chart.data.labels.push(label || new Date().toLocaleTimeString('vi-VN', { hour12: false }));
  chart.data.datasets.forEach((d, i) => d.data.push(Number(values[i] || 0)));
  while (chart.data.labels.length > max) { chart.data.labels.shift(); chart.data.datasets.forEach(d => d.data.shift()); }
  chart.update('none');
}
function setLiveChip(ok, text) {
  const chip = document.getElementById('live-chip');
  if (!chip) return;
  chip.classList.toggle('off', !ok);
  chip.textContent = text || (ok ? 'LIVE' : 'OFFLINE');
}
function streamOrFallback(url, onUpdate, intervalMs = 2000, fallbackUrl = null) {
  let es = null, pollTimer = null, stopped = false;
  let failures = 0, pollSuccesses = 0, lastUpdateMs = 0;
  const pollPath = fallbackUrl || url.replace('/stream', '/live');
  const markUpdate = (ts) => {
    lastUpdateMs = Date.now();
    const chip = document.getElementById('live-chip');
    if (chip) {
      chip.dataset.lastUpdate = ts || new Date(lastUpdateMs).toISOString();
      const shown = fmtClock(chip.dataset.lastUpdate);
      chip.title = shown ? `Cập nhật lúc ${shown}` : '';
      chip.classList.remove('off');
    }
  };
  const stopPoll = () => { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } };
  const connect = () => {
    if (stopped || es) return;
    try {
      es = new EventSource(url, { withCredentials: true });
      es.addEventListener('update', (e) => {
        try {
          const d = JSON.parse(e.data);
          failures = 0; pollSuccesses = 0;
          stopPoll();
          setLiveChip(true);
          markUpdate(d.ts);
          onUpdate(d, false, intervalMs, d.ts);
        } catch {}
      });
      es.addEventListener('gone', () => { setLiveChip(false, 'GONE'); sessionStorage.clear(); location.href = '/'; });
      es.onerror = () => {
        // Close the failed stream first. Leaving it open made the browser
        // reconnect (retry:3000) while the fallback poll kept running — two
        // loops drove the same UI and fought over the live chip.
        try { es?.close(); } catch {}
        es = null;
        failures++;
        setLiveChip(false, failures > 1 ? `RETRY ${failures}` : 'RETRY');
        startPoll();
      };
    } catch { startPoll(); }
  };
  const startPoll = () => {
    if (pollTimer || stopped) return;
    // Keep RETRY visible while recovery has not produced a successful poll.
    if (failures === 0) setLiveChip(false, 'POLLING');
    const tick = async () => {
      if (stopped) return;
      try {
        const d = await api(pollPath);
        failures = 0;
        pollSuccesses++;
        markUpdate(d.ts);
        onUpdate(d, true, intervalMs, d.ts);
        if (!es) setLiveChip(false, 'POLLING');
        if (!es && pollSuccesses >= 4) { stopPoll(); pollSuccesses = 0; connect(); return; }
      } catch {
        failures++;
        if (!es) setLiveChip(false, `RETRY ${failures}`);
      }
      if (!stopped) pollTimer = setTimeout(tick, Math.min(intervalMs * (2 ** Math.min(failures, 4)), 30000));
    };
    pollTimer = setTimeout(tick, Math.min(intervalMs * Math.min(2 ** Math.min(failures, 3), 8), 8000));
  };
  const staleTimer = setInterval(() => {
    if (stopped || !lastUpdateMs) return;
    if (Date.now() - lastUpdateMs <= Math.max(6000, intervalMs * 3)) return;
    const chip = document.getElementById('live-chip');
    if (chip) { chip.classList.add('off'); chip.textContent = 'STALE'; }
    // A half-open stream behind NAT may never fire onerror. Force recovery so
    // the dashboard does not show frozen data as if it were live. Reset the
    // clock so the stale branch does not re-fire every tick during recovery.
    lastUpdateMs = Date.now();
    if (es) {
      try { es.close(); } catch {}
      es = null;
      failures++;
      startPoll();
    }
  }, intervalMs);
  connect();
  return () => {
    stopped = true;
    stopPoll();
    clearInterval(staleTimer);
    try { es?.close(); } catch {}
    es = null;
  };
}

function mfaSettingsHtml(enabled) {
  return `<p class="sub">Bật TOTP (Google Authenticator, 1Password…) để bảo vệ đăng nhập. Mã chỉ dùng một lần, mỗi 30 giây.</p>
    <div class="row"><button id="mfa-setup" class="ghost">${enabled ? 'Đặt lại secret' : 'Bật 2FA'}</button>
    ${enabled ? '<button id="mfa-disable" class="danger">Tắt 2FA</button>' : ''}</div>
    <div id="mfa-out" class="sub" style="margin-top:8px"></div>`;
}
function bindMfaSettings() {
  const setup = document.getElementById('mfa-setup');
  if (!setup) return;
  setup.onclick = () => modal('Bật xác thực 2 bước',
    '<p>Nhập mật khẩu hiện tại để tạo secret mới.</p><label>Mật khẩu</label><input id="mfa-pw" type="password" required>',
    'Tạo secret', async () => {
      try {
        const d = await api('/api/mfa/setup', { method: 'POST', body: JSON.stringify({ password: document.getElementById('mfa-pw').value }) });
        document.getElementById('mfa-out').innerHTML = `<p class="sub">Quét QR hoặc lưu secret:</p>
          <p class="mono">${esc(d.otpauth)}</p><p class="sub">Secret: <b>${esc(d.secret)}</b></p>
          <div class="row" style="margin-top:8px"><input id="mfa-code" placeholder="Mã 6 chữ số" maxlength="6" inputmode="numeric">
          <button id="mfa-enable">Kích hoạt</button></div>`;
        document.getElementById('mfa-enable').onclick = async () => {
          try { await api('/api/mfa/enable', { method: 'POST', body: JSON.stringify({ code: document.getElementById('mfa-code').value.trim() }) });
            toast('Đã bật 2FA'); setTimeout(() => location.reload(), 300); }
          catch (e) { toast(e.message); }
        };
      } catch (e) { toast(e.message); }
    });
  const disable = document.getElementById('mfa-disable');
  if (disable) disable.onclick = () => modal('Tắt xác thực 2 bước',
    '<label>Mật khẩu</label><input id="mfa-pw" type="password" required><label>Mã 6 chữ số</label><input id="mfa-code" maxlength="6" inputmode="numeric" required>',
    'Tắt 2FA', async () => {
      try {
        await api('/api/mfa/disable', { method: 'POST', body: JSON.stringify({
          password: document.getElementById('mfa-pw').value, code: document.getElementById('mfa-code').value.trim() }) });
        toast('Đã tắt 2FA');
        setTimeout(() => location.reload(), 300);
      } catch (e) { toast(e.message); }
    });
}

function diagPill(status) {
  const cls = status === 'PASS' ? 'ok' : status === 'FAIL' ? 'bad' : status === 'WARNING' ? 'warn' : '';
  return `<span class="pill ${cls}">${esc(status)}</span>`;
}
function diagnosticsHtml(d) {
  const rows = d.checks.map((c) => `<div class="diag-item">
    <div class="diag-head">${diagPill(c.status)}<b>${esc(c.label)}</b><span class="sub">${esc(c.checked_at.slice(11, 19))} · ${c.duration_ms} ms</span></div>
    <p>${esc(c.detail)}</p>
    ${c.cause ? `<p class="sub">Nguyên nhân: ${esc(c.cause)}</p>` : ''}
    ${c.fix ? `<p class="sub">Khắc phục: ${esc(c.fix)}</p>` : ''}
  </div>`).join('');
  return `<div class="live-grid">
    <div class="live-item"><span>PASS</span><b>${d.summary.pass}</b></div>
    <div class="live-item"><span>FAIL</span><b>${d.summary.fail}</b></div>
    <div class="live-item"><span>WARNING</span><b>${d.summary.warning}</b></div>
    <div class="live-item"><span>UNKNOWN</span><b>${d.summary.unknown}</b></div></div>
    <div class="diag-list">${rows}</div>`;
}
async function diagnosticsTab() {
  let d = await api('/api/diagnostics/run');
  return { html: `<div class="card"><div class="live-head"><h2>Network Diagnostics</h2>
      <button id="diag-run">Chạy lại</button></div>
      <p class="sub">Kiểm tra thật từ máy chủ. Mục không xác minh được từ server sẽ hiện <b>UNKNOWN</b>, không tự đánh dấu PASS.</p>
      <div class="diag-list" id="diag-result">${diagnosticsHtml(d)}</div></div>`,
    after: () => document.getElementById('diag-run').onclick = async () => {
      const box = document.getElementById('diag-result');
      box.innerHTML = skeleton(3);
      try { d = await api('/api/diagnostics/run'); box.innerHTML = diagnosticsHtml(d); toast('Đã chạy xong chẩn đoán'); }
      catch (e) { box.innerHTML = errorState(e.message); }
    } };
}

async function connection() {
  const model = window.TikTunnelSniConfig;
  if (!model) return { html: errorState('Module cấu hình SNI chưa tải.') };
  const [cfgRes, statusRes] = await Promise.all([
    api('/api/vpn/connection-config'),
    api('/api/vpn/status').catch(() => ({ data: null }))
  ]);
  if (!cfgRes.ok) return { html: errorState('Không tải được cấu hình kết nối.') };
  const payload = cfgRes.data;
  const capabilities = payload.capabilities || {};
  let saved = model.normalizeSaved(payload.saved || {});
  let viewMode = 'basic';
  let lastDiag = null;

  function labelFor(k) { return (model.FIELD_META.find((f) => f.key === k) || {}).label || k; }
  function sourceLabel(s) { return s === 'synced' ? 'đồng bộ' : s === 'user' ? 'độc lập' : 'mặc định'; }
  function stateBlock(st) {
    const s = st || { state: 'disconnected', label: 'Disconnected', cause: null, verified: false };
    const cls = s.state === 'connected' ? 'ok' : s.state === 'connection_failed' ? 'bad'
      : s.state === 'reconnecting' ? 'warn' : 'info';
    return `<div class="conn-state" data-state="${esc(s.state)}"><span class="state-dot"></span>
      <b>${esc(s.label)}</b><span class="pill ${cls}">${s.verified ? 'đã kiểm chứng' : 'chưa kiểm chứng'}</span>
      ${s.cause ? `<span class="sub">${esc(s.cause)}</span>` : ''}</div>`;
  }
  function fieldRow(key, opts = {}) {
    const meta = model.FIELD_META.find((f) => f.key === key) || { label: labelFor(key), type: 'host' };
    const value = saved[key] ?? '';
    const src = saved.sources?.[key] || (value ? 'user' : 'default');
    const disabled = opts.disabled === true;
    const control = meta.type === 'boolean'
      ? `<label class="row" style="color:var(--fg);font-size:var(--fs-md)"><input type="checkbox" data-field="${key}" ${value === true ? 'checked' : ''} ${disabled ? 'disabled' : ''} style="width:auto"> Bật</label>`
      : `<input data-field="${key}" value="${esc(value)}" placeholder="${opts.placeholder || ''}" ${disabled ? 'disabled' : ''}>`;
    return `<div class="field-row"><div class="row-head"><label>${esc(meta.label)}</label>
      <span class="source-tag ${src}">${sourceLabel(src)}${meta.dependsOn?.length ? ` · phụ thuộc ${esc(meta.dependsOn.join(', '))}` : ''}</span></div>
      ${control}</div>`;
  }
  function validationBlock(v) {
    if (!v) return '';
    const items = [
      ...v.errors.map((e) => `<div class="diag-stage" data-status="FAIL"><span class="diag-code">${esc(e.code)}</span><p>${esc(e.description)}</p></div>`),
      ...v.warnings.map((w) => `<div class="diag-stage" data-status="WARNING"><span class="diag-code">${esc(w.code)}</span><p>${esc(w.description)}</p></div>`)
    ];
    return items.length ? `<div class="field-list">${items.join('')}</div>`
      : '<p class="sub">Cấu hình hợp lệ với transport hiện tại.</p>';
  }
  function diagBlock() {
    if (!lastDiag) return '<p class="sub">Chưa chạy kiểm tra. Chạy để phân biệt DNS, TLS, WebSocket và lỗi máy chủ.</p>';
    const rows = lastDiag.stages.map((s) => `<div class="diag-stage" data-status="${esc(s.status)}">
      <div class="row" style="justify-content:space-between"><b>${esc(s.label)}</b><span class="pill ${s.status === 'PASS' ? 'ok' : s.status === 'FAIL' ? 'bad' : 'warn'}">${esc(s.status)}</span></div>
      <div class="diag-code">${esc(s.code)} · ${esc(s.stage)} · ${s.duration_ms} ms · ${esc((s.checked_at || '').slice(11, 19))}</div>
      ${s.description ? `<p>${esc(s.description)}</p>` : ''}
      ${s.fix ? `<p class="sub">Gợi ý: ${esc(s.fix)}</p>` : ''}
      ${s.detail ? `<p class="mono">${esc(s.detail)}</p>` : ''}</div>`).join('');
    return `<div class="field-list">${rows}</div>
      ${lastDiag.failure ? `<p class="sub warn-note">Lỗi đầu tiên: <span class="diag-code">${esc(lastDiag.failure.code)}</span> tại ${esc(lastDiag.failure.stage)} — ${esc(lastDiag.failure.timestamp)}</p>` : ''}`;
  }
  function render() {
    const eff = model.resolve(payload.defaults || {}, saved);
    const validation = model.validate(eff, {
      tls: payload.tls === true, network: payload.network, protocol: payload.protocol || 'vless'
    });
    const st = statusRes.data?.connection_state;
    const adv = viewMode === 'advanced';
    const body = document.getElementById('conn-body');
    if (!body) return;
    body.innerHTML = `
      <div class="card"><h2>Connection</h2>${stateBlock(st)}
        <div class="conn-meta">
          <div class="live-item"><span>Trạng thái thực</span><b>${st?.verified ? 'Có byte đi qua' : 'Chưa kiểm chứng'}</b></div>
          <div class="live-item"><span>Lần cuối có traffic</span><b>${esc(statusRes.data?.last_traffic_at || '—')}</b></div>
          <div class="live-item"><span>Internet đầu vào</span><b>${statusRes.data?.internet_reachable === null ? '—' : statusRes.data?.internet_reachable ? 'Có' : 'Mất'}</b></div>
          <div class="live-item"><span>Transport</span><b>${esc(payload.transport || '—')}</b></div>
        </div>
        <p class="sub">Trạng thái chỉ báo Connected khi có byte thật đi qua tunnel. Network Extension bật nhưng không truyền dữ liệu sẽ hiển thị Establishing Tunnel hoặc Reconnecting.</p></div>
      <div class="section-grid">
        <div class="card"><h2>Server</h2><div class="field-list">${fieldRow('destinationDomain', { placeholder: payload.defaults?.destinationDomain || '' })}</div>
          <p class="sub">Destination Domain độc lập với SNI. Thay đổi SNI không ghi đè trường này.</p></div>
        <div class="card"><h2>Protocol</h2><div class="row"><span class="pill info">${esc(payload.protocol || 'VLESS')}</span>
          <span class="pill ${payload.tls ? 'ok' : 'neutral'}">TLS ${payload.tls ? 'on' : 'off'}</span>
          <span class="pill info">${esc(payload.network || 'tcp')}</span></div>
          <p class="sub">${payload.tls ? 'SNI và ALPN có hiệu lực.' : 'TLS đang tắt: SNI/ALPN/TLS Verification không được dùng, không tự bật TLS.'}</p></div>
      </div>
      <div class="card"><div class="live-head"><h2>SNI & TLS</h2>
        <div class="row"><div class="seg"><button data-mode="basic" class="${!adv ? 'active' : ''}">Basic</button><button data-mode="advanced" class="${adv ? 'active' : ''}">Advanced</button></div>
        <div class="seg"><button data-sync="1" class="${saved.autoSync !== false ? 'active' : ''}">Auto Sync</button><button data-sync="0" class="${saved.autoSync === false ? 'active' : ''}">Thủ công</button></div></div></div>
        <div class="field-list">
          ${fieldRow('customSniEnabled')}
          ${fieldRow('sni', { disabled: !saved.customSniEnabled, placeholder: payload.defaults?.sni || '' })}
          ${adv ? fieldRow('tlsServerName', { placeholder: eff.sni }) : ''}
          ${adv ? fieldRow('tlsVerification') : ''}
          ${adv ? fieldRow('alpn', { placeholder: 'h2,http/1.1' }) : ''}
        </div>
        ${validationBlock(validation)}
        <p class="sub">Auto Sync cập nhật TLS Server Name, WebSocket Host và HTTP Host theo SNI. Trường đã đặt riêng (độc lập) được giữ nguyên.</p></div>
      <div class="section-grid">
        <div class="card"><h2>WebSocket</h2><div class="field-list">
          ${fieldRow('wsHost', { disabled: capabilities.wsHost === false, placeholder: payload.defaults?.wsHost || '' })}
          ${adv ? fieldRow('httpHost', { disabled: capabilities.httpHost === false }) : ''}
          ${adv ? fieldRow('wsPath', { disabled: capabilities.wsPath === false, placeholder: payload.defaults?.wsPath || '' }) : ''}
        </div><p class="sub">${capabilities.wsHost ? 'HTTP Upgrade dùng Host header này.' : 'Transport hiện tại không dùng WebSocket.'}</p></div>
        <div class="card"><h2>DNS</h2><div class="field-list">${fieldRow('dnsServer', { placeholder: '1.1.1.1' })}</div>
          <p class="sub">DNS Server độc lập; dùng để phân giải domain đích. Kiểm tra DNS có thể chạy trong Diagnostics.</p></div>
      </div>
      <details class="adv card"><summary>Advanced Settings — hiệu giá trị đang dùng</summary>
        <div class="field-list">${model.FIELDS.map((k) => `<div class="field-row"><div class="row-head"><label>${esc(labelFor(k))}</label>
          <span class="source-tag ${eff.sources?.[k] || 'default'}">${sourceLabel(eff.sources?.[k] || 'default')}</span></div>
          <div class="mono">${esc(String(eff[k] ?? '—'))}</div></div>`).join('')}</div></details>
      <div class="card"><div class="live-head"><h2>Diagnostics</h2><span class="sub">DNS → TCP → TLS → HTTP Upgrade</span></div>
        <div class="row" style="margin-top:10px"><button id="conn-test">Kiểm tra WebSocket Domain</button>
        <button class="ghost" id="conn-save">Lưu cấu hình</button><button class="ghost" id="conn-reset">Về mặc định</button></div>
        <div id="conn-diag">${diagBlock()}</div></div>`;
    bind();
  }
  function bind() {
    document.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => { viewMode = b.dataset.mode; render(); });
    document.querySelectorAll('[data-sync]').forEach((b) => b.onclick = () => {
      saved.autoSync = b.dataset.sync === '1';
      saved = model.applySync(saved, { autoSync: saved.autoSync });
      render();
    });
    document.querySelectorAll('[data-field]').forEach((el) => {
      el.onchange = () => {
        const key = el.dataset.field;
        saved[key] = el.type === 'checkbox' ? el.checked : el.value.trim();
        if (saved[key]) saved.sources[key] = 'user'; else delete saved.sources[key];
        if (key === 'customSniEnabled' && saved[key]) saved.sources.sni = saved.sources.sni || 'user';
        saved = model.applySync(saved, { autoSync: saved.autoSync });
        render();
      };
    });
    const save = document.getElementById('conn-save');
    if (save) save.onclick = async () => {
      const eff = model.resolve(payload.defaults || {}, saved);
      const v = model.validate(eff, { tls: payload.tls === true, network: payload.network, protocol: payload.protocol || 'vless' });
      if (!v.ok) { toast(v.errors[0].description); return; }
      const original = save.textContent;
      save.disabled = true; save.textContent = 'Đang lưu…';
      try {
        const r = await api('/api/vpn/connection-config', { method: 'PUT', body: saved });
        if (!r.ok) throw new Error(r.data.error || 'Lưu thất bại');
        saved = model.normalizeSaved(r.data.saved || saved);
        payload.effective = r.data.effective;
        payload.defaults = r.data.defaults || payload.defaults;
        toast('Đã lưu và áp dụng cho cấu hình mới');
      } catch (e) { toast(e.message); }
      finally { save.disabled = false; save.textContent = original; render(); }
    };
    const reset = document.getElementById('conn-reset');
    if (reset) reset.onclick = async () => {
      try {
        const r = await api('/api/vpn/connection-config', { method: 'DELETE' });
        saved = model.normalizeSaved({});
        toast('Đã về cấu hình mặc định');
        render();
      } catch (e) { toast(e.message); }
    };
    const test = document.getElementById('conn-test');
    if (test) test.onclick = async () => {
      const eff = model.resolve(payload.defaults || {}, saved);
      const original = test.textContent;
      test.disabled = true; test.textContent = 'Đang kiểm tra…';
      try {
        const r = await api('/api/vpn/diagnostics/ws-domain', { method: 'POST', body: {
          domain: eff.destinationDomain, sni: eff.sni, wsHost: eff.wsHost, httpHost: eff.httpHost,
          wsPath: eff.wsPath, alpn: eff.alpn, dnsServer: eff.dnsServer, tls: payload.tls === true
        } });
        if (!r.ok) throw new Error(r.data.error || 'Kiểm tra thất bại');
        lastDiag = r.data;
      } catch (e) { toast(e.message); }
      finally { test.disabled = false; test.textContent = original; render(); }
    };
  }
  function setupRecovery() {
    const cs = window.TikTunnelConnectionState;
    let attempt = 0;
    let timer = null;
    function schedule() {
      const delay = cs.nextBackoff(attempt, { baseMs: 1000, capMs: 30000, maxAttempts: 5 });
      if (delay === null) { toast('Đã đạt giới hạn thử lại; kiểm tra lại mạng'); return; }
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          const r = await api('/api/vpn/status');
          statusRes.data = r.data;
          attempt = r.data.connection_state?.state === 'connected' || r.data.internet_reachable === true ? 0 : attempt + 1;
          render();
          if (attempt > 0) schedule();
        } catch { attempt += 1; schedule(); render(); }
      }, delay);
    }
    const onOffline = () => {
      statusRes.data = { ...(statusRes.data || {}), internet_reachable: false,
        connection_state: { state: 'connection_failed', label: 'Connection Failed', cause: 'internet_unreachable', verified: false } };
      render();
    };
    const onOnline = () => { attempt = 0; schedule(); };
    const onVisible = () => {
      if (document.hidden) return;
      api('/api/vpn/status').then((r) => { statusRes.data = r.data; render(); }).catch(() => {});
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    panelCleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }
  return { html: `<div id="conn-body"></div>`, after: () => { render(); setupRecovery(); } };
}

async function friendView() {
  let speed = { state: 'IDLE', abort: null, history: [], chart: null };
  const dev = deviceId();
  registerCurrentDevice(dev);

  async function overview() {
    const [u, l] = await Promise.all([api('/api/friend/me'), api('/api/friend/live')]);
    const q = Number(u.user.quota_bytes || 0);
    const available = l.data_available !== false;
    const pct = available && q > 0 ? Math.min(100, Number(l.used_bytes || 0) / q * 100) : 0;
    return { html: `<div class="card hero"><div><span class="sub">Xin chào,</span><h2>${esc(u.user.display_name)}</h2>
      <p class="sub">${u.user.enabled && !u.user.exhausted ? 'Tài khoản hoạt động' : 'Tài khoản tạm ngưng'}</p></div>
      ${connectionPill(l.connection_state, l)}</div>
      <div class="card"><div class="live-head"><h2>Dung lượng</h2><span class="sub" id="ov-quota-label">${q > 0 ? 'Có giới hạn' : 'Không giới hạn'}</span></div>
      <div class="quota-line"><span>Đã dùng <b id="ov-used">${bytesText(l.used_bytes, available)}</b></span><span class="sub">/ <span id="ov-quota-total">${q > 0 ? gb(q) : '∞'}</span></span></div>
      <div class="progress"><div class="progress-fill ${pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : ''}" id="ov-fill" style="width:${pct}%"></div></div>
      <div class="live-grid"><div class="live-item"><span>Còn lại</span><b id="ov-remaining">${!available ? '—' : q > 0 ? gb(l.remaining_bytes) : '∞'}</b></div>
      <div class="live-item"><span>Tải ↓</span><b id="ov-down">${rateText(l.down_bps, l.rate_available !== false)}</b></div>
      <div class="live-item"><span>Gửi ↑</span><b id="ov-up">${rateText(l.up_bps, l.rate_available !== false)}</b></div></div></div>
      <div class="card chart-card"><div class="live-head"><h2>Tín hiệu tốc độ trực tiếp</h2><span class="sub" id="ov-updated">Cập nhật —</span>
        <div class="chart-legend"><span><i class="legend-dot" style="background:var(--chart-a)"></i>Download</span><span><i class="legend-dot" style="background:var(--chart-b)"></i>Upload</span></div></div>
      <canvas id="live-speed-chart" height="130"></canvas>
      <p class="sub">Cập nhật mỗi giây từ lưu lượng VPN thực trên máy chủ. Không phải tốc độ đo ngẫu nhiên hay tốc độ VPS.</p></div>
      <div class="grid"><div class="stat"><span>Username</span><b>${esc(u.user.username)}</b></div>
      <div class="stat"><span>Hết hạn</span><b style="font-size:14px">${esc(u.user.expires_at || '—')}</b></div>
      <div class="stat"><span>Upload</span><b>${gb(u.user.used_upload)}</b></div>
      <div class="stat"><span>Download</span><b>${gb(u.user.used_download)}</b></div></div>`,
      after: () => {
        const chart = liveChart('live-speed-chart');
        const apply = (d, fallback, intervalMs, ts) => {
          const l = fallback ? d : d.live;
          if (!l) return;
          const available = l.data_available !== false;
          const quota = Number((fallback ? d.quota_bytes : d.account?.quota_bytes) || q || 0);
          const used = Number(l.used_bytes || 0);
          const p = available && quota > 0 ? Math.min(100, used / quota * 100) : 0;
          const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
          set('ov-used', bytesText(l.used_bytes, available));
          set('ov-down', rateText(l.down_bps, l.rate_available !== false));
          set('ov-up', rateText(l.up_bps, l.rate_available !== false));
          set('ov-remaining', !available ? '—' : quota > 0 ? gb(l.remaining_bytes) : '∞');
          set('ov-quota-total', quota > 0 ? gb(quota) : '∞');
          set('ov-quota-label', quota > 0 ? 'Có giới hạn' : 'Không giới hạn');
          set('ov-updated', 'Cập nhật ' + (ts ? fmtClock(ts) : '—'));
          const fill = document.getElementById('ov-fill');
          if (fill) { fill.style.width = p + '%'; fill.className = 'progress-fill' + (p >= 90 ? ' danger' : p >= 75 ? ' warn' : ''); }
          const st = document.getElementById('ov-status');
          if (st) {
            const cs = l.connection_state;
            if (cs) {
              st.textContent = cs.label;
              st.className = 'pill ' + (cs.state === 'connected' ? 'ok' : cs.state === 'connection_failed' ? 'bad'
                : cs.state === 'reconnecting' ? 'warn' : 'info');
              st.title = cs.cause || '';
            } else {
              st.textContent = !available ? 'Không có dữ liệu đo lường'
                : l.active ? 'Đang truyền dữ liệu' : l.tunnel_open ? 'Đã mở tunnel, chưa có traffic' : 'Không có lưu lượng VPN';
              st.className = 'pill ' + (!available ? 'warn' : l.active ? 'ok' : l.tunnel_open ? 'warn' : '');
            }
          }
          pushLiveChart(chart, [Number(l.down_bps || 0) / 1e6, Number(l.up_bps || 0) / 1e6], 45,
            ts ? fmtClock(ts) : '');
        };
        panelCleanup = streamOrFallback('/api/friend/stream', apply, 2000);
      } };
  }

  async function dataUsage() {
    const [u, h, s] = await Promise.all([api('/api/friend/usage'), api('/api/friend/speedtests?limit=10'), api('/api/friend/usage/summary?days=30')]);
    const pts = [...h.tests].reverse();
    const t = s.totals || { up: 0, down: 0, overhead: 0, total: 0 };
    const srcRows = (s.by_source || []).map(x => `<tr><td class="mono">${esc(x.source)}</td><td>${gb(x.up)}</td><td>${gb(x.down)}</td><td>${gb(x.overhead || 0)}</td></tr>`).join('');
    const accountTotal = Number(s.used_upload || 0) + Number(s.used_download || 0);
    const drift = Number(s.ledger?.account_total || accountTotal) - Number(s.ledger?.measured_all_time?.total || 0);
    return { html: `<div class="card"><h2>Dung lượng thực đo</h2>
      <div class="live-grid six">
        <div class="live-item"><span>Đã dùng (quota)</span><b>${gb(accountTotal)}</b></div>
        <div class="live-item"><span>Tổng 30 ngày</span><b>${gb(t.total)}</b></div>
        <div class="live-item"><span>Upload 30 ngày</span><b>${gb(t.up)}</b></div>
        <div class="live-item"><span>Download 30 ngày</span><b>${gb(t.down)}</b></div>
        <div class="live-item"><span>Overhead 30 ngày</span><b>${bytesText(t.overhead, s.ledger ? true : false)}</b></div>
        <div class="live-item"><span>Quota</span><b>${Number(s.quota_bytes || 0) > 0 ? gb(s.quota_bytes) : '∞'}</b></div>
      </div>
      <p class="sub">${esc(s.scope || '')}. Đã dùng (quota) = Upload + Download thực đo, là số mà hệ thống giới hạn dùng. Các số "30 ngày" chỉ tính trong cửa sổ đã chọn. Đây là byte quan sát tại VPN interface, không phải hoá đơn Viettel.</p>
      ${drift > 0 ? `<p class="sub warn-note">Chênh đối soát ${gb(drift)} giữa bộ đếm quota và bản ghi lịch sử (${(s.sessions || []).length} phiên gần đây). Số liệu hiển thị lấy bộ đếm quota; không tự sửa dữ liệu lịch sử.</p>` : ''}
      ${srcRows ? `<div class="scroll" style="margin-top:10px"><table><thead><tr><th>Nguồn</th><th>Upload</th><th>Download</th><th>Overhead</th></tr></thead><tbody>${srcRows}</tbody></table></div>` : ''}
      <p class="sub">Data qua tunnel và direct được tách theo nguồn ở trên; direct không đi qua VPN không được tính vào quota.</p></div>
      <div class="card"><h2>Lưu lượng theo thời gian</h2>
      ${pts.length ? '<canvas id="usage-chart" height="120"></canvas>' : emptyState('Chưa có bài test nào', 'Chạy Network Test để có dữ liệu')}</div>
      <div class="card"><h2>Lịch sử đo tốc độ</h2>${pts.length ? `<div class="scroll"><table><thead><tr><th>Thời gian</th><th>Chế độ</th><th>Ping</th><th>Down</th><th>Up</th><th>Dùng</th></tr></thead><tbody>
      ${pts.map(t => `<tr><td class="mono">${esc(t.ts.slice(5, 16))}</td><td>${esc(t.mode)}${t.verified ? '' : ' <span class="pill warn">chưa xác minh</span>'}</td>
      <td>${Number(t.ping_ms).toFixed(0)} ms</td><td>${Number(t.download_mbps).toFixed(1)} Mbps</td><td>${Number(t.upload_mbps).toFixed(1)} Mbps</td><td>${gb(t.bytes_used)}</td></tr>`).join('')}
      </tbody></table></div>` : emptyState('Chưa có lịch sử đo tốc độ')}</div>`,
      after: () => {
        if (!pts.length || !window.Chart) return;
        const c = chartColors();
        new Chart(document.getElementById('usage-chart'), { type: 'line', data: { labels: pts.map(p => p.ts.slice(5, 16)), datasets: [
          { label: 'Download Mbps', data: pts.map(p => p.download_mbps), borderColor: c.a, tension: .3 },
          { label: 'Upload Mbps', data: pts.map(p => p.upload_mbps), borderColor: c.b, tension: .3 }
        ] }, options: { responsive: true, plugins: { legend: { labels: { color: c.tick } } }, scales: { x: { ticks: { color: c.tick } }, y: { ticks: { color: c.tick } } } } });
      } };
  }

  async function networkTest() {
    return { html: `<div class="card test-card">
      <div class="live-head"><h2>Network Test</h2><span class="pill" id="test-state">IDLE</span></div>
      <p class="sub">Đo tới endpoint của TikTunnel bằng dữ liệu thật. Không dùng số liệu ngẫu nhiên, không dùng tốc độ VPS thay cho thiết bị.</p>
      <div class="mode-row"><button class="mode active" data-mode="vpn">VPN (mặc định)</button><button class="mode" data-mode="direct">Direct</button></div>
      <p class="sub warn-note" id="mode-note">VPN: kết quả chỉ gắn nhãn VPN khi bạn đã bật Shadowrocket. Máy chủ không xác minh được trạng thái tunnel qua HTTP.</p>
      ${gaugeHtml()}
      <div class="live-grid six">
        <div class="live-item"><span>Ping</span><b id="t-ping">—</b></div>
        <div class="live-item"><span>Jitter</span><b id="t-jitter">—</b></div>
        <div class="live-item"><span>Packet loss</span><b id="t-loss">—</b></div>
        <div class="live-item"><span>Download</span><b id="t-down">—</b></div>
        <div class="live-item"><span>Upload</span><b id="t-up">—</b></div>
        <div class="live-item"><span>Thời gian / Server</span><b id="t-meta">—</b></div>
      </div>
      <canvas id="speed-chart" height="110"></canvas>
      <div class="row"><button id="test-start">START TEST</button><button class="ghost" id="test-stop" disabled>STOP TEST</button><button class="ghost" id="test-again" disabled>TEST AGAIN</button></div>
      <p class="sub" id="test-bytes">Dữ liệu sẽ dùng: ~7.5 MB (6 MB tải + 1.5 MB gửi, gồm chunk khởi động)</p>
    </div>`, after: () => { panelCleanup = () => speed.abort?.abort(); bindSpeedTest(); } };
  }

  function setTestState(s) {
    speed.state = s;
    const el = document.getElementById('test-state');
    if (el) el.textContent = s;
    const start = document.getElementById('test-start');
    const stop = document.getElementById('test-stop');
    const again = document.getElementById('test-again');
    if (start) start.disabled = !['IDLE', 'FAILED', 'COMPLETED'].includes(s);
    if (stop) stop.disabled = !['PING_TEST', 'DOWNLOAD_TEST', 'UPLOAD_TEST', 'READY'].includes(s);
    if (again) again.disabled = s !== 'COMPLETED';
  }
  function bindSpeedTest() {
    let mode = 'vpn';
    document.querySelectorAll('.mode').forEach(b => b.onclick = () => {
      mode = b.dataset.mode;
      document.querySelectorAll('.mode').forEach(x => x.classList.toggle('active', x === b));
      document.getElementById('mode-note').textContent = mode === 'vpn'
        ? 'VPN: chỉ gắn nhãn VPN khi bạn đã bật Shadowrocket. Máy chủ không xác minh được tunnel qua HTTP.'
        : 'Direct: đo đường đi hiện tại của thiết bị tới endpoint TikTunnel (không đi qua tunnel nếu VPN đang tắt).';
    });
    if (window.Chart) {
      const c = chartColors();
      speed.chart = new Chart(document.getElementById('speed-chart'), { type: 'line', data: { labels: [], datasets: [
        { label: 'Download Mbps', data: [], borderColor: c.a, tension: .3, pointRadius: 0 },
        { label: 'Upload Mbps', data: [], borderColor: c.b, tension: .3, pointRadius: 0 }
      ] }, options: { responsive: true, animation: false, plugins: { legend: { labels: { color: c.tick } } }, scales: { x: { ticks: { color: c.tick } }, y: { ticks: { color: c.tick } } } } });
    }
    document.getElementById('test-start').onclick = () => modal('Bắt đầu đo tốc độ',
      `<p>Bài test truyền <b>~7.5 MB</b> dữ liệu thật (6 MB tải + 1.5 MB gửi, gồm chunk khởi động) tới endpoint TikTunnel.</p>
       <p class="sub">Nếu đang đi qua VPN, ~7.5 MB này sẽ được trừ vào quota tài khoản.</p>`,
      'Bắt đầu', () => runTest(mode));
    document.getElementById('test-stop').onclick = () => { speed.abort?.abort(); setTestState('FAILED'); toast('Đã dừng bài test'); };
    document.getElementById('test-again').onclick = () => runTest(mode);
  }
  function pushChart(down, up) {
    if (!speed.chart) return;
    speed.chart.data.labels.push(String(speed.chart.data.labels.length + 1));
    speed.chart.data.datasets[0].data.push(down);
    speed.chart.data.datasets[1].data.push(up);
    if (speed.chart.data.labels.length > 40) { speed.chart.data.labels.shift(); speed.chart.data.datasets.forEach(d => d.data.shift()); }
    speed.chart.update('none');
  }
  const median = (a) => {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  async function runTest(mode) {
    if (speed.abort) speed.abort.abort();
    speed.abort = new AbortController();
    const signal = speed.abort.signal;
    speed.history = [];
    setGauge(0, true);
    for (const id of ['t-ping', 't-jitter', 't-loss', 't-down', 't-up', 't-meta']) {
      document.getElementById(id).textContent = '—';
    }
    let bytesUsed = 0, pingMs = 0, jitterMs = 0, loss = 0, down = 0, up = 0;
    const started = performance.now();
    const PINGS = 10, CHUNKS = 5, DL_SIZE = 1024 * 1024;
    try {
      setTestState('READY');
      setTestState('PING_TEST');
      const samples = []; let lost = 0;
      for (let i = 0; i < PINGS && !signal.aborted; i++) {
        const t0 = performance.now();
        try {
          await fetch(`/api/net/ping?i=${i}&t=${Date.now()}`, { cache: 'no-store', signal });
          samples.push(performance.now() - t0);
        } catch { lost++; }
      }
      if (signal.aborted) throw new Error('aborted');
      const rtt = samples.slice(1);
      pingMs = rtt.length ? median(rtt) : 0;
      jitterMs = rtt.length > 1
        ? rtt.slice(1).reduce((sum, x, i) => sum + Math.abs(x - rtt[i]), 0) / (rtt.length - 1)
        : 0;
      loss = lost / PINGS * 100;
      document.getElementById('t-ping').textContent = pingMs.toFixed(1) + ' ms';
      document.getElementById('t-jitter').textContent = jitterMs.toFixed(1) + ' ms';
      document.getElementById('t-loss').textContent = loss.toFixed(0) + ' %';

      setTestState('DOWNLOAD_TEST');
      const downRates = [];
      let downBytes = 0;
      for (let i = 0; i <= CHUNKS && !signal.aborted; i++) {
        const t0 = performance.now();
        const r = await fetch(`/api/net/download?bytes=${DL_SIZE}&i=${i}&t=${Date.now()}`, { cache: 'no-store', signal });
        if (!r.ok) throw new Error('download_failed');
        const buf = await r.arrayBuffer();
        const expected = Number(r.headers.get('x-payload-bytes'));
        if (expected && buf.byteLength !== expected) throw new Error('download_payload_mismatch');
        const dt = (performance.now() - t0) / 1000;
        downBytes += buf.byteLength; bytesUsed += buf.byteLength;
        if (i === 0) continue;
        downRates.push(buf.byteLength * 8 / dt / 1e6);
        down = median(downRates);
        setGauge(down, true);
        document.getElementById('t-down').textContent = down.toFixed(1) + ' Mbps';
        pushChart(down, up);
      }
      if (signal.aborted) throw new Error('aborted');
      down = median(downRates);

      setTestState('UPLOAD_TEST');
      const chunk = new Uint8Array(256 * 1024);
      for (let o = 0; o < chunk.length; o += 64 * 1024) {
        crypto.getRandomValues(chunk.subarray(o, Math.min(o + 64 * 1024, chunk.length)));
      }
      const upRates = [];
      let upBytes = 0;
      for (let i = 0; i <= CHUNKS && !signal.aborted; i++) {
        const t0 = performance.now();
        const r = await fetch(`/api/net/upload?i=${i}&t=${Date.now()}`, {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: chunk, signal });
        if (!r.ok) throw new Error('upload_failed');
        const dt = (performance.now() - t0) / 1000;
        upBytes += chunk.byteLength; bytesUsed += chunk.byteLength;
        if (i === 0) continue;
        upRates.push(chunk.byteLength * 8 / dt / 1e6);
        up = median(upRates);
        setGauge(up, true);
        document.getElementById('t-up').textContent = up.toFixed(1) + ' Mbps';
        pushChart(down, up);
      }
      if (signal.aborted) throw new Error('aborted');
      up = median(upRates);
      const duration = (performance.now() - started) / 1000;
      document.getElementById('t-meta').textContent = duration.toFixed(1) + ' s / TikTunnel';
      document.getElementById('test-bytes').textContent = `Đã dùng ${gb(bytesUsed)} cho bài test này (tải ${gb(downBytes)}, gửi ${gb(upBytes)}).`;
      try {
        await api('/api/friend/speedtest', { method: 'POST', body: JSON.stringify({ mode, verified: false,
          ping_ms: +pingMs.toFixed(2), jitter_ms: +jitterMs.toFixed(2), packet_loss_pct: loss,
          download_mbps: +down.toFixed(2), upload_mbps: +up.toFixed(2),
          bytes_used: bytesUsed, duration_s: duration, server: 'TikTunnel endpoint' }) });
      } catch (e) { toast('Không lưu được lịch sử: ' + e.message); }
      setTestState('COMPLETED');
      toast('Hoàn tất đo tốc độ');
    } catch (e) {
      if (e.message !== 'aborted') { setTestState('FAILED'); toast('Lỗi: ' + e.message); }
      else setGauge(0, true);
    }
  }

  async function devices() {
    const d = await api(`/api/friend/devices?device=${dev}`);
    const rows = d.devices.map(x => `<tr><td><span class="mono">${esc(x.id)}</span><br><span class="sub">${esc(x.name || x.platform || 'Chưa đặt tên')} · ${esc(x.kind || 'unknown')}</span></td>
      <td>${statusPill(x.status)}</td><td>${esc(x.last_seen.slice(5, 16))}</td>
      <td>${gb(x.upload_bytes)} / ${gb(x.download_bytes)}</td>
      <td><button class="small ghost" data-dev="${esc(x.id)}">Đổi tên</button></td></tr>`).join('');
    return { html: `<div class="card"><h2>Active Devices</h2>
      <p class="sub">Thiết bị chỉ được ghi nhận khi có session VPN thật kèm lưu lượng. Đăng nhập web không tạo thiết bị.</p>
      <p class="sub warn-note">Lưu ý: chế độ public hiện là VLESS TCP (forwarder chặn WebSocket), nên path không mang device id — mục này sẽ trống cho kết nối TCP. Đây là giới hạn của hạ tầng, không phải dữ liệu giả.</p>
      ${d.devices.length ? `<div class="scroll"><table><thead><tr><th>Device ID</th><th>Trạng thái</th><th>Last seen</th><th>Up / Down</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
        : emptyState('Chưa có thiết bị', 'Kết nối VPN bằng cấu hình có device ID để xuất hiện ở đây')}
      <p class="sub">Active: có traffic trong 60s gần nhất · Idle: có session nhưng không có traffic · Offline: đã ngắt · Unknown: thiếu dữ liệu.</p></div>`,
      after: () => document.querySelectorAll('[data-dev]').forEach(b => b.onclick = () => {
        const target = b.dataset.dev;
        modal('Đổi tên thiết bị', `<label>Tên (tối đa 40 ký tự)</label><input id="devname" maxlength="40">`, 'Lưu', async () => {
          await api(`/api/friend/devices/${encodeURIComponent(target)}`, { method: 'PATCH', body: JSON.stringify({ name: document.getElementById('devname').value }) });
          toast('Đã lưu'); mount('Account', friendBuilders, 'Devices');
        });
      }) };
  }

  async function experimental() {
    try { importCacheExp = await api('/api/friend/import/experimental'); } catch (e) { importCacheExp = { ok: false, error: e.message }; }
    const i = importCacheExp || {};
    const ready = i.ok && i.ready;
    const cfg = i.config || {};
    return { html: `<div class="card"><h2>TikTunnel - Experimental</h2>
      <span class="pill warn">Testing</span>
      <p class="sub">Nhánh thử nghiệm SNI/Host/TLS/WS/VLESS. Main không bị thay đổi.</p>
      ${i.ok ? `<div class="pill ${ready ? 'ok' : 'warn'}">${ready ? 'Sẵn sàng' : 'Chưa sẵn sàng'}</div>
      <p class="sub">Server: ${esc(cfg.server_address || '—')}:${esc(cfg.server_port || '—')} · Protocol ${esc(cfg.protocol)} · Network ${esc(cfg.network)} · TLS ${esc(cfg.tls_mode)}</p>
      <p class="sub">SNI: ${esc(cfg.sni || '—')} · Host: ${esc(cfg.host || '—')} · WS path: ${esc(cfg.ws_path || '—')}</p>
      <div class="row"><button id="exp-tap" ${ready ? '' : 'disabled'}>Add Experimental to Shadowrocket</button>
      <button class="ghost" id="exp-node" ${ready ? '' : 'disabled'}>Thêm 1 node Experimental</button></div>
      <div class="row"><button class="ghost" id="copy-exp-uri">Copy Experimental URI</button>
      <button class="ghost" id="exp-analyze">Run Experimental Analyzer</button></div>
      <details class="adv"><summary>Xem cấu hình Experimental</summary><p class="mono">${esc(i.uri || '')}</p></details>
      <div id="exp-analyze-result"></div>`
      : `<div class="empty"><b>Experimental chưa bật hoặc lỗi</b><p class="sub">${esc(i.error || 'Admin cần bật nhánh Experimental')}</p></div>`}
      </div>`, after: () => {
        if (!i.ok) return;
        const tap = (link) => { if (!ready) { toast('Experimental chưa sẵn sàng'); return; } openDeepLink(link); toast('Đang mở Shadowrocket (Experimental)'); };
        const btn = document.getElementById('exp-tap'); if (btn) btn.onclick = () => tap(i.links.subscription);
        const node = document.getElementById('exp-node'); if (node) node.onclick = () => tap(i.links.node);
        const copyBtn = document.getElementById('copy-exp-uri'); if (copyBtn) copyBtn.onclick = () => copy(i.uri);
        const an = document.getElementById('exp-analyze'); if (an) an.onclick = async () => {
          const box = document.getElementById('exp-analyze-result'); box.innerHTML = '<div class="spinner"></div>';
          try {
            const d = await api('/api/experimental/analyze');
            const rows = (d.results || []).map(c => `<div class="diag-item"><div class="diag-head">${diagPill(c.status)}<b>${esc(c.label)}</b></div><p>${esc(c.detail)}</p></div>`).join('');
            const idn = d.identity || {};
            box.innerHTML = `<div class="live-grid"><div class="live-item"><span>PASS</span><b>${d.summary?.pass||0}</b></div>
              <div class="live-item"><span>FAIL</span><b>${d.summary?.fail||0}</b></div>
              <div class="live-item"><span>WARNING</span><b>${d.summary?.warning||0}</b></div></div>
              <div class="card" style="margin-top:12px"><h2>Phân biệt danh tính kết nối</h2>
                <div class="live-grid six">
                  <div class="live-item"><span>Server address</span><b style="font-size:12px">${esc(idn.server_address || '—')}</b></div>
                  <div class="live-item"><span>HTTP Host</span><b style="font-size:12px">${esc(idn.http_host_header || '—')}</b></div>
                  <div class="live-item"><span>TLS SNI</span><b style="font-size:12px">${esc(idn.tls_sni || '—')}</b></div>
                  <div class="live-item"><span>WS path</span><b style="font-size:12px">${esc(idn.websocket_path || '—')}</b></div>
                  <div class="live-item"><span>DNS → IP</span><b style="font-size:12px">${esc(idn.dns_destination || '—')}</b></div>
                  <div class="live-item"><span>Network</span><b style="font-size:12px">${esc(idn.network || '—')}</b></div>
                </div><p class="sub">${esc(d.policy || '')}</p></div>
              <div class="diag-list">${rows}</div>`;
          } catch (e) { box.innerHTML = errorState(e.message); }
        };
      } };
  }

  async function shadowrocket() {
    try { importCache = await api(`/api/friend/import?device=${dev}`); } catch (e) { importCache = { ok: false, error: e.message }; }
    const i = importCache;
    const ec = i.endpoint_check;
    const endpointOk = !ec || ec.ok;
    const ready = i.ok && i.ready && endpointOk;
    const endpointReason = {
      endpoint_is_loopback_or_private: 'Endpoint đang là localhost/private — thiết bị ngoài không kết nối được.',
      subscription_from_different_instance: 'Endpoint public đang chạy deployment/DB khác: UUID của bạn không tồn tại ở đó.',
      health_unreachable: 'Endpoint public không phản hồi /health.'
    }[ec?.reason] || 'Endpoint chưa được xác minh.';
    return { html: `<div class="card"><h2>Add to Shadowrocket <span class="pill ok">Stable</span></h2>
      ${i.ok ? `${!endpointOk ? `<div class="diag-item" style="border-color:var(--warn)"><div class="diag-head"><span class="pill warn">CẦN SỬA</span><b>${esc(ec.endpoint)}</b></div>
        <p>${esc(endpointReason)}</p>${ec.fix ? `<p class="sub">Cách sửa: ${esc(ec.fix)}</p>` : ''}
        <p class="sub">Chạy tab <b>Chẩn đoán</b> để xem chi tiết. URL sai sẽ khiến app báo “URL máy chủ gặp sự cố”.</p></div>` : ''}
      <div class="pill ${ready ? 'ok' : 'warn'}">${ready ? 'Sẵn sàng' : 'Endpoint chưa sẵn sàng'}</div>
      <p class="sub">Session đã xác thực · quota ${gb(i.remaining_bytes)} còn lại · server ${i.server_ready ? 'đang chạy' : 'không chạy'}.</p>
      <div class="row"><button id="one-tap" ${ready ? '' : 'disabled'}>Add to Shadowrocket</button>
      <button class="ghost" id="add-node" ${ready ? '' : 'disabled'}>Thêm 1 node</button></div>
      <p class="sub">Sẽ mở Shadowrocket và chờ bạn xác nhận thêm server. Chưa coi là thành công cho tới khi bạn xác nhận trong app.</p>
      <p class="sub warn-note">Bật VPN mà mất hết mạng: đặt <b>Route = Global</b>, <b>DNS = Remote DNS</b>, tắt IPv6, MTU 1380. Nếu vẫn lỗi, bấm <b>Add bằng IP</b> để tránh lỗi phân giải trên iPhone.</p>
      <div class="row">      <button class="ghost" id="copy-uri">Copy VLESS URI</button>
      ${i.uri_ip ? `<button class="ghost" id="add-ip">Add bằng IP</button>` : ''}
      <a class="btn ghost" href="${esc(i.fallback.open_url)}" target="_blank" rel="noopener">Mở subscription URL</a>
      <a class="btn ghost" href="${esc(i.fallback.file_url)}">Tải file .txt</a>
      <a class="btn ghost" href="/plan-check">Kiểm tra gói cước / TikTok</a></div>
      <details class="adv"><summary>Xem cấu hình được sinh ra</summary><p class="mono">${esc(i.uri)}</p></details>`
      : emptyState('Không lấy được cấu hình', i.error)}
      <ol class="steps"><li>Bấm <b>Add to Shadowrocket</b> để iOS mở app.</li>
      <li>App hiện hộp thoại thêm server/subscription → bấm xác nhận.</li>
      <li>Chọn node, bật VPN. Nếu app không mở: copy URI → Shadowrocket → + → Import from Clipboard.</li></ol></div>`,
      after: () => {
        if (!i.ok) return;
        const tap = (link) => {
          if (!ready) { toast('Server hoặc tài khoản chưa sẵn sàng'); return; }
          openDeepLink(link);
          toast('Đang mở Shadowrocket — hãy xác nhận trong app');
        };
        document.getElementById('one-tap').onclick = () => tap(i.links.subscription);
        document.getElementById('add-node').onclick = () => tap(i.links.node);
        document.getElementById('copy-uri').onclick = () => copy(i.uri);
        document.getElementById('add-ip') && (document.getElementById('add-ip').onclick = () => openDeepLink(`shadowrocket://add/${i.uri_ip}`));
      } };
  }

  async function servers() {
    let d;
    try { d = await api(`/api/friend/servers?device=${dev}`); } catch (e) { d = { ok: false, error: e.message }; }
    if (!d.ok) return { html: errorState(d.error || 'Không lấy được danh sách server') };
    const ec = d.endpoint_check;
    const cards = d.servers.map((s, i) => `<div class="card" style="border-color:${s.kind === 'gaming' ? 'var(--accent2)' : 'var(--line)'}">
      <div class="live-head"><h2>${esc(s.server_name || s.name)} <span class="pill ${s.kind === 'gaming' ? 'warn' : 'ok'}">${esc(s.kind === 'gaming' ? 'GAMING' : 'MAIN')}</span></h2>
        <span class="pill ${s.ready ? 'ok' : 'warn'}">${s.ready ? 'Sẵn sàng' : 'Chưa sẵn sàng'}</span></div>
      <p class="sub">${esc(s.label)} · ${esc((s.meta?.stability || s.meta?.honesty || '').slice(0, 140))}</p>
      <div class="mono" style="margin-top:8px">${esc(s.uri || '')}</div>
      <div class="row" style="margin-top:12px">
        <button data-srv-add="${i}" ${s.ready ? '' : 'disabled'}>Add ${esc(s.server_name || s.name)}</button>
        <button class="ghost" data-srv-profile="${i}" ${s.profile ? '' : 'disabled'}>Tải profile</button>
        <button class="ghost" data-srv-copy="${i}" ${s.uri ? '' : 'disabled'}>Copy URI</button>
        ${s.uri_ip ? `<button class="ghost" data-srv-ip="${i}">Dùng IP (tránh lỗi DNS/iPhone)</button>` : ''}
      </div></div>`).join('');
    return { html: `${ec && !ec.ok ? `<div class="diag-item"><div class="diag-head"><span class="pill warn">ENDPOINT</span><b>${esc(ec.endpoint)}</b></div><p>${esc(ec.reason)}</p><p class="sub">${esc(ec.fix || '')}</p></div>` : ''}
      <div class="card"><h2>Cấu hình Shadowrocket quan trọng</h2>
        <ol class="steps"><li>Import node → mở node → <b>Route: Global</b> (không dùng Direct mặc định).</li>
        <li><b>DNS: Remote DNS</b> hoặc bật “Use Remote DNS”; tắt IPv6 nếu iPhone đang thử IPv6 trước.</li>
        <li>Đặt <b>MTU = 1380</b> trong Settings → General nếu web treo sau khi kết nối.</li>
        <li>Nếu bật VPN là mất hết mạng, thử nút <b>“Dùng IP”</b> ở trên — vẫn giữ Host header đúng.</li></ol>
        <p class="sub warn-note">Mình test từ server bằng socks client thành công; lỗi “mất hết mạng” thường nằm ở cài đặt Route/DNS của Shadowrocket trên iPhone, không phải endpoint.</p></div>
      <div class="card"><div class="live-head"><h2>Khớp cài đặt</h2><span class="sub">iOS · dùng chung cấu hình server ở trên</span></div>
        <p class="sub">Chọn server rồi chọn ứng dụng để xuất cấu hình thật. Không đổi UUID, host, port, network, TLS, path hay Host header. SNI chỉ đổi khi bạn chủ động nhập bên dưới; không tự bật TLS.</p>
        <p class="sub">Nguồn: VPN Core <span class="mono">${esc(d.vpn_server?.string || '—')}</span>${d.vpn_server?.private_host ? ' <span class="pill bad">endpoint localhost/LAN — client bên ngoài không dùng được</span>' : ''}${d.vpn_server?.client?.fallback_reason ? ' <span class="pill warn">WS upgrade không dùng được — cấu hình client chuyển sang TCP</span>' : ''}</p>
        <label class="sub" for="match-server">Server cần xuất</label>
        <select id="match-server" style="margin-top:6px">${d.servers.map((s, i) => `<option value="${i}">${esc(s.server_name || s.name)}</option>`).join('')}</select>
        <details class="adv"><summary>Chỉnh SNI thủ công (nâng cao)</summary>
          <p class="sub">Dán URL (<span class="mono">https://vpn.example.com</span>) hoặc chỉ hostname. Chỉ phần hostname được dùng làm SNI; scheme, path, port và thông tin xác thực trong URL bị bỏ qua. Không gửi URL này đi đâu và không lưu vào máy.</p>
          <input id="match-sni" type="text" placeholder="https://vpn.example.com" autocomplete="off" spellcheck="false">
          <p class="sub">Một số ứng dụng bỏ qua SNI nếu cấu hình gốc đang tắt TLS — giá trị TLS không bị thay đổi.</p></details>
        <div class="match-grid">
          <button class="ghost match-app" data-match="shadowrocket" type="button"><span class="app-icon sr">SR</span><span><b>Shadowrocket</b><small>Xuất share link, mở bằng shadowrocket://add/… hoặc copy/file.</small></span></button>
          <button class="ghost match-app" data-match="v2box" type="button"><span class="app-icon v2">V2</span><span><b>V2BOX</b><small>Xuất share link, mở bằng v2box://install-config?url=… hoặc copy/file.</small></span></button>
        </div>
        <div id="match-result" class="hint">Chưa có cấu hình nào được xuất.</div></div>
      <div class="card" style="border-color:var(--accent)"><div class="live-head"><h2>Auto-Smart Node <span class="pill ok">sing-box</span></h2>
        <span class="pill ${d.smart?.ready ? 'ok' : 'warn'}">${d.smart?.ready ? 'Sẵn sàng' : 'Chưa sẵn sàng'}</span></div>
        <p class="sub">${esc(d.smart?.meta?.auto || '')}</p>
        <p class="sub">${esc(d.smart?.meta?.client_support || '')}</p>
        ${d.smart?.ready ? `<div class="row" style="margin-top:12px"><button id="smart-dl">Tải Smart profile</button>
          <button class="ghost" id="smart-copy">Copy JSON</button></div>` : ''}</div>
      ${cards}<p class="sub">${esc(d.note || '')}</p>`,
      after: () => {
        document.querySelectorAll('[data-srv-add]').forEach(b => b.onclick = () => {
          const s = d.servers[Number(b.dataset.srvAdd)];
          if (!s?.link) { toast('Server chưa sẵn sàng'); return; }
          openDeepLink(s.link); toast(`Đang mở Shadowrocket để thêm ${s.server_name || s.name}`);
        });
        document.querySelectorAll('[data-srv-profile]').forEach(b => b.onclick = () => {
          const s = d.servers[Number(b.dataset.srvProfile)];
          if (!s?.profile) return;
          const blob = new Blob([JSON.stringify(s.profile, null, 2)], { type: 'application/json' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = `tiktunnel-${s.server_type || s.name}.json`; a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        });
        document.querySelectorAll('[data-srv-copy]').forEach(b => b.onclick = () => copy(d.servers[Number(b.dataset.srvCopy)]?.uri || ''));
        document.querySelectorAll('[data-srv-ip]').forEach(b => b.onclick = () => {
          const s = d.servers[Number(b.dataset.srvIp)];
          if (!s?.link_ip) { toast('Không phân giải được IPv4 công khai'); return; }
          openDeepLink(s.link_ip); toast(`Đang mở Shadowrocket để thêm ${s.server_name || s.name} bằng IP`);
        });
        const exporter = window.TikTunnelConfigExport;
        const matchResult = document.getElementById('match-result');
        const matchButtons = [...document.querySelectorAll('[data-match]')];
        const renderMatch = (r, app) => {
          matchButtons.forEach(x => x.classList.toggle('active', x.dataset.match === app));
          if (!r || !r.ok) {
            matchResult.innerHTML = `<p class="sub warn-note">${esc((r && (r.reason || r.error)) || 'Không xuất được cấu hình.')}</p>`;
            toast('Không xuất được cấu hình');
            return;
          }
          const appName = app === 'v2box' ? 'V2BOX' : 'Shadowrocket';
          matchResult.innerHTML = `<div class="match-result">
            <div class="row"><span class="pill ok">${esc(String(r.protocol).toUpperCase())}</span><span class="pill">${esc(r.server_name)}</span><span class="pill">${esc(String(r.network).toUpperCase())}</span><span class="pill ${r.tls ? 'ok' : ''}">${r.tls ? 'TLS' : 'Không TLS'}</span></div>
            <div class="sub" style="margin-top:6px">${esc(r.server)}:${r.port}${r.sni ? ' · SNI ' + esc(r.sni) : ''}${r.http_host ? ' · Host ' + esc(r.http_host) : ''}${r.path ? ' · Path ' + esc(r.path) : ''}</div>
            <div class="mono">${esc(r.uri)}</div>
            ${r.unsupported.length ? `<p class="sub warn-note">Share link không giữ được: ${esc(r.unsupported.join(', '))}.</p>` : ''}
            ${r.sni_override ? `<p class="sub">SNI thủ công: <b>${esc(r.sni_override)}</b>${r.tls ? '' : ' · TLS vẫn tắt theo cấu hình gốc; app có thể bỏ qua SNI.'}</p>` : ''}
            <p class="sub">QR: ${esc(r.qr.reason)}</p>
            <div class="row"><button class="small" data-match-copy>Sao chép link</button><button class="ghost small" data-match-open>Mở ${esc(appName)}</button><button class="ghost small" data-match-file>Tải file</button></div></div>`;
          matchResult.querySelector('[data-match-copy]').onclick = () => { copy(r.uri); toast('Đã copy link cấu hình'); };
          matchResult.querySelector('[data-match-open]').onclick = () => { openDeepLink(r.deep_link); toast(`Đang mở ${appName}…`); };
          matchResult.querySelector('[data-match-file]').onclick = () => {
            const blob = new Blob([r.file_content], { type: 'text/plain;charset=utf-8' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob); a.download = r.file_name; a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 4000);
            toast('Đã tải file cấu hình');
          };
        };
        matchButtons.forEach(b => b.onclick = async () => {
          if (!exporter || typeof exporter.serialize !== 'function') {
            matchResult.innerHTML = '<p class="sub warn-note">Chưa tải được module chuyển đổi cấu hình. Hãy tải lại trang.</p>';
            toast('Chưa tải được module cấu hình'); return;
          }
          if (d.vpn_server?.private_host && d.vpn_server?.strict_public) {
            matchResult.innerHTML = '<p class="sub warn-note">Từ chối xuất: SERVER_HOST đang là localhost/LAN. Hãy đặt hostname public của VPS trước khi tạo cấu hình cho iOS.</p>';
            toast('Endpoint không phải public'); return;
          }
          const idx = Number(document.getElementById('match-server').value || 0);
          const source = d.servers[idx];
          if (!source) { toast('Chưa có server để xuất'); return; }
          const app = b.dataset.match;
          const original = b.innerHTML;
          matchButtons.forEach(x => { x.disabled = true; });
          b.classList.add('loading');
          b.innerHTML = '<span class="app-icon sr">…</span><span><b>Đang tạo…</b><small>Đọc cấu hình server hiện tại</small></span>';
          try {
            await new Promise(resolve => setTimeout(resolve, 120));
            const sniInput = document.getElementById('match-sni');
            const sni = sniInput ? sniInput.value.trim() : '';
            renderMatch(exporter.serialize(source, app, sni ? { sni } : {}), app);
          } catch (e) {
            matchResult.innerHTML = `<p class="sub warn-note">${esc(e.message || 'Lỗi khi xuất cấu hình')}</p>`;
          } finally {
            b.innerHTML = original;
            b.classList.remove('loading');
            matchButtons.forEach(x => { x.disabled = false; });
          }
        });
        const smartJson = d.smart?.ready ? JSON.stringify(d.smart.profile, null, 2) : '';
        if (smartJson) {
          document.getElementById('smart-dl').onclick = () => {
            const blob = new Blob([smartJson], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob); a.download = 'tiktunnel-smart.json'; a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 4000);
          };
          document.getElementById('smart-copy').onclick = () => copy(smartJson);
        }
      } };
  }

  async function gaming() {
    let p;
    try { p = await api(`/api/friend/gaming/profile?device=${dev}`); } catch (e) { p = { ok: false, error: e.message }; }
    const m = p.meta || {};
    const chartRef = { chart: null };
    return { html: `<div class="card"><h2>Gaming Profile <span class="pill ok">UDP-first</span></h2>
      <p class="sub">Cấu hình riêng cho game: UDP xudp, phân giải IPv4 tại thiết bị, MTU thấp và bỏ qua mạng LAN. <b>Không tự hứa giảm ping</b> — hãy đo bằng công cụ bên dưới.</p>
      <div class="live-grid six">
        <div class="live-item"><span>MTU</span><b>${esc(m.mtu || '—')}</b></div>
        <div class="live-item"><span>DNS</span><b style="font-size:12px">${esc((m.dns || '').slice(0, 60))}</b></div>
        <div class="live-item"><span>UDP</span><b style="font-size:12px">${esc((m.udp || '').slice(0, 60))}</b></div>
        <div class="live-item"><span>IPv6</span><b style="font-size:12px">${esc(m.ipv6 || '—')}</b></div>
      </div>
      ${p.ok ? `<div class="row" style="margin-top:14px"><button id="dl-gaming">Tải gaming profile (.json)</button>
        <button class="ghost" id="copy-gaming">Copy JSON</button></div>
        <details class="adv"><summary>Xem cấu hình</summary><p class="mono" id="gaming-json">${esc(JSON.stringify(p.config, null, 2).slice(0, 900))}…</p></details>`
        : errorState(p.error || 'Không lấy được cấu hình')}
      <p class="sub warn-note">${esc(m.honesty || '')}</p></div>
      <div class="card chart-card"><div class="live-head"><h2>Đo ping tới server game</h2><span class="pill" id="game-state">IDLE</span></div>
      <p class="sub">Nhập host:port công khai của server game. Chỉ cho phép IP/host public — localhost và IP private bị từ chối để tránh quét mạng nội bộ.</p>
      <div class="row"><div style="flex:2;min-width:180px"><label>Host</label><input id="game-host" placeholder="ví dụ: game.example.com"></div>
        <div style="flex:1;min-width:90px"><label>Port</label><input id="game-port" type="number" min="1" max="65535" value="443"></div></div>
      <div class="row" style="margin-top:12px"><button id="game-run">Đo TCP ping</button><button class="ghost" id="game-tfo">Copy profile có TFO</button></div>
      <div class="live-grid" id="game-summary"></div>
      <canvas id="game-ping-chart" height="120"></canvas>
      <p class="sub" id="game-note">Kết quả là TCP connect từ máy chủ tới server game; không phải ICMP từ điện thoại.</p></div>`,
      after: () => {
        chartRef.chart = liveChart('game-ping-chart', [    { label: 'Ping ms', color: chartColors().a }]);
        const json = p.ok ? JSON.stringify(p.config, null, 2) : '';
        if (p.ok) {
          document.getElementById('dl-gaming').onclick = () => {
            const blob = new Blob([json], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob); a.download = 'tiktunnel-gaming.json'; a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 4000);
          };
          document.getElementById('copy-gaming').onclick = () => copy(json);
        }
        document.getElementById('game-run').onclick = async () => {
          const host = document.getElementById('game-host').value.trim();
          const port = Number(document.getElementById('game-port').value);
          const state = document.getElementById('game-state');
          if (!host || !port) { toast('Nhập host và port'); return; }
          state.textContent = 'MEASURING';
          try {
            const d = await api(`/api/friend/game/ping?host=${encodeURIComponent(host)}&port=${port}&samples=6`);
            state.textContent = 'DONE';
            document.getElementById('game-summary').innerHTML = `
              <div class="live-item"><span>Trung bình</span><b>${d.avg_ms ?? '—'} ms</b></div>
              <div class="live-item"><span>Min / Max</span><b>${d.min_ms ?? '—'} / ${d.max_ms ?? '—'} ms</b></div>
              <div class="live-item"><span>Jitter</span><b>${d.jitter_ms} ms</b></div>
              <div class="live-item"><span>Mất gói</span><b>${d.packet_loss_pct}%</b></div>`;
            document.getElementById('game-note').textContent = `${d.host} → ${d.resolved_ip}:${d.port} · ${d.note}`;
            if (chartRef.chart) {
              chartRef.chart.data.labels = [];
              chartRef.chart.data.datasets[0].data = [];
              d.samples.forEach((ms, i) => pushLiveChart(chartRef.chart, [ms ?? 0], 20, `#${i + 1}`));
            }
          } catch (e) { state.textContent = 'FAILED'; toast(e.message); }
        };
        document.getElementById('game-tfo').onclick = () => copy(JSON.stringify(p.ok ? { ...p.config, outbounds: p.config.outbounds.map((o, i) => i === 0 ? { ...o, tcp_fast_open: true } : o) } : {}, null, 2));
      } };
  }

  async function settings() {
    const mfaStatus = await api('/api/mfa/status').catch(() => ({ enabled: false }));
    return { html: `<div class="card"><h2>Account Settings</h2>
      <form id="pw-form"><label>Đổi mật khẩu đăng nhập (tối thiểu 8 ký tự)</label>
      <input id="newpw" type="password" minlength="8" required><button style="margin-top:12px" type="submit">Cập nhật</button></form>
      <p class="sub">Device ID của trình duyệt này: <span class="mono">${esc(dev)}</span></p>
      <div class="divider"></div>
      <h2>Xác thực 2 bước <span class="pill ${mfaStatus.enabled ? 'ok' : 'warn'}">${mfaStatus.enabled ? 'ON' : 'OFF'}</span></h2>
      ${mfaSettingsHtml(mfaStatus.enabled)}
      <div class="divider"></div>
      <h2>Xoá tài khoản vĩnh viễn</h2>
      <p class="sub warn-note">Toàn bộ dữ liệu liên quan (subscription, UUID, thiết bị, lịch sử lưu lượng, session) sẽ bị xoá và không thể khôi phục.</p>
      <button class="danger" id="self-delete">Xoá tài khoản của tôi</button></div>`,
      after: () => {
        bindMfaSettings();
        document.getElementById('pw-form').onsubmit = async (e) => {
          e.preventDefault();
          try { await api('/api/friend/password', { method: 'POST', body: JSON.stringify({ password: document.getElementById('newpw').value }) });
            toast('Đã đổi mật khẩu'); document.getElementById('newpw').value = ''; } catch (err) { toast(err.message); }
        };
        document.getElementById('self-delete').onclick = () => modal('Xoá vĩnh viễn tài khoản?',
          `<p class="warn-note">Hành động này không thể hoàn tác.</p><label>Nhập mật khẩu để xác nhận</label><input id="del-pw" type="password" required>`,
          'Xoá vĩnh viễn', async () => {
            try {
              await api('/api/friend/account', { method: 'DELETE', body: JSON.stringify({ password: document.getElementById('del-pw').value, confirm: true }) });
              sessionStorage.clear(); location.href = '/';
            } catch (err) { toast(err.message); }
          });
      } };
  }

  async function routing() {
    let p;
    try { p = await api(`/api/friend/profile?device=${dev}`); } catch (e) { p = { ok: false, error: e.message }; }
    const m = (p && p.meta) || {};
    return { html: `<div class="card"><h2>Application Routing <span class="pill ok">Full Tunnel</span></h2>
      <p class="sub">Cấu hình full-tunnel bên dưới đưa <b>toàn bộ IPv4 và IPv6</b> vào tunnel, DNS đi qua proxy. Đây là cấu hình cho sing-box client; iOS system VPN vẫn cần NetworkExtension app hoặc Shadowrocket.</p>
      <div class="live-grid six">
        <div class="live-item"><span>IPv4</span><b style="font-size:12px">${esc(m.ipv4 || '—')}</b></div>
        <div class="live-item"><span>IPv6</span><b style="font-size:12px">${esc(m.ipv6 || '—')}</b></div>
        <div class="live-item"><span>DNS</span><b style="font-size:12px">${esc(m.dns || '—')}</b></div>
        <div class="live-item"><span>UDP</span><b style="font-size:12px">${esc(m.udp || '—')}</b></div>
      </div>
      <p class="sub warn-note">${esc(m.routing_check || '')}</p>
      ${p.ok ? `<div class="row"><button id="dl-profile">Tải full-tunnel profile (.json)</button>
        <button class="ghost" id="copy-profile">Copy JSON</button></div>
        <details class="adv"><summary>Phân biệt chế độ</summary>
          <p class="sub"><b>Full Tunnel:</b> route final = proxy, mọi IP vào tunnel.</p>
          <p class="sub"><b>Split Tunnel:</b> chỉ một số prefix qua proxy, phần còn lại direct (không dùng trong profile này).</p>
          <p class="sub"><b>Direct:</b> lưu lượng không đi qua VPN. <b>Tunnel:</b> lưu lượng đi qua VPN outbound.</p>
          <p class="sub">Không quảng cáo "100%": iOS có lưu lượng hệ thống bắt buộc nằm ngoài tunnel tuỳ phiên bản.</p>
        </details>
        <p class="sub mono" id="profile-json"></p>` : errorState(p.error)}</div>`,
      after: () => {
        if (!p.ok) return;
        const json = JSON.stringify(p.config, null, 2);
        document.getElementById('dl-profile').onclick = () => {
          const blob = new Blob([json], { type: 'application/json' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = 'tiktunnel-fulltunnel.json'; a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        };
        document.getElementById('copy-profile').onclick = () => copy(json);
      } };
  }

  async function researchTab() {
    let d;
    try { d = await api('/api/friend/research'); } catch (e) { d = { ok: false, error: e.message }; }
    const hpill = (s) => `<span class="pill ${s === 'evidence' ? 'ok' : s === 'refuted' ? 'bad' : s === 'testing' ? 'warn' : ''}">${esc(s)}</span>`;
    const hp = (d.hypotheses || []).map(h => `<div class="diag-item"><div class="diag-head">${hpill(h.status)}<b>${esc(h.id)}</b></div>
      <p class="sub">${esc(h.statement)}</p><p class="sub">Bằng chứng: ${esc(h.evidence)}</p></div>`).join('');
    const cr = (d.carrier_reports || []).map(r => `<tr><td class="mono">${esc(r.ts.slice(5, 16))}</td><td>${gb(r.carrier_used_bytes)}</td><td>${gb(r.server_used_bytes)}</td><td>${gb(r.delta_bytes)}</td></tr>`).join('');
    return { html: `<div class="card"><h2>Research Lab — T15KN <span class="pill warn">Beta</span></h2>
      <p class="sub">${esc(d.note || '')}</p>
      <p class="sub warn-note">Không giả mạo TikTok, không né cước. Chỉ hiểu cách nhà mạng phân loại lưu lượng.</p>
      <div class="diag-list">${hp || emptyState('Chưa có giả thuyết')}</div></div>
      <div class="card"><h2>Đối chiếu data với nhà mạng</h2>
      ${cr ? `<div class="scroll"><table><thead><tr><th>Thời điểm</th><th>Nhà mạng</th><th>Server đo</th><th>Lệch</th></tr></thead><tbody>${cr}</tbody></table></div>`
        : emptyState('Chưa có đối chiếu', 'Admin nhập số liệu từ màn hình sử dụng Viettel')}
      <p class="sub">Số liệu nhà mạng là nguồn chuẩn; chênh lệch có thể do miễn cước, overhead, lệch giờ hoặc cửa sổ tính cước.</p></div>` };
  }

  const friendBuilders = { 'Overview': overview, 'Connection': connection, 'Data Usage': dataUsage, 'Routing': routing, 'Servers': servers, 'Gaming': gaming,
    'Network Test': networkTest, 'Diagnostics': diagnosticsTab, 'Devices': devices, 'Research': researchTab,
    'Shadowrocket': shadowrocket, 'Experimental': experimental, 'Settings': settings };
  mount('Account', friendBuilders, 'Overview');
}

async function adminView() {
  async function overview() {
    const [ov, lat] = await Promise.all([api('/api/admin/overview'), api('/api/monitor/latency')]);
    return { html: `<div class="grid">
      <div class="stat"><span>VPN</span><b>${ov.server.sing_box ? 'running' : 'stopped'}</b></div>
      <div class="stat"><span>CPU</span><b>${ov.server.cpu_pct}%</b></div>
      <div class="stat"><span>RAM</span><b>${(ov.server.ram_used_kb / 1048576).toFixed(2)} GB</b></div>
      <div class="stat"><span>Friends</span><b>${ov.accounts.friends}/${ov.accounts.max_friends}</b></div>
      <div class="stat"><span>Active VPN users</span><b>${ov.vpn_users}</b></div>
      <div class="stat"><span>Endpoint</span><b style="font-size:13px">${esc(ov.public_endpoint)}</b></div></div>
      <div class="card"><h2>Latency (server → ${esc(lat.target)})</h2><div class="live-grid">
      <div class="live-item"><span>Current</span><b>${lat.current} ms</b></div><div class="live-item"><span>Average</span><b>${lat.average} ms</b></div>
      <div class="live-item"><span>Peak</span><b>${lat.peak} ms</b></div><div class="live-item"><span>Jitter</span><b>${lat.jitter} ms</b></div>
      <div class="live-item"><span>Packet loss</span><b>${lat.packet_loss_pct}%</b></div><div class="live-item"><span>Mode</span><b>${esc(ov.mode)}</b></div></div>
      <p class="sub">${esc(lat.note)}</p></div>`, after: null };
  }
  async function users() {
    const us = await api('/api/admin/users');
    const rows = us.users.map(u => `<tr><td><b>${esc(u.display_name)}</b><br><span class="mono">${esc(u.username)}</span></td>
      <td>${u.enabled ? '<span class="pill ok">enabled</span>' : '<span class="pill bad">disabled</span>'}${u.exhausted ? '<span class="pill warn">exhausted</span>' : ''}</td>
      <td>${Number(u.quota_bytes) > 0 ? gb(u.quota_bytes) : '∞'}<br><span class="sub">dùng ${gb(u.used_upload + u.used_download)}</span></td>
      <td class="mono">${u.uuid ? esc(u.uuid) : '—'}</td><td><div class="actions">
      <button class="small ghost" data-copy="uri" data-id="${u.id}">Copy VLESS</button>
      <button class="small ghost" data-copy="sub" data-id="${u.id}">Copy Sub</button>
      <button class="small ghost" data-export="${u.id}">Export</button>
      <button class="small ghost" data-act="disable" data-id="${u.id}">Disable</button>
      <button class="small ghost" data-act="enable" data-id="${u.id}">Enable</button>
      <button class="small ghost" data-revoke="${u.id}">Revoke</button>
      <button class="small danger" data-del="${u.id}">Xoá vĩnh viễn</button></div></td></tr>`).join('');
    return { html: `<div class="card"><div class="live-head"><h2>Quản lý tài khoản</h2><button class="softer small" id="all-unlimited">Đặt tất cả ∞</button></div>
      <p class="sub">Mặc định tài khoản mới là <b>không giới hạn</b> (0 GB). Bạn có thể đặt hạn mức riêng bên dưới.</p>
      <div class="scroll"><table><thead><tr><th>User</th><th>Status</th><th>Quota</th><th>UUID</th><th>Actions</th></tr></thead><tbody>
      ${rows || '<tr><td colspan="5">Chưa có tài khoản.</td></tr>'}</tbody></table></div></div>
      <div class="card"><h2>Tạo tài khoản</h2><form id="create"><div class="row">
      <div style="flex:1;min-width:130px"><label>Username</label><input id="nu" required></div>
      <div style="flex:1;min-width:130px"><label>Display name</label><input id="nd" required></div>
      <div style="flex:1;min-width:100px"><label>Quota (GB)</label><input id="nq" type="number" min="0" step="any" value="0">
      <span class="hint">0 = không giới hạn</span></div></div>
      <label>Password (≥8)</label><input id="np" type="password" minlength="8" required>
      <button style="margin-top:12px" type="submit">Create account</button></form></div>`,
      after: () => {
        document.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => {
          const u = us.users.find(x => x.id === Number(b.dataset.id));
          copy(b.dataset.copy === 'sub' ? `${location.origin}/api/sub/${u.subscription_token}` : (u.vless_uri || ''));
        });
        document.querySelectorAll('[data-export]').forEach(b => b.onclick = () => { location.href = `/api/admin/users/${b.dataset.export}/export`; });
        document.querySelectorAll('[data-act]').forEach(b => b.onclick = async () => {
          try { await api(`/api/admin/users/${b.dataset.id}/${b.dataset.act}`, { method: 'POST' }); toast('Đã cập nhật'); mount('Admin', adminBuilders, 'Users'); }
          catch (e) { toast(e.message); }
        });
        document.querySelectorAll('[data-revoke]').forEach(b => b.onclick = () => modal('Thu hồi tài khoản?',
          '<p>Tài khoản sẽ bị khoá nhưng vẫn giữ lịch sử.</p>', 'Thu hồi', async () => {
            try { await api(`/api/admin/users/${b.dataset.revoke}`, { method: 'DELETE' }); toast('Đã thu hồi'); mount('Admin', adminBuilders, 'Users'); }
            catch (e) { toast(e.message); }
          }));
        document.querySelectorAll('[data-del]').forEach(b => b.onclick = () => modal('Xoá vĩnh viễn?',
          '<p class="warn-note">Toàn bộ dữ liệu của tài khoản này sẽ bị xoá, không thể khôi phục.</p>', 'Xoá vĩnh viễn', async () => {
            try { await api(`/api/admin/users/${b.dataset.del}/permanent`, { method: 'DELETE' }); toast('Đã xoá'); mount('Admin', adminBuilders, 'Users'); }
            catch (e) { toast(e.message); }
          }));
        document.getElementById('all-unlimited').onclick = () => modal('Đặt không giới hạn cho tất cả?',
          '<p>Tất cả tài khoản còn hoạt động sẽ có hạn mức 0 (∞). Trạng thái exhausted sẽ được xoá.</p>', 'Áp dụng', async () => {
            try {
              const r = await api('/api/admin/users/quota/unlimited-all', { method: 'POST', body: JSON.stringify({ confirm: true }) });
              toast(`Đã cập nhật ${r.affected} tài khoản`); mount('Admin', adminBuilders, 'Users');
            } catch (e) { toast(e.message); }
          });
        document.getElementById('create').onsubmit = async (e) => {
          e.preventDefault();
          try { await api('/api/admin/users', { method: 'POST', body: JSON.stringify({
            username: document.getElementById('nu').value.trim(), display_name: document.getElementById('nd').value.trim(),
            password: document.getElementById('np').value, quota_gb: document.getElementById('nq').value }) });
            toast('Đã tạo'); mount('Admin', adminBuilders, 'Users'); } catch (err) { toast(err.message); }
        };
      } };
  }
  async function quota() {
    return { html: `<div class="card"><h2>Quota Management</h2><p class="sub">Mặc định mới là ∞. Dùng <b>Reset (0 = unlimited)</b> để bỏ giới hạn cho từng tài khoản.</p><form id="quota"><label>User ID</label><input id="qid" type="number" min="1" required>
      <div class="row"><div style="flex:1"><label>Action</label><select id="qact"><option value="set">Set</option><option value="add">Add</option><option value="reduce">Reduce</option><option value="reset">Reset (0 = unlimited)</option></select></div>
      <div style="flex:1"><label>GB</label><input id="qgb" type="number" min="0" value="1"></div></div>
      <button style="margin-top:12px" type="submit">Apply</button></form></div>`,
      after: () => document.getElementById('quota').onsubmit = async (e) => {
        e.preventDefault();
        try { await api(`/api/admin/users/${document.getElementById('qid').value}/quota`, { method: 'POST', body: JSON.stringify({
          action: document.getElementById('qact').value, gb: Number(document.getElementById('qgb').value) }) });
          toast('Đã cập nhật quota'); } catch (err) { toast(err.message); }
      } };
  }
  async function devices() {
    const d = await api('/api/admin/devices?limit=50');
    const rows = d.devices.map(x => `<tr><td>${esc(x.username)}</td><td class="mono">${esc(x.id)}</td><td>${statusPill(x.status)}</td>
      <td>${esc(x.last_seen.slice(5, 16))}</td><td>${gb(x.upload_bytes)} / ${gb(x.download_bytes)}</td></tr>`).join('');
    return { html: `<div class="card"><h2>Device Activity</h2>${d.devices.length ? `<div class="scroll"><table><thead><tr><th>Account</th><th>Device ID</th><th>Status</th><th>Last seen</th><th>Up / Down</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : emptyState('Chưa có thiết bị', 'Chỉ session VPN có traffic mới tạo bản ghi')}</div>` };
  }
  async function logs() {
    let d;
    try { d = await api('/api/admin/destination-log?limit=100'); } catch (e) { d = { ok: false, lines: [], error: e.message }; }
    const rows = (d.lines || []).slice().reverse().map(l => `<tr><td class="mono">${esc(l)}</td></tr>`).join('');
    return { html: `<div class="card"><div class="live-head"><h2>Terminal Log — đích kết nối</h2><span class="pill ${d.enabled ? 'ok' : 'warn'}">${d.enabled ? 'ON' : 'OFF'}</span></div>
      <p class="sub">${esc(d.note || '')}</p>
      ${rows ? `<div class="scroll"><table><thead><tr><th>Dòng log</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : emptyState('Chưa có kết nối VLESS nào được ghi nhận')}</div>`, after: null };
  }
  async function monitoring() {
    const [m, vpn] = await Promise.all([api('/api/monitor/server'), api('/api/admin/vpn/status')]);
    return { html: `<div class="card"><h2>Server Monitoring</h2><div class="live-grid six">
      <div class="live-item"><span>CPU</span><b id="mon-cpu">${m.cpu_pct}%</b></div><div class="live-item"><span>RAM</span><b id="mon-ram">${(m.ram_used_kb / 1048576).toFixed(2)} GB</b></div>
      <div class="live-item"><span>Disk free</span><b id="mon-disk">${gb(m.disk_free)}</b></div><div class="live-item"><span>Uptime</span><b id="mon-up">${Math.floor(m.uptime_s / 60)} min</b></div>
      <div class="live-item"><span>API latency</span><b id="mon-lat">${m.api_latency_ms} ms</b></div><div class="live-item"><span>sing-box</span><b id="mon-sb">${m.sing_box ? 'up' : 'down'}</b></div>
      <div class="live-item"><span>Open sessions</span><b id="mon-sess">—</b></div><div class="live-item"><span>Friends</span><b id="mon-friends">—</b></div>
      <div class="live-item"><span>WS active</span><b id="mon-ws">${m.ws?.active_connections ?? 0}</b></div></div></div>
      <div class="card"><div class="live-head"><h2>VPN Core trên VPS</h2><span class="sub" id="vpn-endpoint">${esc(vpn.public_endpoint?.string || '—')}</span></div>
         <div class="row" style="margin-top:10px"><span class="pill ${vpn.vpn_core?.sing_box ? 'ok' : 'bad'}" id="vpn-sb">sing-box ${vpn.vpn_core?.sing_box ? 'up' : 'down'}</span>
           <span class="pill ${vpn.vpn_core?.port_mux ? 'ok' : 'bad'}" id="vpn-mux">port-mux ${vpn.vpn_core?.port_mux ? 'up' : 'down'}</span>
           <span class="pill ${vpn.watchdog ? 'ok' : 'warn'}" id="vpn-wd">watchdog ${vpn.watchdog ? 'up' : 'off'}</span>
           <span class="pill ${vpn.public_endpoint?.private_host ? 'bad' : 'ok'}" id="vpn-ep">${vpn.public_endpoint?.private_host ? 'endpoint localhost/LAN' : 'endpoint public'}</span></div>
        ${vpn.public_endpoint?.private_host ? `<p class="sub warn-note">Endpoint đang là localhost/LAN. Client iOS bên ngoài không kết nối được; hãy đặt SERVER_HOST thành hostname public của VPS trước khi deploy, hoặc bật TIKTUNNEL_REQUIRE_PUBLIC_ENDPOINT=1 để chặn xuất cấu hình.</p>` : ''}
        <p class="sub">Website này quản lý VPN Core chạy trên cùng VPS. Start/Stop/Restart dùng các script có sẵn; không đụng SSH, firewall hay cấu hình mạng.</p>
        <div class="row" style="margin-top:10px"><button class="small" data-vpn-action="status">Trạng thái</button>
          <button class="ghost small" data-vpn-action="health">Health</button>
          <button class="ghost small" data-vpn-action="start">Start</button>
          <button class="ghost small" data-vpn-action="stop">Stop</button>
          <button class="ghost small" data-vpn-action="restart">Restart</button></div>
        <pre id="vpn-action-result" class="mono" style="white-space:pre-wrap;margin-top:10px">Chưa có thao tác.</pre></div>
      <div class="card chart-card"><div class="live-head"><h2>Tín hiệu tốc độ máy chủ</h2><span class="sub" id="mon-updated">Cập nhật —</span>
        <div class="chart-legend"><span><i class="legend-dot" style="background:var(--chart-a)"></i>Download</span><span><i class="legend-dot" style="background:var(--chart-b)"></i>Upload</span></div></div>
      <canvas id="monitor-speed-chart" height="130"></canvas>
      <p class="sub">Tốc độ tính từ tổng byte thực đo trên máy chủ (traffic_usage) theo thời gian cập nhật, không phải số giả lập. Dùng tổng tích luỹ nên đóng kết nối không làm số liệu tụt lại.</p></div>`,
      after: () => {
        document.querySelectorAll('[data-vpn-action]').forEach(b => b.onclick = async () => {
          const action = b.dataset.vpnAction;
          const out = document.getElementById('vpn-action-result');
          const original = b.textContent;
          b.disabled = true; b.textContent = 'Đang chạy…';
          out.textContent = `Đang thực hiện ${action}…`;
          try {
            const write = action === 'start' || action === 'stop' || action === 'restart';
            let d;
            if (action === 'health') {
              // Health intentionally returns 503 with the full diagnostics;
              // api() would throw it away as "HTTP 503".
              const r = await timedFetch('/api/admin/vpn/health', { credentials: 'same-origin' });
              d = await r.json().catch(() => ({}));
            } else {
              d = await api(`/api/admin/vpn/${action}`, write ? { method: 'POST', body: '{}' } : {});
            }
            out.textContent = JSON.stringify({
              ok: d.ok, action, scheduled: d.scheduled || false,
              ...(d.vpn_core ? { vpn_core: d.vpn_core } : {}),
              ...(d.checks ? { checks: d.checks, failure_count: d.failure_count } : {}),
              ...(d.output && action === 'health' ? { output: d.output.slice(-1200) } : {}),
              ...(d.note ? { note: d.note } : {}),
              ...(d.error ? { error: d.error } : {})
            }, null, 2).slice(0, 2000);
            if (write || action === 'status') {
              const v = await api('/api/admin/vpn/status');
              const put = (id, text, cls) => { const el = document.getElementById(id); if (el) { el.textContent = text; el.className = 'pill ' + cls; } };
              put('vpn-sb', `sing-box ${v.vpn_core?.sing_box ? 'up' : 'down'}`, v.vpn_core?.sing_box ? 'ok' : 'bad');
              put('vpn-mux', `port-mux ${v.vpn_core?.port_mux ? 'up' : 'down'}`, v.vpn_core?.port_mux ? 'ok' : 'bad');
              put('vpn-wd', `watchdog ${v.watchdog ? 'up' : 'off'}`, v.watchdog ? 'ok' : 'warn');
              put('vpn-ep', v.public_endpoint?.private_host ? 'endpoint localhost/LAN' : 'endpoint public',
                v.public_endpoint?.private_host ? 'bad' : 'ok');
              const epEl = document.getElementById('vpn-endpoint');
              if (epEl) epEl.textContent = v.public_endpoint?.string || '—';
            }
            toast(write ? 'Đã gửi lệnh; trạng thái đã được làm mới' : `Hoàn tất ${action}`);
          } catch (e) {
            out.textContent = `Lỗi: ${e.message}`;
            toast(e.message);
          } finally { b.disabled = false; b.textContent = original; }
        });
        const chart = liveChart('monitor-speed-chart', [
          { label: 'Download', color: '#4f8cff' }, { label: 'Upload', color: '#35d399' }
        ]);
        let lastDown = Number(m.observed_total_bytes?.down || 0);
        let lastUp = Number(m.observed_total_bytes?.up || 0);
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
        const apply = (d, fallback, intervalMs, ts) => {
          const s = fallback ? d : d.server;
          if (!s) return;
          const totals = s.observed_total_bytes || {};
          const secs = Math.max(0.1, Number(intervalMs || 2000) / 1000);
          const down = Math.max(0, (Number(totals.down || 0) - lastDown) * 8 / secs / 1e6);
          const up = Math.max(0, (Number(totals.up || 0) - lastUp) * 8 / secs / 1e6);
          lastDown = Number(totals.down || 0); lastUp = Number(totals.up || 0);
          set('mon-cpu', s.rates_available === false ? '—' : s.cpu_pct + '%');
          set('mon-ram', (Number(s.ram_used_kb || 0) / 1048576).toFixed(2) + ' GB');
          set('mon-disk', gb(s.disk_free));
          set('mon-up', Math.floor(Number(s.uptime_s || 0) / 60) + ' min');
          set('mon-lat', Number(s.api_latency_ms) > 0 ? s.api_latency_ms + ' ms' : '—');
          set('mon-sb', d.sing_box ? 'up' : 'down');
          set('mon-ws', String(s.ws?.active_connections ?? 0));
          set('mon-sess', String(d.open_connections ?? '—'));
          set('mon-friends', String(d.friends ?? '—'));
          set('mon-updated', 'Cập nhật ' + (ts ? fmtClock(ts) : '—'));
          pushLiveChart(chart, [down, up], 45, ts ? fmtClock(ts) : '');
        };
        panelCleanup = streamOrFallback('/api/admin/stream', apply, 2000, '/api/monitor/server');
      } };
  }
  async function network() {
    const [n, lat] = await Promise.all([api('/api/monitor/network'), api('/api/monitor/latency')]);
    return { html: `<div class="card"><h2>Network Performance</h2>
      <p class="sub">${esc(n.note)}</p><div class="scroll"><table><thead><tr><th>Target</th><th>Result</th></tr></thead><tbody>
      ${n.probes.map(p => `<tr><td>${esc(p.host)}:${p.port}</td><td>${p.ok ? `<span class="pill ok">${p.ms} ms</span>` : '<span class="pill bad">unreachable</span>'}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="card"><h2>Latency statistics</h2><p class="sub">${esc(lat.target)} — ${esc(lat.note)}</p>
      <div class="live-grid"><div class="live-item"><span>Current</span><b>${lat.current} ms</b></div><div class="live-item"><span>Average</span><b>${lat.average} ms</b></div>
      <div class="live-item"><span>Peak</span><b>${lat.peak} ms</b></div><div class="live-item"><span>Jitter</span><b>${lat.jitter} ms</b></div></div></div>` };
  }
  async function security() {
    const s = await api('/api/admin/security');
    return { html: `<div class="card"><h2>Security Events</h2><p class="sub">${esc(s.policy.password)} · ${esc(s.policy.session)} · CSRF ${s.policy.csrf ? 'on' : 'off'} · ${esc(s.policy.login_lockout)}</p>
      ${s.events.length ? `<div class="scroll"><table><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>IP</th></tr></thead><tbody>
      ${s.events.map(e => `<tr><td class="mono">${esc(e.ts.slice(5, 19))}</td><td>${esc(e.actor)}</td><td>${esc(e.action)}</td><td>${esc(e.target)}</td><td class="mono">${esc(e.ip)}</td></tr>`).join('')}</tbody></table></div>`
      : emptyState('Chưa có sự kiện bảo mật')}</div>` };
  }
  async function experimentalAdmin() {
    let d;
    try { d = await api('/api/admin/experimental'); } catch (e) { d = { ok: false, error: e.message }; }
    const c = d.config || {};
    return { html: `<div class="card"><h2>Experimental Branch <span class="pill warn">Testing</span></h2>
      <p class="sub">Cấu hình riêng cho nhánh thử nghiệm. Main không bị thay đổi.</p>
      ${d.ok ? `<form id="exp-form">
        <label><input type="checkbox" id="exp-enabled" ${c.enabled ? 'checked' : ''}> Bật Experimental</label>
        <div class="row"><div style="flex:1"><label>Server Address</label><input id="exp-addr" value="${esc(c.server_address || '')}"></div>
        <div style="flex:1"><label>Server Port</label><input id="exp-port" type="number" value="${esc(c.server_port || 443)}"></div></div>
        <div class="row"><div style="flex:1"><label>Protocol</label><select id="exp-proto"><option value="vless" ${c.protocol==='vless'?'selected':''}>VLESS</option><option value="vmess" ${c.protocol==='vmess'?'selected':''}>VMess</option></select></div>
        <div style="flex:1"><label>Network</label><select id="exp-net"><option value="ws" ${c.network==='ws'?'selected':''}>WebSocket</option><option value="tcp" ${c.network==='tcp'?'selected':''}>TCP</option></select></div>
        <div style="flex:1"><label>TLS Mode</label><select id="exp-tls"><option value="tls" ${c.tls_mode==='tls'?'selected':''}>TLS</option><option value="none" ${c.tls_mode==='none'?'selected':''}>None</option></select></div></div>
        <div class="row"><div style="flex:1"><label>SNI</label><input id="exp-sni" value="${esc(c.sni || '')}"></div>
        <div style="flex:1"><label>Host Header</label><input id="exp-host" value="${esc(c.host || '')}"></div></div>
        <label>WebSocket Path</label><input id="exp-path" value="${esc(c.ws_path || '/vpn')}">
        <label>UUID mode</label><select id="exp-uuidmode"><option value="per_user" ${c.uuid_mode==='per_user'?'selected':''}>Per user</option><option value="shared" ${c.uuid_mode==='shared'?'selected':''}>Shared</option></select>
        <label>Shared UUID (if shared)</label><input id="exp-uuid" value="${esc(c.uuid || '')}">
        <div class="row" style="margin-top:12px"><button type="submit">Lưu Experimental</button><button type="button" class="ghost" id="exp-rollback">Rollback</button></div>
      </form>` : errorState(d.error)}`,
      after: () => {
        if (!d.ok) return;
        const form = document.getElementById('exp-form');
        if (form) form.onsubmit = async (e) => {
          e.preventDefault();
          try {
            await api('/api/admin/experimental', { method: 'POST', body: JSON.stringify({
              enabled: document.getElementById('exp-enabled').checked,
              server_address: document.getElementById('exp-addr').value.trim(),
              server_port: Number(document.getElementById('exp-port').value),
              protocol: document.getElementById('exp-proto').value,
              network: document.getElementById('exp-net').value,
              tls_mode: document.getElementById('exp-tls').value,
              sni: document.getElementById('exp-sni').value.trim(),
              host: document.getElementById('exp-host').value.trim(),
              ws_path: document.getElementById('exp-path').value.trim(),
              uuid_mode: document.getElementById('exp-uuidmode').value,
              uuid: document.getElementById('exp-uuid').value.trim()
            }) });
            toast('Đã lưu Experimental'); mount('Admin', adminBuilders, 'Experimental');
          } catch (err) { toast(err.message); }
        };
        const rb = document.getElementById('exp-rollback'); if (rb) rb.onclick = async () => {
          try { await api('/api/admin/experimental/rollback', { method: 'POST', body: '{}' }); toast('Đã rollback'); mount('Admin', adminBuilders, 'Experimental'); }
          catch (e) { toast(e.message); }
        };
      } };
  }

  async function wrapperAdmin() {
    let d;
    try { d = await api('/api/admin/wrapper'); } catch (e) { d = { ok: false, error: e.message }; }
    const c = d.config || {};
    const scopeOpts = ['all', 'main', 'gaming', 'personal'];
    return { html: `<div class="card"><h2>Global WebSocket Wrapping</h2>
      <p class="sub">Mot lop transport chung cho moi server node (main, gaming, personal va node moi). UUID, ten va ID server khong doi. Mac dinh tat.</p>
      ${d.ok ? `<form id="wrapper-form">
        <label><input type="checkbox" id="w-enabled" ${c.enabled ? 'checked' : ''}> Bat wrapping toan he thong</label>
        <div class="row"><div style="flex:1"><label>Transport type</label><select id="w-type"><option value="ws" ${c.type==='ws'?'selected':''}>ws</option><option value="wss" ${c.type==='wss'?'selected':''}>wss</option></select></div>
        <div style="flex:1"><label>Scope</label><select id="w-scope">${scopeOpts.map(v => `<option value="${v}" ${c.scope===v?'selected':''}>${v}</option>`).join('')}</select></div></div>
        <div class="row"><div style="flex:1"><label>WebSocket Path</label><input id="w-path" value="${esc(c.path || '/vpn')}"></div>
        <div style="flex:1"><label>WebSocket Host</label><input id="w-host" value="${esc(c.host || '')}"></div></div>
        <div class="row"><div style="flex:1"><label>Connect timeout (ms)</label><input id="w-timeout" type="number" value="${esc(c.connect_timeout || 10000)}"></div>
        <div style="flex:1"><label>Keepalive (ms)</label><input id="w-keepalive" type="number" value="${esc(c.keepalive_interval || 20000)}"></div></div>
        <div class="row"><div style="flex:1"><label>Max frame size</label><input id="w-frame" type="number" value="${esc(c.max_frame_size || 1048576)}"></div>
        <div style="flex:1"><label>TLS</label><select id="w-tls"><option value="0" ${!c.tls_enabled?'selected':''}>off</option><option value="1" ${c.tls_enabled?'selected':''}>on</option></select></div></div>
        <label><input type="checkbox" id="w-gaming" ${c.gaming_enabled ? 'checked' : ''}> Ap dung cho Gaming server</label>
        <label><input type="checkbox" id="w-personal" ${c.personal_enabled ? 'checked' : ''}> Ap dung cho Personal server</label>
        <p class="sub">Binary mode luon bat (khong Base64). Gia tri .env la mac dinh luc khoi dong; override co hieu luc ngay voi cau hinh client duoc tao.</p>
        <div class="row" style="margin-top:12px"><button type="submit">Luu Global Wrapper</button><button type="button" class="ghost" id="w-reset">Ve mac dinh .env</button></div>
      </form>` : errorState(d.error)}`,
      after: () => {
        if (!d.ok) return;
        const form = document.getElementById('wrapper-form');
        if (form) form.onsubmit = async (e) => {
          e.preventDefault();
          try {
            await api('/api/admin/wrapper', { method: 'POST', body: JSON.stringify({
              enabled: document.getElementById('w-enabled').checked,
              type: document.getElementById('w-type').value,
              scope: document.getElementById('w-scope').value,
              path: document.getElementById('w-path').value.trim(),
              host: document.getElementById('w-host').value.trim(),
              connect_timeout: Number(document.getElementById('w-timeout').value),
              keepalive_interval: Number(document.getElementById('w-keepalive').value),
              max_frame_size: Number(document.getElementById('w-frame').value),
              tls_enabled: document.getElementById('w-tls').value === '1',
              gaming_enabled: document.getElementById('w-gaming').checked,
              personal_enabled: document.getElementById('w-personal').checked
            }) });
            toast('Da luu Global Wrapper'); mount('Admin', adminBuilders, 'Wrapper');
          } catch (err) { toast(err.message); }
        };
        const reset = document.getElementById('w-reset'); if (reset) reset.onclick = async () => {
          try { await api('/api/admin/wrapper/reset', { method: 'POST', body: '{}' }); toast('Da ve mac dinh .env'); mount('Admin', adminBuilders, 'Wrapper'); }
          catch (e) { toast(e.message); }
        };
      } };
  }

  async function settings() {
    const mfaStatus = await api('/api/mfa/status').catch(() => ({ enabled: false }));
    return { html: `<div class="card"><h2>Settings</h2><form id="adminpw"><label>Đổi mật khẩu admin</label>
      <input id="apw" type="password" minlength="8" required><button style="margin-top:12px" type="submit">Cập nhật</button></form>
      <p class="sub">Secrets được nạp từ .env lúc khởi động, không lưu trong source.</p>
      <div class="divider"></div>
      <h2>Xác thực 2 bước <span class="pill ${mfaStatus.enabled ? 'ok' : 'warn'}">${mfaStatus.enabled ? 'ON' : 'OFF'}</span></h2>
      ${mfaSettingsHtml(mfaStatus.enabled)}</div>`,
      after: () => {
        bindMfaSettings();
        document.getElementById('adminpw').onsubmit = async (e) => {
          e.preventDefault();
          try { await api('/api/admin/password', { method: 'POST', body: JSON.stringify({ password: document.getElementById('apw').value }) });
            toast('Đã đổi mật khẩu admin'); document.getElementById('apw').value = ''; } catch (err) { toast(err.message); }
        };
      } };
  }
  async function researchAdmin() {
    const [d, c] = await Promise.all([api('/api/admin/research/hypotheses'), api('/api/admin/research/carrier')]);
    const hpill = (s) => `<span class="pill ${s === 'evidence' ? 'ok' : s === 'refuted' ? 'bad' : s === 'testing' ? 'warn' : ''}">${esc(s)}</span>`;
    const hp = d.hypotheses.map(h => `<div class="diag-item"><div class="diag-head">${hpill(h.status)}<b>${esc(h.id)}</b></div>
      <p class="sub">${esc(h.statement)}</p><p class="sub">${esc(h.evidence)}</p></div>`).join('');
    const targets = d.targets.map(t => `<label class="sub" style="display:inline-block;margin-right:12px"><input type="checkbox" class="rtarget" value="${esc(t.id)}" checked> ${esc(t.label)}</label>`).join('');
    const reports = c.reports.map(r => `<tr><td class="mono">${esc(r.ts.slice(5, 16))}</td><td>${esc(r.username)}</td><td>${gb(r.carrier_used_bytes)}</td><td>${gb(r.server_used_bytes)}</td><td>${gb(r.delta_bytes)}</td></tr>`).join('');
    return { html: `<div class="card"><h2>Research Lab — T15KN <span class="pill warn">Beta</span></h2>
      <p class="sub">${esc(d.policy)}</p>
      <div class="diag-list">${hp}</div></div>
      <div class="card"><h2>Run reachability probes</h2>
      <p class="sub">Đo thật DNS/TCP/TLS/HTTP từ máy chủ tới các đích. Kết quả không chứng minh cách Viettel tính cước.</p>
      <div>${targets}</div>
      <div class="row" style="margin-top:12px"><button id="res-run">Chạy probe</button><span class="sub" id="res-status"></span></div>
      <div id="res-out"></div></div>
      <div class="card"><h2>Đối chiếu data nhà mạng</h2>
      <form id="carrier-form"><div class="row">
        <div style="flex:1"><label>User ID</label><input id="c-id" type="number" min="1" required></div>
        <div style="flex:1"><label>Carrier used (GB)</label><input id="c-gb" type="number" min="0" step="any" required></div></div>
        <div class="row"><div style="flex:1"><label>Period start</label><input id="c-start" type="datetime-local" required></div>
        <div style="flex:1"><label>Period end</label><input id="c-end" type="datetime-local" required></div></div>
        <label>Note</label><input id="c-note" placeholder="Nguồn: màn hình sử dụng Viettel">
        <button style="margin-top:12px" type="submit">Lưu đối chiếu</button></form>
      <div class="scroll" style="margin-top:12px">${reports ? `<table><thead><tr><th>Thời điểm</th><th>User</th><th>Nhà mạng</th><th>Server</th><th>Lệch</th></tr></thead><tbody>${reports}</tbody></table>` : emptyState('Chưa có đối chiếu')}</div>
      <p class="sub">${esc(c.note)}</p></div>`,
      after: () => {
        document.getElementById('res-run').onclick = async () => {
          const targets = [...document.querySelectorAll('.rtarget')].filter(x => x.checked).map(x => x.value);
          if (!targets.length) { toast('Chọn ít nhất một đích'); return; }
          const btn = document.getElementById('res-run'); btn.disabled = true;
          document.getElementById('res-status').textContent = 'Đang đo…';
          try {
            const r = await api('/api/admin/research/run', { method: 'POST', body: JSON.stringify({ targets, samples: 4 }) });
            document.getElementById('res-out').innerHTML = r.results.map(x => `<div class="diag-item"><div class="diag-head">
              <span class="pill ${x.verdict === 'REACHABLE' ? 'ok' : 'bad'}">${esc(x.verdict)}</span><b>${esc(x.label)}</b></div>
              <p class="sub">DNS ${esc((x.dns.addresses || []).join(', ') || x.dns.status)} · TCP avg ${x.tcp.stats.avg ?? '—'} ms · loss ${x.tcp.loss_pct ?? '—'}% · HTTP ${esc(x.http.status_code || x.http.status)}</p></div>`).join('');
            document.getElementById('res-status').textContent = `Xong ${r.results.length} đích (đã lưu)`;
          } catch (e) { document.getElementById('res-status').textContent = 'Lỗi: ' + e.message; }
          btn.disabled = false;
        };
        document.getElementById('carrier-form').onsubmit = async (e) => {
          e.preventDefault();
          const start = new Date(document.getElementById('c-start').value);
          const end = new Date(document.getElementById('c-end').value);
          try {
            const r = await api('/api/admin/research/carrier', { method: 'POST', body: JSON.stringify({
              user_id: Number(document.getElementById('c-id').value),
              period_start: start.toISOString(), period_end: end.toISOString(),
              carrier_used_bytes: Math.round(Number(document.getElementById('c-gb').value) * 1e9),
              note: document.getElementById('c-note').value }) });
            toast(`Đã lưu: lệch ${r.mismatch_pct}%${r.mismatch ? ' (cần kiểm tra)' : ''}`);
            mount('Admin', adminBuilders, 'Research');
          } catch (err) { toast(err.message); }
        };
      } };
  }

  const adminBuilders = { 'Overview': overview, 'Users': users, 'Quota': quota, 'Devices': devices, 'Logs': logs,
    'Monitoring': monitoring, 'Network': network, 'Diagnostics': diagnosticsTab, 'Research': researchAdmin, 'Security': security, 'Experimental': experimentalAdmin, 'Wrapper': wrapperAdmin, 'Settings': settings };
  mount('Admin', adminBuilders, 'Overview');
}

async function boot() {
  window.__tiktunnelBooted = true;
  const btn = document.getElementById('boot-retry');
  if (btn) btn.onclick = () => { root.innerHTML = '<div class="center"><div class="spinner"></div><p>Đang tải…</p></div>'; boot(); };
  try {
    const r = await timedFetch('/api/auth/me', { credentials: 'same-origin' }, 8000);
    if (!r.ok) return authScreen();
    me = await r.json();
    if (me.csrf) sessionStorage.setItem('csrf', me.csrf);
    if (me.role === 'admin') return adminView();
    return friendView();
  } catch (e) {
    root.innerHTML = `<div class="center"><span class="brand-mark">T</span><h1>TikTunnel Control</h1>
      <p class="sub">Không kết nối được API: ${esc(e.message)}</p><button class="ghost" id="boot-retry">Thử lại</button></div>`;
    document.getElementById('boot-retry').onclick = () => boot();
  }
}
boot();
