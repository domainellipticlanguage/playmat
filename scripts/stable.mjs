/**
 * A copy of Playmat to play with while the working tree is being changed:
 * http://localhost:5174, with a room server of its own. It stays put until you
 * press the button at the top, which rebuilds it from the files as they are,
 * committed or not. If they don't build, it stays on the old one.
 *
 *   npm run stable
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const HOME = path.join(ROOT, '.stable');
const PORT = Number(process.env.PORT || 5174);
const ROOMS = PORT + 3614;
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
const run = (cmd, args, cwd) =>
  new Promise((ok, no) => {
    const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (out += d));
    p.on('error', no);
    p.on('close', (code) => (code ? no(new Error(out.slice(-1500))) : ok(out)));
  });

let running = null;
let rooms = null;
let busy = null;

function startRooms() {
  rooms?.kill();
  // Straight to node: killing a wrapper would leave the server behind.
  rooms = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: path.join(HOME, 'app/local-server'), env: { ...process.env, PORT: String(ROOMS) }, stdio: ['ignore', 'inherit', 'inherit'],
  });
}

const PARTS = ['web', 'shared', 'local-server', 'package.json', 'tsconfig.base.json'];
const hashes = new Map();

/** Every file that goes into a build, as it is on disk now: committed or not,
 * but nothing that's gitignored. */
function files() {
  const out = {};
  for (const f of git('ls-files', '-coz', '--exclude-standard', '--', ...PARTS).split('\0').filter(Boolean)) {
    const at = statSync(path.join(ROOT, f), { throwIfNoEntry: false });
    if (!at?.isFile()) continue;
    const stamp = `${at.mtimeMs} ${at.size}`;
    if (hashes.get(f)?.stamp !== stamp) hashes.set(f, { stamp, hash: createHash('sha1').update(readFileSync(path.join(ROOT, f))).digest('hex') });
    out[f] = hashes.get(f).hash;
  }
  return out;
}

const differing = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => a[f] !== b[f]);
const forRooms = (f) => /^(shared|local-server)\//.test(f);

/** Build what's in the working tree off to one side, then swap it in. */
async function update() {
  const now = { sha: git('rev-parse', 'HEAD'), files: files() };
  const next = path.join(HOME, 'next');
  rmSync(next, { recursive: true, force: true });
  mkdirSync(path.join(next, 'node_modules/@playmat'), { recursive: true });
  for (const f of Object.keys(now.files)) {
    mkdirSync(path.dirname(path.join(next, f)), { recursive: true });
    copyFileSync(path.join(ROOT, f), path.join(next, f));
  }
  // Its own shared code; everything else from the repo's node_modules, above.
  symlinkSync('../../shared', path.join(next, 'node_modules/@playmat/shared'));
  await run(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build'], path.join(next, 'web'));
  const app = path.join(HOME, 'app');
  // Open tables live in the room server's memory: leave it be if it's the same.
  const same = running && !differing(running.files, now.files).some(forRooms);
  if (same) {
    const fresh = path.join(app, 'web/dist');
    rmSync(fresh, { recursive: true, force: true });
    cpSync(path.join(next, 'web/dist'), fresh, { recursive: true });
    rmSync(next, { recursive: true, force: true });
  } else {
    rooms?.kill();
    rmSync(app, { recursive: true, force: true });
    renameSync(next, app);
    startRooms();
  }
  running = now;
  console.log(`[stable] ${git('log', '-1', '--format=%h %s', now.sha)}${git('status', '--porcelain', '--', ...PARTS) ? ' + uncommitted changes' : ''}`);
}

const refresh = () => (busy ??= update().finally(() => (busy = null)));

function status() {
  const changed = differing(running.files, files());
  const latest = git('rev-parse', 'HEAD');
  const commits = latest === running.sha ? [] : git('log', '--format=%s', `${running.sha}..${latest}`).split('\n').filter(Boolean);
  const loose = git('status', '--porcelain', '--', ...PARTS).split('\n').filter(Boolean).length;
  const news = !changed.length ? [] : [...commits, ...(loose ? [`Uncommitted changes in ${loose} file${loose > 1 ? 's' : ''}`] : [])];
  return { running: running.sha, news, changed: changed.length > 0, keepsTables: !changed.some(forRooms) };
}

const BUTTON = `<button id="stable-refresh" style="right:12px;top:7px;white-space:nowrap;z-index:2147483647;font:12px system-ui;padding:5px 10px;border-radius:14px;border:1px solid #555;background:#161616;color:#999;cursor:pointer;opacity:.75"></button>
<script>(() => {
  const b = document.getElementById('stable-refresh');
  let busy = false;
  // In the top bar, in line with the app's own buttons so that it can't cover
  // any. In the corner where there's no bar. React comes and goes around it.
  const settle = () => {
    const spacer = document.querySelector('.topbar .spacer');
    if (spacer ? spacer.nextSibling !== b : b.parentNode !== document.body) spacer ? spacer.after(b) : document.body.append(b);
    b.style.position = spacer ? 'static' : 'fixed';
  };
  settle();
  setInterval(settle, 300);
  const look = async () => {
    if (busy) return;
    const s = await fetch('/__stable').then((r) => r.json()).catch(() => null);
    if (busy) return;
    b.textContent = !s ? 'stable: not running' : s.changed ? '↻ Refresh' : '✓ Up to date';
    b.style.color = s && s.changed ? '#f0c24b' : '#999';
    b.title = !s ? '' : s.changed ? s.news.join('\\n') + (s.keepsTables ? '' : '\\n\\nThe room server changed too: open tables will be lost.') : s.running.slice(0, 7);
  };
  b.onclick = async () => {
    busy = true;
    b.textContent = 'Building…';
    const r = await fetch('/__stable', { method: 'POST', headers: { 'x-stable': '1' } }).catch(() => null);
    if (r && r.ok) return location.reload();
    b.textContent = 'Build failed (still on the old one)';
    b.title = r ? await r.text() : '';
    setTimeout(() => { busy = false; look(); }, 6000);
  };
  look();
  setInterval(look, 15000);
})()</script>`;

const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', mp3: 'audio/mpeg', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', woff2: 'font/woff2', wasm: 'application/wasm', json: 'application/json', map: 'application/json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__stable') {
    // The header keeps other sites' pages from pressing the button.
    if (req.method === 'POST' && req.headers['x-stable']) {
      try {
        await refresh();
        res.end('ok');
      } catch (e) {
        res.writeHead(500).end(String(e.message));
      }
      return;
    }
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify(status()));
  }
  if (url.pathname.startsWith('/api')) {
    const up = http.request({ port: ROOMS, host: 'localhost', path: req.url, method: req.method, headers: { ...req.headers, host: `localhost:${ROOMS}` } }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.headersSent ? res.end() : res.writeHead(502).end());
    return req.pipe(up);
  }
  const dist = path.join(HOME, 'app/web/dist');
  const file = path.join(dist, path.normalize(decodeURIComponent(url.pathname)));
  const ext = path.extname(file).slice(1);
  const page = !ext || ext === 'html';
  if (!page && (!file.startsWith(dist + path.sep) || !existsSync(file))) return res.writeHead(404).end();
  res.setHeader('content-type', TYPES[page ? 'html' : ext] ?? 'application/octet-stream');
  res.setHeader('cache-control', 'no-cache');
  if (page) return res.end(readFileSync(path.join(dist, 'index.html'), 'utf8').replace('</body>', () => `${BUTTON}</body>`));
  res.end(readFileSync(file));
});
// The realtime socket, passed straight through.
server.on('upgrade', (req, socket, head) => {
  const up = net.connect(ROOMS, 'localhost', () => {
    const lines = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
    up.write(head);
    socket.pipe(up).pipe(socket);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
});

for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { rooms?.kill(); process.exit(); });
console.log('[stable] building…');
await refresh();
server.listen(PORT, 'localhost', () => console.log(`[stable] http://localhost:${PORT}`));
