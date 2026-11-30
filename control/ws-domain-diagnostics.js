const net = require('node:net');
const tls = require('node:tls');
const dns = require('node:dns').promises;
const dgram = require('node:dgram');
const crypto = require('node:crypto');

const HTTP_CODES = {
  400: { code: 'WS_HTTP_400_BAD_REQUEST', fix: 'Kiểm tra lại Host header, path và các tham số trong URL upgrade. Server từ chối request này.' },
  401: { code: 'WS_HTTP_401_UNAUTHORIZED', fix: 'Token subscription sai hoặc hết hạn. Đăng nhập lại và lấy cấu hình mới.' },
  403: { code: 'WS_HTTP_403_FORBIDDEN', fix: 'Server hoặc reverse proxy chặn request. Kiểm tra quyền truy cập, allow-list và firewall.' },
  404: { code: 'WS_HTTP_404_NOT_FOUND', fix: 'Path WebSocket không tồn tại trên server. Đối chiếu WebSocket Path với cấu hình phía server.' },
  426: { code: 'WS_HTTP_426_UPGRADE_REQUIRED', fix: 'Server yêu cầu Upgrade nhưng request thiếu header. Kiểm tra lại cấu hình client.' },
  502: { code: 'WS_HTTP_502_BAD_GATEWAY', fix: 'Reverse proxy không kết nối được backend WebSocket. Kiểm tra service VPN phía sau proxy.' }
};

function redact(value) {
  const text = String(value || '');
  return text.replace(/\/vpn\/[^\s?#'"]+/gi, '/vpn/<redacted>')
    .replace(/([?&](?:token|key|password|secret|uuid)=)[^&\s]+/gi, '$1<redacted>');
}

function stage(id, label, status, opts = {}) {
  return {
    id, label, status,
    stage: opts.stage || id,
    code: opts.code || (status === 'PASS' ? 'OK' : status === 'UNKNOWN' ? 'UNVERIFIED' : 'FAILED'),
    description: opts.description || '',
    fix: opts.fix || '',
    detail: opts.detail || '',
    duration_ms: Math.max(0, Math.round(opts.durationMs || 0)),
    checked_at: new Date().toISOString()
  };
}

function classifySocketError(err) {
  const text = String(err?.code || err?.message || err || '').toUpperCase();
  if (/ENOTFOUND|EAI_AGAIN|ENODATA|ESERVFAIL|DNS/.test(text)) return { stage: 'dns', code: 'DNS_RESOLUTION_FAILED', fix: 'Kiểm tra DNS Server và kết nối Internet đầu vào.' };
  if (/ECERT|SELF_SIGNED|CERT_HAS_EXPIRED|UNABLE_TO_VERIFY|DEPTH_ZERO|CERT/.test(text)) return { stage: 'tls', code: 'TLS_CERTIFICATE_INVALID', fix: 'Chứng chỉ không hợp lệ hoặc SNI không khớp SAN. Không tắt xác thực chứng chỉ.' };
  if (/ETIMEDOUT|TIMEOUT|ESOCKETTIMEDOUT/.test(text)) return { stage: 'tcp', code: 'TCP_CONNECT_TIMEOUT', fix: 'Kiểm tra firewall/port forwarding và thời gian timeout.' };
  if (/ECONNREFUSED/.test(text)) return { stage: 'tcp', code: 'TCP_CONNECTION_REFUSED', fix: 'Server không lắng nghe trên port này. Kiểm tra service VPN.' };
  if (/ECONNRESET|SOCKET_HANG_UP|EPIPE/.test(text)) return { stage: 'ws', code: 'WS_CONNECTION_RESET', fix: 'Server hoặc proxy đóng kết nối đột ngột khi thấy Upgrade. Kiểm tra reverse proxy.' };
  if (/EHOSTUNREACH|ENETUNREACH/.test(text)) return { stage: 'tcp', code: 'NETWORK_UNREACHABLE', fix: 'Internet đầu vào mất kết nối hoặc route conflict.' };
  return { stage: 'tcp', code: 'SOCKET_ERROR', fix: 'Kiểm tra kết nối mạng và cấu hình server.' };
}

function dnsQuery(host, server, timeoutMs) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomBytes(2).readUInt16BE(0);
    const labels = String(host).split('.').filter(Boolean);
    const question = Buffer.concat(labels.map((label) => {
      const b = Buffer.from(label);
      return Buffer.concat([Buffer.from([b.length]), b]);
    }).concat([Buffer.from([0, 0, 1, 0, 1])]));
    const header = Buffer.alloc(12);
    header.writeUInt16BE(id, 0);
    header.writeUInt16BE(0x0100, 2);
    header.writeUInt16BE(1, 4);
    const query = Buffer.concat([header, question]);
    const sock = dgram.createSocket('udp4');
    let done = false;
    const finish = (err, ips) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.close(); } catch {}
      if (err) reject(err); else resolve(ips);
    };
    const timer = setTimeout(() => finish(Object.assign(new Error('dns_timeout'), { code: 'DNS_TIMEOUT' })), timeoutMs);
    sock.on('message', (msg) => {
      try {
        if (msg.readUInt16BE(0) !== id) return;
        const answers = msg.readUInt16BE(6);
        const qd = msg.readUInt16BE(4);
        let pos = 12;
        for (let i = 0; i < qd; i++) {
          while (pos < msg.length && msg[pos] !== 0) pos += 1 + msg[pos];
          pos += 5;
        }
        const ips = [];
        for (let i = 0; i < answers && pos + 10 <= msg.length; i++) {
          const type = msg.readUInt16BE(pos + 2);
          const len = msg.readUInt16BE(pos + 8);
          pos += 10;
          if (type === 1 && len === 4 && pos + 4 <= msg.length) {
            ips.push([msg[pos], msg[pos + 1], msg[pos + 2], msg[pos + 3]].join('.'));
          }
          pos += len;
        }
        finish(null, ips);
      } catch (e) { finish(e); }
    });
    sock.on('error', (e) => finish(e));
    sock.send(query, 53, server);
  });
}

async function resolveStage(host, dnsServer, timeoutMs) {
  const t0 = Date.now();
  try {
    let ips = [];
    if (dnsServer) {
      ips = await dnsQuery(host, dnsServer, timeoutMs);
      if (!ips.length) throw Object.assign(new Error('no_a_record'), { code: 'ENODATA' });
    } else {
      const records = await dns.lookup(host, { all: true });
      ips = records.map((r) => r.address);
    }
    return stage('dns', 'DNS Lookup', 'PASS', {
      description: `${host} phân giải được ${ips.length} địa chỉ.`,
      detail: ips.slice(0, 5).join(', '), durationMs: Date.now() - t0
    });
  } catch (e) {
    const c = classifySocketError(e);
    return stage('dns', 'DNS Lookup', 'FAIL', {
      stage: 'dns', code: c.code, description: `Không phân giải được ${host}: ${e.code || e.message}.`,
      fix: c.fix, durationMs: Date.now() - t0
    });
  }
}

function tcpConnect(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.destroy();
      if (err) reject(err); else resolve();
    };
    const timer = setTimeout(() => finish(Object.assign(new Error('tcp_timeout'), { code: 'ETIMEDOUT' })), timeoutMs);
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(null));
    socket.once('timeout', () => finish(Object.assign(new Error('tcp_timeout'), { code: 'ETIMEDOUT' })));
    socket.once('error', finish);
  });
}

async function tcpStage(host, port, timeoutMs) {
  const t0 = Date.now();
  try {
    await tcpConnect(host, port, timeoutMs);
    return stage('tcp', 'TCP Connect', 'PASS', {
      description: `Kết nối TCP tới ${host}:${port} thành công.`,
      detail: `${host}:${port}`, durationMs: Date.now() - t0
    });
  } catch (e) {
    const c = classifySocketError(e);
    return stage('tcp', 'TCP Connect', 'FAIL', {
      stage: c.stage, code: c.code, description: `TCP tới ${host}:${port} thất bại: ${e.code || e.message}.`,
      fix: c.fix, durationMs: Date.now() - t0
    });
  }
}

function tlsConnect(host, port, sni, alpn, verify, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host, port,
      servername: sni || host,
      rejectUnauthorized: verify !== false,
      ALPNProtocols: alpn ? String(alpn).split(',').map((x) => x.trim()).filter(Boolean) : ['http/1.1'],
      minVersion: 'TLSv1.2'
    }, () => {
      clearTimeout(timer);
      resolve({ socket, authorized: socket.authorized, protocol: socket.getProtocol?.() || '' });
    });
    const timer = setTimeout(() => {
      socket.destroy(Object.assign(new Error('tls_timeout'), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    socket.once('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

async function tlsStage(host, port, sni, alpn, verify, timeoutMs) {
  const t0 = Date.now();
  try {
    const r = await tlsConnect(host, port, sni, alpn, verify, timeoutMs);
    try { r.socket.end(); } catch {}
    return stage('tls', 'TLS Handshake', 'PASS', {
      description: `TLS handshake thành công với SNI "${sni || host}".`,
      detail: `protocol=${r.protocol}, verified=${r.authorized === true}`, durationMs: Date.now() - t0
    });
  } catch (e) {
    const c = classifySocketError(e);
    return stage('tls', 'TLS Handshake', 'FAIL', {
      stage: 'tls', code: c.code, description: `TLS handshake thất bại: ${e.code || e.message}.`,
      fix: c.fix, durationMs: Date.now() - t0
    });
  }
}

function httpUpgrade(socket, opts) {
  return new Promise((resolve, reject) => {
    let raw = '';
    const path = String(opts.path || '/').startsWith('/') ? String(opts.path) : '/';
    const request = [
      `GET ${path} HTTP/1.1`,
      `Host: ${opts.host}`,
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}`,
      '\r\n'
    ].join('\r\n');
    let done = false;
    const finish = (value, err) => {
      if (done) return;
      done = true;
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      clearTimeout(timer);
      if (err) reject(err); else resolve(value);
    };
    const onData = (chunk) => {
      raw += chunk.toString('latin1');
      if (raw.length > 8192) return finish({ status: 0, reason: 'response_too_large' });
      const idx = raw.indexOf('\r\n\r\n');
      if (idx < 0) return;
      const line = raw.slice(0, raw.indexOf('\r\n')).trim();
      const m = line.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/);
      finish({ status: m ? Number(m[1]) : 0, reason: line });
    };
    const onError = (e) => finish(null, e);
    const onClose = () => finish({ status: 0, reason: 'closed_before_response' });
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
    const timer = setTimeout(() => finish({ status: 0, reason: 'ws_timeout' }), opts.timeoutMs);
    socket.write(request);
  });
}

async function wsStage(host, port, input, timeoutMs) {
  const t0 = Date.now();
  let socket;
  try {
    if (input.tls !== false) {
      const r = await tlsConnect(host, port, input.sni || input.wsHost || host, input.alpn, input.tlsVerification !== false, timeoutMs);
      socket = r.socket;
    } else {
      await tcpConnect(host, port, timeoutMs);
      socket = net.createConnection({ host, port });
      await new Promise((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
      });
    }
    const r = await httpUpgrade(socket, {
      path: input.wsPath || '/',
      host: input.httpHost || input.wsHost || host,
      timeoutMs
    });
    try { socket.destroy(); } catch {}
    if (r.status === 101) {
      return stage('ws', 'WebSocket Upgrade', 'PASS', {
        description: 'HTTP Upgrade trả về 101 Switching Protocols.',
        detail: `status=101, host=${input.httpHost || input.wsHost || host}, path=${redact(input.wsPath || '/')}`,
        durationMs: Date.now() - t0
      });
    }
    const known = HTTP_CODES[r.status];
    return stage('ws', 'WebSocket Upgrade', 'FAIL', {
      code: known ? known.code : r.status ? `WS_HTTP_${r.status}` : 'WS_UPGRADE_FAILED',
      description: `HTTP Upgrade trả về ${r.status || r.reason} thay vì 101.`,
      fix: known ? known.fix : 'Kiểm tra cấu hình WebSocket trên server và reverse proxy.',
      detail: `path=${redact(input.wsPath || '/')}`, durationMs: Date.now() - t0
    });
  } catch (e) {
    const c = classifySocketError(e);
    return stage('ws', 'WebSocket Upgrade', 'FAIL', {
      stage: c.stage, code: c.code, description: `WebSocket upgrade thất bại: ${e.code || e.message}.`,
      fix: c.fix, detail: `path=${redact(input.wsPath || '/')}`, durationMs: Date.now() - t0
    });
  } finally {
    try { if (socket && !socket.destroyed) socket.destroy(); } catch {}
  }
}

async function internetStage(timeoutMs) {
  const t0 = Date.now();
  const targets = [['1.1.1.1', 443], ['8.8.8.8', 443]];
  const results = await Promise.all(targets.map(async ([h, p]) => {
    try { await tcpConnect(h, p, timeoutMs); return true; } catch { return false; }
  }));
  const ok = results.some(Boolean);
  return stage('internet', 'Internet Reachability', ok ? 'PASS' : 'FAIL', {
    code: ok ? 'OK' : 'INTERNET_UNREACHABLE',
    description: ok ? 'Internet đầu vào (ngoài tunnel) còn kết nối.'
      : 'Internet đầu vào mất kết nối — không phải lỗi VPN.',
    fix: ok ? '' : 'Kiểm tra Wi-Fi/4G/5G, modem và route mặc định trước khi sửa cấu hình VPN.',
    detail: `1.1.1.1=${results[0] ? 'ok' : 'fail'}, 8.8.8.8=${results[1] ? 'ok' : 'fail'}`,
    durationMs: Date.now() - t0
  });
}

async function probeWsDomain(input = {}, options = {}) {
  const timeoutMs = Math.max(500, Math.min(15000, Number(input.timeoutMs || options.timeoutMs) || 6000));
  const host = String(input.domain || input.destinationDomain || '').trim();
  const port = Number(input.port || 443);
  const errors = [];
  if (!host) errors.push({ code: 'invalid_domain', description: 'Chưa nhập Domain.' });
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push({ code: 'invalid_port', description: 'Port không hợp lệ.' });
  if (errors.length) {
    return { ok: false, checked_at: new Date().toISOString(), stages: [], errors,
      note: 'Kiểm tra bị hủy vì dữ liệu đầu vào không hợp lệ.' };
  }
  const dnsResult = await resolveStage(host, String(input.dnsServer || '').trim(), timeoutMs);
  let results = [dnsResult];
  if (dnsResult.status !== 'PASS') {
    results.push(stage('tcp', 'TCP Connect', 'SKIPPED', { code: 'DEPENDENCY_FAILED', description: 'Bỏ qua vì DNS thất bại.' }));
    results.push(stage('tls', 'TLS Handshake', 'SKIPPED', { code: 'DEPENDENCY_FAILED', description: 'Bỏ qua vì DNS thất bại.' }));
    results.push(stage('ws', 'WebSocket Upgrade', 'SKIPPED', { code: 'DEPENDENCY_FAILED', description: 'Bỏ qua vì DNS thất bại.' }));
  } else {
    const tcpResult = await tcpStage(host, port, timeoutMs);
    results.push(tcpResult);
    if (tcpResult.status !== 'PASS') {
      results.push(stage('tls', 'TLS Handshake', 'SKIPPED', { code: 'DEPENDENCY_FAILED', description: 'Bỏ qua vì TCP thất bại.' }));
      results.push(stage('ws', 'WebSocket Upgrade', 'SKIPPED', { code: 'DEPENDENCY_FAILED', description: 'Bỏ qua vì TCP thất bại.' }));
    } else if (input.tls !== false) {
      const tlsResult = await tlsStage(host, port, input.sni || input.wsHost || host, input.alpn, input.tlsVerification !== false, timeoutMs);
      results.push(tlsResult);
      results.push(tlsResult.status === 'PASS'
        ? await wsStage(host, port, input, timeoutMs)
        : stage('ws', 'WebSocket Upgrade', 'SKIPPED', { code: 'DEPENDENCY_FAILED', description: 'Bỏ qua vì TLS thất bại.' }));
    } else {
      results.push(stage('tls', 'TLS Handshake', 'SKIPPED', { code: 'TLS_DISABLED', description: 'TLS đang tắt theo cấu hình.' }));
      results.push(await wsStage(host, port, { ...input, tls: false }, timeoutMs));
    }
  }
  results.push(await internetStage(Math.min(timeoutMs, 3000)));
  const pathStages = results.filter((r) => ['dns', 'tcp', 'tls', 'ws'].includes(r.id));
  const firstFailure = pathStages.find((r) => r.status === 'FAIL');
  results.push(stage('tunnel', 'Tunnel Initialization', 'UNKNOWN', {
    code: 'UNVERIFIED',
    description: 'Không thể chứng minh tunnel truyền dữ liệu chỉ từ handshake. Xác minh bằng lưu lượng thật trên device.',
    fix: 'Đối chiếu last_traffic_at trong /api/vpn/status sau khi kết nối.'
  }));
  return {
    ok: !firstFailure && !errors.length,
    checked_at: new Date().toISOString(),
    target: { host, port, sni: input.sni || host, wsHost: input.httpHost || input.wsHost || host, path: redact(input.wsPath || '/') },
    stages: results,
    failure: firstFailure ? {
      code: firstFailure.code, stage: firstFailure.stage,
      description: firstFailure.description, fix: firstFailure.fix,
      timestamp: firstFailure.checked_at
    } : null,
    summary: {
      pass: results.filter((r) => r.status === 'PASS').length,
      fail: results.filter((r) => r.status === 'FAIL').length,
      skipped: results.filter((r) => r.status === 'SKIPPED').length,
      unknown: results.filter((r) => r.status === 'UNKNOWN').length
    },
    note: 'DNS/TCP/TLS/WS được đo từ server. Token và path nhạy cảm được che trong kết quả. Không xác thực chứng chỉ bị bỏ qua.'
  };
}

module.exports = { probeWsDomain, redact, classifySocketError, HTTP_CODES };
