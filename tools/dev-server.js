// 로컬 테스트 서버 (vercel dev 대신): 정적 파일 + /api/<이름> 을 Vercel 과 같은 방식으로 실행합니다.
// 실행:  node --env-file=.env tools/dev-server.js        → http://localhost:5600
// 포트 바꾸기: node --env-file=.env tools/dev-server.js 3000
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const port = Number(process.argv[2] || 5600);
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon' };
const BLOCK = /(^|[\\/])(\.[^\\/]*|tools|setup|docs|tests|api|node_modules|package(-lock)?\.json|vercel\.json)([\\/]|$)|\.(xlsx?|csv|hwpx?)$/i; // 비밀·설정·원본 자료는 내보내지 않음

// CSP 의 Supabase 주소는 로컬에서 실제로 연결한 주소로 바꿉니다.
function supabaseOrigin() {
  try { return new URL(process.env.SUPABASE_URL).origin; } catch { return "'self'"; }
}

// 배포 환경과 같은 보안 헤더(CSP 등)를 로컬에서도 적용합니다.
function vercelHeaders(pathname) {
  const file = path.join(root, 'vercel.json');
  if (!fs.existsSync(file)) return [];
  const rules = JSON.parse(fs.readFileSync(file, 'utf8')).headers || [];
  return rules.filter((h) => new RegExp(`^${h.source}$`).test(pathname)).flatMap((h) => h.headers)
    .map((h) => ({ key: h.key, value: h.value.replace(/https:\/\/[A-Za-z0-9-]+\.supabase\.co/, supabaseOrigin()) }));
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  for (const h of vercelHeaders(url.pathname)) res.setHeader(h.key, h.value);
  const m = url.pathname.match(/^\/api\/([A-Za-z0-9-]+)$/);
  if (m) {
    const file = path.join(root, 'api', `${m[1]}.js`);
    if (!fs.existsSync(file)) { res.statusCode = 404; return res.end('{"ok":false}'); }
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { req.body = raw ? JSON.parse(raw) : undefined; } catch { req.body = raw; }
      req.query = Object.fromEntries(url.searchParams);
      res.status = (c) => { res.statusCode = c; return res; };
      res.json = (o) => { if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(o)); };
      delete require.cache[require.resolve(file)]; // 코드 수정이 바로 반영되게
      Promise.resolve(require(file)(req, res)).catch((e) => { console.error(e); res.statusCode = 500; res.end('{"ok":false}'); });
    });
    return;
  }
  let rel;
  try { rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname); } catch { res.statusCode = 400; return res.end('bad request'); }
  const file = path.join(root, rel);
  if (!file.startsWith(root + path.sep) || BLOCK.test(path.relative(root, file)) || rel.startsWith('/api/')) { res.statusCode = 404; return res.end('not found'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    res.end(data);
  });
}).listen(port, '127.0.0.1', () => console.log(`로컬 서버: http://localhost:${port}  (끄려면 Ctrl+C)  · 저장소: ${(process.env.DATA_BACKEND || 'supabase')}`));
