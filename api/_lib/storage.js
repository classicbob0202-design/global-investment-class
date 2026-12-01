// Supabase Storage(비공개 'ppt' 버킷) 도우미. 비밀 키는 서버에서만 사용합니다.

const { sbHeaders } = require('./backend.js');

const BUCKET = 'ppt';

async function request(method, path, body) {
  const base = `${process.env.SUPABASE_URL.trim().replace(/\/+$/, '')}/storage/v1`;
  const r = await fetch(`${base}/${path}`, { method, headers: sbHeaders(), body: JSON.stringify(body) });
  // 응답 본문에는 업로드 토큰이 들어갈 수 있으므로 오류에는 상태 코드만 남깁니다.
  if (!r.ok) throw new Error(`Storage ${method} 실패 ${r.status}`);
  return { base, json: await r.json() };
}

// 정해진 경로에 한 번만 쓸 수 있는 업로드 주소 (2시간 유효, x-upsert 를 보내지 않아 덮어쓰기 불가)
async function signUpload(path) {
  const { base, json } = await request('POST', `object/upload/sign/${BUCKET}/${path}`, {});
  if (!json || typeof json.url !== 'string') throw new Error('Storage 업로드 주소가 없음');
  return base + json.url;
}

// 이미 없는 파일을 지워도 성공으로 처리됩니다.
async function remove(path) {
  await request('DELETE', `object/${BUCKET}`, { prefixes: [path] });
}

module.exports = { signUpload, remove };
