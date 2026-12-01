// 데이터 저장소 어댑터: 같은 코드로 Airtable 과 Supabase 를 모두 쓸 수 있게 합니다.
// .env 의 DATA_BACKEND=airtable | supabase 로 고릅니다. (이 프로젝트의 기본값은 supabase)
// 키는 서버 환경변수에서만 읽고, 브라우저로 절대 보내지 않습니다.
//
// config.js 의 테이블/컬럼은 { airtable: '한글이름', supabase: 'english_name' } 모양입니다.
// pick() 이 현재 백엔드에 맞는 이름을 골라 줍니다.

const BACKEND = (process.env.DATA_BACKEND || 'supabase').trim().toLowerCase();

function pick(def) {
  if (def == null) return undefined;
  if (typeof def === 'string') return def;
  return def[BACKEND];
}

// 환경변수 확인: 빠진 이름 목록을 돌려줍니다 (값은 절대 로그에 남기지 않음)
function missingEnv() {
  const need = BACKEND === 'supabase' ? ['SUPABASE_URL', 'SUPABASE_SECRET_KEY'] : ['AIRTABLE_TOKEN', 'AIRTABLE_BASE_ID'];
  const missing = need.filter((k) => !process.env[k] || !process.env[k].trim());
  // 키 값에 한글/공백이 섞이면 HTTP 헤더에 넣을 수 없습니다 (실제로 자주 생기는 실수)
  for (const k of need) {
    const v = process.env[k];
    if (v && /[^\x21-\x7e]/.test(v.trim())) missing.push(`${k}(값에 한글이나 공백이 섞여 있음)`);
  }
  return missing;
}

// ---------- Airtable ----------
function atUrl(table, query) {
  const base = `https://api.airtable.com/v0/${encodeURIComponent(process.env.AIRTABLE_BASE_ID.trim())}/${encodeURIComponent(table)}`;
  return query ? `${base}?${query}` : base;
}
function atHeaders() {
  return { Authorization: `Bearer ${process.env.AIRTABLE_TOKEN.trim()}`, 'Content-Type': 'application/json' };
}
// Airtable 수식 안에 넣는 문자열을 안전하게 감쌉니다 (수식 주입 방지)
function atString(v) {
  return '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

async function atInsert(table, row) {
  const r = await fetch(atUrl(table), {
    method: 'POST',
    headers: atHeaders(),
    body: JSON.stringify({ records: [{ fields: row }], typecast: true }),
  });
  if (!r.ok) throw new Error(`Airtable 저장 실패 ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const json = await r.json();
  return json.records && json.records[0] && json.records[0].id;
}

// where: { 컬럼: 값 } (모두 같아야 함), whereTrue: 체크박스 컬럼, sort: { column, direction }
async function atSelect(table, { where = {}, whereTrue, sort, limit = 1000 } = {}) {
  const conds = Object.entries(where).map(([c, v]) => `{${c}}=${atString(v)}`);
  if (whereTrue) conds.push(`{${whereTrue}}`);
  const rows = [];
  let offset = '';
  do {
    const q = new URLSearchParams({ pageSize: '100' });
    if (conds.length) q.set('filterByFormula', conds.length === 1 ? conds[0] : `AND(${conds.join(',')})`);
    if (sort) { q.set('sort[0][field]', sort.column); q.set('sort[0][direction]', sort.direction || 'asc'); }
    if (offset) q.set('offset', offset);
    const r = await fetch(atUrl(table, q.toString()), { headers: atHeaders() });
    if (!r.ok) throw new Error(`Airtable 읽기 실패 ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const json = await r.json();
    for (const rec of json.records || []) rows.push({ id: rec.id, ...rec.fields });
    offset = json.offset || '';
  } while (offset && rows.length < limit);
  return rows.slice(0, limit);
}

// ---------- Supabase (REST, PostgREST) ----------
function sbUrl(path) {
  return `${process.env.SUPABASE_URL.trim().replace(/\/+$/, '')}/rest/v1/${path}`;
}
function sbHeaders(extra) {
  const key = process.env.SUPABASE_SECRET_KEY.trim();
  const h = { apikey: key, 'Content-Type': 'application/json', ...extra };
  // 옛 service_role 키(JWT, eyJ… 로 시작)는 Authorization 헤더도 필요합니다. 새 sb_secret_ 키는 apikey 만으로 충분합니다.
  if (key.startsWith('eyJ')) h.Authorization = `Bearer ${key}`;
  return h;
}

async function sbInsert(table, row) {
  const r = await fetch(sbUrl(encodeURIComponent(table)), {
    method: 'POST',
    headers: sbHeaders({ Prefer: 'return=representation' }),
    body: JSON.stringify(row),
  });
  if (!r.ok) throw new Error(`Supabase 저장 실패 ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const json = await r.json();
  return Array.isArray(json) && json[0] ? json[0].id : undefined;
}

async function sbSelect(table, { where = {}, whereTrue, sort, limit = 1000, columns = '*' } = {}) {
  const q = new URLSearchParams({ select: columns });
  for (const [c, v] of Object.entries(where)) q.append(c, `eq.${v}`);
  if (whereTrue) q.append(whereTrue, 'is.true');
  if (sort) q.set('order', `${sort.column}.${sort.direction === 'desc' ? 'desc' : 'asc'}`);
  q.set('limit', String(limit));
  const r = await fetch(sbUrl(`${encodeURIComponent(table)}?${q.toString()}`), { headers: sbHeaders() });
  if (!r.ok) throw new Error(`Supabase 읽기 실패 ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

async function sbRpc(fn, args) {
  const r = await fetch(sbUrl(`rpc/${encodeURIComponent(fn)}`), {
    method: 'POST',
    headers: sbHeaders(),
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`Supabase 함수 실패 ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

module.exports = {
  BACKEND,
  pick,
  missingEnv,
  insert: (table, row) => (BACKEND === 'supabase' ? sbInsert(table, row) : atInsert(table, row)),
  select: (table, opts) => (BACKEND === 'supabase' ? sbSelect(table, opts) : atSelect(table, opts)),
  rpc: sbRpc,
  sbHeaders,
};
