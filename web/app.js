'use strict';
const root = document.getElementById('app');
const toastEl = document.getElementById('toast');
let me = null;
let importCache = null;
let importCacheExp = null;
let panelCleanup = null;
let panelCharts = [];
function resetPanelCharts() {
  panelCharts.forEach(c => { try { c.destroy(); } catch {} });
  panelCharts = [];
}
function trackChart(chart) { if (chart) panelCharts.push(chart); return chart; }

/* Local Lucide glyph set. Interface icons are inline SVG: no CDN, no tinting,
   one 1.7px stroke family across the whole interface. */
const ICONS = {
  dashboard:'<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  activity:'<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  gauge:'<path d="M12 21a9 9 0 1 0-9-9"/><path d="m12 12 4-4"/><path d="M3 12h2M19 12h2M12 3v2"/>',
  server:'<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/>',
  network:'<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M6 16v-4h12v4"/>',
  users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  shield:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
  lock:'<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 1.56V21h-4v-.04A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1H3v-4h.04A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.56V3h4v.04A1.7 1.7 0 0 0 15 4.6a1.7 1.7 0 0 0 1.87-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.02.6.46 1.04 1.06 1H21v4h-.04A1.7 1.7 0 0 0 19.4 15Z"/>',
  plug:'<path d="M12 22v-5M9 8V2M15 8V2M6 8h12v4a6 6 0 0 1-12 0V8Z"/>',
  route:'<circle cx="6" cy="19" r="3"/><circle cx="18" cy="5" r="3"/><path d="M6 16V8a2 2 0 0 1 2-2h7M15 19h3a2 2 0 0 0 2-2v-6"/>',
  gamepad:'<path d="M6 12h4M8 10v4M15 11h.01M18 13h.01"/><rect x="2" y="6" width="20" height="12" rx="4"/>',
  chart:'<path d="M3 3v18h18"/><path d="m7 15 4-5 3 3 5-7"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  list:'<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  terminal:'<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m6 9 3 3-3 3M12 15h5"/>',
  bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon:'<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>',
  logout:'<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
  refresh:'<path d="M21 12a9 9 0 1 1-3-6.7M21 4v5h-5"/>',
  search:'<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  arrow:'<path d="M5 12h14M13 6l6 6-6 6"/>',
  upload:'<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  download:'<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  check:'<path d="m5 12 5 5L20 7"/>',
  alert:'<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  x:'<path d="M18 6 6 18M6 6l12 12"/>',
  copy:'<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  trash:'<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/>',
  power:'<path d="M12 2v10M18.4 5.6a9 9 0 1 1-12.8 0"/>',
  play:'<path d="m7 4 12 8-12 8V4Z"/>',
  key:'<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8-8 2 2-2 2 2 2-3 3-2-2-2 2"/>',
  wifi:'<path d="M2 8.8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0M8.5 15.2a6 6 0 0 1 7 0M12 19h.01"/>',
  filter:'<path d="M3 5h18l-7 8v6l-4 2v-8L3 5Z"/>',
  globe:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18Z"/>',
  cpu:'<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  file:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h8"/>',
  eye:'<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  flask:'<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3M7.5 15h9"/>',
  infinity:'<path d="M6.5 8a4 4 0 1 0 0 8c3.5 0 5.5-8 11-8a4 4 0 1 1 0 8c-5.5 0-7.5-8-11-8Z"/>',
  'panel-left':'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  'panel-right':'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  'eye-off':'<path d="M3 3l18 18M10.6 10.6a3 3 0 0 0 4.2 4.2M9.9 5.2A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.2 6.3A17 17 0 0 0 2 12s3.5 7 10 7a10.7 10.7 0 0 0 4-.7"/>',
  pulse:'<path d="M2 12h4l2.5-6 4 12 2.5-6h7"/>',
  layers:'<path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 17l9 5 9-5"/>',
  hash:'<path d="M5 9h14M5 15h14M11 3 8 21M16 3l-3 18"/>'
};
function icon(name, cls = '') {
  return `<svg viewBox="0 0 24 24" class="${esc(cls)}" aria-hidden="true">${ICONS[name] || ICONS.info}</svg>`;
}

/* Shared view primitives. One card family, one metric recipe, one status
   vocabulary across every screen — no per-page layout dialects. */
function pageHead(eyebrow, title, desc, aside = '') {
  return `<div class="page-head"><div><span class="page-eyebrow">${esc(eyebrow)}</span><h1>${esc(title)}</h1><p>${esc(desc)}</p></div>${aside}</div>`;
}
function metricCard(glyph, label, value, foot = '', tone = '') {
  return `<div class="metric"${tone ? ` data-tone="${tone}"` : ''}>
    <span class="metric-label">${icon(glyph)}${esc(label)}</span>
    <b class="metric-value">${value}</b>
    ${foot ? `<span class="metric-foot">${esc(foot)}</span>` : ''}</div>`;
}
function liveItem(label, value) {
  return `<div class="live-item"><span>${esc(label)}</span><b>${value}</b></div>`;
}
function tableScroll(headers, rows, empty = 'Chưa có dữ liệu') {
  if (!rows) return emptyState(empty);
  return `<div class="table-wrap"><table><thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}
function banner(state, glyph, title, desc, side = '') {
  return `<div class="system-banner" data-state="${state}"><span class="banner-glyph">${icon(glyph)}</span>
    <div><h2>${esc(title)}</h2><p>${esc(desc)}</p></div>${side ? `<div class="banner-side">${side}</div>` : ''}</div>`;
}
function note(text, kind = '') {
  return `<p class="sub${kind ? ' ' + kind : ''}">${esc(text)}</p>`;
}
function toneFor(value) {
  if (value === true || value === 'ok' || value === 'online' || value === 'PASS') return 'ok';
  if (value === 'warn' || value === 'WARNING' || value === 'unknown') return 'warn';
  if (value === false || value === 'bad' || value === 'FAIL' || value === 'offline') return 'bad';
  return '';
}
function secret(text, revealed = false) {
  const s = String(text || '');
  if (!s) return '—';
  const mask = s.length <= 12 ? s.slice(0, 4) + '••••' : s.slice(0, 8) + '••••••••' + s.slice(-4);
  return `<span class="mono" data-secret data-full="${esc(s)}" data-mask="${esc(mask)}">${esc(revealed ? s : mask)}</span>`;
}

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
async function api(path, opts = {}, refreshed = false, timeoutMs = 9000) {
  const o = { credentials: 'same-origin', headers: {}, ...opts };
  o.headers = { ...o.headers };
  if (opts.body) o.headers['Content-Type'] = 'application/json';
  const csrf = sessionStorage.getItem('csrf') || csrfFromCookie();
  if (csrf) o.headers['x-csrf-token'] = csrf;
  const r = await timedFetch(path, o, timeoutMs);
  let d = {};
  try { d = await r.json(); } catch { d = {}; }
  if (!r.ok) {
    if (r.status === 401 && d.error === 'unauthorized' && !path.startsWith('/api/auth/') && !refreshed) {
      const fresh = await timedFetch('/api/auth/me', { credentials: 'same-origin' }, 5000).then(x => x.json()).catch(() => ({}));
      if (fresh.ok && fresh.csrf) {
        sessionStorage.setItem('csrf', fresh.csrf);
        return api(path, opts, true, timeoutMs);
      }
      stopVpnMonitor();
      sessionStorage.clear(); location.href = '/';
    }
    const err = new Error(d.error || `HTTP ${r.status}`);
    err.status = r.status;
    throw err;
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
function emptyState(msg, sub = '') { return `<div class="empty"><div class="empty-icon">${icon('info')}</div><b>${esc(msg)}</b>${sub ? `<p class="sub">${esc(sub)}</p>` : ''}</div>`; }
function errorState(msg) { return `<div class="empty error"><div class="empty-icon">${icon('alert')}</div><b>Không tải được dữ liệu</b>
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
  'Overview': ['dashboard', 'Tổng quan'], 'Connection': ['plug', 'Kết nối'], 'Data Usage': ['chart', 'Dung lượng'],
  'Routing': ['route', 'Định tuyến'], 'Network Test': ['activity', 'Đo tốc độ'], 'Diagnostics': ['activity', 'Chẩn đoán'],
  'Devices': ['server', 'Thiết bị'], 'Research': ['globe', 'Nghiên cứu'], 'Shadowrocket': ['download', 'Shadowrocket'],
  'Experimental': ['flask', 'Thử nghiệm'], 'Settings': ['settings', 'Cài đặt'], 'Users': ['users', 'Tài khoản'],
  'Quota': ['chart', 'Hạn mức'], 'Monitoring': ['gauge', 'Giám sát'], 'Network': ['network', 'Mạng'],
  'Security': ['shield', 'Bảo mật'], 'Gaming': ['gamepad', 'Gaming'], 'Servers': ['server', 'Servers'],
  'Logs': ['list', 'Logs'], 'Wrapper': ['route', 'Wrapper'],
  'Network Map': ['network', 'Sơ đồ mạng'], 'Traffic Analytics': ['chart', 'Phân tích traffic'],
  'Audit': ['shield', 'Kiểm toán'], 'Live Users': ['users', 'Người dùng trực tuyến']
};
function tabLabel(k) { return (TAB_META[k] || ['info', k])[1]; }

/* Information architecture: at most six high-level sections per role. Every
   existing builder stays reachable; related screens live together as sub-tabs
   instead of flooding the primary navigation. */
const FRIEND_SECTIONS = [
  { id: 'overview', label: 'Tổng quan', icon: 'dashboard', tabs: ['Overview'] },
  { id: 'servers', label: 'Máy chủ', icon: 'server', tabs: ['Servers', 'Gaming', 'Shadowrocket', 'Routing', 'Connection'] },
  { id: 'analytics', label: 'Phân tích', icon: 'chart', tabs: ['Traffic Analytics', 'Data Usage', 'Network Test'] },
  { id: 'devices', label: 'Thiết bị', icon: 'cpu', tabs: ['Devices'] },
  { id: 'diagnostics', label: 'Chẩn đoán', icon: 'activity', tabs: ['Diagnostics', 'Network Map', 'Experimental', 'Research'] },
  { id: 'settings', label: 'Cài đặt', icon: 'settings', tabs: ['Settings'] }
];
const ADMIN_SECTIONS = [
  { id: 'overview', label: 'Tổng quan', icon: 'dashboard', tabs: ['Overview'] },
  { id: 'infrastructure', label: 'Hạ tầng', icon: 'server', tabs: ['Monitoring', 'Network', 'Wrapper', 'Network Map'] },
  { id: 'analytics', label: 'Phân tích', icon: 'chart', tabs: ['Traffic Analytics'] },
  { id: 'access', label: 'Truy cập', icon: 'users', tabs: ['Users', 'Live Users', 'Quota', 'Devices', 'Logs'] },
  { id: 'diagnostics', label: 'Chẩn đoán', icon: 'activity', tabs: ['Diagnostics', 'Security', 'Audit', 'Experimental', 'Research'] },
  { id: 'settings', label: 'Cài đặt', icon: 'settings', tabs: ['Settings'] }
];
function slugifyTab(k) {
  return String(k || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}
/* Legacy / friendly deep-link aliases mapping onto real builder keys. */
const TAB_ALIASES = {
  'speedtest': 'network-test', 'speed-test': 'network-test', 'test': 'network-test',
  'connection-config': 'connection', 'connect': 'connection', 'connectivity': 'connection',
  'server': 'servers', 'gaming-servers': 'gaming', 'gaming-server': 'gaming',
  'usage': 'data-usage', 'data': 'data-usage', 'traffic': 'traffic-analytics',
  'security-audit': 'security', 'server-health': 'monitoring', 'health': 'monitoring',
  'live': 'live-users', 'online': 'live-users', 'accounts': 'users', 'account': 'settings',
  'network-diagnostics': 'diagnostics', 'experimental-tools': 'experimental',
  'shadowrocket-config': 'shadowrocket', 'routing-config': 'routing'
};
function tabFromHash(builders) {
  const raw = decodeURIComponent(String(location.hash || '').replace(/^#\/?/, '')).trim();
  if (!raw) return null;
  const keys = Object.keys(builders);
  const norm = slugifyTab(raw);
  const direct = keys.find((k) => slugifyTab(k) === norm);
  if (direct) return direct;
  const alias = TAB_ALIASES[norm];
  if (alias) {
    const hit = keys.find((k) => slugifyTab(k) === alias);
    if (hit) return hit;
  }
  return keys.find((k) => String(tabLabel(k)).toLowerCase() === raw.toLowerCase()) || null;
}
function buildNavModel(builders) {
  const keys = Object.keys(builders);
  const used = new Set();
  const sections = [];
  for (const sec of (me?.role === 'admin' ? ADMIN_SECTIONS : FRIEND_SECTIONS)) {
    const tabs = sec.tabs.filter((k) => keys.includes(k) && !used.has(k));
    tabs.forEach((k) => used.add(k));
    if (tabs.length) sections.push({ ...sec, tabs });
  }
  const rest = keys.filter((k) => !used.has(k));
  if (rest.length) sections.push({ id: 'other', label: 'Khác', icon: 'layers', tabs: rest });
  return sections;
}
let navigateTo = null;

function shell(title) {
  const theme = localStorage.getItem('tiktunnel_theme') === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  const initial = String(me?.username || '?').slice(0, 1).toUpperCase();
  const themeIcon = theme === 'light' ? 'moon' : 'sun';
  const themeLabel = theme === 'light' ? 'Dark mode' : 'Light mode';
  return `<div class="layout">
    <aside class="sidebar" id="sidebar" aria-label="Điều hướng chính" aria-hidden="true" inert>
      <button class="drawer-close" id="drawer-close" type="button" aria-label="Đóng menu">${icon('x')}</button>
      <div class="brand"><span class="brand-mark" id="brand-mark"><img src="/assets/branding/mark.svg" alt="" loading="eager" onerror="this.parentElement.textContent='T';this.parentElement.classList.add('fallback')"></span><span><b>TikTunnl</b><small>Cloud VPN Control</small></span></div>
      <div class="side-scroll">
        <div class="side-label"><span>Điều hướng</span></div>
        <nav class="side-nav" id="tabs" aria-label="Điều hướng chính"></nav>
      </div>
      <div class="side-foot">
        <div class="user-mini"><span class="avatar">${esc(initial)}</span><span><b>${esc(me?.display_name || me?.username || '')}</b><span class="sub">${esc(me?.role || '')}</span></span></div>
        <button class="ghost small" id="theme-toggle" aria-label="${themeLabel}">${icon(themeIcon)}<span>${themeLabel}</span></button>
        <button class="ghost small" id="logout">${icon('logout')}<span>Đăng xuất</span></button>
      </div>
    </aside>
    <div class="main"><header class="topbar">
      <button class="ghost icon-btn menu-btn" id="menu-toggle" aria-label="Mở menu" aria-expanded="false">${icon('menu')}</button>
      <div class="crumb"><small id="crumb-section">TikTunnl / ${esc(me?.role || '')} / Control plane</small><b id="page-title">${esc(title)}</b></div>
      <div class="top-actions">
        <button class="conn-chip" id="conn-chip" type="button" data-state="unknown" aria-label="Trạng thái kết nối"><span class="conn-dot"></span><span class="conn-text">Đang kiểm tra…</span></button>
        <span class="live-chip" id="live-chip" hidden>LIVE</span>
        <button class="ghost small icon-btn" id="bg-btn" aria-label="Tuỳ chỉnh nền" aria-expanded="false" aria-controls="bg-panel">${icon('sun')}</button>
        <button class="ghost small icon-btn" id="notif-btn" aria-label="Thông báo" aria-expanded="false" aria-controls="notif-panel">${icon('bell')}<span class="badge" id="notif-badge" hidden>0</span></button>
        <button class="ghost icon-btn" id="clear-cache" aria-label="Tải lại không dùng cache">${icon('refresh')}</button>
      </div>
      <div class="notif-panel" id="notif-panel" role="dialog" aria-label="Thông báo" hidden></div>
    </header><main id="panel"></main></div>
    <div class="sidebar-backdrop" id="sidebar-backdrop"></div></div>`;
}

// The connection chip has exactly ONE writer: the VPN monitor (setVpnState).
// A second 20s poller used to write the same chip and raced the monitor,
// producing flickering/inconsistent labels. This helper only enriches the
// tooltip.
function updateConnChipDetail(title) {
  const chip = document.getElementById('conn-chip');
  if (chip) chip.title = String(title || '');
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
  const connChip = document.getElementById('conn-chip');
  if (connChip) connChip.onclick = () => {
    if (navigateTo) navigateTo(me?.role === 'admin' ? 'Monitoring' : 'Connection');
  };
  const notifBtn = document.getElementById('notif-btn');
  const notifPanel = document.getElementById('notif-panel');
  notifBtn.onclick = async () => {
    notifPanel.hidden = !notifPanel.hidden;
    notifBtn.setAttribute('aria-expanded', String(!notifPanel.hidden));
    if (!notifPanel.hidden) { notifPanel.innerHTML = skeleton(2); await refreshNotifications(); }
  };
  if (notifOutside) document.removeEventListener('click', notifOutside);
  notifOutside = (e) => {
    if (!notifPanel.hidden && !notifPanel.contains(e.target) && e.target !== notifBtn && !notifBtn.contains(e.target)) {
      notifPanel.hidden = true; notifBtn.setAttribute('aria-expanded', 'false');
    }
  };
  document.addEventListener('click', notifOutside);
  refreshNotifications();
  clearInterval(notifTimer);
  notifTimer = setInterval(refreshNotifications, 30000);
  document.getElementById('theme-toggle').onclick = () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    localStorage.setItem('tiktunnel_theme', next); document.documentElement.dataset.theme = next;
    const nextIcon = next === 'light' ? 'moon' : 'sun';
    const btn = document.getElementById('theme-toggle');
    btn.innerHTML = `${icon(nextIcon)}<span>${next === 'light' ? 'Dark mode' : 'Light mode'}</span>`;
    btn.setAttribute('aria-label', next === 'light' ? 'Dark mode' : 'Light mode');
    if (bgMode() === 'system') applyBackground();
  };
  const bgBtn = document.getElementById('bg-btn');
  if (bgBtn) {
    bgBtn.onclick = (e) => { e.stopPropagation(); openBackgroundPanel(); };
  }
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const menuBtn = document.getElementById('menu-toggle');
  const drawerClose = document.getElementById('drawer-close');
  let lastFocused = null;
  const focusables = () => [...sidebar.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),[tabindex]:not([tabindex="-1"])')]
    // offsetParent is null for every position:fixed element, which made the
    // old filter return an empty list and silently disabled focus management.
    .filter((el) => el.getClientRects().length > 0);
  const setDrawer = (open, { restoreFocus = true } = {}) => {
    if (!sidebar || !backdrop) return;
    sidebar.classList.toggle('open', !!open);
    backdrop.classList.toggle('show', !!open);
    if (menuBtn) menuBtn.setAttribute('aria-expanded', String(!!open));
    document.body.classList.toggle('drawer-open', !!open);
    sidebar.setAttribute('aria-hidden', String(!open));
    sidebar.inert = !open;
    if (open) {
      lastFocused = document.activeElement;
      const first = focusables()[0];
      if (first) setTimeout(() => { try { first.focus(); } catch {} }, 0);
    } else if (restoreFocus && lastFocused && lastFocused !== document.body) {
      try { lastFocused.focus(); } catch {}
      lastFocused = null;
    }
  };
  const closeSidebar = () => setDrawer(false);
  const openSidebar = () => setDrawer(true);
  if (menuBtn) menuBtn.onclick = (e) => { e.stopPropagation(); openSidebar(); };
  if (backdrop) backdrop.onclick = closeSidebar;
  if (drawerClose) drawerClose.onclick = closeSidebar;
  // Selecting a route closes the drawer. Section headers must NOT close it:
  // they only expand/collapse a group, and the previous delegated selector
  // included [data-section-btn], so tapping a group closed the drawer
  // immediately and made sub-menus unreachable.
  sidebar?.addEventListener('click', (e) => {
    if (e.target.closest('[data-tab]')) closeSidebar();
  });
  window.__ttCloseDrawer = closeSidebar;
  // Drawer is the single navigation surface on all screen sizes.
  // Sidebar toggle (collapse/expand) removed; button stays hidden via CSS.
  const onKeydown = (e) => {
    if (e.key === 'Escape') {
      closeSidebar();
      if (!notifPanel.hidden) { notifPanel.hidden = true; notifBtn.setAttribute('aria-expanded', 'false'); }
      return;
    }
    // Keep keyboard focus inside the open drawer.
    if (e.key === 'Tab' && sidebar.classList.contains('open')) {
      const items = focusables();
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  if (window.__ttDrawerKeydown) document.removeEventListener('keydown', window.__ttDrawerKeydown);
  window.__ttDrawerKeydown = onKeydown;
  document.addEventListener('keydown', onKeydown);
  document.getElementById('clear-cache').onclick = () => { location.href = location.pathname + '?r=' + Date.now(); };
  document.getElementById('logout').onclick = async () => {
    stopVpnMonitor();
    try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
    sessionStorage.clear(); location.href = '/';
  };
}
function mount(title, builders, initial) {
  root.innerHTML = shell(title);
  bindShell();
  const nav = document.getElementById('tabs');
  const keys = Object.keys(builders);
  const sections = buildNavModel(builders);
  const sectionByTab = new Map();
  sections.forEach((sec) => sec.tabs.forEach((k) => sectionByTab.set(k, sec)));
  const lastBySection = Object.create(null);
  let currentTab = null;
  let showSeq = 0;

  const closeDrawer = () => {
    if (typeof window.__ttCloseDrawer === 'function') return window.__ttCloseDrawer();
    document.getElementById('sidebar')?.classList.remove('open');
    document.getElementById('sidebar-backdrop')?.classList.remove('show');
    document.getElementById('menu-toggle')?.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('drawer-open');
  };

  function renderNav() {
    nav.innerHTML = sections.map((sec) => `<div class="nav-group" data-section="${esc(sec.id)}">
      <button class="nav-section" data-section-btn="${esc(sec.id)}" type="button" aria-expanded="false" title="${esc(sec.label)}">
        <span class="tab-icon">${icon(sec.icon)}</span>
        <span class="nav-section-label">${esc(sec.label)}</span>
        <span class="chev" aria-hidden="true">${icon('arrow')}</span>
      </button>
      <div class="nav-children">
        ${sec.tabs.map((k) => {
          const [glyph, label] = TAB_META[k] || ['info', k];
          return `<button class="nav-tab" data-tab="${esc(k)}" type="button" title="${esc(label)}"><span class="tab-icon">${icon(glyph)}</span><span class="nav-tab-label">${esc(label)}</span></button>`;
        }).join('')}
      </div>
    </div>`).join('');
    nav.querySelectorAll('[data-tab]').forEach((b) => {
      b.onclick = () => { show(b.dataset.tab); closeDrawer(); };
    });
    nav.querySelectorAll('[data-section-btn]').forEach((b) => {
      b.onclick = () => {
        const sec = sections.find((s) => s.id === b.dataset.sectionBtn);
        if (!sec) return;
        if (sec.tabs.length === 1) { show(lastBySection[sec.id] || sec.tabs[0]); closeDrawer(); return; }
        const group = b.closest('.nav-group');
        const willOpen = !group.classList.contains('open');
        // Accordion: expanding a group must not navigate and must not close the
        // drawer, otherwise the sub-menu can never be reached.
        nav.querySelectorAll('.nav-group').forEach((g) => {
          if (g === group) return;
          g.classList.remove('open');
          const other = g.querySelector('.nav-section');
          if (other) other.setAttribute('aria-expanded', 'false');
        });
        group.classList.toggle('open', willOpen);
        b.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      };
    });
  }

  function paintNav(name) {
    const activeSec = sectionByTab.get(name);
    if (activeSec) lastBySection[activeSec.id] = name;
    document.querySelectorAll('#tabs [data-tab]').forEach((b) => {
      const active = b.dataset.tab === name;
      b.classList.toggle('active', active);
      if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    document.querySelectorAll('#tabs .nav-group').forEach((g) => {
      const active = !!activeSec && g.dataset.section === activeSec.id;
      g.classList.toggle('active', active);
      g.classList.toggle('open', active);
      const btn = g.querySelector('.nav-section');
      if (btn) btn.setAttribute('aria-expanded', active ? 'true' : 'false');
    });
    const crumb = document.getElementById('crumb-section');
    if (crumb) crumb.textContent = `TikTunnl / ${me?.role || ''} / ${activeSec ? activeSec.label : 'Control plane'}`;
    const titleEl = document.getElementById('page-title');
    if (titleEl) titleEl.textContent = activeSec && activeSec.tabs.length > 1 ? `${activeSec.label} · ${tabLabel(name)}` : tabLabel(name);
    if (activeSec) {
      const slug = slugifyTab(name);
      if (location.hash !== `#/${slug}`) {
        try { history.replaceState(null, '', `#/${slug}`); } catch { location.hash = `#/${slug}`; }
      }
    }
  }

  async function show(name) {
    if (!keys.includes(name)) name = initial;
    // Leaving a route must not leave the drawer open (stale overlay state).
    if (typeof window.__ttCloseDrawer === 'function') window.__ttCloseDrawer();
    const seq = ++showSeq;
    currentTab = name;
    if (panelCleanup) { panelCleanup(); panelCleanup = null; }
    resetPanelCharts();
    const chip = document.getElementById('live-chip');
    if (chip) { chip.hidden = true; chip.classList.remove('off'); chip.textContent = 'LIVE'; chip.title = ''; delete chip.dataset.lastUpdate; }
    const titleEl = document.getElementById('page-title');
    if (titleEl) titleEl.textContent = tabLabel(name);
    paintNav(name);
    closeDrawer();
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

  renderNav();
  navigateTo = show;
  let hashHandler = null;
  if (window.__ttHashHandler) window.removeEventListener('hashchange', window.__ttHashHandler);
  hashHandler = () => {
    const key = tabFromHash(builders);
    if (key && key !== currentTab) show(key);
  };
  window.__ttHashHandler = hashHandler;
  window.addEventListener('hashchange', hashHandler);
  const hashKey = tabFromHash(builders);
  show(hashKey && keys.includes(hashKey) ? hashKey : initial);
}

let loginSubmitting = false;

function authScreen() {
  // Session expired / logged out: stop every monitor and timer so the login
  // screen never keeps polling in the background.
  stopVpnMonitor({ silent: true });
  // A previous attempt may have left the guard set (e.g. MFA flow cancelled);
  // without this reset the submit handler would silently ignore every click.
  loginSubmitting = false;
  root.innerHTML = `<div class="auth-shell"><div class="auth-card">
    <div class="auth-brand"><span class="brand-mark" style="width:44px;height:44px;font-size:20px">T</span><div><div class="auth-title">TikTunnl Control</div><div class="auth-sub">Đăng nhập vào bảng điều khiển hạ tầng VPN</div></div></div>
    <form id="auth-form" novalidate>
      <div class="auth-field">
        <label for="auth-user">Tên đăng nhập</label>
        <input id="auth-user" name="username" autocomplete="username" required placeholder="admin">
        <span class="auth-err" id="auth-err-user" hidden></span>
      </div>
      <div class="auth-field">
        <label for="auth-pass">Mật khẩu</label>
        <input id="auth-pass" name="password" type="password" autocomplete="current-password" required placeholder="••••••••">
        <span class="auth-err" id="auth-err-pass" hidden></span>
      </div>
      <span class="auth-err" id="auth-err-global" hidden></span>
      <button type="submit" id="auth-btn" class="auth-btn">Đăng nhập</button>
    </form>
    <p class="auth-footer">Truy cập được cấp cho tài khoản admin và tài khoản người dùng.</p>
  </div></div>`;

  const form = document.getElementById('auth-form');
  const btn = document.getElementById('auth-btn');
  const errUser = document.getElementById('auth-err-user');
  const errPass = document.getElementById('auth-err-pass');
  const errGlobal = document.getElementById('auth-err-global');

  function showFieldErr(id, msg) {
    const el = document.getElementById(id);
    if (!el) return;
    if (msg) { el.textContent = msg; el.hidden = false; }
    else { el.hidden = true; el.textContent = ''; }
  }
  function setSubmitting(s) {
    loginSubmitting = s;
    btn.disabled = s;
    btn.textContent = s ? 'Đang đăng nhập…' : 'Đăng nhập';
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (loginSubmitting) return;
    showFieldErr('auth-err-user', '');
    showFieldErr('auth-err-pass', '');
    errGlobal.hidden = true;
    errGlobal.textContent = '';
    const userEl = document.getElementById('auth-user');
    const passEl = document.getElementById('auth-pass');
    const user = String(userEl.value || '').trim();
    const pass = String(passEl.value || '');
    let invalid = false;
    if (!user) { showFieldErr('auth-err-user', 'Vui lòng nhập tên đăng nhập'); userEl.focus(); invalid = true; }
    if (!pass) { showFieldErr('auth-err-pass', 'Vui lòng nhập mật khẩu'); if (!invalid) passEl.focus(); invalid = true; }
    if (invalid) return;
    setSubmitting(true);
    try {
      const d = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: user, password: pass })
      });
      if (d.mfa_required) { setSubmitting(false); return showMfaScreen(d.ticket); }
      sessionStorage.setItem('csrf', d.csrf);
      location.href = d.role === 'admin' ? '/admin' : '/friend';
    } catch (err) {
      // Never echo raw backend/technical errors (status codes, timeouts,
      // internal reasons) to the login screen.
      const status = Number(err && err.status) || 0;
      let msg = 'Không thể đăng nhập. Vui lòng thử lại.';
      if (status === 401 || status === 400 || /invalid|username|password|auth/i.test(String(err.message || ''))) {
        msg = 'Tên đăng nhập hoặc mật khẩu không chính xác.';
      } else if (status === 429) {
        msg = 'Quá nhiều lần thử. Vui lòng đợi một lát rồi thử lại.';
      } else if (status >= 500) {
        msg = 'Máy chủ đang gặp sự cố. Vui lòng thử lại sau.';
      } else if (String(err.message || '').includes('timeout') || (err && err.name === 'AbortError')) {
        msg = 'Kết nối quá thời gian chờ. Kiểm tra mạng rồi thử lại.';
      }
      errGlobal.textContent = msg;
      errGlobal.hidden = false;
      setSubmitting(false);
    }
  };
}

function showMfaScreen(ticket) {
  root.innerHTML = `<div class="auth-shell"><div class="auth-card">
    <div class="auth-brand"><span class="brand-mark" style="width:44px;height:44px;font-size:20px">T</span><div><div class="auth-title">Xác thực 2 bước</div><div class="auth-sub">Nhập mã 6 chữ số từ ứng dụng xác thực.</div></div></div>
    <form id="auth-mfa" novalidate>
      <div class="auth-field">
        <label for="auth-mfa-code">Mã xác thực</label>
        <input id="auth-mfa-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="000000">
        <span class="auth-err" id="auth-err-mfa" hidden></span>
      </div>
      <span class="auth-err" id="auth-err-mfa-global" hidden></span>
      <button type="submit" id="auth-mfa-btn" class="auth-btn">Xác nhận</button>
      <button type="button" class="auth-btn ghost" id="auth-mfa-back" style="margin-top:10px">Quay lại</button>
    </form>
  </div></div>`;

  const form = document.getElementById('auth-mfa');
  const btn = document.getElementById('auth-mfa-btn');
  const errCode = document.getElementById('auth-err-mfa');
  const errGlobal = document.getElementById('auth-err-mfa-global');
  let mfaSubmitting = false;

  function showFieldErr(id, msg) {
    const el = document.getElementById(id);
    if (!el) return;
    if (msg) { el.textContent = msg; el.hidden = false; }
    else { el.hidden = true; el.textContent = ''; }
  }
  function setSubmitting(s) {
    mfaSubmitting = s;
    btn.disabled = s;
    btn.textContent = s ? 'Đang xác nhận…' : 'Xác nhận';
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (mfaSubmitting) return;
    showFieldErr('auth-err-mfa', '');
    errGlobal.hidden = true;
    errGlobal.textContent = '';
    const codeEl = document.getElementById('auth-mfa-code');
    const code = String(codeEl.value || '').trim();
    if (!/^[0-9]{6}$/.test(code)) { showFieldErr('auth-err-mfa', 'Mã phải có 6 chữ số'); codeEl.focus(); return; }
    setSubmitting(true);
    try {
      const d = await api('/api/auth/mfa', {
        method: 'POST',
        body: JSON.stringify({ ticket, code })
      });
      sessionStorage.setItem('csrf', d.csrf);
      location.href = d.role === 'admin' ? '/admin' : '/friend';
    } catch (err) {
      const status = Number(err && err.status) || 0;
      errGlobal.textContent = (status === 401 || status === 400 || /invalid|code|ticket/i.test(String(err.message || '')))
        ? 'Mã xác thực không chính xác hoặc đã hết hạn.'
        : 'Không thể xác thực. Vui lòng thử lại.';
      errGlobal.hidden = false;
      setSubmitting(false);
    }
  };
  document.getElementById('auth-mfa-back').onclick = () => authScreen();
}

/* ===================================================================
   Dynamic background system
   - 8 designed presets, one active image at a time (lazy, no preload of all)
   - manual / auto (local time) / system (prefers-color-scheme)
   - optional weather only after an explicit opt-in + location permission.
     Any failure falls back to the local-time preset, never to invented data.
   =================================================================== */
const BACKGROUNDS = [
  { id: 'pure-white', label: 'Pure White', tone: 'light', chip: '#ffffff,#f3edff' },
  { id: 'dreamy-pink', label: 'Dreamy Pink', tone: 'light', chip: '#ffe3f1,#f7d9ff' },
  { id: 'lavender-sky', label: 'Lavender Sky', tone: 'light', chip: '#e3defe,#cfe9ff' },
  { id: 'sunrise', label: 'Sunrise', tone: 'light', chip: '#fff0df,#ffd8e4' },
  { id: 'sunset', label: 'Sunset', tone: 'dark', chip: '#8a5a9c,#ff9a8b' },
  { id: 'starry-night', label: 'Starry Night', tone: 'dark', chip: '#101433,#3a2f68' },
  { id: 'sunny-sky', label: 'Sunny Sky', tone: 'light', chip: '#c6e9ff,#eaf9ff' },
  { id: 'rainy-sky', label: 'Rainy Sky', tone: 'dark', chip: '#4d5e79,#a9bccf' }
];
const BG_STORE = {
  mode: 'tiktunnel_bg_mode', preset: 'tiktunnel_bg_preset',
  weather: 'tiktunnel_bg_weather_optin', coords: 'tiktunnel_bg_coords', cache: 'tiktunnel_bg_weather_cache'
};
let bgTimer = null;
let bgPanelOutside = null;
function bgById(id) { return BACKGROUNDS.find(b => b.id === id) || BACKGROUNDS[0]; }
function bgMode() {
  const m = localStorage.getItem(BG_STORE.mode);
  return ['manual', 'auto', 'system'].includes(m) ? m : 'manual';
}
function bgManualPreset() {
  const id = localStorage.getItem(BG_STORE.preset);
  return BACKGROUNDS.some(b => b.id === id) ? id : 'starry-night';
}
function bgTimePreset(now = new Date()) {
  const h = now.getHours() + now.getMinutes() / 60;
  if (h >= 5 && h < 7) return 'sunrise';
  if (h >= 7 && h < 17) return 'sunny-sky';
  if (h >= 17 && h < 19) return 'sunset';
  return 'starry-night';
}
function bgSystemPreset() {
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'starry-night' : 'sunny-sky';
}
function bgCoords() {
  try {
    const c = JSON.parse(localStorage.getItem(BG_STORE.coords) || 'null');
    if (c && Number.isFinite(c.lat) && Number.isFinite(c.lon)) return c;
  } catch {}
  return null;
}
async function bgWeatherCode() {
  if (localStorage.getItem(BG_STORE.weather) !== '1') return null;
  const cached = (() => { try { return JSON.parse(localStorage.getItem(BG_STORE.cache) || 'null'); } catch { return null; } })();
  if (cached && Date.now() - cached.ts < 30 * 60000 && Number.isFinite(cached.code)) return cached.code;
  const c = bgCoords();
  if (!c) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(c.lat)}&longitude=${encodeURIComponent(c.lon)}&current=weather_code&timezone=auto`, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!r.ok) return null;
    const d = await r.json();
    const code = Number(d?.current?.weather_code);
    if (!Number.isFinite(code)) return null;
    localStorage.setItem(BG_STORE.cache, JSON.stringify({ code, ts: Date.now() }));
    return code;
  } catch { return null; }
}
function bgPresetForWeather(code, fallback, now = new Date()) {
  if (!Number.isFinite(code)) return fallback;
  const day = now.getHours() >= 7 && now.getHours() < 19;
  if (code >= 95) return 'rainy-sky';
  if (code >= 51 && code <= 82) return 'rainy-sky';
  if (code === 45 || code === 48) return day ? 'lavender-sky' : 'rainy-sky';
  if (code >= 1 && code <= 3) return day ? 'lavender-sky' : 'starry-night';
  if (code === 0) return day ? 'sunny-sky' : 'starry-night';
  return fallback;
}
async function resolveBackgroundId() {
  const mode = bgMode();
  if (mode === 'manual') return bgManualPreset();
  if (mode === 'system') return bgSystemPreset();
  const fallback = bgTimePreset();
  if (localStorage.getItem(BG_STORE.weather) === '1') {
    const code = await bgWeatherCode();
    return bgPresetForWeather(code, fallback);
  }
  return fallback;
}
function ensureBackgroundLayer() {
  let layer = document.getElementById('bg-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'bg-layer';
    layer.setAttribute('aria-hidden', 'true');
    document.body.prepend(layer);
  }
  return layer;
}
async function applyBackground(explicitId) {
  const id = explicitId || await resolveBackgroundId();
  const preset = bgById(id);
  const layer = ensureBackgroundLayer();
  const html = document.documentElement;
  html.dataset.bgPreset = preset.id;
  html.dataset.bgTone = preset.tone;
  html.dataset.bgMode = bgMode();
  const url = `/assets/backgrounds/${preset.id}.svg`;
  if (layer.dataset.url === url && layer.classList.contains('is-ready')) return preset;
  layer.dataset.url = url;
  layer.classList.add('is-loading');
  layer.classList.remove('is-ready');
  const img = new Image();
  img.onload = () => {
    if (layer.dataset.url !== url) return;
    layer.style.backgroundImage = `url("${url}")`;
    layer.classList.remove('is-loading');
    layer.classList.add('is-ready');
  };
  img.onerror = () => {
    if (layer.dataset.url !== url) return;
    // Keep the token gradient as a valid, readable fallback.
    layer.style.backgroundImage = '';
    layer.classList.remove('is-loading');
    layer.classList.add('is-ready');
  };
  img.src = url;
  return preset;
}
function scheduleBackgroundRefresh() {
  clearInterval(bgTimer);
  bgTimer = setInterval(() => {
    if (document.hidden) return;
    if (bgMode() === 'manual') return;
    applyBackground();
  }, 60000);
  document.removeEventListener('visibilitychange', bgVisibility);
  document.addEventListener('visibilitychange', bgVisibility);
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (mq.__ttBound) mq.removeEventListener('change', bgSystemChange);
    mq.__ttBound = true;
    mq.addEventListener('change', bgSystemChange);
  }
}
function bgVisibility() { if (!document.hidden && bgMode() !== 'manual') applyBackground(); }
function bgSystemChange() { if (bgMode() === 'system') applyBackground(); }
function initBackground() {
  ensureBackgroundLayer();
  applyBackground();
  scheduleBackgroundRefresh();
}
function backgroundPanelHtml() {
  const mode = bgMode();
  const active = document.documentElement.dataset.bgPreset || bgManualPreset();
  const weatherOn = localStorage.getItem(BG_STORE.weather) === '1';
  return `<div class="bg-panel" id="bg-panel" role="dialog" aria-label="Tuỳ chỉnh nền">
    <div class="panel-head" style="margin-bottom:4px"><h3>Nền mộng mơ</h3><button class="ghost small" id="bg-close" aria-label="Đóng">${icon('x')}</button></div>
    <p class="sub">8 phong cảnh riêng. Chỉ ảnh đang chọn được tải.</p>
    <div class="bg-presets" role="group" aria-label="Preset nền">
      ${BACKGROUNDS.map(b => `<button class="bg-swatch" data-bg-id="${b.id}" aria-pressed="${active === b.id}" title="${esc(b.label)}" style="background:linear-gradient(150deg,${b.chip})"><span>${esc(b.label)}</span></button>`).join('')}
    </div>
    <div class="bg-modes" role="group" aria-label="Chế độ nền">
      <button data-bg-mode="manual" class="${mode === 'manual' ? 'active' : 'ghost'}">Thủ công</button>
      <button data-bg-mode="auto" class="${mode === 'auto' ? 'active' : 'ghost'}">Tự động</button>
      <button data-bg-mode="system" class="${mode === 'system' ? 'active' : 'ghost'}">Theo hệ thống</button>
    </div>
    <div class="bg-weather">
      <label class="check" style="margin:0"><input type="checkbox" id="bg-weather" ${weatherOn ? 'checked' : ''}> Dùng thời tiết (cần vị trí)</label>
      <button class="ghost small" id="bg-locate" ${weatherOn ? '' : 'disabled'}>Chia sẻ vị trí</button>
    </div>
    <p class="bg-note" id="bg-note">${mode === 'auto'
      ? 'Tự động theo giờ địa phương: bình minh → ban ngày → hoàng hôn → ban đêm. Thời tiết chỉ dùng khi bạn bật và cấp vị trí.'
      : mode === 'system' ? 'Theo thiết lập sáng/tối của hệ điều hành.' : 'Ảnh nền do bạn chọn; không tự thay đổi.'}</p>
    <p class="bg-note">Nếu tải ảnh thời tiết thất bại, hệ thống quay về nền theo giờ. Không có thời tiết giả.</p>
  </div>`;
}
function bindBackgroundPanel() {
  const panel = document.getElementById('bg-panel');
  if (!panel) return;
  const rerender = () => {
    const host = panel.parentElement;
    panel.remove();
    if (host) host.insertAdjacentHTML('beforeend', backgroundPanelHtml());
    bindBackgroundPanel();
  };
  panel.querySelectorAll('[data-bg-id]').forEach(b => b.onclick = async () => {
    localStorage.setItem(BG_STORE.mode, 'manual');
    localStorage.setItem(BG_STORE.preset, b.dataset.bgId);
    await applyBackground(b.dataset.bgId);
    rerender();
  });
  panel.querySelectorAll('[data-bg-mode]').forEach(b => b.onclick = async () => {
    localStorage.setItem(BG_STORE.mode, b.dataset.bgMode);
    await applyBackground();
    rerender();
  });
  const weather = document.getElementById('bg-weather');
  if (weather) weather.onchange = () => {
    if (weather.checked) {
      localStorage.setItem(BG_STORE.weather, '1');
      toast('Đã bật thời tiết. Nhấn “Chia sẻ vị trí” để cấp vị trí.');
    } else {
      localStorage.removeItem(BG_STORE.weather);
      localStorage.removeItem(BG_STORE.cache);
      localStorage.removeItem(BG_STORE.coords);
      toast('Đã tắt thời tiết; dùng nền theo giờ.');
      applyBackground();
    }
    rerender();
  };
  const locate = document.getElementById('bg-locate');
  if (locate) locate.onclick = () => {
    if (!navigator.geolocation) { toast('Thiết bị không hỗ trợ định vị'); return; }
    locate.disabled = true; locate.textContent = 'Đang lấy vị trí…';
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        localStorage.setItem(BG_STORE.coords, JSON.stringify({ lat: +pos.coords.latitude.toFixed(3), lon: +pos.coords.longitude.toFixed(3) }));
        localStorage.removeItem(BG_STORE.cache);
        toast('Đã lưu vị trí cho nền thời tiết');
        applyBackground();
        rerender();
      },
      () => { toast('Không lấy được vị trí; giữ nền theo giờ'); rerender(); },
      { timeout: 9000, maximumAge: 3600000 }
    );
  };
  document.getElementById('bg-close').onclick = closeBackgroundPanel;
}
function closeBackgroundPanel() {
  const panel = document.getElementById('bg-panel');
  if (panel) panel.remove();
  const btn = document.getElementById('bg-btn');
  if (btn) btn.setAttribute('aria-expanded', 'false');
  if (bgPanelOutside) { document.removeEventListener('click', bgPanelOutside); bgPanelOutside = null; }
}
function openBackgroundPanel() {
  const existing = document.getElementById('bg-panel');
  if (existing) { closeBackgroundPanel(); return; }
  const host = document.querySelector('.topbar') || document.body;
  host.insertAdjacentHTML('beforeend', backgroundPanelHtml());
  const btn = document.getElementById('bg-btn');
  if (btn) btn.setAttribute('aria-expanded', 'true');
  bindBackgroundPanel();
  bgPanelOutside = (e) => {
    const p = document.getElementById('bg-panel');
    if (p && !p.contains(e.target) && !(btn && btn.contains(e.target))) closeBackgroundPanel();
  };
  setTimeout(() => document.addEventListener('click', bgPanelOutside), 0);
}

/* ===================================================================
   Curved dual-arc speedometer
   =================================================================== */
const SPEED_ARC_FRACTION = 240 / 360;
function speedoArcLength(radius) { return +(2 * Math.PI * radius * SPEED_ARC_FRACTION).toFixed(2); }
function speedoScale(value) {
  const v = Math.max(0, Number(value) || 0);
  const steps = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
  return steps.find(x => v <= x) || Math.ceil(v / 1000) * 1000;
}
function speedometerHtml(id = 'speedo', { label = 'Mbps', state = 'IDLE' } = {}) {
  const outerR = 100, innerR = 82;
  const outerLen = speedoArcLength(outerR);
  const innerLen = speedoArcLength(innerR);
  return `<div class="speedo" id="${esc(id)}" data-state="${esc(state)}" data-max="100">
    <svg viewBox="0 0 260 200" role="img" aria-label="Đồng hồ tốc độ mạng">
      <circle class="speedo-track" cx="130" cy="130" r="${outerR}" stroke-width="14" transform="rotate(150 130 130)" stroke-dasharray="${outerLen} 628.32"/>
      <circle class="speedo-track" cx="130" cy="130" r="${innerR}" stroke-width="11" transform="rotate(150 130 130)" stroke-dasharray="${innerLen} 515.22"/>
      <circle id="${esc(id)}-down" class="speedo-arc down" cx="130" cy="130" r="${outerR}" stroke-width="14" transform="rotate(150 130 130)" stroke-dasharray="${outerLen} 628.32" stroke-dashoffset="${outerLen}"/>
      <circle id="${esc(id)}-up" class="speedo-arc up" cx="130" cy="130" r="${innerR}" stroke-width="11" transform="rotate(150 130 130)" stroke-dasharray="${innerLen} 515.22" stroke-dashoffset="${innerLen}"/>
    </svg>
    <div class="speedo-center">
      <b id="${esc(id)}-value">0.0</b>
      <span class="unit" id="${esc(id)}-unit">${esc(label)}</span>
      <span class="subline" id="${esc(id)}-state">${esc(state)}</span>
    </div>
    <div class="speedo-legend">
      <span><i class="legend-dot" style="background:var(--chart-a)"></i>Download <b id="${esc(id)}-legend-down">—</b></span>
      <span><i class="legend-dot" style="background:var(--pink)"></i>Upload <b id="${esc(id)}-legend-up">—</b></span>
      <span>Peak <b id="${esc(id)}-peak">—</b></span>
    </div>
  </div>`;
}
function setSpeedometer(id, { down = 0, up = 0, state = 'IDLE', primary = 'down', peak = null, average = null, note = '' } = {}) {
  const rootEl = document.getElementById(id);
  if (!rootEl) return;
  const d = Math.max(0, Number(down) || 0);
  const u = Math.max(0, Number(up) || 0);
  const storedMax = Number(rootEl.dataset.max) || 100;
  const nextMax = Math.max(storedMax, speedoScale(Math.max(d, u, storedMax === 100 ? 0 : 0)));
  rootEl.dataset.max = String(nextMax);
  const outerR = 100, innerR = 82;
  const outerLen = speedoArcLength(outerR);
  const innerLen = speedoArcLength(innerR);
  const downArc = document.getElementById(`${id}-down`);
  const upArc = document.getElementById(`${id}-up`);
  if (downArc) downArc.style.strokeDashoffset = String(outerLen * (1 - Math.min(1, d / nextMax)));
  if (upArc) upArc.style.strokeDashoffset = String(innerLen * (1 - Math.min(1, u / nextMax)));
  rootEl.dataset.state = state;
  const valueEl = document.getElementById(`${id}-value`);
  const unitEl = document.getElementById(`${id}-unit`);
  const stateEl = document.getElementById(`${id}-state`);
  const val = primary === 'up' ? u : d;
  if (valueEl) valueEl.textContent = Number(val).toFixed(val >= 100 ? 0 : 1);
  if (unitEl) unitEl.textContent = `Mbps · ${primary === 'up' ? 'Upload' : 'Download'}`;
  const states = {
    IDLE: ['Sẵn sàng đo', 'Idle'], PREPARING: ['Đang chuẩn bị…', 'Preparing'],
    READY: ['Đã sẵn sàng', 'Ready'], MEASURING: ['Đang đo…', 'Measuring'],
    PING_TEST: ['Đang đo ping…', 'Measuring'], DOWNLOAD_TEST: ['Đang đo tải xuống…', 'Measuring'],
    UPLOAD_TEST: ['Đang đo tải lên…', 'Measuring'], COMPLETED: ['Đo hoàn tất', 'Completed'],
    FAILED: ['Đo thất bại', 'Failed'], INTERRUPTED: ['Đã dừng', 'Interrupted'],
    LIVE: ['Tốc độ thực từ tunnel', 'Realtime']
  };
  const [vi, en] = states[state] || [state, state];
  if (stateEl) stateEl.innerHTML = ['MEASURING', 'PING_TEST', 'DOWNLOAD_TEST', 'UPLOAD_TEST', 'PREPARING'].includes(state)
    ? `<span class="measuring"><span class="spin-dot"></span>${esc(vi)}</span>`
    : esc(note || vi);
  const set = (suffix, v) => { const el = document.getElementById(`${id}-${suffix}`); if (el) el.textContent = v; };
  set('legend-down', `${d.toFixed(d >= 100 ? 0 : 1)} Mbps`);
  set('legend-up', `${u.toFixed(u >= 100 ? 0 : 1)} Mbps`);
  set('peak', peak === null ? '—' : `${Number(peak).toFixed(Number(peak) >= 100 ? 0 : 1)} Mbps`);
  if (average !== null) set('state', `${vi} · TB ${Number(average).toFixed(1)} Mbps`);
}

/* ===================================================================
   Circular quota meter — colour is based on REMAINING quota.
   =================================================================== */
function quotaTone(used, quota, exhausted = false) {
  const q = Number(quota || 0);
  if (q <= 0) return 'unlimited';
  const remaining = Math.max(0, q - Number(used || 0));
  const pct = remaining / q * 100;
  if (exhausted || pct <= 0) return 'red';
  if (pct < 10) return 'red';
  if (pct < 30) return 'orange';
  if (pct < 50) return 'sky';
  return 'mint';
}
function usageMeterHtml(id, { used = 0, quota = 0, available = true, expires = null, updated = null, exhausted = false } = {}) {
  const q = Number(quota || 0);
  const u = Number(used || 0);
  const unlimited = q <= 0;
  const usedPct = unlimited ? 100 : Math.min(100, Math.max(0, u / q * 100));
  const remaining = unlimited ? 0 : Math.max(0, q - u);
  const remainingPct = unlimited ? 0 : Math.max(0, remaining / q * 100);
  const tone = quotaTone(u, q, exhausted);
  const r = 76;
  const circ = +(2 * Math.PI * r).toFixed(2);
  const offset = circ * (1 - usedPct / 100);
  const exhaustedNow = available !== false && !unlimited && (exhausted || remaining <= 0);
  return `<div class="usage-meter" id="${esc(id)}" data-tone="${available === false ? 'unknown' : tone}">
    <div class="usage-ring" data-tone="${available === false ? 'unknown' : tone}" role="img" aria-label="${!available ? 'Dung lượng chưa khả dụng' : unlimited ? 'Không giới hạn dung lượng' : `${Math.round(usedPct)}% đã dùng, còn ${Math.round(remainingPct)}%`}">
      <svg viewBox="0 0 180 180" aria-hidden="true">
        <circle class="usage-ring-track" cx="90" cy="90" r="${r}" stroke-width="14"/>
        <circle class="usage-ring-arc" id="${esc(id)}-arc" cx="90" cy="90" r="${r}" stroke-width="14" stroke-dasharray="${circ}" stroke-dashoffset="${!available ? circ : unlimited ? circ * 0.25 : offset}"/>
      </svg>
      <div class="usage-ring-center">
        <b id="${esc(id)}-pct">${!available ? '—' : unlimited ? '∞' : Math.round(usedPct) + '%'}</b>
        <span id="${esc(id)}-label">${!available ? 'chưa có dữ liệu' : unlimited ? 'không giới hạn' : 'đã dùng'}</span>
      </div>
    </div>
    <div>
      <div class="usage-facts">
        <div class="usage-fact"><span>Đã dùng</span><b id="${esc(id)}-used">${available === false ? '—' : gb(u)}</b></div>
        <div class="usage-fact"><span>Tổng hạn mức</span><b id="${esc(id)}-total">${unlimited ? '∞' : gb(q)}</b></div>
        <div class="usage-fact"><span>Còn lại</span><b id="${esc(id)}-remaining">${!available ? '—' : unlimited ? '∞' : gb(remaining)}</b></div>
        <div class="usage-fact"><span>Còn lại (%)</span><b id="${esc(id)}-remaining-pct">${!available ? '—' : unlimited ? '∞' : Math.round(remainingPct) + '%'}</b></div>
        <div class="usage-fact"><span>Hết hạn</span><b>${esc(expires || '—')}</b></div>
        <div class="usage-fact"><span>Cập nhật</span><b id="${esc(id)}-updated">${updated ? esc(fmtClock(updated)) : '—'}</b></div>
      </div>
      <span class="usage-exhausted" id="${esc(id)}-exhausted"${exhaustedNow ? '' : ' hidden'}>${icon('alert')}Đã hết dung lượng — tài khoản bị tạm ngưng</span>
    </div>
  </div>`;
}
function updateUsageMeter(id, { used = 0, quota = 0, available = true, exhausted = false, updated = null } = {}) {
  const rootEl = document.getElementById(id);
  if (!rootEl) return;
  const q = Number(quota || 0), u = Number(used || 0);
  const unlimited = q <= 0;
  const usedPct = unlimited ? 100 : Math.min(100, Math.max(0, u / q * 100));
  const remaining = unlimited ? 0 : Math.max(0, q - u);
  const remainingPct = unlimited ? 0 : Math.max(0, remaining / q * 100);
  const tone = quotaTone(u, q, exhausted);
  const arc = document.getElementById(`${id}-arc`);
  const r = 76, circ = +(2 * Math.PI * r).toFixed(2);
  if (arc) {
    arc.style.strokeDashoffset = String(!available ? circ : unlimited ? circ * 0.25 : circ * (1 - usedPct / 100));
  }
  const set = (suffix, text) => { const el = document.getElementById(`${id}-${suffix}`); if (el) el.textContent = text; };
  set('pct', !available ? '—' : unlimited ? '∞' : Math.round(usedPct) + '%');
  set('label', !available ? 'chưa có dữ liệu' : unlimited ? 'không giới hạn' : exhausted || remaining <= 0 ? 'đã hết' : 'đã dùng');
  set('used', available === false ? '—' : gb(u));
  set('total', unlimited ? '∞' : gb(q));
  set('remaining', !available ? '—' : unlimited ? '∞' : gb(remaining));
  set('remaining-pct', !available ? '—' : unlimited ? '∞' : Math.round(remainingPct) + '%');
  if (updated) set('updated', fmtClock(updated));
  const exhaustedEl = document.getElementById(`${id}-exhausted`);
  if (exhaustedEl) exhaustedEl.hidden = !available || unlimited || !(exhausted || remaining <= 0);
  rootEl.dataset.tone = available === false ? 'unknown' : tone;
  const ring = rootEl.querySelector('.usage-ring');
  if (ring) {
    ring.dataset.tone = available === false ? 'unknown' : tone;
    ring.setAttribute('aria-label', !available ? 'Dung lượng chưa khả dụng' : unlimited ? 'Không giới hạn dung lượng' : `${Math.round(usedPct)}% đã dùng, còn ${Math.round(remainingPct)}%`);
  }
}

function networkPathHtml(id) {
  return `<div class="card network-path-card" id="${esc(id)}">
    <div class="panel-head"><div><h2>Network Path</h2><p class="sub">Hop được đo từ cloud VPN server; không đại diện cho tuyến mạng của thiết bị.</p></div>
      <button class="small" data-path-run>${icon('activity')}Đo đường đi</button></div>
    <div class="path-toolbar">
      <label class="filter-label" for="${esc(id)}-target">Đích đã cho phép</label><select id="${esc(id)}-target" data-path-target aria-label="Chọn đích Network Path"><option value="">Đích mặc định</option></select>
      <span class="pill neutral" data-path-state role="status">Chưa đo</span>
      <div class="segmented" role="group" aria-label="Kiểu hiển thị Network Path">
        <button class="active" type="button" data-path-view="diagram" aria-pressed="true">${icon('network')}Sơ đồ</button>
        <button type="button" data-path-view="list" aria-pressed="false">${icon('list')}Danh sách</button>
      </div>
    </div>
    <div data-path-output>${emptyState('Chưa có dữ liệu đường đi', 'Chạy phép đo để lấy traceroute và probe TCP từ máy chủ.')}</div>
    <p class="sub">Hop không phản hồi chỉ có nghĩa là không nhận được TTL response; không đồng nghĩa packet loss hay nghẽn mạng. Packet loss của từng hop không được cung cấp.</p>
  </div>`;
}
function pathState(state) {
  if (state === 'ok') return ['ok', 'Đã phản hồi'];
  if (state === 'high_latency') return ['warn', 'Độ trễ cao'];
  if (state === 'degraded') return ['warn', 'Chỉ số cần chú ý'];
  if (state === 'no_response') return ['unknown', 'Không phản hồi'];
  if (state === 'bad') return ['bad', 'Không hoạt động'];
  return ['unknown', 'Chưa xác định'];
}
function renderNetworkPath(id, data, view, selected) {
  const output = document.querySelector(`#${id} [data-path-output]`);
  if (!output) return;
  const hops = Array.isArray(data.hops) ? data.hops : [];
  const destination = data.destination_probe || {};
  const target = data.target || {};
  const observed = data.observed_at ? new Date(data.observed_at).toLocaleString('vi-VN') : '—';
  const nodes = [
    { key: 'source', kind: 'Cloud VPN server', label: 'Điểm đo', address: data.vantage || 'server-side', latency: null, loss: null, state: 'ok', detail: 'Điểm khởi tạo traceroute trên hạ tầng máy chủ.' },
    ...hops.map((hop, index) => ({
      key: `hop-${index}`, kind: `Hop ${hop.hop}`, label: hop.responded ? 'Intermediate router' : 'Router không phản hồi',
      address: hop.ip || (hop.ip_redacted ? 'IP nội bộ đã ẩn' : 'Không có IP phản hồi'), latency: hop.rtt_ms, loss: null,
      state: hop.state === 'high_latency' ? 'high_latency' : hop.responded ? 'ok' : 'no_response',
      detail: hop.ip_redacted ? 'Hop phản hồi nhưng địa chỉ IP nội bộ chỉ hiển thị cho quản trị viên.'
        : hop.responded ? 'IP và RTT được trả về bởi traceroute.' : 'Không nhận được TTL response ở hop này; router vẫn có thể chuyển tiếp lưu lượng.'
    })),
    { key: 'destination', kind: 'Destination', label: target.host || 'Đích đã cấu hình',
      address: target.ip ? `${target.ip}:${target.port || 443}` : 'Không có địa chỉ đích',
      latency: destination.avg_ms, loss: destination.loss_pct,
      state: !destination.reachable ? 'unknown'
        : Number(destination.avg_ms) >= 150 ? 'high_latency'
          : Number(destination.jitter_ms) >= 40 || Number(destination.loss_pct) >= 5 ? 'degraded' : 'ok',
      detail: 'Độ trễ và tỷ lệ thất bại là phép đo TCP connect từ server; không phải phép đo packet loss ICMP.' }
  ];
  const row = (node, index, mode) => {
    const [tone, label] = pathState(node.state);
    const latency = node.latency == null ? 'Không khả dụng' : `${Number(node.latency).toFixed(2)} ms`;
    const loss = node.loss == null ? 'Không đo' : `${Number(node.loss).toFixed(1)}% TCP probe thất bại`;
    const glyph = node.key === 'source' ? 'server' : node.key === 'destination' ? 'globe' : 'route';
    return mode === 'list'
      ? `<button type="button" class="path-row" data-path-index="${index}" aria-pressed="${selected === index}">
          <span class="hop-no">${node.key === 'source' ? 'S' : node.key === 'destination' ? 'D' : esc(hops[index - 1]?.hop ?? index)}</span>
          <span><b>${icon(glyph)} ${esc(node.kind)} · ${esc(node.address)}</b><small>${esc(label)} · RTT ${esc(latency)} · Packet loss: không đo</small></span><span class="pill ${tone === 'unknown' ? 'neutral' : tone}">${esc(label)}</span></button>`
      : `<button type="button" class="path-node" data-state="${tone}" data-active="${selected === index}" data-path-index="${index}" aria-pressed="${selected === index}">
            <span class="path-node-icon">${icon(glyph)}</span><b>${esc(node.kind)}</b><small>${esc(node.address)}</small>
          <span class="path-metric">${esc(latency)}</span><small>${esc(label)}</small></button>`;
  };
  const links = nodes.slice(0, -1).map((node, index) => {
    const next = nodes[index + 1];
    const state = next.state === 'high_latency' || next.state === 'degraded' ? 'warn' : next.state === 'no_response' || next.state === 'unknown' || node.state === 'no_response' ? 'unknown' : 'ok';
    return `<span class="path-link" data-state="${state}" data-animate="${destination.reachable === true}" aria-hidden="true"></span>`;
  }).join('');
  const summary = data.summary || {};
  const concern = summary.high_latency || Number(destination.jitter_ms) >= 40 || Number(destination.loss_pct) >= 5;
  const selectedNode = nodes[selected] || nodes[0];
  output.innerHTML = `<div class="path-summary">
      <span class="pill ${concern ? 'warn' : destination.reachable ? 'ok' : 'neutral'}">${concern ? 'Cần chú ý' : destination.reachable ? 'Đích phản hồi' : 'Quan sát còn hạn chế'}</span>
      <span>Đích ${esc(target.host || '—')} · ${esc(data.tool?.name || 'Traceroute không khả dụng')} · Cập nhật ${esc(observed)}</span>
      <span>TCP avg ${destination.avg_ms == null ? '—' : `${Number(destination.avg_ms).toFixed(2)} ms`} · jitter ${destination.jitter_ms == null ? '—' : `${Number(destination.jitter_ms).toFixed(2)} ms`} · TCP probe thất bại ${destination.loss_pct == null ? '—' : `${Number(destination.loss_pct).toFixed(1)}%`}</span>
    </div>
    ${view === 'list' ? `<div class="path-list">${nodes.map((node, index) => row(node, index, 'list')).join('')}</div>`
      : `<div class="path-canvas"><div class="path-track">${nodes.map((node, index) => row(node, index, 'diagram') + (index < nodes.length - 1 ? links.match(/<span class="path-link"[^>]*><\/span>/g)?.[index] || '' : '')).join('')}</div></div>`}
    <div class="path-detail"><div><span>Node được chọn</span><b>${esc(selectedNode.kind)} · ${esc(selectedNode.address)}</b></div>
      <div><span>Trạng thái</span><b>${esc(pathState(selectedNode.state)[1])}</b></div>
      <div><span>Độ trễ</span><b>${selectedNode.latency == null ? 'Không khả dụng' : `${Number(selectedNode.latency).toFixed(2)} ms`}</b></div>
      <div><span>Packet loss</span><b>${selectedNode.loss == null ? 'Không đo' : 'Không được suy ra từ TCP connect'}</b></div>
      <div><span>Thời điểm đo</span><b>${esc(observed)}</b></div></div>
    <p class="sub">${esc(selectedNode.detail)} ${hops.length ? `${hops.length} hop thực được trả về.` : 'Không có hop trung gian được xác nhận; topology không được dựng thay thế.'}</p>
    ${(data.limitations || []).length ? `<ul class="path-limitations">${data.limitations.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`;
  output.querySelectorAll('[data-path-index]').forEach((button) => {
    button.onclick = () => renderNetworkPath(id, data, view, Number(button.dataset.pathIndex));
  });
}
function bindNetworkPath(id) {
  const rootEl = document.getElementById(id);
  if (!rootEl) return;
  let result = null;
  let view = 'diagram';
  const run = rootEl.querySelector('[data-path-run]');
  const state = rootEl.querySelector('[data-path-state]');
  const output = rootEl.querySelector('[data-path-output]');
  const target = rootEl.querySelector('[data-path-target]');
  if (target) target.onchange = () => {
    result = null;
    if (state) { state.textContent = 'Chưa đo đích này'; state.className = 'pill neutral'; }
    if (output) output.innerHTML = emptyState('Đích đã thay đổi', 'Chạy phép đo để lấy dữ liệu mới cho destination này.');
  };
  rootEl.querySelectorAll('[data-path-view]').forEach((button) => button.onclick = () => {
    view = button.dataset.pathView;
    rootEl.querySelectorAll('[data-path-view]').forEach((item) => {
      const active = item === button;
      item.classList.toggle('active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    if (result) renderNetworkPath(id, result, view, 0);
  });
  run.onclick = async () => {
    run.disabled = true;
    rootEl.setAttribute('aria-busy', 'true');
    if (state) { state.textContent = 'Đang đo'; state.className = 'pill warn'; }
    if (output) output.innerHTML = skeleton(3);
    try {
      const query = target?.value ? `?target=${encodeURIComponent(target.value)}` : '';
      result = await api(`/api/network/path${query}`, {}, false, 35000);
      if (!result.ok) throw new Error(result.note || result.error || 'Không đo được đường đi');
      if (target && Array.isArray(result.targets)) {
        const selected = result.target?.host || target.value;
        target.innerHTML = `<option value="">Đích mặc định</option>${result.targets.map((item) =>
          `<option value="${esc(item.id)}">${esc(item.label)} · ${esc(item.host)}</option>`).join('')}`;
        target.value = result.targets.some((item) => item.id === selected) ? selected : '';
      }
      if (state) { state.textContent = 'Đã cập nhật'; state.className = 'pill ok'; }
      renderNetworkPath(id, result, view, 0);
    } catch (error) {
      result = null;
      if (state) { state.textContent = 'Không đo được'; state.className = 'pill bad'; }
      if (output) output.innerHTML = errorState(error.message);
      const retry = output?.querySelector('#retry-load');
      if (retry) retry.onclick = () => run.click();
    } finally {
      rootEl.removeAttribute('aria-busy');
      run.disabled = false;
    }
  };
}

function gaugeHtml() { return speedometerHtml('speedo'); }
function setGauge(mbps) { setSpeedometer('speedo', { down: mbps, up: 0, state: 'DOWNLOAD_TEST', primary: 'down' }); }

function liveChart(id, labels) {
  const el = document.getElementById(id);
  if (!el || !window.Chart) return null;
  const c = chartColors();
  return trackChart(new Chart(el, { type: 'line', data: { labels: [], datasets: (labels || [
    { label: 'Download', color: c.a }, { label: 'Upload', color: c.b }
  ]).map(x => ({ label: x.label, data: [], borderColor: x.color, backgroundColor: x.color + '22', tension: .32, pointRadius: 0, borderWidth: 2, fill: false })) },
    options: { responsive: true, animation: false, interaction: { intersect: false },
      plugins: { legend: { display: false } },
      scales: { x: { grid: { display: false }, ticks: { color: c.tick, maxTicksLimit: 6 } },
        y: { beginAtZero: true, grid: { color: c.grid }, ticks: { color: c.tick } } } } }));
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
  chip.hidden = false;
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
      chip.hidden = false;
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
    api('/api/vpn/status').catch(() => ({}))
  ]);
  if (!cfgRes.ok) return { html: errorState('Không tải được cấu hình kết nối.') };
  const payload = cfgRes;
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
      ${s.health_state ? `<span class="pill neutral" title="Trạng thái theo từng tín hiệu">${esc(s.health_state)}</span>` : ''}
      ${s.cause ? `<span class="sub">${esc(s.cause)}</span>` : ''}
      ${s.timestamp ? `<span class="sub" title="Thời điểm kiểm tra">${esc(s.timestamp.slice(11, 19))} UTC</span>` : ''}</div>`;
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
      tls: payload.tls === true, network: payload.network, protocol: payload.protocol || 'vmess'
    });
    const st = statusRes?.connection_state;
    const adv = viewMode === 'advanced';
    const body = document.getElementById('conn-body');
    if (!body) return;
    body.innerHTML = `
      <div class="card"><h2>Connection</h2>${stateBlock(st)}
        <div class="conn-meta">
          <div class="live-item"><span>Trạng thái thực</span><b>${st?.verified ? 'Có byte đi qua' : 'Chưa kiểm chứng'}</b></div>
          <div class="live-item"><span>Lần cuối có traffic</span><b>${esc(statusRes?.last_traffic_at || '—')}</b></div>
          <div class="live-item"><span>Internet đầu vào</span><b>${statusRes?.internet_reachable === null ? '—' : statusRes?.internet_reachable ? 'Có' : 'Mất'}</b></div>
          <div class="live-item"><span>Transport</span><b>${esc(payload.transport || '—')}</b></div>
        </div>
        <p class="sub">Trạng thái chỉ báo Connected khi có byte thật đi qua tunnel. Network Extension bật nhưng không truyền dữ liệu sẽ hiển thị Establishing Tunnel hoặc Reconnecting.</p></div>
      <div class="section-grid">
        <div class="card"><h2>Server</h2><div class="field-list">${fieldRow('destinationDomain', { placeholder: payload.defaults?.destinationDomain || '' })}</div>
          <p class="sub">Destination Domain độc lập với SNI. Thay đổi SNI không ghi đè trường này.</p></div>
        <div class="card"><h2>Protocol</h2><div class="row"><span class="pill info">${esc(payload.protocol || 'VMess')}</span>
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
      const v = model.validate(eff, { tls: payload.tls === true, network: payload.network, protocol: payload.protocol || 'vmess' });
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
      const delay = cs.nextBackoff(attempt, { baseMs: 1000, capMs: 30000, maxAttempts: 8, jitter: 0.2 });
      if (delay === null) { toast('Đã đạt giới hạn thử lại; kiểm tra lại mạng'); return; }
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          const r = await api('/api/vpn/status');
          statusRes = r;
          attempt = r.connection_state?.state === 'connected' || r.internet_reachable === true ? 0 : attempt + 1;
          render();
          if (attempt > 0) schedule();
        } catch { attempt += 1; schedule(); render(); }
      }, delay);
    }
    const onOffline = () => {
      statusRes = { ...(statusRes || {}), internet_reachable: false,
        connection_state: { state: 'connection_failed', label: 'Connection Failed', cause: 'internet_unreachable', verified: false } };
      render();
    };
    const onOnline = () => { attempt = 0; schedule(); };
    const onVisible = () => {
      if (document.hidden) return;
      api('/api/vpn/status').then((r) => { statusRes = r; render(); }).catch(() => {});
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
    const [u, l, vp] = await Promise.all([
      api('/api/friend/me'),
      api('/api/friend/live'),
      api('/api/vpn/status').catch(() => ({}))
    ]);
    const q = Number(u.user.quota_bytes || 0);
    const available = l.data_available !== false;
    const pct = available && q > 0 ? Math.min(100, Number(l.used_bytes || 0) / q * 100) : 0;
    const active = u.user.enabled && !u.user.exhausted;
    const vState = (vp.connection_state || {}).state;
    const vLabel = (vp.connection_state || {}).label || (vp.tunnel_active ? 'Đang truyền dữ liệu' : 'Chưa có kết nối');
    const vTone = vState === 'connected' ? 'ok' : vState === 'connection_failed' ? 'bad' : vState === 'reconnecting' ? 'warn' : 'info';
    return { html: `${pageHead('Workspace', `Xin chào, ${u.user.display_name}`,
      `Tài khoản ${u.user.username} · hạn mức và tốc độ được đọc từ máy chủ.`, connectionPill(l.connection_state, l))}
      ${banner(active ? (l.active ? 'ok' : 'warn') : 'bad', active ? 'pulse' : 'alert',
        active ? 'Tài khoản hoạt động' : 'Tài khoản tạm ngưng',
        active ? (l.active ? 'Đang có lưu lượng đi qua tunnel' : 'Chưa có lưu lượng VPN trong kỳ này') : 'Liên hệ quản trị viên để kích hoạt lại',
        `<span class="pill neutral">${esc(u.user.username)}</span><span class="pill neutral">${esc(u.user.expires_at || 'Không có ngày hết hạn')}</span>`)}
      <div class="card conn-summary">
        <div class="panel-head"><div><h2>Trạng thái kết nối</h2><p class="sub">Server, transport và trạng thái VPN được đọc trực tiếp từ máy chủ.</p></div><span class="pill ${vTone}" title="${esc((vp.connection_state || {}).cause || '')}">${esc(vLabel)}</span></div>
        <div class="live-grid six">
          ${liveItem('Server đang dùng', esc(vp.public_endpoint || '—'))}
          ${liveItem('Transport', esc(String(vp.mode || vp.transport_observed || '—').toUpperCase()))}
          ${liveItem('VPN Core', vp.server_ready ? 'online' : 'chưa xác nhận')}
          ${liveItem('Cấu hình', vp.config_ready ? 'sẵn sàng' : 'chưa sẵn sàng')}
          ${liveItem('Lần cuối có traffic', esc(vp.last_traffic_at || '—'))}
          ${liveItem('Internet', vp.internet_reachable === null || vp.internet_reachable === undefined ? '—' : vp.internet_reachable ? 'reachable' : 'unreachable')}
        </div>
        <div class="row" style="margin-top:12px">
          <button class="small" data-nav="Connection">Quản lý kết nối</button>
          <button class="ghost small" data-nav="Servers">Danh sách máy chủ</button>
          <button class="ghost small" data-nav="Shadowrocket">Cấu hình Shadowrocket</button>
          <button class="ghost small" data-nav="Network Test">Đo tốc độ</button>
        </div>
      </div>
      <div class="metric-grid">
        <div class="metric" data-tone="accent"><span class="metric-label">${icon('activity')}Đã dùng</span><b class="metric-value" id="ov-used">${bytesText(l.used_bytes, available)}</b><span class="metric-foot"><span id="ov-quota-label">${q > 0 ? 'Có giới hạn' : 'Không giới hạn'}</span> · <span id="ov-quota-total">${q > 0 ? gb(q) : '∞'}</span></span></div>
        <div class="metric"><span class="metric-label">${icon('download')}Download</span><b class="metric-value" id="ov-down">${rateText(l.down_bps, l.rate_available !== false)}</b><span class="metric-foot">Tốc độ thực đo</span></div>
        <div class="metric"><span class="metric-label">${icon('upload')}Upload</span><b class="metric-value" id="ov-up">${rateText(l.up_bps, l.rate_available !== false)}</b><span class="metric-foot">Tốc độ thực đo</span></div>
        <div class="metric" data-tone="${q > 0 && pct >= 90 ? 'bad' : q > 0 && pct >= 75 ? 'warn' : 'ok'}"><span class="metric-label">${icon('check')}Còn lại</span><b class="metric-value" id="ov-remaining">${!available ? '—' : q > 0 ? gb(l.remaining_bytes) : '∞'}</b><span class="metric-foot">Hạn mức tài khoản</span></div>
      </div>
      <div class="card"><div class="panel-head"><div><h2>Hạn mức</h2><p class="sub">Cập nhật trực tiếp từ bộ đếm của máy chủ; màu theo dung lượng còn lại.</p></div></div>
        ${usageMeterHtml('overview-quota', { used: l.used_bytes, quota: q, available, expires: u.user.expires_at, updated: l.updated_at || l.ts, exhausted: u.user.exhausted })}</div>
      <div class="card chart-card"><div class="panel-head"><div><h2>Tín hiệu tốc độ trực tiếp</h2><p class="sub" id="ov-updated">Cập nhật —</p></div>
        <div class="chart-legend"><span><i class="legend-dot" style="background:var(--chart-a)"></i>Download</span><span><i class="legend-dot" style="background:var(--chart-b)"></i>Upload</span></div></div>
        <div class="chart-wrap"><canvas id="live-speed-chart" height="140"></canvas></div>
        ${note('Cập nhật từ lưu lượng VPN thực trên máy chủ. Không phải tốc độ đo ngẫu nhiên hay tốc độ VPS.')}</div>
      <div class="card"><h2>Thông tin tài khoản</h2><div class="live-grid">
        <div class="live-item"><span>Username</span><b style="font-size:14px">${esc(u.user.username)}</b></div>
        <div class="live-item"><span>Hết hạn</span><b style="font-size:14px">${esc(u.user.expires_at || '—')}</b></div>
        <div class="live-item"><span>Upload</span><b>${gb(u.user.used_upload)}</b></div>
        <div class="live-item"><span>Download</span><b>${gb(u.user.used_download)}</b></div></div></div>`,
      after: () => {
        document.querySelectorAll('[data-nav]').forEach((b) => {
          b.onclick = () => { if (navigateTo) navigateTo(b.dataset.nav); };
        });
        const chart = liveChart('live-speed-chart');
        const apply = (d, fallback, intervalMs, ts) => {
          const l = fallback ? d : d.live;
          if (!l) return;
          const available = l.data_available !== false;
          const quotaValue = fallback ? d.quota_bytes : d.account?.quota_bytes;
          const quota = Number(quotaValue ?? q ?? 0);
          const used = Number(l.used_bytes || 0);
          const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
          set('ov-used', bytesText(l.used_bytes, available));
          set('ov-down', rateText(l.down_bps, l.rate_available !== false));
          set('ov-up', rateText(l.up_bps, l.rate_available !== false));
          set('ov-remaining', !available ? '—' : quota > 0 ? gb(l.remaining_bytes) : '∞');
          set('ov-quota-total', quota > 0 ? gb(quota) : '∞');
          set('ov-quota-label', quota > 0 ? 'Có giới hạn' : 'Không giới hạn');
          set('ov-updated', 'Cập nhật ' + (ts ? fmtClock(ts) : '—'));
          updateUsageMeter('overview-quota', { used, quota, available, updated: ts,
            exhausted: l.exhausted === true || l.account?.exhausted === true });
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
    const quota = Number(s.quota_bytes ?? u.usage?.quota_bytes ?? 0);
    const usageAvailable = Number.isFinite(Number(s.used_upload)) && Number.isFinite(Number(s.used_download));
    return { html: `<div class="card"><div class="panel-head"><div><h2>Dung lượng thực đo</h2><p class="sub">Quota còn lại và dữ liệu sử dụng được lấy từ bộ đếm tài khoản.</p></div></div>
      ${usageMeterHtml('history-quota', { used: accountTotal, quota, available: usageAvailable,
        expires: u.usage?.expires_at, updated: s.sampled_at, exhausted: u.usage?.exhausted })}
      <div class="live-grid six">
        <div class="live-item"><span>Tổng 30 ngày</span><b>${gb(t.total)}</b></div>
        <div class="live-item"><span>Upload 30 ngày</span><b>${gb(t.up)}</b></div>
        <div class="live-item"><span>Download 30 ngày</span><b>${gb(t.down)}</b></div>
        <div class="live-item"><span>Overhead 30 ngày</span><b>${bytesText(t.overhead, s.ledger ? true : false)}</b></div>
      </div>
      <p class="sub">${esc(s.scope || '')}. Đã dùng (quota) = Upload + Download thực đo, là số mà hệ thống giới hạn dùng. Các số "30 ngày" chỉ tính trong cửa sổ đã chọn. Đây là byte quan sát tại VPN interface, không phải hoá đơn Viettel.</p>
      ${drift > 0 ? `<p class="sub warn-note">Chênh đối soát ${gb(drift)} giữa bộ đếm quota và bản ghi lịch sử (${(s.sessions || []).length} phiên gần đây). Số liệu hiển thị lấy bộ đếm quota; không tự sửa dữ liệu lịch sử.</p>` : ''}
      ${srcRows ? `<div class="scroll" style="margin-top:10px"><table><thead><tr><th>Nguồn</th><th>Upload</th><th>Download</th><th>Overhead</th></tr></thead><tbody>${srcRows}</tbody></table></div>` : ''}
      <p class="sub">Data qua tunnel và direct được tách theo nguồn ở trên; direct không đi qua VPN không được tính vào quota.</p></div>
      <div class="card"><h2>Lưu lượng theo thời gian</h2>
      ${pts.length ? '<div class="chart-wrap"><canvas id="usage-chart" height="140"></canvas></div>' : emptyState('Chưa có bài test nào', 'Chạy Network Test để có dữ liệu')}</div>
      <div class="card"><h2>Lịch sử đo tốc độ</h2>${pts.length ? `<div class="scroll"><table><thead><tr><th>Thời gian</th><th>Chế độ</th><th>Ping</th><th>Down</th><th>Up</th><th>Dùng</th></tr></thead><tbody>
      ${pts.map(t => `<tr><td class="mono">${esc(t.ts.slice(5, 16))}</td><td>${esc(t.mode)}${t.verified ? '' : ' <span class="pill warn">chưa xác minh</span>'}</td>
      <td>${Number(t.ping_ms).toFixed(0)} ms</td><td>${Number(t.download_mbps).toFixed(1)} Mbps</td><td>${Number(t.upload_mbps).toFixed(1)} Mbps</td><td>${gb(t.bytes_used)}</td></tr>`).join('')}
      </tbody></table></div>` : emptyState('Chưa có lịch sử đo tốc độ')}</div>`,
      after: () => {
        if (!pts.length || !window.Chart) return;
        const c = chartColors();
        trackChart(new Chart(document.getElementById('usage-chart'), { type: 'line', data: { labels: pts.map(p => p.ts.slice(5, 16)), datasets: [
          { label: 'Download Mbps', data: pts.map(p => p.download_mbps), borderColor: c.a, tension: .3 },
          { label: 'Upload Mbps', data: pts.map(p => p.upload_mbps), borderColor: c.b, tension: .3 }
        ] }, options: { responsive: true, plugins: { legend: { labels: { color: c.tick } } }, scales: { x: { ticks: { color: c.tick } }, y: { ticks: { color: c.tick } } } } }));
      } };
  }

  async function networkTest() {
    return { html: `<div class="card test-card">
      <div class="live-head"><h2>Network Test</h2><span class="pill" id="test-state">IDLE</span></div>
      <p class="sub">Đo tới endpoint của TikTunnel bằng dữ liệu thật. Không dùng số liệu ngẫu nhiên, không dùng tốc độ VPS thay cho thiết bị.</p>
      <div class="mode-row"><button class="mode active" data-mode="vpn">VPN (mặc định)</button><button class="mode" data-mode="direct">Direct</button></div>
      <p class="sub warn-note" id="mode-note">VPN: kết quả chỉ gắn nhãn VPN khi bạn đã bật Shadowrocket. Máy chủ không xác minh được trạng thái tunnel qua HTTP.</p>
      ${speedometerHtml('speedo', { state: 'IDLE' })}
      <div class="live-grid six">
        <div class="live-item"><span>Ping</span><b id="t-ping">—</b></div>
        <div class="live-item"><span>Jitter</span><b id="t-jitter">—</b></div>
        <div class="live-item"><span>Packet loss</span><b id="t-loss">—</b></div>
        <div class="live-item"><span>Download</span><b id="t-down">—</b></div>
        <div class="live-item"><span>Upload</span><b id="t-up">—</b></div>
        <div class="live-item"><span>Peak trong phiên</span><b id="t-peak">—</b></div>
        <div class="live-item"><span>Trung bình</span><b id="t-avg">—</b></div>
        <div class="live-item"><span>Đo lúc</span><b id="t-time">—</b></div>
        <div class="live-item"><span>Thời gian / Server</span><b id="t-meta">—</b></div>
      </div>
      <p class="sub">Realtime throughput, kết quả speed test và lịch sử là ba nguồn khác nhau; số ở đồng hồ này chỉ là kết quả bài đo hiện tại, không dùng làm tốc độ realtime.</p>
      <div class="chart-wrap"><canvas id="speed-chart" height="120"></canvas></div>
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
    if (start) start.disabled = !['IDLE', 'FAILED', 'COMPLETED', 'INTERRUPTED'].includes(s);
    if (stop) stop.disabled = !['PING_TEST', 'DOWNLOAD_TEST', 'UPLOAD_TEST', 'READY', 'MEASURING', 'PREPARING'].includes(s);
    if (again) again.disabled = s !== 'COMPLETED';
    const root = document.getElementById('speedo');
    if (root) root.dataset.state = s;
    const stateEl = document.getElementById('speedo-state');
    if (stateEl && !/Đang đo|Đang chuẩn bị/.test(stateEl.textContent)) {
      const map = { IDLE: 'Sẵn sàng đo', PREPARING: 'Đang chuẩn bị…', READY: 'Đã sẵn sàng',
        PING_TEST: 'Đang đo ping…', DOWNLOAD_TEST: 'Đang đo tải xuống…', UPLOAD_TEST: 'Đang đo tải lên…',
        COMPLETED: 'Đo hoàn tất', FAILED: 'Đo thất bại', INTERRUPTED: 'Đã dừng' };
      stateEl.textContent = map[s] || s;
    }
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
      speed.chart = trackChart(new Chart(document.getElementById('speed-chart'), { type: 'line', data: { labels: [], datasets: [
        { label: 'Download Mbps', data: [], borderColor: c.a, tension: .3, pointRadius: 0 },
        { label: 'Upload Mbps', data: [], borderColor: c.b, tension: .3, pointRadius: 0 }
      ] }, options: { responsive: true, animation: false, plugins: { legend: { labels: { color: c.tick } } }, scales: { x: { ticks: { color: c.tick } }, y: { ticks: { color: c.tick } } } } }));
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
    speed.peak = 0;
    setSpeedometer('speedo', { down: 0, up: 0, state: 'PREPARING', primary: 'down' });
    for (const id of ['t-ping', 't-jitter', 't-loss', 't-down', 't-up', 't-peak', 't-avg', 't-time', 't-meta']) {
      const el = document.getElementById(id); if (el) el.textContent = '—';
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
        speed.peak = Math.max(speed.peak || 0, down, up);
        setSpeedometer('speedo', { down, up, state: 'DOWNLOAD_TEST', primary: 'down', peak: speed.peak });
        document.getElementById('t-down').textContent = down.toFixed(1) + ' Mbps';
        document.getElementById('t-peak').textContent = (speed.peak || 0).toFixed(1) + ' Mbps';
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
        speed.peak = Math.max(speed.peak || 0, down, up);
        setSpeedometer('speedo', { down, up, state: 'UPLOAD_TEST', primary: 'up', peak: speed.peak });
        document.getElementById('t-up').textContent = up.toFixed(1) + ' Mbps';
        document.getElementById('t-peak').textContent = (speed.peak || 0).toFixed(1) + ' Mbps';
        pushChart(down, up);
      }
      if (signal.aborted) throw new Error('aborted');
      up = median(upRates);
      const duration = (performance.now() - started) / 1000;
      const avg = (Number(down || 0) + Number(up || 0)) / 2;
      document.getElementById('t-avg').textContent = avg.toFixed(1) + ' Mbps';
      document.getElementById('t-time').textContent = new Date().toLocaleTimeString('vi-VN', { hour12: false });
      document.getElementById('t-meta').textContent = duration.toFixed(1) + ' s / TikTunnel';
      setSpeedometer('speedo', { down, up, state: 'COMPLETED', primary: 'down', peak: speed.peak, average: avg });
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
      if (e.message !== 'aborted') {
        setTestState('FAILED');
        setSpeedometer('speedo', { down: 0, up: 0, state: 'FAILED', primary: 'down' });
        toast('Lỗi: ' + e.message);
      } else {
        setTestState('INTERRUPTED');
        setSpeedometer('speedo', { down: 0, up: 0, state: 'INTERRUPTED', primary: 'down' });
      }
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
      <p class="sub warn-note">Lưu ý: chế độ public hiện là VMess TCP (forwarder chặn WebSocket), nên path không mang device id — mục này sẽ trống cho kết nối TCP. Đây là giới hạn của hạ tầng, không phải dữ liệu giả.</p>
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
    const status = await api('/api/experimental/status').catch(() => ({ ok: false, enabled: false }));
    if (!status.enabled) {
      return { html: `<div class="page-head"><div><span class="page-eyebrow">Testing branch</span><h1>Experimental</h1>
        <p>Nhánh thử nghiệm VMess. Main không bị thay đổi.</p></div><span class="pill warn">Tắt</span></div>
        <div class="card">${emptyState('Experimental chưa bật', 'Admin có thể bật nhánh này trong tab Experimental của mình.')}</div>` };
    }
    try { importCacheExp = await api('/api/friend/import/experimental'); } catch (e) { importCacheExp = { ok: false, error: e.message }; }
    const i = importCacheExp || {};
    const ready = i.ok && i.ready;
    const cfg = i.config || {};
    return { html: `<div class="page-head"><div><span class="page-eyebrow">Testing branch</span><h1>Experimental</h1>
      <p>Nhánh thử nghiệm SNI/Host/TLS/WS/VMess. Main không bị thay đổi.</p></div>
      <span class="pill ${ready ? 'ok' : 'warn'}">${ready ? 'Sẵn sàng' : 'Chưa sẵn sàng'}</span></div>
      <div class="card"><h2>TikTunnel - Experimental</h2>
      <span class="pill warn">Testing</span>
      <p class="sub">Nhánh thử nghiệm SNI/Host/TLS/WS/VMess. Main không bị thay đổi.</p>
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
      <div class="row" style="margin-bottom:6px"><button class="ghost small" data-nav="Servers">Danh sách máy chủ</button><button class="ghost small" data-nav="Gaming">Gaming Servers</button><button class="ghost small" data-nav="Routing">Định tuyến</button></div>
      <p class="sub">Cấu hình được sinh từ server và tài khoản của bạn. Đổi server ở mục Máy chủ nếu cần.</p>
      ${i.ok ? `${!endpointOk ? `<div class="diag-item" style="border-color:var(--warn)"><div class="diag-head"><span class="pill warn">CẦN SỬA</span><b>${esc(ec.endpoint)}</b></div>
        <p>${esc(endpointReason)}</p>${ec.fix ? `<p class="sub">Cách sửa: ${esc(ec.fix)}</p>` : ''}
        <p class="sub">Chạy tab <b>Chẩn đoán</b> để xem chi tiết. URL sai sẽ khiến app báo “URL máy chủ gặp sự cố”.</p></div>` : ''}
      <div class="pill ${ready ? 'ok' : 'warn'}">${ready ? 'Sẵn sàng' : 'Endpoint chưa sẵn sàng'}</div>
      <p class="sub">Session đã xác thực · quota ${gb(i.remaining_bytes)} còn lại · server ${i.server_ready ? 'đang chạy' : 'không chạy'}.</p>
      <div class="row"><button id="one-tap" ${ready ? '' : 'disabled'}>Add to Shadowrocket</button>
      <button class="ghost" id="add-node" ${ready ? '' : 'disabled'}>Thêm 1 node</button></div>
      <p class="sub">Sẽ mở Shadowrocket và chờ bạn xác nhận thêm server. Chưa coi là thành công cho tới khi bạn xác nhận trong app.</p>
      <p class="sub warn-note">Bật VPN mà mất hết mạng: đặt <b>Route = Global</b>, <b>DNS = Remote DNS</b>, tắt IPv6, MTU 1380. Nếu vẫn lỗi, bấm <b>Add bằng IP</b> để tránh lỗi phân giải trên iPhone.</p>
      <div class="row">      <button class="ghost" id="copy-uri">Copy VMess URI</button>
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
        document.querySelectorAll('[data-nav]').forEach((b) => {
          b.onclick = () => { if (navigateTo) navigateTo(b.dataset.nav); };
        });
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
    const ep = d.vpn_server || {};
    const cards = d.servers.map((s, i) => {
      const role = s.server_role === 'gaming' ? 'Gaming Server' : 'Personal Server';
      const cfg = s.profile?.outbounds?.[0] || {};
      const stream = cfg.stream_settings || {};
      return `<div class="card"><div class="live-head"><div><span class="section-label">${esc(role)}</span>
        <h2>${esc(s.server_name || s.name)}</h2></div>
        <span class="pill ${s.ready ? 'ok' : 'warn'}">${s.ready ? 'Sẵn sàng' : 'Chưa sẵn sàng'}</span></div>
        <div class="subhead"><h2>VMess configuration</h2></div>
        <div class="live-grid">
          ${liveItem('Protocol', esc(String(s.protocol || 'VMess').toUpperCase()))}
          ${liveItem('Transport', esc(String(stream.network || ep.transport || '—').toUpperCase()))}
          ${liveItem('TLS', stream.tls ? 'on' : 'off')}
          ${liveItem('Kết nối', s.ready ? 'Cấu hình hợp lệ' : 'Chưa sẵn sàng')}
        </div>
        <div class="subhead"><h2>Transport information</h2></div>
        <div class="live-grid">
          ${liveItem('Endpoint', esc(ep.host || '—'))}
          ${liveItem('Port', esc(ep.port || '—'))}
          ${liveItem('Path', esc(stream.ws_settings?.path || '—'))}
          ${liveItem('Host header', esc(stream.ws_settings?.headers?.Host || '—'))}
        </div>
        <div class="subhead"><h2>Node details</h2></div>
        ${note((s.meta?.stability || s.meta?.honesty || s.meta?.auto || '').slice(0, 180))}
        ${note('CPU, RAM và lưu lượng không có số liệu đo riêng theo node; các chỉ số này chỉ có ở cấp máy chủ trong tab Giám sát.')}
        <div class="row" style="margin-top:12px">
          <button data-srv-add="${i}" ${s.link ? '' : 'disabled'}>Thêm ${esc(role)}</button>
          <button class="ghost" data-srv-profile="${i}" ${s.profile ? '' : 'disabled'}>Tải profile</button>
          <button class="ghost" data-srv-copy="${i}" ${s.uri ? '' : 'disabled'}>Copy VMess URI</button>
          ${s.link_ip ? `<button class="ghost" data-srv-ip="${i}">Dùng IP</button>` : ''}
        </div></div>`;
    }).join('');
    return { html: `${pageHead('Infrastructure', 'Quản lý máy chủ',
      'Hai node dùng chung UUID và endpoint; Gaming chỉ đổi cấu hình client. Không tạo server vật lý mới.',
      `<div class="row"><span class="pill ${ep.private_host ? 'bad' : 'ok'}">${ep.private_host ? 'Endpoint riêng' : 'Endpoint public'}</span><button class="ghost small" data-nav="Shadowrocket">Cấu hình Shadowrocket</button></div>`)}
      ${ec && !ec.ok ? `<div class="diag-item" data-status="WARNING"><div class="diag-head"><span class="pill warn">Endpoint</span><b>${esc(ec.endpoint)}</b></div><p>${esc(ec.reason)}</p>${note(ec.fix || '', 'sub')}</div>` : ''}
      ${banner(ep.private_host ? 'bad' : 'ok', 'server', ep.private_host ? 'Endpoint chưa ở dạng public' : 'VPN Core sẵn sàng',
        `${esc(ep.string || '—')} · ${esc(ep.client?.fallback_reason ? 'WS upgrade không dùng được, client chuyển sang TCP' : 'VMess ' + String(ep.transport || '—').toUpperCase())}`,
        `<span class="pill ${ep.ws_upgrade?.state === 'ok' ? 'ok' : 'warn'}">WS ${esc(ep.ws_upgrade?.state || 'unknown')}</span>`)}
      <div class="subhead"><h2>Server list</h2></div>
      ${cards}
      <div class="card"><div class="live-head"><h2>Khớp cài đặt</h2><span class="sub">iOS · dùng chung cấu hình server ở trên</span></div>
        ${note('Chọn server rồi chọn ứng dụng để xuất cấu hình thật. Không đổi UUID, host, port, network, TLS, path hay Host header.')}
        <p class="sub">Nguồn: VPN Core <span class="mono">${esc(ep.string || '—')}</span>${ep.private_host ? ' <span class="pill bad">endpoint localhost/LAN — client bên ngoài không dùng được</span>' : ''}</p>
        <label class="sub" for="match-server">Server cần xuất</label>
        <select id="match-server" style="margin-top:6px">${d.servers.map((s, i) => `<option value="${i}">${esc(s.server_name || s.name)}</option>`).join('')}</select>
        <details class="adv"><summary>Chỉnh SNI thủ công (nâng cao)</summary>
          ${note('Dán URL hoặc hostname. Chỉ phần hostname được dùng làm SNI; scheme, path, port và thông tin xác thực bị bỏ qua. Không gửi URL này đi đâu.')}
          <input id="match-sni" type="text" placeholder="https://vpn.example.com" autocomplete="off" spellcheck="false">
          ${note('Một số ứng dụng bỏ qua SNI nếu cấu hình gốc đang tắt TLS — giá trị TLS không bị thay đổi.')}</details>
        <div class="match-grid">
          <button class="ghost match-app" data-match="shadowrocket" type="button"><span class="app-icon sr">SR</span><span><b>Shadowrocket</b><small>Xuất share link, mở bằng shadowrocket://add/… hoặc copy/file.</small></span></button>
          <button class="ghost match-app" data-match="v2box" type="button"><span class="app-icon v2">V2</span><span><b>V2BOX</b><small>Xuất share link, mở bằng v2box://install-config?url=… hoặc copy/file.</small></span></button>
        </div>
        <div id="match-result" class="hint">Chưa có cấu hình nào được xuất.</div></div>
      <div class="card"><div class="live-head"><h2>Auto-Smart Node <span class="pill ok">sing-box</span></h2>
        <span class="pill ${d.smart?.ready ? 'ok' : 'warn'}">${d.smart?.ready ? 'Sẵn sàng' : 'Chưa sẵn sàng'}</span></div>
        ${note(d.smart?.meta?.auto || '')}${note(d.smart?.meta?.client_support || '')}
        ${d.smart?.ready ? `<div class="row" style="margin-top:12px"><button id="smart-dl">Tải Smart profile</button>
          <button class="ghost" id="smart-copy">Copy JSON</button></div>` : ''}</div>
      <div class="card"><h2>Cấu hình Shadowrocket quan trọng</h2>
        <ol class="steps"><li>Import node → mở node → <b>Route: Global</b> (không dùng Direct mặc định).</li>
        <li><b>DNS: Remote DNS</b> hoặc bật “Use Remote DNS”; tắt IPv6 nếu iPhone đang thử IPv6 trước.</li>
        <li>Đặt <b>MTU = 1380</b> trong Settings → General nếu web treo sau khi kết nối.</li>
        <li>Nếu bật VPN là mất hết mạng, thử nút <b>“Dùng IP”</b> — vẫn giữ Host header đúng.</li></ol>
        ${note(d.note || '')}</div>`,
      after: () => {
        document.querySelectorAll('[data-nav]').forEach((b) => {
          b.onclick = () => { if (navigateTo) navigateTo(b.dataset.nav); };
        });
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
      <div class="chart-wrap"><canvas id="game-ping-chart" height="140"></canvas></div>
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
    return { html: `<div class="page-head"><div><span class="page-eyebrow">Settings</span><h1>Cài đặt tài khoản</h1>
      <p>Thay đổi có hiệu lực ngay trên API; cấu hình VMess chỉ thay đổi sau khi client lấy cấu hình mới.</p></div></div>
      <div class="section-grid">
      <div class="card"><h2>${icon('key')} Account</h2>
      <form id="pw-form"><label>Đổi mật khẩu đăng nhập (tối thiểu 8 ký tự)</label>
      <input id="newpw" type="password" minlength="8" required><button style="margin-top:12px" type="submit">Cập nhật mật khẩu</button></form></div>
      <div class="card"><h2>${icon('shield')} Xác thực 2 bước <span class="pill ${mfaStatus.enabled ? 'ok' : 'warn'}">${mfaStatus.enabled ? 'ON' : 'OFF'}</span></h2>
      ${mfaSettingsHtml(mfaStatus.enabled)}</div></div>
      <div class="card"><h2>${icon('cpu')} Thiết bị</h2>
      <p class="sub">Device ID của trình duyệt này:</p><p class="mono">${esc(dev)}</p></div>
      <div class="card"><h2>${icon('alert')} Danger zone</h2>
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

  async function networkMap() {
    const [servers, status] = await Promise.all([
      api(`/api/friend/servers?device=${encodeURIComponent(dev)}`),
      api('/api/vpn/status').catch(() => ({}))
    ]);
    const ep = servers.vpn_server || {};
    const client = ep.client || {};
    const tls = ep.tls === true;
    const node = (id, title, subtitle, metric, state, glyph) => `<div class="node" data-state="${state}">
      <div class="node-head"><span class="node-title">${icon(glyph)}${esc(title)}</span><span class="pill ${state === 'ok' ? 'ok' : state === 'bad' ? 'bad' : 'warn'}">${state === 'ok' ? 'online' : state === 'bad' ? 'offline' : 'unknown'}</span></div>
      <div class="node-body"><span>${esc(subtitle)}</span><b>${esc(metric)}</b></div></div>`;
    const healthy = status.server_ready && !ep.private_host;
    return { html: `${pageHead('Network topology', 'Sơ đồ kết nối',
      'Chỉ hiển thị trạng thái được máy chủ xác nhận. Không có nút hoặc đường kết nối giả.',
      `<span class="pill info">${esc(String(ep.transport || '—').toUpperCase())} · VMess</span>`)}
      ${banner(healthy ? 'ok' : 'warn', 'network', healthy ? 'Đường đi VPN đã được xác nhận' : 'Một số nút chưa xác nhận',
        `${esc(ep.host || 'chưa cấu hình')}:${esc(ep.port || '—')} · lưu lượng quan sát gần nhất ${esc(status.last_traffic_at || 'chưa có mẫu')}`)}
      <div class="card"><div class="subhead"><h2>Network topology</h2></div><div class="topology">
        ${node('device', 'Thiết bị', 'Client VPN trên thiết bị này', status.tunnel_active ? 'tunnel mở' : 'chưa có traffic', status.tunnel_active ? 'ok' : 'warn', 'cpu')}
        ${node('edge', 'Public endpoint', ep.private_host ? 'Host riêng/LAN' : (ep.host || 'chưa cấu hình'), String(ep.port || '—'), ep.private_host ? 'bad' : ep.host ? 'ok' : 'warn', 'globe')}
        ${node('core', 'VPN Core', 'sing-box · inbound VMess', status.server_ready ? 'đang chạy' : 'không phản hồi', status.server_ready ? 'ok' : 'bad', 'server')}
        <div class="node-link">${icon('arrow')} client → endpoint → VMess inbound → direct</div>
      </div><div class="subhead"><h2>Connection status</h2></div><div class="flow-list">
        <div class="flow-item"><span><b>Transport</b><small>${esc(String(ep.transport || '—'))}${client?.fallback_reason ? ' · fallback TCP' : ''}</small></span>
          <span class="flow-dir">${tls ? 'TLS on' : 'TLS off'}</span>
          <span><b>WebSocket path</b><small>${esc(client?.path || ep.path || '—')}</small></span></div>
        <div class="flow-item"><span><b>WS upgrade</b><small>Đo từ public endpoint</small></span>
          <span class="flow-dir">${esc(ep.ws_upgrade?.state || 'unknown')}</span>
          <span><b>Lưu lượng quan sát</b><small>${esc(status.last_traffic_at || 'chưa có mẫu')}</small></span></div>
      </div></div>${networkPathHtml('friend-network-path')}`,
      after: () => bindNetworkPath('friend-network-path') };
  }

  async function trafficAnalytics() {
    const [summary, history] = await Promise.all([
      api('/api/friend/usage/summary?days=30'),
      api('/api/friend/usage')
    ]);
    const t = summary.totals || { up: 0, down: 0, overhead: 0, total: 0 };
    const daily = [...(summary.daily || [])].reverse();
    const peak = daily.reduce((m, x) => Math.max(m, Number(x.up || 0) + Number(x.down || 0)), 0);
    const max = Math.max(1, peak);
    const rows = (summary.by_source || []).map(x => `<tr><td class="mono">${esc(x.source)}</td><td>${gb(x.up)}</td><td>${gb(x.down)}</td><td>${gb(x.overhead || 0)}</td></tr>`).join('');
    return { html: `${pageHead('Traffic analytics', 'Phân tích lưu lượng',
      'Số liệu từ bộ đếm của máy chủ. Đơn vị GB thập phân (1 GB = 10⁹ byte), cùng cách tính với hạn mức.',
      `<span class="pill neutral">30 ngày gần nhất</span>`)}
      <div class="metric-grid">
        <div class="metric"><span class="metric-label">${icon('download')}Download</span><b class="metric-value">${gb(t.down)}</b><span class="metric-foot">Tổng đã tải về</span></div>
        <div class="metric"><span class="metric-label">${icon('upload')}Upload</span><b class="metric-value">${gb(t.up)}</b><span class="metric-foot">Tổng đã gửi lên</span></div>
        <div class="metric"><span class="metric-label">${icon('activity')}Peak / ngày</span><b class="metric-value">${gb(peak)}</b><span class="metric-foot">Ngày cao nhất trong kỳ</span></div>
        <div class="metric"><span class="metric-label">${icon('server')}Overhead</span><b class="metric-value">${gb(t.overhead)}</b><span class="metric-foot">Header VMess, không tính quota</span></div>
      </div>
      <div class="card"><div class="panel-head"><div><h2>Timeline theo ngày</h2><p class="sub">${daily.length} ngày có dữ liệu · đỉnh ${gb(peak)}</p></div>
        <div class="chart-legend"><span><i class="legend-dot" style="background:var(--chart-a)"></i>Download</span><span><i class="legend-dot" style="background:var(--chart-b)"></i>Upload</span></div></div>
        ${daily.length ? `<div class="chart-wrap"><canvas id="friend-daily-chart" height="150"></canvas></div>
          <div class="timeline">${daily.map(x => `<div class="timeline-item"><time>${esc(x.bucket)}</time>
          <div class="progress"><div class="progress-fill" style="width:${Math.round((Number(x.up||0)+Number(x.down||0))/max*100)}%"></div></div>
          <span>${gb(Number(x.up||0)+Number(x.down||0))}</span></div>`).join('')}</div>` : emptyState('Chưa có lưu lượng trong kỳ')}</div>
      <div class="card"><h2>Lưu lượng theo nguồn</h2><div class="table-wrap"><table><thead><tr><th>Nguồn</th><th>Upload</th><th>Download</th><th>Overhead</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="4">Chưa có bản ghi.</td></tr>'}</tbody></table></div>
        ${note(`${summary.scope || 'Số liệu đo trên máy chủ'} · ${history.history?.length || 0} bản ghi chi tiết.`)}</div>`,
      after: () => {
        if (!daily.length || !window.Chart) return;
        const c = chartColors();
        trackChart(new Chart(document.getElementById('friend-daily-chart'), {
          type: 'bar',
          data: { labels: daily.map(x => x.bucket), datasets: [
            { label: 'Download', data: daily.map(x => Number(x.down || 0) / 1e9), backgroundColor: c.a + 'cc', borderRadius: 4 },
            { label: 'Upload', data: daily.map(x => Number(x.up || 0) / 1e9), backgroundColor: c.b + 'cc', borderRadius: 4 }
          ] },
          options: { responsive: true, maintainAspectRatio: false, animation: false,
            plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${ctx.parsed.y.toFixed(2)} GB` } } },
            scales: { x: { stacked: true, grid: { display: false }, ticks: { color: c.tick, maxTicksLimit: 10 } },
              y: { stacked: true, beginAtZero: true, grid: { color: c.grid }, ticks: { color: c.tick, callback: v => v + ' GB' } } } }
        }));
      } };
  }

  const friendBuilders = { 'Overview': overview, 'Connection': connection, 'Data Usage': dataUsage, 'Routing': routing, 'Servers': servers, 'Gaming': gaming,
    'Network Test': networkTest, 'Diagnostics': diagnosticsTab, 'Devices': devices, 'Research': researchTab,
    'Shadowrocket': shadowrocket, 'Experimental': experimental, 'Settings': settings,
    'Network Map': networkMap, 'Traffic Analytics': trafficAnalytics };
  mount('Account', friendBuilders, 'Overview');
}

async function adminView() {
  async function overview() {
    const [ov, lat, mon, vpn, notif] = await Promise.all([
      api('/api/admin/overview'), api('/api/monitor/latency'), api('/api/monitor/server'),
      api('/api/admin/vpn/status').catch(() => ({})), api('/api/notifications?limit=5').catch(() => ({ items: [] }))
    ]);
    const services = [
      { name: 'sing-box', up: !!vpn.vpn_core?.sing_box },
      { name: 'port-mux', up: !!vpn.vpn_core?.port_mux },
      { name: 'control API', up: !!mon.ts }
    ];
    const online = services.filter(s => s.up).length;
    const offline = services.length - online;
    const totals = mon.observed_total_bytes || { up: 0, down: 0 };
    const alerts = Array.isArray(ov.notifications) ? ov.notifications : [];
    const state = offline ? 'bad' : (Number(lat.packet_loss_pct || 0) > 0 ? 'warn' : 'ok');
    const stateLabel = offline ? `${offline} dịch vụ dừng` : 'Tất cả dịch vụ phản hồi';
    return { html: `${pageHead('Overview', 'Hạ tầng VPN',
      'Tình trạng dịch vụ, lưu lượng và độ trễ được đo trực tiếp từ VPN Core trên VPS này.',
      `<span class="pill ${offline ? 'bad' : 'ok'}">${online}/${services.length} dịch vụ hoạt động</span>`)}
      ${banner(state, state === 'bad' ? 'alert' : 'pulse', stateLabel,
        `${esc(ov.public_endpoint || '—')} · chế độ ${esc(String(ov.mode || '—').toUpperCase())} · ${esc(services.map(s => s.name).join(' / '))}`,
        `<span class="pill neutral">API ${esc(mon.api_latency_ms ?? '—')} ms</span><span class="pill neutral">${esc(mon.open_connections ?? 0)} sessions</span>`)}
      <div class="metric-grid">
        ${metricCard('server', 'Tổng dịch vụ', services.length, 'sing-box · port-mux · control API', 'accent')}
        ${metricCard('check', 'Online', online, 'Đang phản hồi', 'ok')}
        ${metricCard('alert', 'Offline', offline, offline ? 'Cần kiểm tra dịch vụ' : 'Không có dịch vụ dừng', offline ? 'bad' : '')}
        ${metricCard('users', 'Người dùng', esc(ov.accounts?.friends ?? 0), `Tối đa ${ov.accounts?.max_friends ?? '—'} · ${ov.vpn_users ?? 0} VPN active`)}
        ${metricCard('cpu', 'CPU', esc(ov.server?.cpu_pct ?? '—') + '%', 'Máy chủ')}
        ${metricCard('activity', 'RAM', ((Number(ov.server?.ram_used_kb || 0) / 1048576).toFixed(2)) + ' GB', 'Bộ nhớ đã dùng')}
      </div>
      <div class="card chart-card"><div class="panel-head"><div><h2>Lưu lượng trực tiếp</h2>
        <p class="sub">Tổng byte thực đo trên VPN interface, lấy theo chu kỳ streams.</p></div>
        <div class="chart-legend"><span><i class="legend-dot" style="background:var(--chart-a)"></i>Download</span><span><i class="legend-dot" style="background:var(--chart-b)"></i>Upload</span></div></div>
        <div class="live-grid six">
          <div class="live-item"><span>Total download</span><b id="admin-down-total">${gb(totals.down)}</b></div>
          <div class="live-item"><span>Total upload</span><b id="admin-up-total">${gb(totals.up)}</b></div>
          ${liveItem('Open sessions', esc(mon.open_connections ?? 0))}${liveItem('WS active', esc(mon.ws?.active_connections ?? 0))}
          ${liveItem('Mode', esc(String(ov.mode || '—').toUpperCase()))}${liveItem('Endpoint', esc(ov.public_endpoint || '—'))}
        </div>
        <div class="chart-wrap"><canvas id="admin-speed-chart" height="140"></canvas></div>
        <p class="sub">Tốc độ suy từ phần tăng của tổng byte giữa hai mẫu; đóng kết nối không làm số liệu tụt lại.</p></div>
      <div class="section-grid">
        <div class="card"><h2>Sức khỏe mạng</h2>
          <div class="live-grid">${liveItem('Current', `${esc(lat.current)} ms`)}${liveItem('Average', `${esc(lat.average)} ms`)}
            ${liveItem('Peak', `${esc(lat.peak)} ms`)}${liveItem('Jitter', `${esc(lat.jitter)} ms`)}
            ${liveItem('Packet loss', `${esc(lat.packet_loss_pct)}%`)}${liveItem('Target', esc(lat.target))}</div>
          ${note(lat.note || '')}</div>
        <div class="card"><h2>Hoạt động gần đây</h2>
          ${(notif.items || []).length ? `<div class="timeline">${notif.items.slice(0, 5).map(x => `<div class="timeline-item"><time>${esc(String(x.ts || '').slice(5, 16))}</time>
            <span>${esc(x.title)}</span><span class="sub">${esc(x.type)}</span></div>`).join('')}</div>` : emptyState('Chưa có hoạt động gần đây')}
          ${alerts.length ? `<div class="subhead"><h2>Cảnh báo hệ thống</h2></div>
            <div class="diag-list">${alerts.slice(0, 3).map(a => `<div class="diag-item" data-status="WARNING"><p>${esc(a)}</p></div>`).join('')}</div>` : ''}
        </div>
      </div>`, after: () => {
        const c = chartColors();
        const chart = liveChart('admin-speed-chart', [
          { label: 'Download', color: c.a }, { label: 'Upload', color: c.b }
        ]);
        let lastDown = Number(totals.down || 0);
        let lastUp = Number(totals.up || 0);
        const apply = (d, fallback, intervalMs, ts) => {
          const s = fallback ? d : d.server;
          if (!s) return;
          const totalsNow = s.observed_total_bytes || {};
          const secs = Math.max(0.1, Number(intervalMs || 2000) / 1000);
          const down = Math.max(0, (Number(totalsNow.down || 0) - lastDown) * 8 / secs / 1e6);
          const up = Math.max(0, (Number(totalsNow.up || 0) - lastUp) * 8 / secs / 1e6);
          lastDown = Number(totalsNow.down || 0); lastUp = Number(totalsNow.up || 0);
          const fill = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
          fill('admin-down-total', gb(totalsNow.down));
          fill('admin-up-total', gb(totalsNow.up));
          pushLiveChart(chart, [down, up], 45, ts ? fmtClock(ts) : '');
        };
        panelCleanup = streamOrFallback('/api/admin/stream', apply, 2000, '/api/monitor/server');
      } };
  }
  async function users() {
    const us = await api('/api/admin/users');
    const rows = us.users.map(u => `<tr><td><b>${esc(u.display_name)}</b><br><span class="mono">${esc(u.username)}</span></td>
      <td>${u.enabled ? '<span class="pill ok">enabled</span>' : '<span class="pill bad">disabled</span>'}${u.exhausted ? '<span class="pill warn">exhausted</span>' : ''}</td>
      <td>${Number(u.quota_bytes) > 0 ? gb(u.quota_bytes) : '∞'}<br><span class="sub">dùng ${gb(u.used_upload + u.used_download)}</span></td>
      <td>${secret(u.uuid)}</td><td><div class="actions">
      <button class="small ghost" data-copy="uri" data-id="${u.id}">Copy VMess</button>
      <button class="small ghost" data-copy="sub" data-id="${u.id}">Copy Sub</button>
      <button class="small ghost" data-export="${u.id}">Export</button>
      <button class="small ghost" data-act="disable" data-id="${u.id}">Disable</button>
      <button class="small ghost" data-act="enable" data-id="${u.id}">Enable</button>
      <button class="small ghost" data-revoke="${u.id}">Revoke</button>
      <button class="small danger" data-del="${u.id}">Xoá vĩnh viễn</button></div></td></tr>`).join('');
    const enabled = us.users.filter(u => u.enabled && !u.exhausted).length;
    return { html: `${pageHead('Access control', 'Quản lý tài khoản',
      'Mặc định tài khoản mới là không giới hạn (0 GB). UUID là credential VMess và được ẩn cho đến khi bạn chủ động hiện.',
      `<button class="softer small" id="all-unlimited">${icon('infinity')}Đặt tất cả ∞</button>`)}
      <div class="metric-grid">
        ${metricCard('users', 'Tổng tài khoản', us.users.length, 'Đã đăng ký trên hệ thống', 'accent')}
        ${metricCard('check', 'Đang hoạt động', enabled, 'Không bị khoá và chưa hết hạn', 'ok')}
        ${metricCard('lock', 'Bị khoá', us.users.length - enabled, 'Disabled hoặc exhausted', us.users.length - enabled ? 'warn' : '')}
        ${metricCard('key', 'Có UUID VMess', us.users.filter(u => u.uuid).length, 'Credential đã được tạo')}
      </div>
      <div class="card"><div class="panel-head"><div><h2>User list</h2><p class="sub">Bấm vào UUID đã che để hiện giá trị đầy đủ.</p></div>
        <div class="toolbar" style="margin:0"><label class="search" for="user-search">${icon('search')}<input id="user-search" type="search" placeholder="Tìm tên 또는 username" autocomplete="off" aria-label="Tìm tài khoản"></label>
        <span class="sub" id="user-count">${us.users.length} tài khoản</span></div></div>
      <div class="table-wrap"><table><thead><tr><th>User</th><th>Status</th><th>Quota</th><th>UUID</th><th>Actions</th></tr></thead><tbody id="user-rows">
      ${rows || '<tr><td colspan="5">Chưa có tài khoản.</td></tr>'}</tbody></table></div>
      <div class="pager"><span id="user-page-info">1–${us.users.length} / ${us.users.length}</span>
        <div class="row"><button class="ghost small" id="user-prev" aria-label="Trang trước">Trước</button>
        <button class="ghost small" id="user-next" aria-label="Trang sau">Sau</button></div></div></div>
      <div class="card"><h2>Tạo tài khoản</h2><form id="create"><div class="row">
      <div style="flex:1;min-width:130px"><label>Username</label><input id="nu" required></div>
      <div style="flex:1;min-width:130px"><label>Display name</label><input id="nd" required></div>
      <div style="flex:1;min-width:100px"><label>Quota (GB)</label><input id="nq" type="number" min="0" step="any" value="0">
      <span class="hint">0 = không giới hạn</span></div></div>
      <label>Password (≥8)</label><input id="np" type="password" minlength="8" required>
      <button style="margin-top:12px" type="submit">Create account</button></form></div>`,
      after: () => {
        document.querySelectorAll('[data-secret]').forEach(el => {
          el.title = 'Bấm để hiện/ẩn UUID';
          el.style.cursor = 'pointer';
          el.onclick = () => { el.textContent = el.textContent === el.dataset.full ? el.dataset.mask : el.dataset.full; };
        });
        const pageSize = 20;
        let page = 1;
        const allRows = [...document.querySelectorAll('#user-rows tr')];
        const applyFilters = () => {
          const q = (document.getElementById('user-search')?.value || '').trim().toLowerCase();
          const hits = allRows.filter(tr => !q || tr.textContent.toLowerCase().includes(q));
          const pages = Math.max(1, Math.ceil(hits.length / pageSize));
          page = Math.min(page, pages);
          const from = (page - 1) * pageSize;
          allRows.forEach(tr => { tr.hidden = true; });
          hits.slice(from, from + pageSize).forEach(tr => { tr.hidden = false; });
          const count = document.getElementById('user-count');
          if (count) count.textContent = `${hits.length} / ${us.users.length} tài khoản`;
          const info = document.getElementById('user-page-info');
          if (info) info.textContent = hits.length ? `${from + 1}–${Math.min(from + pageSize, hits.length)} / ${hits.length}` : '0 / 0';
          const prev = document.getElementById('user-prev');
          const next = document.getElementById('user-next');
          if (prev) prev.disabled = page <= 1;
          if (next) next.disabled = page >= pages;
        };
        applyFilters();
        const prev = document.getElementById('user-prev');
        const next = document.getElementById('user-next');
        if (prev) prev.onclick = () => { page--; applyFilters(); };
        if (next) next.onclick = () => { page++; applyFilters(); };
        const search = document.getElementById('user-search');
        if (search) {
          let searchTimer = null;
          search.oninput = () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => { page = 1; applyFilters(); }, 180);
          };
        }
        document.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => {
          const u = us.users.find(x => x.id === Number(b.dataset.id));
          copy(b.dataset.copy === 'sub' ? `${location.origin}/api/sub/${u.subscription_token}` : (u.vmess_uri || ''));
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
  async function liveUsers() {
    const state = { query: '', status: 'all', page: 1, includePrivileged: false };
    const params = () => {
      const p = new URLSearchParams({ q: state.query, status: state.status, page: String(state.page), page_size: '20' });
      if (state.includePrivileged) p.set('include_privileged', '1');
      return p;
    };
    const initial = await api(`/api/admin/live-users?${params()}`);
    const statusLabels = { online: 'Online', idle: 'Idle', offline: 'Offline', unknown: 'Unknown' };
    const age = (seconds) => {
      if (seconds === null || seconds === undefined || !Number.isFinite(Number(seconds))) return '—';
      const total = Math.max(0, Math.floor(Number(seconds)));
      const hours = Math.floor(total / 3600);
      const minutes = Math.floor((total % 3600) / 60);
      return hours ? `${hours} giờ ${minutes} phút` : `${minutes} phút`;
    };
    const rowHtml = (user) => {
      const status = ['online', 'idle', 'offline', 'unknown'].includes(user.status) ? user.status : 'unknown';
      const display = user.display_name || (user.privileged ? 'Administrator' : user.username) || '—';
      const bytes = user.privileged ? 'Không hiển thị' : `${gb(user.session_bytes?.up || 0)} up · ${gb(user.session_bytes?.down || 0)} down`;
      const sessions = user.privileged ? '—' : `${Number(user.active_sessions || 0)} phiên · ${Number(user.active_tunnels || 0)} tunnel`;
      const server = user.server || (user.server_note ? 'Chưa có dữ liệu server' : '—');
      const connected = user.connected_at ? new Date(user.connected_at).toLocaleString('vi-VN') : '—';
      const lastTraffic = user.last_traffic_at ? new Date(user.last_traffic_at).toLocaleString('vi-VN') : 'Chưa ghi nhận';
      return `<tr><td><b>${esc(display)}</b><br><span class="sub">${esc(user.username || 'Thông tin ẩn')} · ${esc(user.account_type || '—')}</span></td>
        <td><span class="status-badge" data-status="${status}"><i class="live-dot ${status}"></i>${statusLabels[status]}</span></td>
        <td>${esc(user.role || 'Friend')}<br><span class="sub">${esc(sessions)}</span></td>
        <td>${esc(connected)}<br><span class="sub">Hoạt động ${age(user.uptime_seconds)}</span></td>
        <td>${esc(bytes)}<br><span class="sub">Traffic gần nhất: ${esc(lastTraffic)}</span></td>
        <td>${esc(server)}</td></tr>`;
    };
    const countHtml = (data) => Object.entries(data.counts || {}).map(([key, value]) =>
      `<div class="live-stat"><span><i class="live-dot ${key}"></i>${key === 'all' ? 'Tất cả' : statusLabels[key] || key}</span><b>${Number(value || 0)}</b></div>`).join('');
    return { html: `${pageHead('Access control', 'Người dùng trực tuyến',
      'Trạng thái dựa trên heartbeat, session VPN và traffic quan sát được; đăng nhập trước đó không được xem là online.',
      `<span class="live-updated"><i class="live-dot"></i><span id="live-users-updated">Cập nhật ${esc(new Date(initial.updated_at).toLocaleTimeString('vi-VN'))}</span></span>`)}
      <div class="live-cards" id="live-user-counts">${countHtml(initial)}</div>
      <div class="card"><div class="toolbar">
        <label class="search" for="live-user-search">${icon('search')}<input id="live-user-search" type="search" autocomplete="off" placeholder="Tìm tài khoản" aria-label="Tìm tài khoản đang hoạt động"></label>
        <label class="filter-label" for="live-user-status">Trạng thái</label><select id="live-user-status">
          <option value="all">Tất cả trạng thái</option><option value="online">Online</option><option value="idle">Idle</option><option value="offline">Offline</option><option value="unknown">Unknown</option>
        </select>
        <label class="check"><input type="checkbox" id="live-user-privileged"> Hiện nhãn tài khoản đặc quyền</label>
        <button class="ghost small" id="live-user-refresh" aria-label="Làm mới danh sách">${icon('refresh')}Làm mới</button>
      </div>
      <div class="table-wrap"><table><thead><tr><th>Tài khoản</th><th>Trạng thái</th><th>Vai trò / phiên</th><th>Kết nối</th><th>Dữ liệu phiên</th><th>Server</th></tr></thead>
        <tbody id="live-user-rows">${initial.users.map(rowHtml).join('') || '<tr><td colspan="6">Chưa có tài khoản phù hợp.</td></tr>'}</tbody></table></div>
      <div class="pager"><span id="live-user-page">${initial.total ? `${(initial.page - 1) * initial.page_size + 1}–${Math.min(initial.page * initial.page_size, initial.total)} / ${initial.total}` : '0 / 0'}</span>
        <div class="row"><button class="ghost small" id="live-user-prev" aria-label="Trang trước">Trước</button><button class="ghost small" id="live-user-next" aria-label="Trang sau">Sau</button></div></div>
      <p class="sub">Email, token, UUID và thông tin xác thực không được trả trong danh sách này. Server theo từng phiên chưa được backend ghi nhận thì hiển thị chưa có dữ liệu.</p></div>`,
      after: () => {
        const search = document.getElementById('live-user-search');
        const filter = document.getElementById('live-user-status');
        const privileged = document.getElementById('live-user-privileged');
        const prev = document.getElementById('live-user-prev');
        const next = document.getElementById('live-user-next');
        let timer = null;
        let poll = null;
        let busy = false;
        const paint = (data) => {
          const rows = document.getElementById('live-user-rows');
          if (!rows) return;
          rows.innerHTML = data.users.map(rowHtml).join('') || '<tr><td colspan="6">Chưa có tài khoản phù hợp.</td></tr>';
          const counts = document.getElementById('live-user-counts');
          if (counts) counts.innerHTML = countHtml(data);
          const page = document.getElementById('live-user-page');
          if (page) page.textContent = data.total ? `${(data.page - 1) * data.page_size + 1}–${Math.min(data.page * data.page_size, data.total)} / ${data.total}` : '0 / 0';
          if (prev) prev.disabled = data.page <= 1;
          if (next) next.disabled = data.page >= data.pages;
          const updated = document.getElementById('live-users-updated');
          if (updated) updated.textContent = `Cập nhật ${new Date(data.updated_at).toLocaleTimeString('vi-VN')}`;
        };
        const load = async () => {
          if (busy || !document.getElementById('live-user-rows')) return;
          busy = true;
          try { paint(await api(`/api/admin/live-users?${params()}`)); }
          catch (error) { toast(`Không thể cập nhật danh sách: ${error.message}`); }
          finally { busy = false; }
        };
        search.oninput = () => {
          state.query = search.value.trim(); state.page = 1;
          clearTimeout(timer); timer = setTimeout(load, 300);
        };
        filter.onchange = () => { state.status = filter.value; state.page = 1; load(); };
        privileged.onchange = () => { state.includePrivileged = privileged.checked; state.page = 1; load(); };
        document.getElementById('live-user-refresh').onclick = load;
        prev.onclick = () => { if (state.page > 1) { state.page--; load(); } };
        next.onclick = () => { state.page++; load(); };
        prev.disabled = initial.page <= 1;
        next.disabled = initial.page >= initial.pages;
        poll = setInterval(load, 15000);
        panelCleanup = () => { clearTimeout(timer); clearInterval(poll); };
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
    const lines = (d.lines || []).slice().reverse();
    return { html: `<div class="page-head"><div><span class="page-eyebrow">Connection log</span><h1>Destination log</h1>
      <p>${esc(d.note || 'Đích kết nối được ghi từ port-mux.')}</p></div>
      <span class="pill ${d.enabled ? 'ok' : 'warn'}">${d.enabled ? 'logging on' : 'logging off'}</span></div>
      <div class="card"><div class="panel-head"><h2>Dòng log gần nhất</h2><span class="sub">${lines.length} bản ghi</span></div>
      ${lines.length ? `<div class="timeline">${lines.map(l => `<div class="log-line">${esc(l)}</div>`).join('')}</div>`
        : emptyState('Chưa có kết nối VMess nào được ghi nhận')}</div>`, after: null };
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
        ${vpn.dev_controls === true && vpn.public_endpoint?.private_host
          ? `<p class="sub">Chế độ development/private endpoint: thao tác điều khiển chỉ gọi các script cục bộ đã allowlist; không đụng SSH, firewall hay cấu hình mạng.</p>
            <div class="row" style="margin-top:10px"><button class="small" data-vpn-action="status">Trạng thái</button>
              <button class="ghost small" data-vpn-action="health">Health</button>
              <button class="ghost small" data-vpn-action="start">Start</button>
              <button class="ghost small" data-vpn-action="stop">Stop</button>
              <button class="ghost small" data-vpn-action="restart">Restart</button></div>
            <pre id="vpn-action-result" class="mono" style="white-space:pre-wrap;margin-top:10px">Chưa có thao tác.</pre>`
          : `<p class="sub">Production dùng public cloud endpoint. Trang này chỉ giám sát trạng thái; thao tác vòng đời server cần thực hiện qua control plane hạ tầng, không khởi chạy VPN core từ giao diện website.</p>`}</div>
      <div class="card chart-card"><div class="live-head"><h2>Tín hiệu tốc độ máy chủ</h2><span class="sub" id="mon-updated">Cập nhật —</span>
        <div class="chart-legend"><span><i class="legend-dot" style="background:var(--chart-a)"></i>Download</span><span><i class="legend-dot" style="background:var(--chart-b)"></i>Upload</span></div></div>
      <div class="chart-wrap"><canvas id="monitor-speed-chart" height="140"></canvas></div>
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
        const mc = chartColors();
        const chart = liveChart('monitor-speed-chart', [
          { label: 'Download', color: mc.a }, { label: 'Upload', color: mc.b }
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
    const events = s.events || [];
    const failed = events.filter(e => /fail|denied|lock|invalid|reject/i.test(String(e.action))).length;
    return { html: `${pageHead('Security', 'Sự kiện bảo mật',
      'Sự kiện được ghi từ API. Thất bại xác thực chỉ là dữ liệu; không tự kết luận là tấn công khi chưa có bằng chứng.',
      `<span class="pill ${failed ? 'warn' : 'ok'}">${failed} thất bại</span>`)}
      ${banner(failed ? 'warn' : 'ok', 'shield', failed ? `${failed} sự kiện thất bại được ghi nhận` : 'Không có sự kiện thất bại',
        `Tổng ${events.length} sự kiện gần nhất từ API · CSRF ${s.policy.csrf ? 'bật' : 'tắt'}`)}
      <div class="metric-grid">
        ${metricCard('lock', 'Password policy', esc(s.policy.password), 'Chính sách mật khẩu')}
        ${metricCard('clock', 'Session', esc(s.policy.session), 'Thời hạn phiên')}
        ${metricCard('shield', 'CSRF', s.policy.csrf ? 'on' : 'off', 'Bảo vệ write', s.policy.csrf ? 'ok' : 'warn')}
        ${metricCard('alert', 'Login lockout', esc(s.policy.login_lockout), 'Khóa sau nhiều lần sai', failed ? 'warn' : '')}
      </div>
      <div class="card"><div class="panel-head"><div><h2>Lịch sử sự kiện</h2><p class="sub">${events.length} bản ghi gần nhất</p></div>
        <span class="pill neutral">Audit trail</span></div>
      ${tableScroll(['Time', 'Actor', 'Action', 'Target', 'IP'],
        events.length ? events.map(e => `<tr><td class="mono">${esc(e.ts.slice(5, 19))}</td><td>${esc(e.actor)}</td><td>${esc(e.action)}</td><td>${esc(e.target)}</td><td class="mono">${esc(e.ip)}</td></tr>`).join('') : null,
        'Chưa có sự kiện bảo mật')}</div>` };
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
        <div class="row"><div style="flex:1"><label>Protocol</label><div class="pill info" style="margin-top:4px">VMess</div></div>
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
              protocol: 'vmess',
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
    const [mfaStatus, transport, ov, mon] = await Promise.all([
      api('/api/mfa/status').catch(() => ({ enabled: false })),
      api('/api/transport').catch(() => ({})),
      api('/api/admin/overview').catch(() => ({})),
      api('/api/monitor/server').catch(() => ({}))
    ]);
    const rows = (label, value) => `<div class="timeline-item"><span>${esc(label)}</span><span class="mono" style="grid-column:2/-1">${esc(value ?? '—')}</span></div>`;
    return { html: `<div class="page-head"><div><span class="page-eyebrow">System settings</span><h1>Cài đặt hệ thống</h1>
      <p>Các trường hiển thị là giá trị đang có hiệu lực từ API. Muốn đổi ENV, chỉnh file ENV trên VPS và khởi động lại dịch vụ.</p></div>
      <span class="pill info">VMess only</span></div>
      <div class="section-grid">
        <div class="card"><h2>${icon('lock')} General & API</h2>
          <form id="adminpw"><label>Đổi mật khẩu admin</label>
          <input id="apw" type="password" minlength="8" required><button style="margin-top:12px" type="submit">Cập nhật</button></form>
          <p class="sub">Secrets được nạp từ .env lúc khởi động, không lưu trong source.</p></div>
        <div class="card"><h2>${icon('shield')} Xác thực 2 bước <span class="pill ${mfaStatus.enabled ? 'ok' : 'warn'}">${mfaStatus.enabled ? 'ON' : 'OFF'}</span></h2>
          ${mfaSettingsHtml(mfaStatus.enabled)}</div>
      </div>
      <div class="card"><h2>${icon('route')} Protocol & transport</h2><div class="timeline">
        ${rows('Protocol', 'VMess · alterId 0 · security auto')}
        ${rows('Public transport', transport.transport)}
        ${rows('Host / port', `${transport.host || '—'}:${transport.port || '—'}`)}
        ${rows('TLS', transport.tls ? `on · ${transport.sni || transport.host || '—'}` : 'off')}
        ${rows('TLS versions', `${transport.tls_min_version || '—'} → ${transport.tls_max_version || '—'}`)}
        ${rows('WebSocket path', transport.ws_path)}
        ${rows('ALPN', (transport.alpn || []).join(', ') || '—')}
        ${rows('Certificate', transport.certificate_expires || '—')}
      </div></div>
      <div class="section-grid">
        <div class="card"><h2>${icon('server')} Server & monitoring</h2><div class="timeline">
          ${rows('Endpoint', ov.public_endpoint)}
          ${rows('Mode', ov.mode)}
          ${rows('CPU', `${ov.server?.cpu_pct ?? '—'}%`)}
          ${rows('RAM', `${((Number(ov.server?.ram_used_kb || 0)/1048576).toFixed(2))} GB`)}
          ${rows('API latency', `${mon.api_latency_ms ?? '—'} ms`)}
          ${rows('Sing-box', mon.sing_box ? 'running' : 'stopped')}
        </div></div>
        <div class="card"><h2>${icon('file')} Logging & system info</h2><div class="timeline">
          ${rows('Destination log', 'bật/tắt qua TIKTUNNEL_DESTINATION_LOG')}
          ${rows('Log level', 'TIKTUNNEL_SINGBOX_LOG_LEVEL')}
          ${rows('Uptime', `${Math.floor(Number(mon.uptime_s || 0)/60)} phút`)}
          ${rows('Open connections', mon.open_connections ?? 0)}
          ${rows('Database', 'SQLite · WAL')}
        </div><p class="sub">Cấu hình nâng cao nằm ở tab Experimental và Wrapper.</p></div>
      </div>`,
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

  async function networkMapAdmin() {
    const [n, vpn, m, transport] = await Promise.all([
      api('/api/monitor/network'), api('/api/admin/vpn/status'), api('/api/monitor/server'), api('/api/transport')
    ]);
    const node = (title, sub, metric, state, glyph) => `<div class="node" data-state="${state}">
      <div class="node-head"><span class="node-title">${icon(glyph)}${esc(title)}</span>
        <span class="pill ${state === 'ok' ? 'ok' : state === 'bad' ? 'bad' : 'warn'}">${state === 'ok' ? 'up' : state === 'bad' ? 'down' : 'unknown'}</span></div>
      <div class="node-body"><span>${esc(sub)}</span><b>${esc(metric)}</b></div></div>`;
    const probes = (n.probes || []).map(p => `<div class="flow-item"><span><b>${esc(p.host)}:${esc(p.port)}</b><small>TCP connect từ máy chủ</small></span>
      <span class="flow-dir">${p.ok ? `${esc(p.ms)} ms` : 'unreachable'}</span>
      <span><b>${p.ok ? 'reachable' : 'no route'}</b><small>${esc(p.host)}</small></span></div>`).join('');
    const allUp = vpn.vpn_core?.sing_box && vpn.vpn_core?.port_mux && !vpn.public_endpoint?.private_host;
    return { html: `${pageHead('Network topology', 'Sơ đồ hạ tầng',
      'Các nút và trạng thái lấy từ VPN Core, port-mux và probe TCP thực tế. Không vẽ kết nối chưa được xác nhận.',
      `<span class="pill info">VMess · ${esc(String(transport.transport || '—').toUpperCase())}</span>`)}
      ${banner(allUp ? 'ok' : 'bad', 'network', allUp ? 'Hạ tầng VPN hoạt động' : 'Cần kiểm tra hạ tầng',
        `${esc(String(transport.host || '—'))}:${esc(transport.port || '—')} · ${esc(n.probes?.length || 0)} probe TCP từ máy chủ · mất ${esc(n.packet_loss_pct)}%`,
        `<span class="pill neutral">Rx ${speedText(n.rates?.rx_bps)}</span><span class="pill neutral">Tx ${speedText(n.rates?.tx_bps)}</span>`)}
      <div class="card"><div class="subhead"><h2>Network topology</h2></div><div class="topology">
        ${node('Client VPN', 'Thiết bị bên ngoài', `${m.ws?.active_connections ?? 0} WS aktif`, m.ws?.active_connections > 0 ? 'ok' : 'warn', 'cpu')}
        ${node('Public endpoint', transport.host || 'chưa cấu hình', `${String(transport.host || '—')}:${transport.port || '—'}`, vpn.public_endpoint?.private_host ? 'bad' : transport.host ? 'ok' : 'warn', 'globe')}
        ${node('port-mux', 'TLS / HTTP / VMess classify', vpn.vpn_core?.port_mux ? 'running' : 'stopped', vpn.vpn_core?.port_mux ? 'ok' : 'bad', 'route')}
        ${node('sing-box VMess', 'inbound TCP + WebSocket', vpn.vpn_core?.sing_box ? 'running' : 'stopped', vpn.vpn_core?.sing_box ? 'ok' : 'bad', 'server')}
        <div class="node-link">${icon('arrow')} client → TLS/TCP → port-mux → VMess inbound → direct</div>
      </div><div class="subhead"><h2>Connection relationships</h2></div><div class="flow-list">${probes || emptyState('Chưa cấu hình probe')}</div>
      ${note(n.note || '')}</div>${networkPathHtml('admin-network-path')}`,
      after: () => bindNetworkPath('admin-network-path') };
  }

  async function trafficAnalyticsAdmin() {
    const [m, us, perf] = await Promise.all([
      api('/api/monitor/server'), api('/api/admin/users'), api('/api/monitor/performance').catch(() => ({ metrics: [] }))
    ]);
    const totals = m.observed_total_bytes || { up: 0, down: 0, total: 0 };
    const users = [...(us.users || [])].sort((a, b) => (b.used_upload + b.used_download) - (a.used_upload + a.used_download));
    const max = Math.max(1, ...users.map(u => Number(u.used_upload || 0) + Number(u.used_download || 0)));
    const metrics = [...(perf.metrics || [])].reverse().slice(0, 14);
    const peak = metrics.reduce((v, x) => Math.max(v, Number(x.net_rx_bps || 0), Number(x.net_tx_bps || 0)), 0);
    return { html: `${pageHead('Traffic analytics', 'Phân tích băng thông',
      'Tổng byte đo được từ traffic_usage, phân bổ theo tài khoản và mẫu băng thông hệ thống.',
      `<span class="pill neutral">${esc(us.users?.length || 0)} tài khoản</span>`)}
      <div class="metric-grid">
        <div class="metric"><span class="metric-label">${icon('download')}Download</span><b class="metric-value">${gb(totals.down)}</b><span class="metric-foot">Tổng hệ thống</span></div>
        <div class="metric"><span class="metric-label">${icon('upload')}Upload</span><b class="metric-value">${gb(totals.up)}</b><span class="metric-foot">Tổng hệ thống</span></div>
        <div class="metric"><span class="metric-label">${icon('activity')}Peak NIC</span><b class="metric-value">${speedText(peak)}</b><span class="metric-foot">Mẫu gần nhất</span></div>
        <div class="metric"><span class="metric-label">${icon('users')}Sessions</span><b class="metric-value">${esc(m.open_connections ?? 0)}</b><span class="metric-foot">Kết nối đang mở</span></div>
      </div>
      <div class="card"><div class="panel-head"><h2>Lưu lượng theo tài khoản</h2><span class="sub">Sắp theo tổng đã dùng</span></div>
        ${users.length ? `<div class="timeline">${users.map(u => { const used = Number(u.used_upload||0)+Number(u.used_download||0);
          return `<div class="timeline-item"><span>${esc(u.display_name || u.username)}</span>
            <div class="progress"><div class="progress-fill ${u.exhausted ? 'danger' : ''}" style="width:${Math.round(used/max*100)}%"></div></div>
            <span>${gb(used)}</span></div>`; }).join('')}</div>` : emptyState('Chưa có tài khoản')}</div>
      <div class="card"><div class="panel-head"><div><h2>Mẫu băng thông hệ thống</h2><p class="sub">Rx/Tx đo trên NIC của máy chủ · ${metrics.length} mẫu gần nhất</p></div>
        <div class="chart-legend"><span><i class="legend-dot" style="background:var(--chart-a)"></i>RX</span><span><i class="legend-dot" style="background:var(--chart-b)"></i>TX</span></div></div>
        ${metrics.length ? `<div class="chart-wrap"><canvas id="admin-nic-chart" height="150"></canvas></div>
          <div class="timeline">${metrics.map(x => `<div class="timeline-item"><time>${esc(fmtClock(x.ts))}</time>
          <span class="sub">RX ${speedText(x.net_rx_bps)} · TX ${speedText(x.net_tx_bps)} · CPU ${esc(x.cpu_pct)}%</span>
          <span>${esc(x.active_vpn ?? 0)} VPN</span></div>`).join('')}</div>` : emptyState('Chưa có mẫu giám sát')}</div>`,
      after: () => {
        if (!metrics.length || !window.Chart) return;
        const c = chartColors();
        const mbps = v => Number(v || 0) / 1e6;
        trackChart(new Chart(document.getElementById('admin-nic-chart'), { type: 'line',
          data: { labels: metrics.map(x => fmtClock(x.ts)), datasets: [
            { label: 'RX', data: metrics.map(x => mbps(x.net_rx_bps)), borderColor: c.a, backgroundColor: c.a + '1f', tension: .3, pointRadius: 0, fill: true },
            { label: 'TX', data: metrics.map(x => mbps(x.net_tx_bps)), borderColor: c.b, backgroundColor: c.b + '1f', tension: .3, pointRadius: 0, fill: true }
          ] },
          options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { intersect: false },
            plugins: { legend: { display: false } },
            scales: { x: { grid: { display: false }, ticks: { color: c.tick, maxTicksLimit: 8 } },
              y: { beginAtZero: true, grid: { color: c.grid }, ticks: { color: c.tick, callback: v => v + ' Mbps' } } } }
        }));
      } };
  }

  async function auditAdmin() {
    const [s, vpn, transport] = await Promise.all([
      api('/api/admin/security'), api('/api/admin/vpn/status'), api('/api/transport').catch(() => ({}))
    ]);
    const events = s.events || [];
    const failures = events.filter(e => /fail|denied|lock|invalid|reject/i.test(String(e.action)));
    const checks = [
      ['Policy mật khẩu', s.policy?.password || '—', 'info'],
      ['Session', s.policy?.session || '—', 'info'],
      ['CSRF', s.policy?.csrf ? 'enabled' : 'disabled', s.policy?.csrf ? 'ok' : 'warn'],
      ['TLS', transport.tls ? `on · ${transport.sni || transport.host || '—'}` : 'off', transport.tls ? 'ok' : 'warn'],
      ['Chứng chỉ', transport.certificate_expires || '—', transport.certificate_valid ? 'ok' : 'warn'],
      ['VPN Core', vpn.vpn_core?.sing_box && vpn.vpn_core?.port_mux ? 'running' : 'stopped', vpn.vpn_core?.sing_box && vpn.vpn_core?.port_mux ? 'ok' : 'bad']
    ].map(([label, value, cls]) => `<div class="flow-item"><span><b>${esc(label)}</b><small>Cấu hình/trạng thái hiện tại</small></span>
      <span class="flow-dir"><span class="pill ${cls}">${esc(String(value).slice(0, 48))}</span></span><span></span></div>`).join('');
    const tlsOk = !!transport.tls && !!transport.certificate_valid;
    return { html: `${pageHead('Security audit', 'Kiểm toán bảo mật',
      'Kiểm tra cấu hình và sự kiện xác thực thật. Sự kiện thất bại được ghi nhận như dữ liệu, không tự kết luận là tấn công.',
      `<span class="pill ${failures.length ? 'warn' : 'ok'}">${failures.length} sự kiện thất bại</span>`)}
      <div class="metric-grid">
        ${metricCard('shield', 'TLS', transport.tls ? 'on' : 'off', transport.sni || transport.host || '—', tlsOk ? 'ok' : 'warn')}
        ${metricCard('file', 'Chứng chỉ', transport.certificate_valid ? 'valid' : 'chưa xác minh', transport.certificate_expires || '—', transport.certificate_valid ? 'ok' : 'warn')}
        ${metricCard('lock', 'CSRF', s.policy?.csrf ? 'enabled' : 'disabled', 'Bảo vệ write', s.policy?.csrf ? 'ok' : 'bad')}
        ${metricCard('server', 'VPN Core', vpn.vpn_core?.sing_box && vpn.vpn_core?.port_mux ? 'running' : 'stopped', 'sing-box + port-mux', vpn.vpn_core?.sing_box && vpn.vpn_core?.port_mux ? 'ok' : 'bad')}
      </div>
      <div class="card"><div class="subhead"><h2>Configuration audit</h2></div><div class="flow-list">${checks}</div></div>
      <div class="card"><div class="panel-head"><div><h2>Lịch sử sự kiện</h2><p class="sub">${events.length} bản ghi · audit trail từ API</p></div></div>
      ${tableScroll(['Thời gian', 'Actor', 'Action', 'Target', 'IP'],
        events.length ? events.map(e => `<tr><td class="mono">${esc(e.ts.slice(5, 19))}</td><td>${esc(e.actor)}</td>
          <td>${esc(e.action)}</td><td>${esc(e.target)}</td><td class="mono">${esc(e.ip)}</td></tr>`).join('') : null,
        'Chưa có sự kiện bảo mật')}</div>` };
  }

  const adminBuilders = { 'Overview': overview, 'Users': users, 'Live Users': liveUsers, 'Quota': quota, 'Devices': devices, 'Logs': logs,
    'Monitoring': monitoring, 'Network': network, 'Diagnostics': diagnosticsTab, 'Research': researchAdmin, 'Security': security, 'Experimental': experimentalAdmin, 'Wrapper': wrapperAdmin, 'Settings': settings,
    'Network Map': networkMapAdmin, 'Traffic Analytics': trafficAnalyticsAdmin, 'Audit': auditAdmin };
  mount('Admin', adminBuilders, 'Overview');
}

/* =====================================================================
   VPN Client-Side Connection State Machine
   ===================================================================== */
const VPN_STATE = {
  DISCONNECTED: 'disconnected', CONNECTING: 'connecting', CONNECTED: 'connected',
  DEGRADED: 'degraded', NO_TRAFFIC: 'no_traffic', SERVER_UNREACHABLE: 'server_unreachable',
  DNS_FAILURE: 'dns_failure', TUNNEL_FAILURE: 'tunnel_failure',
  RECONNECTING: 'reconnecting', AUTHENTICATION_FAILED: 'authentication_failed'
};
const vpnSessionId = randomId();
let vpnState = VPN_STATE.DISCONNECTED;
let vpnTimer = null;
let vpnReconnectAttempts = 0;
let vpnMonitorRole = null;            // 'friend' | 'admin' | null
let vpnOnlineHandler = null;
let vpnVisibilityHandler = null;
const VPN_POLL_MS = 15000;            // healthy cadence
const VPN_DEGRADED_POLL_MS = 30000;   // open-but-quiet cadence
const VPN_SLOW_PROBE_MS = 60000;      // after retries are exhausted
const VPN_RECONNECT_BASE_MS = 1000;
const VPN_RECONNECT_MAX_MS = 30000;
const VPN_RECONNECT_MAX_ATTEMPTS = 8;
const VPN_RECONNECT_JITTER = 0.3;
let vpnStateListeners = [];
function onVpnStateChange(cb) { vpnStateListeners.push(cb); return () => { vpnStateListeners = vpnStateListeners.filter((f) => f !== cb); }; }
const VPN_CHIP_LABELS = {
  connected: 'Connected', reconnecting: 'Reconnecting…', connecting: 'Connecting…',
  disconnected: 'Disconnected', connection_failed: 'Connection failed', degraded: 'Degraded',
  no_traffic: 'No traffic', server_unreachable: 'Server unreachable', dns_failure: 'DNS failure',
  tunnel_failure: 'Tunnel failure', authentication_failed: 'Authentication failed'
};
function vpnLog(event, extra = {}) {
  // Never include credentials, UUIDs or tokens here.
  try { console.log('[VPN]', JSON.stringify({ ts: new Date().toISOString(), session: vpnSessionId, event, ...extra })); } catch {}
}
function setVpnState(state, cause = null) {
  const prev = vpnState;
  vpnState = state;
  vpnLog('state', { prev, state, cause });
  vpnStateListeners.forEach((cb) => { try { cb(state, cause, prev); } catch {} });
  const chip = document.getElementById('conn-chip');
  if (!chip) return;
  const map = {
    connected: 'connected', reconnecting: 'reconnecting', connecting: 'connecting',
    disconnected: 'disconnected', connection_failed: 'failed', degraded: 'degraded',
    no_traffic: 'degraded', server_unreachable: 'failed', dns_failure: 'failed',
    tunnel_failure: 'failed', authentication_failed: 'failed'
  };
  chip.dataset.state = map[state] || 'unknown';
  const text = chip.querySelector('.conn-text');
  if (text) text.textContent = VPN_CHIP_LABELS[state] || state;
}
// Crypto-backed jitter: the UI bundle must contain no pseudo-random data, but
// reconnect jitter still spreads load across clients.
function randomUnit() {
  try {
    const b = new Uint32Array(1);
    crypto.getRandomValues(b);
    return b[0] / 4294967296;
  } catch { return 0.5; }
}
function vpnBackoffMs(attempt) {
  const base = Math.max(100, VPN_RECONNECT_BASE_MS);
  const cap = Math.max(base, VPN_RECONNECT_MAX_MS);
  const n = Math.max(0, Math.floor(attempt));
  if (n >= VPN_RECONNECT_MAX_ATTEMPTS) return null;
  const jitter = 1 + (randomUnit() * 2 - 1) * VPN_RECONNECT_JITTER;
  return Math.round(Math.min(cap, Math.max(100, base * (2 ** n) * jitter)));
}
function clearVpnTimer() {
  if (vpnTimer) { clearTimeout(vpnTimer); vpnTimer = null; }
}
// Single scheduler: exactly one pending VPN timer exists at any time, so a
// burst of failures/events can never create parallel reconnect loops.
function scheduleVpnCheck(delay) {
  clearVpnTimer();
  if (!vpnMonitorRole || isAuthScreen()) return;
  vpnTimer = setTimeout(vpnCheck, Math.max(0, delay));
}
function isAuthScreen() {
  return !!document.getElementById('auth-form') || !!document.getElementById('auth-mfa');
}
function deviceOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}
async function probeServerHealth() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch('/health', { signal: ctrl.signal, cache: 'no-store' }).finally(() => clearTimeout(t));
    return r.ok === true;
  } catch { return false; }
}
function vpnRetryDelay(reason) {
  const delay = vpnBackoffMs(vpnReconnectAttempts);
  if (delay === null) {
    vpnLog('retries_exhausted', { reason, next: VPN_SLOW_PROBE_MS });
    return VPN_SLOW_PROBE_MS;
  }
  vpnReconnectAttempts += 1;
  return delay;
}
async function adminHealthCheck() {
  // Admin has no personal tunnel: report the control plane and the VPN core.
  let core = null;
  try {
    const d = await api('/api/admin/vpn/status', {}, false, 8000);
    core = d.vpn_core || null;
  } catch {}
  const ok = await probeServerHealth();
  const coreUp = !!(core && core.sing_box && core.port_mux);
  setVpnState(ok ? VPN_STATE.CONNECTED : VPN_STATE.SERVER_UNREACHABLE, ok ? 'health_ok' : 'health_unreachable');
  if (core) updateConnChipDetail(`sing-box ${core.sing_box ? 'up' : 'down'} · port-mux ${core.port_mux ? 'up' : 'down'}`);
  if (ok && core && !coreUp) {
    setVpnState(VPN_STATE.DEGRADED, 'vpn_core_down');
    updateConnChipDetail(`sing-box ${core.sing_box ? 'up' : 'down'} · port-mux ${core.port_mux ? 'up' : 'down'}`);
  }
  vpnReconnectAttempts = 0;
  scheduleVpnCheck(VPN_POLL_MS);
}
async function vpnCheck() {
  vpnTimer = null;
  if (!vpnMonitorRole || isAuthScreen()) return;
  if (vpnMonitorRole === 'admin') return adminHealthCheck();
  if (!deviceOnline()) {
    // Physical link is gone: report it honestly and wait for the online event
    // instead of burning retries against a dead interface.
    if (vpnState !== VPN_STATE.DEGRADED) vpnLog('device_offline');
    setVpnState(VPN_STATE.DEGRADED, 'device_offline');
    vpnReconnectAttempts = 0;
    scheduleVpnCheck(VPN_DEGRADED_POLL_MS);
    return;
  }
  let d;
  try {
    d = await api('/api/vpn/status', {}, false, 8000);
  } catch (e) {
    if (e && (e.status === 401 || e.status === 403)) {
      vpnLog('status_forbidden', { status: e.status });
      stopVpnMonitor();
      return;
    }
    const reason = e && e.message ? e.message : 'status_error';
    const delay = vpnRetryDelay(reason);
    setVpnState(VPN_STATE.SERVER_UNREACHABLE, reason);
    vpnLog('reconnect_scheduled', { reason, delay });
    scheduleVpnCheck(delay);
    return;
  }
  const cs = d.connection_state || {};
  const hs = String(cs.health_state || '').toUpperCase();
  const legacy = String(cs.state || (d.tunnel_active ? 'connected' : 'disconnected')).toLowerCase();
  if (hs === 'ONLINE' || legacy === 'connected') {
    const idle = cs.cause === 'tunnel_idle';
    setVpnState(VPN_STATE.CONNECTED, idle ? 'tunnel_idle' : null);
    if (vpnReconnectAttempts > 0) vpnLog('reconnect_succeeded', { attempts: vpnReconnectAttempts });
    vpnReconnectAttempts = 0;
    scheduleVpnCheck(idle ? VPN_DEGRADED_POLL_MS : VPN_POLL_MS);
    return;
  }
  if (hs === 'AUTHENTICATION_FAILED' || cs.authFailure === true) {
    // Never wipe the session from here: that logs the user out mid-session and
    // can loop. Surface the state and stop probing until the next boot.
    setVpnState(VPN_STATE.AUTHENTICATION_FAILED, cs.cause || 'auth_failed');
    vpnLog('authentication_failed', { cause: cs.cause || 'auth_failed' });
    return;
  }
  if (hs === 'OFFLINE' || legacy === 'disconnected') {
    // Disabled / exhausted / revoked account: nothing to reconnect. Poll slowly
    // so a re-enable is picked up without a retry storm.
    setVpnState(VPN_STATE.DISCONNECTED, cs.cause || null);
    vpnReconnectAttempts = 0;
    scheduleVpnCheck(VPN_DEGRADED_POLL_MS);
    return;
  }
  if (hs === 'CONNECTING' || legacy === 'connecting' || legacy === 'handshaking' || legacy === 'establishing_tunnel') {
    setVpnState(VPN_STATE.CONNECTING, cs.cause || null);
    vpnReconnectAttempts = 0;
    scheduleVpnCheck(5000);
    return;
  }
  let state = VPN_STATE.RECONNECTING;
  if (hs === 'DNS_FAILURE') state = VPN_STATE.DNS_FAILURE;
  else if (hs === 'TUNNEL_FAILURE') state = VPN_STATE.TUNNEL_FAILURE;
  else if (hs === 'SERVER_UNREACHABLE' || legacy === 'connection_failed') state = VPN_STATE.SERVER_UNREACHABLE;
  else if (hs === 'NO_TRAFFIC') state = VPN_STATE.NO_TRAFFIC;
  else if (hs === 'DEGRADED' || legacy === 'reconnecting') state = VPN_STATE.DEGRADED;
  const cause = cs.cause || hs.toLowerCase() || 'unhealthy';
  const delay = vpnRetryDelay(cause);
  setVpnState(state, cause);
  vpnLog('reconnect_scheduled', { reason: cause, delay });
  scheduleVpnCheck(delay);
}
function startVpnMonitor(role) {
  const nextRole = role === 'admin' ? 'admin' : 'friend';
  // Idempotent: a second start (route change, retry) reuses the same timers.
  if (vpnMonitorRole === nextRole && vpnTimer) return;
  stopVpnMonitor({ silent: true });
  vpnMonitorRole = nextRole;
  vpnReconnectAttempts = 0;
  if (!vpnOnlineHandler && typeof window !== 'undefined') {
    vpnOnlineHandler = () => {
      vpnLog('network_online');
      vpnReconnectAttempts = 0;
      scheduleVpnCheck(0);
    };
    window.addEventListener('online', vpnOnlineHandler);
  }
  if (!vpnVisibilityHandler && typeof document !== 'undefined') {
    vpnVisibilityHandler = () => {
      if (document.visibilityState !== 'visible') return;
      if (vpnState !== VPN_STATE.CONNECTED) scheduleVpnCheck(0);
    };
    document.addEventListener('visibilitychange', vpnVisibilityHandler);
  }
  setVpnState(VPN_STATE.CONNECTING, null);
  scheduleVpnCheck(0);
}
function stopVpnMonitor({ silent = false } = {}) {
  clearVpnTimer();
  if (vpnOnlineHandler && typeof window !== 'undefined') window.removeEventListener('online', vpnOnlineHandler);
  if (vpnVisibilityHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', vpnVisibilityHandler);
  vpnOnlineHandler = null;
  vpnVisibilityHandler = null;
  vpnMonitorRole = null;
  vpnReconnectAttempts = 0;
  if (!silent) setVpnState(VPN_STATE.DISCONNECTED, null);
}

async function boot() {
  window.__tiktunnelBooted = true;
  initBackground();
  const btn = document.getElementById('boot-retry');
  if (btn) btn.onclick = () => { root.innerHTML = '<div class="center"><div class="spinner"></div><p>Đang tải…</p></div>'; boot(); };
  try {
    const r = await timedFetch('/api/auth/me', { credentials: 'same-origin' }, 8000);
    if (!r.ok) return authScreen();
    me = await r.json();
    if (me.csrf) sessionStorage.setItem('csrf', me.csrf);
    startVpnMonitor(me.role);
    if (me.role === 'admin') return adminView();
    return friendView();
  } catch (e) {
    root.innerHTML = `<div class="center"><span class="brand-mark">T</span><h1>TikTunnel Control</h1>
      <p class="sub">Không kết nối được API: ${esc(e.message)}</p><button class="ghost" id="boot-retry">Thử lại</button></div>`;
    document.getElementById('boot-retry').onclick = () => boot();
  }
}
boot();
