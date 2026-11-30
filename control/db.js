'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const runtime = require('../config/runtime');
const DB_PATH = runtime.control.db_path || path.join(ROOT, 'database', 'control.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA temp_store = MEMORY;');
db.exec('PRAGMA cache_size = -20000;');
db.exec('PRAGMA mmap_size = 67108864;');
db.exec('PRAGMA wal_autocheckpoint = 1000;');
db.exec('PRAGMA journal_size_limit = 67108864;');
try { fs.chmodSync(DB_PATH, 0o600); } catch {}

const stmtCache = new Map();
function stmt(sql) {
  let s = stmtCache.get(sql);
  if (!s) { s = db.prepare(sql); stmtCache.set(sql, s); }
  return s;
}

const now = () => new Date().toISOString();

function migrate() {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(stmt('SELECT version FROM schema_migrations').all().map((r) => r.version));

  if (!applied.has(1)) {
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE TABLE admins (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          password_hash TEXT,
          enabled INTEGER NOT NULL DEFAULT 1,
          exhausted INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          expires_at TEXT,
          revoked_at TEXT,
          quota_bytes INTEGER NOT NULL DEFAULT 0,
          used_upload INTEGER NOT NULL DEFAULT 0,
          used_download INTEGER NOT NULL DEFAULT 0,
          last_connection TEXT,
          last_seen TEXT
        );
        CREATE TABLE vpn_clients (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          uuid TEXT NOT NULL UNIQUE,
          transport TEXT NOT NULL DEFAULT 'ws',
          created_at TEXT NOT NULL,
          revoked_at TEXT
        );
        CREATE TABLE subscriptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          token TEXT NOT NULL UNIQUE,
          path TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          revoked_at TEXT
        );
        CREATE TABLE traffic_usage (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          ts TEXT NOT NULL,
          upload_bytes INTEGER NOT NULL,
          download_bytes INTEGER NOT NULL,
          total_bytes INTEGER NOT NULL,
          source TEXT NOT NULL
        );
        CREATE TABLE quota_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          ts TEXT NOT NULL,
          action TEXT NOT NULL,
          delta_bytes INTEGER NOT NULL DEFAULT 0,
          quota_before INTEGER NOT NULL,
          quota_after INTEGER NOT NULL,
          actor TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE connection_sessions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          ts_start TEXT NOT NULL,
          ts_end TEXT,
          upload_bytes INTEGER NOT NULL DEFAULT 0,
          download_bytes INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'open',
          remote TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE server_metrics (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          cpu_pct REAL NOT NULL,
          ram_used_kb INTEGER NOT NULL,
          ram_total_kb INTEGER NOT NULL,
          net_rx_bytes INTEGER NOT NULL,
          net_tx_bytes INTEGER NOT NULL,
          active_vpn INTEGER NOT NULL,
          api_latency_ms REAL NOT NULL
        );
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          actor TEXT NOT NULL,
          action TEXT NOT NULL,
          target TEXT NOT NULL DEFAULT '',
          detail TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL,
          role TEXT NOT NULL,
          csrf TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX idx_traffic_user_ts ON traffic_usage(user_id, ts);
        CREATE INDEX idx_sessions_expiry ON sessions(expires_at);
        CREATE INDEX idx_audit_ts ON audit_logs(ts);
        CREATE INDEX idx_metrics_ts ON server_metrics(ts);
      `);
      stmt('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(1, now());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  if (!applied.has(2)) {
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE TABLE devices (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL DEFAULT '',
          first_seen TEXT NOT NULL,
          last_seen TEXT NOT NULL,
          last_traffic_at TEXT
        );
        CREATE INDEX idx_devices_user ON devices(user_id, last_seen DESC);
        CREATE TABLE speed_tests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          ts TEXT NOT NULL,
          mode TEXT NOT NULL,
          verified INTEGER NOT NULL DEFAULT 0,
          ping_ms REAL NOT NULL DEFAULT 0,
          jitter_ms REAL NOT NULL DEFAULT 0,
          packet_loss_pct REAL NOT NULL DEFAULT 0,
          download_mbps REAL NOT NULL DEFAULT 0,
          upload_mbps REAL NOT NULL DEFAULT 0,
          bytes_used INTEGER NOT NULL DEFAULT 0,
          duration_s REAL NOT NULL DEFAULT 0,
          server TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX idx_speed_user_ts ON speed_tests(user_id, id DESC);
        CREATE TABLE security_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          actor TEXT NOT NULL,
          action TEXT NOT NULL,
          target TEXT NOT NULL DEFAULT '',
          ip TEXT NOT NULL DEFAULT '',
          detail TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX idx_security_ts ON security_events(id DESC);
      `);
      const cols = new Set(stmt('PRAGMA table_info(connection_sessions)').all().map((r) => r.name));
      if (!cols.has('device_id')) db.exec('ALTER TABLE connection_sessions ADD COLUMN device_id TEXT');
      if (!cols.has('last_traffic_at')) db.exec('ALTER TABLE connection_sessions ADD COLUMN last_traffic_at TEXT');
      db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_device ON connection_sessions(device_id, id DESC)');
      stmt('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(2, now());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  if (!applied.has(3)) {
    db.exec('BEGIN');
    try {
      const cols = new Set(stmt('PRAGMA table_info(devices)').all().map((r) => r.name));
      if (!cols.has('upload_bytes')) db.exec('ALTER TABLE devices ADD COLUMN upload_bytes INTEGER NOT NULL DEFAULT 0');
      if (!cols.has('download_bytes')) db.exec('ALTER TABLE devices ADD COLUMN download_bytes INTEGER NOT NULL DEFAULT 0');
      stmt('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(3, now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (!applied.has(4)) {
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE TABLE notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL DEFAULT 0,
          role TEXT NOT NULL,
          ts TEXT NOT NULL,
          type TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          read_at TEXT
        );
        CREATE INDEX idx_notif_user ON notifications(user_id, id DESC);
      `);
      stmt('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(4, now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (!applied.has(5)) {
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS experimental_clients (
          user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          uuid TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL
        );
      `);
      stmt('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(5, now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (!applied.has(6)) {
    db.exec('BEGIN');
    try {
      const cols = new Set(stmt('PRAGMA table_info(devices)').all().map((r) => r.name));
      for (const [col, def] of Object.entries({
        platform: "TEXT NOT NULL DEFAULT ''",
        kind: "TEXT NOT NULL DEFAULT 'unknown'",
        agent_hash: "TEXT NOT NULL DEFAULT ''",
        client_version: "TEXT NOT NULL DEFAULT ''"
      })) {
        if (!cols.has(col)) db.exec(`ALTER TABLE devices ADD COLUMN ${col} ${def}`);
      }
      stmt('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(6, now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (!applied.has(7)) {
    db.exec('BEGIN');
    try {
      const cols = new Set(stmt('PRAGMA table_info(traffic_usage)').all().map((r) => r.name));
      if (!cols.has('overhead_bytes')) db.exec('ALTER TABLE traffic_usage ADD COLUMN overhead_bytes INTEGER NOT NULL DEFAULT 0');
      db.exec(`
        CREATE TABLE IF NOT EXISTS research_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          branch TEXT NOT NULL DEFAULT 't15kn',
          target TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL DEFAULT 'probe',
          status TEXT NOT NULL DEFAULT 'UNKNOWN',
          hypothesis TEXT NOT NULL DEFAULT '',
          verdict TEXT NOT NULL DEFAULT 'unverified',
          detail TEXT NOT NULL DEFAULT '',
          actor TEXT NOT NULL DEFAULT 'system'
        );
        CREATE INDEX IF NOT EXISTS idx_research_runs_id ON research_runs(id DESC);
        CREATE TABLE IF NOT EXISTS carrier_reports (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          period_start TEXT NOT NULL,
          period_end TEXT NOT NULL,
          carrier_used_bytes INTEGER NOT NULL,
          server_used_bytes INTEGER NOT NULL,
          delta_bytes INTEGER NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          actor TEXT NOT NULL DEFAULT 'admin'
        );
        CREATE INDEX IF NOT EXISTS idx_carrier_user_ts ON carrier_reports(user_id, id DESC);
      `);
      stmt('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(7, now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (!applied.has(8)) {
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS api_tokens (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL,
          role TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          refresh_hash TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          access_expires_at TEXT NOT NULL,
          refresh_expires_at TEXT NOT NULL,
          last_used_at TEXT,
          revoked_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);
        CREATE INDEX IF NOT EXISTS idx_api_tokens_access ON api_tokens(token_hash);
        CREATE INDEX IF NOT EXISTS idx_api_tokens_refresh ON api_tokens(refresh_hash);
      `);
      stmt('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(8, now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (!applied.has(9)) {
    db.exec('BEGIN');
    try {
      db.exec('CREATE INDEX IF NOT EXISTS idx_api_tokens_expiry ON api_tokens(refresh_expires_at, access_expires_at)');
      stmt('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(9, now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (!applied.has(10)) {
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_users_active ON users(revoked_at, enabled, exhausted, expires_at);
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, role);
        CREATE INDEX IF NOT EXISTS idx_conn_user_end ON connection_sessions(user_id, ts_end, id DESC);
        CREATE INDEX IF NOT EXISTS idx_conn_device_end ON connection_sessions(device_id, ts_end, id DESC);
        CREATE INDEX IF NOT EXISTS idx_traffic_user_source ON traffic_usage(user_id, source, ts);
        CREATE INDEX IF NOT EXISTS idx_devices_user_last ON devices(user_id, last_seen DESC);
        CREATE INDEX IF NOT EXISTS idx_notif_unread ON notifications(user_id, read_at, id DESC);
        CREATE INDEX IF NOT EXISTS idx_security_action ON security_events(action, id DESC);
      `);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(10, now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (!applied.has(11)) {
    db.exec('BEGIN');
    try {
      const userCols = new Set(stmt('PRAGMA table_info(users)').all().map((r) => r.name));
      if (!userCols.has('mfa_secret')) db.exec('ALTER TABLE users ADD COLUMN mfa_secret TEXT');
      if (!userCols.has('mfa_enabled')) db.exec('ALTER TABLE users ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0');
      const adminCols = new Set(stmt('PRAGMA table_info(admins)').all().map((r) => r.name));
      if (!adminCols.has('mfa_secret')) db.exec('ALTER TABLE admins ADD COLUMN mfa_secret TEXT');
      if (!adminCols.has('mfa_enabled')) db.exec('ALTER TABLE admins ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0');
      stmt('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(11, now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (!applied.has(12)) {
    db.exec('BEGIN');
    try {
      const clientCols = new Set(stmt('PRAGMA table_info(vpn_clients)').all().map((r) => r.name));
      if (!clientCols.has('protocol')) db.exec("ALTER TABLE vpn_clients ADD COLUMN protocol TEXT NOT NULL DEFAULT 'vmess'");
      if (!clientCols.has('migrated_at')) db.exec('ALTER TABLE vpn_clients ADD COLUMN migrated_at TEXT');
      const ts = now();
      // UUIDs remain valid credentials for VMess (modern alterId=0 AEAD).
      // Only previously issued share links/profiles must be regenerated.
      stmt("UPDATE vpn_clients SET protocol='vmess', migrated_at=? WHERE migrated_at IS NULL").run(ts);
      const rawExp = getSetting('experimental_config', null);
      if (rawExp) {
        try {
          const exp = JSON.parse(rawExp);
          if (exp.protocol && exp.protocol !== 'vmess') {
            exp.protocol = 'vmess';
            setSetting('experimental_config', JSON.stringify(exp));
          }
        } catch {}
      }
      setSetting('protocol_migration', JSON.stringify({
        from: 'vless', to: 'vmess', applied_at: ts,
        uuid_reused: true, alter_id: 0, security: 'auto',
        profiles_require_reissue: true,
        note: 'Existing UUID/subscription tokens are kept. Old VLESS share links and client profiles are invalid and must be re-downloaded.'
      }));
      audit('migration', 'protocol_migration_vless_to_vmess', 'vpn_clients', 'uuid_reused=true profiles_require_reissue=true');
      stmt('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(12, ts);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  try { db.exec('PRAGMA optimize;'); } catch {}
  return applied;
}
migrate();

function audit(actor, action, target = '', detail = '') {
  stmt('INSERT INTO audit_logs (ts, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)')
    .run(now(), String(actor), String(action), String(target), String(detail));
}

function getSetting(key, fallback = null) {
  const r = stmt('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? r.value : fallback;
}
function setSetting(key, value) {
  stmt('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}

function adminExists() {
  return !!stmt('SELECT 1 FROM admins LIMIT 1').get();
}
function createAdmin(username, hash) {
  db.exec('BEGIN');
  try {
    stmt('INSERT INTO admins (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(username, hash, now(), now());
    setSetting('admin_setup_complete', '1');
    audit('system', 'admin_created', username);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
function seedAdminFromEnv(username, hash) {
  const existing = getAdmin();
  if (!existing) {
    createAdmin(username, hash);
    return;
  }
  stmt('UPDATE admins SET username = ?, password_hash = ?, updated_at = ? WHERE id = ?')
    .run(username, hash, now(), existing.id);
  setSetting('admin_setup_complete', '1');
  audit('system', 'admin_synced_from_env', 'admin');
}

function getAdmin() {
  return stmt('SELECT * FROM admins ORDER BY id LIMIT 1').get();
}
function updateAdminHash(hash) {
  const a = getAdmin();
  stmt('UPDATE admins SET password_hash=?, updated_at=? WHERE id=?').run(hash, now(), a.id);
  audit('admin', 'admin_password_changed', a.username);
}

function friendCount() {
  return stmt('SELECT COUNT(*) AS c FROM users WHERE revoked_at IS NULL').get().c;
}
function listUsers() {
  return stmt('SELECT * FROM users ORDER BY id').all();
}
function getUser(id) {
  return stmt('SELECT * FROM users WHERE id=?').get(id);
}
function getUserByUsername(username) {
  return stmt('SELECT * FROM users WHERE username=?').get(username);
}
function getUserByToken(token) {
  return stmt('SELECT u.* FROM users u JOIN subscriptions s ON s.user_id=u.id WHERE s.token=?').get(token);
}
function getVpnClient(userId) {
  return stmt('SELECT * FROM vpn_clients WHERE user_id=?').get(userId);
}
function getSubscription(userId) {
  return stmt('SELECT * FROM subscriptions WHERE user_id=?').get(userId);
}

function createFriend({ username, displayName, passwordHash, quotaBytes, expiresAt, uuid, token }) {
  const id = crypto.randomUUID();
  db.exec('BEGIN');
  try {
    const r = stmt(`INSERT INTO users
      (username, display_name, password_hash, enabled, exhausted, created_at, expires_at, quota_bytes)
      VALUES (?, ?, ?, 1, 0, ?, ?, ?)`).run(username, displayName, passwordHash, now(), expiresAt || null, quotaBytes || 0);
    const uid = Number(r.lastInsertRowid);
    stmt("INSERT INTO vpn_clients (user_id, uuid, transport, protocol, created_at, migrated_at) VALUES (?, ?, ?, 'vmess', ?, ?)")
      .run(uid, uuid || crypto.randomUUID(), 'ws', now(), now());
    const subToken = token || crypto.randomBytes(24).toString('base64url');
    stmt('INSERT INTO subscriptions (user_id, token, path, created_at) VALUES (?, ?, ?, ?)')
      .run(uid, subToken, `/vpn/${subToken}`, now());
    audit('admin', 'friend_created', username, 'quota=' + (quotaBytes || 0));
    notify({ userId: 0, role: 'admin', type: 'account', title: 'Tài khoản mới', body: `Created ${username}` });
    db.exec('COMMIT');
    return getUser(uid);
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function revokeUserCredentials(userId, role) {
  const t = now();
  stmt('UPDATE api_tokens SET revoked_at=? WHERE user_id=? AND role=? AND revoked_at IS NULL')
    .run(t, Number(userId), String(role));
  stmt('DELETE FROM sessions WHERE user_id=? AND role=?').run(Number(userId), String(role));
}

function setFriendPassword(id, hash) {
  db.exec('BEGIN');
  try {
    stmt('UPDATE users SET password_hash=? WHERE id=?').run(hash, id);
    revokeUserCredentials(id, 'friend');
    audit('admin', 'friend_password_reset', String(id));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function changeQuota(id, action, deltaBytes, quotaBytes, actor) {
  const u = getUser(id);
  if (!u) return null;
  const before = u.quota_bytes;
  let after;
  if (action === 'set') after = quotaBytes;
  else if (action === 'add') after = before + deltaBytes;
  else if (action === 'reduce') after = Math.max(1, before - deltaBytes);
  else after = 0;
  // 0 means unlimited across the app. Clamp to 1 byte for "reduce" so cutting
  // a quota past zero cannot silently grant unlimited data.
  after = action === 'reduce' ? Math.max(1, Math.round(after)) : Math.max(0, Math.round(after));
  db.exec('BEGIN');
  try {
    // A quota top-up must restore service: the quota worker disables the
    // account when it exhausts, so leaving enabled=0 makes the VPN stay dead
    // even after the administrator adds data.
    stmt(`UPDATE users SET quota_bytes=?,
      exhausted=CASE WHEN ? > 0 THEN CASE WHEN ? >= ? THEN 1 ELSE 0 END ELSE 0 END,
      enabled=CASE WHEN ? = 0 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) THEN 1 ELSE enabled END
      WHERE id=?`)
      .run(after, after, u.used_upload + u.used_download, after, after, now(), id);
    stmt('INSERT INTO quota_history (user_id, ts, action, delta_bytes, quota_before, quota_after, actor) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, now(), action, after - before, before, after, actor);
    audit(actor, 'quota_' + action, String(id), `delta=${after - before}`);
    db.exec('COMMIT');
    return getUser(id);
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function setUserState(id, patch, actor) {
  const u = getUser(id);
  if (!u) return null;
  const fields = [];
  const vals = [];
  for (const k of ['enabled', 'exhausted', 'expires_at', 'display_name']) {
    if (patch[k] !== undefined) { fields.push(`${k}=?`); vals.push(patch[k]); }
  }
  if (fields.length) {
    stmt(`UPDATE users SET ${fields.join(',')} WHERE id=?`).run(...vals, id);
  }
  if (patch.uuid !== undefined) {
    stmt('UPDATE vpn_clients SET uuid=? WHERE user_id=?').run(patch.uuid, id);
  }
  audit(actor, 'user_updated', String(id), Object.keys(patch).join(','));
  return getUser(id);
}

function revokeFriend(id, actor) {
  db.exec('BEGIN');
  try {
    stmt('UPDATE users SET enabled=0, revoked_at=? WHERE id=?').run(now(), id);
    stmt('UPDATE subscriptions SET revoked_at=? WHERE user_id=?').run(now(), id);
    stmt('UPDATE vpn_clients SET revoked_at=? WHERE user_id=?').run(now(), id);
    revokeUserCredentials(id, 'friend');
    audit(actor, 'friend_revoked', String(id));
    db.exec('COMMIT');
    return getUser(id);
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function setAllUsersUnlimited(actor = 'admin') {
  db.exec('BEGIN');
  try {
    const n = stmt(`UPDATE users SET quota_bytes=0, exhausted=0,
      enabled=CASE WHEN expires_at IS NULL OR expires_at > ? THEN 1 ELSE enabled END
      WHERE revoked_at IS NULL`).run(now()).changes;
    audit(actor, 'all_quotas_unlimited', 'all', `users=${n}`);
    db.exec('COMMIT');
    return n;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function deleteFriend(id, actor = 'admin') {
  const target = getUser(id);
  if (!target) return null;
  const username = target.username;
  db.exec('BEGIN');
  try {
    stmt('DELETE FROM api_tokens WHERE user_id=? AND role=?').run(Number(id), 'friend');
    stmt('DELETE FROM sessions WHERE user_id=? AND role=?').run(Number(id), 'friend');
    stmt('DELETE FROM notifications WHERE user_id=?').run(Number(id));
    stmt('DELETE FROM carrier_reports WHERE user_id=?').run(Number(id));
    stmt('DELETE FROM speed_tests WHERE user_id=?').run(Number(id));
    stmt('DELETE FROM devices WHERE user_id=?').run(Number(id));
    stmt('DELETE FROM quota_history WHERE user_id=?').run(Number(id));
    stmt('DELETE FROM connection_sessions WHERE user_id=?').run(Number(id));
    stmt('DELETE FROM traffic_usage WHERE user_id=?').run(Number(id));
    stmt('DELETE FROM subscriptions WHERE user_id=?').run(Number(id));
    stmt('DELETE FROM vpn_clients WHERE user_id=?').run(Number(id));
    stmt('DELETE FROM users WHERE id=?').run(Number(id));
    audit(actor, 'friend_deleted', username, 'permanent_delete');
    db.exec('COMMIT');
    return { id: Number(id), username };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function recordTraffic(userId, up, down, source = 'ws-proxy', ts = now(), overhead = 0) {
  const u = Math.max(0, Math.round(Number(up) || 0));
  const d = Math.max(0, Math.round(Number(down) || 0));
  const o = Math.max(0, Math.round(Number(overhead) || 0));
  if (!u && !d && !o) return;
  if (!Number.isFinite(u) || !Number.isFinite(d) || !Number.isFinite(o) || u > 1e15 || d > 1e15 || o > 1e15) return;
  db.exec('BEGIN');
  try {
    stmt('INSERT INTO traffic_usage (user_id, ts, upload_bytes, download_bytes, total_bytes, source, overhead_bytes) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(Number(userId), ts, u, d, u + d, String(source), o);
    stmt('UPDATE users SET used_upload=used_upload+?, used_download=used_download+?, last_seen=? WHERE id=?')
      .run(u, d, ts, Number(userId));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function trafficHistory(userId, limit = 100) {
  return stmt('SELECT ts, upload_bytes, download_bytes, total_bytes, overhead_bytes, source FROM traffic_usage WHERE user_id=? ORDER BY id DESC LIMIT ?').all(userId, limit);
}

function trafficTotals(userId, sinceIso = null) {
  const row = sinceIso
    ? stmt('SELECT COALESCE(SUM(upload_bytes),0) AS up, COALESCE(SUM(download_bytes),0) AS down, COALESCE(SUM(overhead_bytes),0) AS overhead FROM traffic_usage WHERE user_id=? AND ts>=?').get(userId, sinceIso)
    : stmt('SELECT COALESCE(SUM(upload_bytes),0) AS up, COALESCE(SUM(download_bytes),0) AS down, COALESCE(SUM(overhead_bytes),0) AS overhead FROM traffic_usage WHERE user_id=?').get(userId);
  return { up: Number(row.up), down: Number(row.down), overhead: Number(row.overhead), total: Number(row.up) + Number(row.down) };
}

// Server-wide monotonic totals. Used by the monitoring chart so a closing
// connection cannot make the displayed counter shrink.
function trafficTotalsAll() {
  const row = stmt('SELECT COALESCE(SUM(upload_bytes),0) AS up, COALESCE(SUM(download_bytes),0) AS down, COALESCE(SUM(overhead_bytes),0) AS overhead FROM traffic_usage').get();
  return { up: Number(row.up), down: Number(row.down), overhead: Number(row.overhead), total: Number(row.up) + Number(row.down) };
}

// Read-only accounting check: quota counters vs the traffic_usage ledger.
// A positive drift means rows were removed or an old writer bypassed
// recordTraffic(); it is reported, never silently rewritten.
function ledgerStatus() {
  const acc = stmt('SELECT COALESCE(SUM(used_upload),0) AS up, COALESCE(SUM(used_download),0) AS down FROM users').get();
  const measured = trafficTotalsAll();
  const account = { up: Number(acc.up), down: Number(acc.down), total: Number(acc.up) + Number(acc.down) };
  return {
    account, measured,
    drift: {
      up: Math.max(0, account.up - measured.up),
      down: Math.max(0, account.down - measured.down),
      total: Math.max(0, account.total - measured.total)
    }
  };
}

// ISO-8601 week key (Monday based). strftime('%Y-W%W') splits ISO weeks at New
// Year, so bucketing is done in JS from daily rows instead.
function isoWeekKey(day) {
  const d = new Date(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(d.getTime())) return String(day);
  const dow = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dow);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function trafficSummary(userId, { buckets = 30, sinceIso = null } = {}) {
  const where = sinceIso ? 'AND ts>=?' : '';
  const args = sinceIso ? [userId, sinceIso] : [userId];
  const daily = stmt(`SELECT strftime('%Y-%m-%d', ts) AS bucket,
      COALESCE(SUM(upload_bytes),0) AS up, COALESCE(SUM(download_bytes),0) AS down,
      COALESCE(SUM(overhead_bytes),0) AS overhead
    FROM traffic_usage WHERE user_id=? ${where} GROUP BY bucket ORDER BY bucket DESC LIMIT ?`)
    .all(...args, buckets + 1);
  const dailyForWeeks = stmt(`SELECT strftime('%Y-%m-%d', ts) AS day,
      COALESCE(SUM(upload_bytes),0) AS up, COALESCE(SUM(download_bytes),0) AS down,
      COALESCE(SUM(overhead_bytes),0) AS overhead
    FROM traffic_usage WHERE user_id=? ${where} GROUP BY day ORDER BY day DESC LIMIT ?`)
    .all(...args, Math.max(7 * buckets, 365));
  const weekMap = new Map();
  for (const r of dailyForWeeks) {
    const bucket = isoWeekKey(r.day);
    const acc = weekMap.get(bucket) || { bucket, up: 0, down: 0, overhead: 0 };
    acc.up += Number(r.up); acc.down += Number(r.down); acc.overhead += Number(r.overhead);
    weekMap.set(bucket, acc);
  }
  const weekly = [...weekMap.values()].sort((a, b) => b.bucket.localeCompare(a.bucket)).slice(0, buckets);
  const monthly = stmt(`SELECT strftime('%Y-%m', ts) AS bucket,
      COALESCE(SUM(upload_bytes),0) AS up, COALESCE(SUM(download_bytes),0) AS down,
      COALESCE(SUM(overhead_bytes),0) AS overhead
    FROM traffic_usage WHERE user_id=? ${where} GROUP BY bucket ORDER BY bucket DESC LIMIT ?`)
    .all(...args, buckets + 1);
  const bySource = stmt(`SELECT source, COUNT(*) AS records,
      COALESCE(SUM(upload_bytes),0) AS up, COALESCE(SUM(download_bytes),0) AS down,
      COALESCE(SUM(overhead_bytes),0) AS overhead
    FROM traffic_usage WHERE user_id=? ${where} GROUP BY source ORDER BY (COALESCE(SUM(upload_bytes),0)+COALESCE(SUM(download_bytes),0)) DESC`)
    .all(...args);
  return { totals: trafficTotals(userId, sinceIso), daily, weekly, monthly, by_source: bySource };
}

function sessionHistory(userId, limit = 50) {
  return stmt(`SELECT id, ts_start, ts_end, upload_bytes, download_bytes, status, remote, device_id, last_traffic_at
    FROM connection_sessions WHERE user_id=? ORDER BY id DESC LIMIT ?`).all(Number(userId), limit);
}

function trafficRates(userId, windowMs = 6000) {
  const since = new Date(Date.now() - Math.max(1000, windowMs)).toISOString();
  const row = stmt(`SELECT COALESCE(SUM(upload_bytes),0) AS up, COALESCE(SUM(download_bytes),0) AS down
    FROM traffic_usage WHERE user_id=? AND ts>=?`).get(Number(userId), since);
  const seconds = Math.max(1, windowMs / 1000);
  return {
    window_ms: windowMs,
    up_bps: Math.round(Number(row.up) / seconds),
    down_bps: Math.round(Number(row.down) / seconds),
    // Explicit names: these are bytes per second, not bits per second.
    up_bytes_per_sec: Math.round(Number(row.up) / seconds),
    down_bytes_per_sec: Math.round(Number(row.down) / seconds),
    sampled_bytes: Number(row.up) + Number(row.down)
  };
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function issueApiTokens(userId, role, { accessTtlSec = 3600, refreshTtlSec = 30 * 86400 } = {}) {
  const token = crypto.randomBytes(32).toString('base64url');
  const refreshToken = crypto.randomBytes(48).toString('base64url');
  const id = crypto.randomUUID();
  const ts = now();
  const accessExp = new Date(Date.now() + accessTtlSec * 1000).toISOString();
  const refreshExp = new Date(Date.now() + refreshTtlSec * 1000).toISOString();
  stmt(`INSERT INTO api_tokens (id, user_id, role, token_hash, refresh_hash, created_at, access_expires_at, refresh_expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, Number(userId), String(role), hashToken(token), hashToken(refreshToken), ts, accessExp, refreshExp);
  return { token, refresh_token: refreshToken, expires_in: accessTtlSec, token_id: id };
}

function findApiToken(token) {
  if (typeof token !== 'string' || token.length < 16) return null;
  const row = stmt('SELECT * FROM api_tokens WHERE token_hash=?').get(hashToken(token));
  if (!row || row.revoked_at) return null;
  if (Date.parse(row.access_expires_at) <= Date.now()) return null;
  const last = row.last_used_at ? Date.parse(row.last_used_at) : 0;
  if (Date.now() - last > 60000) {
    stmt('UPDATE api_tokens SET last_used_at=? WHERE id=?').run(now(), row.id);
  }
  return row;
}

function rotateApiRefresh(refreshToken) {
  if (typeof refreshToken !== 'string' || refreshToken.length < 16) return null;
  const row = stmt('SELECT * FROM api_tokens WHERE refresh_hash=?').get(hashToken(refreshToken));
  if (!row || row.revoked_at) return null;
  if (Date.parse(row.refresh_expires_at) <= Date.now()) return null;
  db.exec('BEGIN');
  try {
    stmt(`UPDATE api_tokens SET refresh_hash=?, refresh_expires_at=? WHERE id=?`)
      .run(hashToken(crypto.randomUUID()), now(), row.id);
    const issued = issueApiTokens(row.user_id, row.role);
    db.exec('COMMIT');
    return { ...issued, user_id: row.user_id, role: row.role };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function revokeApiToken(token) {
  if (typeof token !== 'string' || !token) return 0;
  return stmt('UPDATE api_tokens SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL')
    .run(now(), hashToken(token)).changes;
}

function revokeApiTokenById(id) {
  return stmt('UPDATE api_tokens SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(now(), String(id)).changes;
}

function purgeApiTokens() {
  const t = now();
  const sql = `DELETE FROM api_tokens WHERE rowid IN (
    SELECT rowid FROM api_tokens WHERE access_expires_at < ? AND refresh_expires_at < ? LIMIT 500
  )`;
  let removed;
  do {
    removed = stmt(sql).run(t, t).changes;
  } while (removed === 500);
}

function addResearchRun(r) {
  return stmt(`INSERT INTO research_runs (ts, branch, target, kind, status, hypothesis, verdict, detail, actor)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(now(), String(r.branch || 't15kn'), String(r.target || ''),
    String(r.kind || 'probe'), String(r.status || 'UNKNOWN'), String(r.hypothesis || ''),
    String(r.verdict || 'unverified'), String(r.detail || ''), String(r.actor || 'system')).lastInsertRowid;
}
function listResearchRuns(limit = 100) {
  return stmt('SELECT * FROM research_runs ORDER BY id DESC LIMIT ?').all(limit);
}
function addCarrierReport(r) {
  return stmt(`INSERT INTO carrier_reports (ts, user_id, period_start, period_end, carrier_used_bytes, server_used_bytes, delta_bytes, note, actor)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(now(), Number(r.user_id), String(r.period_start), String(r.period_end),
    Number(r.carrier_used_bytes), Number(r.server_used_bytes), Number(r.delta_bytes), String(r.note || ''), String(r.actor || 'admin')).lastInsertRowid;
}
function listCarrierReports(userId = null, limit = 50) {
  if (userId === null) {
    return stmt(`SELECT c.*, u.username FROM carrier_reports c JOIN users u ON u.id=c.user_id ORDER BY c.id DESC LIMIT ?`).all(limit);
  }
  return stmt('SELECT * FROM carrier_reports WHERE user_id=? ORDER BY id DESC LIMIT ?').all(Number(userId), limit);
}

function openSession(userId, role) {
  const id = crypto.randomBytes(32).toString('base64url');
  const csrf = crypto.randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + (role === 'admin' ? 2 * 3600e3 : 12 * 3600e3)).toISOString();
  stmt('INSERT INTO sessions (id, user_id, role, csrf, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, userId, role, csrf, expiresAt, now());
  return { id, csrf, expiresAt };
}
function getSession(id) {
  const s = stmt('SELECT * FROM sessions WHERE id=?').get(id);
  if (!s) return null;
  if (Date.parse(s.expires_at) <= Date.now()) { stmt('DELETE FROM sessions WHERE id=?').run(id); return null; }
  return s;
}
function deleteSession(id) { stmt('DELETE FROM sessions WHERE id=?').run(id); }
function purgeSessions() { stmt('DELETE FROM sessions WHERE expires_at < ?').run(now()); }

function getMfa(role, id) {
  const table = role === 'admin' ? 'admins' : 'users';
  const row = stmt(`SELECT mfa_secret, mfa_enabled FROM ${table} WHERE id=?`).get(Number(id));
  return { secret: row?.mfa_secret || null, enabled: row?.mfa_enabled === 1 };
}
function setMfa(role, id, secret, enabled) {
  const table = role === 'admin' ? 'admins' : 'users';
  stmt(`UPDATE ${table} SET mfa_secret=?, mfa_enabled=? WHERE id=?`)
    .run(secret || null, enabled ? 1 : 0, Number(id));
  audit(role, enabled ? 'mfa_enabled' : 'mfa_disabled', String(id));
}

function addMetric(m) {
  stmt('INSERT INTO server_metrics (ts, cpu_pct, ram_used_kb, ram_total_kb, net_rx_bytes, net_tx_bytes, active_vpn, api_latency_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(now(), m.cpu_pct, m.ram_used_kb, m.ram_total_kb, m.net_rx_bytes, m.net_tx_bytes, m.active_vpn, m.api_latency_ms);
}
function metrics(limit = 60) {
  return stmt('SELECT * FROM server_metrics ORDER BY id DESC LIMIT ?').all(limit);
}

function getExperimentalClient(userId) {
  return stmt('SELECT * FROM experimental_clients WHERE user_id=?').get(Number(userId));
}
function createExperimentalClient(userId, uuid) {
  stmt('INSERT INTO experimental_clients (user_id, uuid, created_at) VALUES (?, ?, ?)').run(Number(userId), uuid, now());
  return getExperimentalClient(userId);
}
function getOrCreateExperimentalUuid(userId) {
  let c = getExperimentalClient(userId);
  if (c) return c.uuid;
  const u = crypto.randomUUID();
  createExperimentalClient(userId, u);
  return u;
}
const DEFAULT_EXPERIMENTAL_CONFIG = {
  enabled: false,
  server_address: '',
  server_port: 443,
  protocol: 'vmess',
  network: 'ws',
  tls_mode: 'tls',
  sni: '',
  host: '',
  ws_path: '/vpn',
  uuid_mode: 'per_user'
};
function getExperimentalConfig() {
  const raw = getSetting('experimental_config', null);
  let cfg = { ...DEFAULT_EXPERIMENTAL_CONFIG };
  if (raw) { try { cfg = { ...cfg, ...JSON.parse(raw) }; } catch {} }
  return cfg;
}
function setExperimentalConfig(patch) {
  const cur = getExperimentalConfig();
  const next = { ...cur, ...patch };
  setSetting('experimental_config', JSON.stringify(next));
  audit('admin', 'experimental_config_updated', 'experimental', Object.keys(patch).join(','));
  return next;
}
function getExperimentalEnabled() { return getExperimentalConfig().enabled === true; }
function getProtocolMigration() {
  const raw = getSetting('protocol_migration', null);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function connectionConfigKey(userId) { return `connection_config:${Number(userId)}`; }
function getConnectionConfig(userId) {
  const raw = getSetting(connectionConfigKey(userId), null);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
function setConnectionConfig(userId, patch) {
  const next = { ...getConnectionConfig(userId), ...(patch || {}) };
  setSetting(connectionConfigKey(userId), JSON.stringify(next));
  audit('user', 'connection_config_updated', String(userId), Object.keys(patch || {}).join(','));
  return next;
}
function resetConnectionConfig(userId) {
  db.prepare('DELETE FROM settings WHERE key = ?').run(connectionConfigKey(userId));
  audit('user', 'connection_config_reset', String(userId), '');
  return {};
}

function listExperimentalClients() {
  return stmt(`SELECT u.id, u.username, u.display_name, e.uuid FROM experimental_clients e JOIN users u ON u.id=e.user_id WHERE u.revoked_at IS NULL`).all();
}

function activeVpnUsers() {
  return stmt(`SELECT u.id, u.username, u.exhausted, u.enabled, u.quota_bytes, u.used_upload, u.used_download,
    u.expires_at, c.uuid, s.token, s.path FROM users u JOIN vpn_clients c ON c.user_id=u.id JOIN subscriptions s ON s.user_id=u.id
    WHERE u.revoked_at IS NULL AND u.enabled=1 AND u.exhausted=0
      AND (u.expires_at IS NULL OR u.expires_at > ?)
      AND (u.quota_bytes=0 OR (u.used_upload+u.used_download) < u.quota_bytes)`).all(now());
}

function auditLogs(limit = 50) {
  return stmt('SELECT ts, actor, action, target, detail FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
}

function validDeviceId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(id);
}
const DEVICE_KINDS = new Set(['mobile', 'tablet', 'desktop', 'unknown']);
function normalizeDeviceMeta(meta = {}) {
  const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
  return {
    name: clean(meta.name, 40),
    platform: clean(meta.platform, 40),
    kind: DEVICE_KINDS.has(meta.kind) ? meta.kind : 'unknown',
    agent_hash: /^[A-Za-z0-9]{16,64}$/.test(String(meta.agent_hash || '')) ? String(meta.agent_hash) : '',
    client_version: clean(meta.client_version, 24)
  };
}
function upsertDevice(userId, deviceId, meta = {}, ts = now()) {
  if (!validDeviceId(deviceId)) return null;
  const m = normalizeDeviceMeta(meta);
  stmt(`INSERT INTO devices (id,user_id,name,first_seen,last_seen,platform,kind,agent_hash,client_version)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen, user_id=excluded.user_id,
      name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE devices.name END,
      platform=CASE WHEN excluded.platform<>'' THEN excluded.platform ELSE devices.platform END,
      kind=CASE WHEN excluded.kind<>'unknown' THEN excluded.kind ELSE devices.kind END,
      agent_hash=CASE WHEN excluded.agent_hash<>'' THEN excluded.agent_hash ELSE devices.agent_hash END,
      client_version=CASE WHEN excluded.client_version<>'' THEN excluded.client_version ELSE devices.client_version END`)
    .run(deviceId, Number(userId), m.name, ts, ts, m.platform, m.kind, m.agent_hash, m.client_version);
  return getDevice(Number(userId), deviceId);
}
function registerDevice(userId, deviceId, meta = {}) {
  if (!validDeviceId(deviceId)) return null;
  const d = upsertDevice(userId, deviceId, meta);
  if (d) touchDevice(deviceId, false);
  return d;
}
function getDevice(userId, deviceId) {
  return stmt('SELECT * FROM devices WHERE id=? AND user_id=?').get(deviceId, userId);
}
function touchDevice(deviceId, traffic = false, ts = now()) {
  if (!validDeviceId(deviceId)) return;
  if (traffic) stmt('UPDATE devices SET last_seen=?, last_traffic_at=? WHERE id=?').run(ts, ts, deviceId);
  else stmt('UPDATE devices SET last_seen=? WHERE id=?').run(ts, deviceId);
}
function addDeviceTraffic(deviceId, up, down, ts = now()) {
  if (!validDeviceId(deviceId)) return;
  stmt('UPDATE devices SET upload_bytes=upload_bytes+?, download_bytes=download_bytes+?, last_seen=?, last_traffic_at=? WHERE id=?')
    .run(Math.max(0, up), Math.max(0, down), ts, ts, deviceId);
}
function setDeviceName(userId, deviceId, name) {
  const clean = String(name || '').trim().slice(0, 40);
  return stmt('UPDATE devices SET name=? WHERE id=? AND user_id=?').run(clean, deviceId, Number(userId)).changes > 0;
}
const deviceSelect = `d.*,
  (SELECT COUNT(*) FROM connection_sessions s WHERE s.device_id=d.id AND s.ts_end IS NULL) AS open_sessions,
  (SELECT MAX(s.ts_start) FROM connection_sessions s WHERE s.device_id=d.id) AS last_session_start`;
function listDevices(userId, limit = 50, offset = 0) {
  return stmt(`SELECT ${deviceSelect} FROM devices d WHERE d.user_id=? ORDER BY d.last_seen DESC LIMIT ? OFFSET ?`)
    .all(Number(userId), limit, offset);
}
function adminDevices(limit = 50, offset = 0) {
  return stmt(`SELECT ${deviceSelect}, u.username, u.display_name FROM devices d
    JOIN users u ON u.id=d.user_id ORDER BY d.last_seen DESC LIMIT ? OFFSET ?`).all(limit, offset);
}
function addSpeedTest(r) {
  return stmt(`INSERT INTO speed_tests (user_id,ts,mode,verified,ping_ms,jitter_ms,packet_loss_pct,
    download_mbps,upload_mbps,bytes_used,duration_s,server) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(r.user_id, now(), r.mode, r.verified ? 1 : 0, r.ping_ms, r.jitter_ms, r.packet_loss_pct,
      r.download_mbps, r.upload_mbps, r.bytes_used, r.duration_s, r.server).lastInsertRowid;
}
function speedTests(userId, limit = 20, offset = 0) {
  return stmt('SELECT * FROM speed_tests WHERE user_id=? ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(Number(userId), limit, offset);
}
function adminSpeedTests(limit = 50) {
  return stmt('SELECT t.*, u.username FROM speed_tests t JOIN users u ON u.id=t.user_id ORDER BY t.id DESC LIMIT ?').all(limit);
}
function purgeSpeedTests(keepPerUser = 100) {
  stmt(`DELETE FROM speed_tests WHERE id IN (
    SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY id DESC) AS rn FROM speed_tests) WHERE rn > ?
  )`).run(keepPerUser);
}
function securityEvent(actor, action, target = '', ip = '', detail = '') {
  stmt('INSERT INTO security_events (ts,actor,action,target,ip,detail) VALUES (?,?,?,?,?,?)')
    .run(now(), String(actor), String(action), String(target), String(ip), String(detail));
}
function securityEvents(limit = 100) {
  return stmt('SELECT * FROM security_events ORDER BY id DESC LIMIT ?').all(limit);
}
function notify({ userId = 0, role = 'friend', type = 'info', title = '', body = '' }) {
  return stmt('INSERT INTO notifications (user_id,role,ts,type,title,body) VALUES (?,?,?,?,?,?)')
    .run(Number(userId), String(role), now(), String(type), String(title).slice(0, 120), String(body).slice(0, 300)).lastInsertRowid;
}
function notifications(userId, role, limit = 20, offset = 0) {
  const owner = role === 'admin' ? 0 : Number(userId);
  return stmt('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(owner, limit, offset);
}
function unreadCount(userId, role) {
  const owner = role === 'admin' ? 0 : Number(userId);
  return stmt('SELECT COUNT(*) AS c FROM notifications WHERE user_id=? AND read_at IS NULL').get(owner).c;
}
function markNotificationsRead(userId, role, id = null) {
  const owner = role === 'admin' ? 0 : Number(userId);
  if (id !== null && Number.isFinite(Number(id))) {
    return stmt('UPDATE notifications SET read_at=? WHERE id=? AND user_id=?').run(now(), Number(id), owner).changes;
  }
  return stmt('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(now(), owner).changes;
}
function purgeNotifications(keepPerUser = 200) {
  stmt(`DELETE FROM notifications WHERE id IN (
    SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY id DESC) AS rn FROM notifications) WHERE rn > ?
  )`).run(keepPerUser);
}

function checkIntegrity() {
  try {
    const quick = db.prepare('PRAGMA quick_check').get();
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    return { ok: String(quick?.quick_check || '').toLowerCase() === 'ok' && fk.length === 0, quick, foreign_key_errors: fk };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = {
  ROOT, DB_PATH, db, stmt, now, audit, checkIntegrity, getSetting, setSetting,
  adminExists, createAdmin, seedAdminFromEnv, getAdmin, updateAdminHash,
  friendCount, listUsers, getUser, getUserByUsername, getUserByToken, getVpnClient, getSubscription,
  createFriend, setFriendPassword, changeQuota, setUserState, revokeFriend,
  setAllUsersUnlimited, deleteFriend,
  recordTraffic, trafficHistory, trafficTotals, trafficTotalsAll, ledgerStatus, isoWeekKey,
  trafficSummary, trafficRates, sessionHistory,
  issueApiTokens, findApiToken, rotateApiRefresh, revokeApiToken, revokeApiTokenById, purgeApiTokens,
  addResearchRun, listResearchRuns, addCarrierReport, listCarrierReports,
  openSession, getSession, deleteSession, purgeSessions, getMfa, setMfa,
  addMetric, metrics, activeVpnUsers, listExperimentalClients, auditLogs,
  validDeviceId, normalizeDeviceMeta, upsertDevice, registerDevice, getDevice, touchDevice, addDeviceTraffic, setDeviceName, listDevices, adminDevices,
  getExperimentalClient, createExperimentalClient, getOrCreateExperimentalUuid, getExperimentalConfig, setExperimentalConfig, getExperimentalEnabled, getProtocolMigration, DEFAULT_EXPERIMENTAL_CONFIG,
  getConnectionConfig, setConnectionConfig, resetConnectionConfig,
  addSpeedTest, speedTests, adminSpeedTests, purgeSpeedTests, securityEvent, securityEvents,
  notify, notifications, unreadCount, markNotificationsRead, purgeNotifications
};
