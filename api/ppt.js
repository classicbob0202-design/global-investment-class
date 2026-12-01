// POST /api/ppt   body: { studentNo, code, action, … }
// - action: 'list'      접수 기간과 본인 제출 내역
// - action: 'prepare'   { fileName, size }  → 업로드 주소. 브라우저가 이 주소로 파일을 직접 보냅니다.
// - action: 'complete'  { id }              → DB 가 파일을 확인한 뒤 제출 완료로 바꿉니다.

const db = require('./_lib/backend.js');
const storage = require('./_lib/storage.js');
const { text } = require('./_lib/http.js');
const { studentApi } = require('./_lib/student.js');

const MAX_BYTES = 20 * 1024 * 1024;
const TYPES = {
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

// 교체된 이전 파일 삭제. 실패해도 새 제출에는 영향이 없고, 다음 요청 때 다시 시도합니다.
async function cleanUp(files) {
  for (const f of files || []) {
    try {
      await storage.remove(f.path);
      await db.rpc('mark_ppt_deleted', { p_id: f.id });
    } catch (err) {
      console.error('[api/ppt] 이전 파일 삭제 실패', f.id, err && err.message);
    }
  }
}

async function prepare(body, rpc) {
  const fileName = text(body.fileName, 200);
  const ext = (/\.(pptx?)$/i.exec(fileName) || [])[1]?.toLowerCase();
  if (!ext || !Number.isSafeInteger(body.size) || body.size < 1 || body.size > MAX_BYTES) {
    return { ok: false, reason: 'bad_file' };
  }
  const r = await rpc('prepare_ppt', { p_original_name: fileName, p_ext: ext, p_size: body.size });
  if (!r.ok) return r;
  await cleanUp(r.cleanup);
  return { ok: true, id: r.id, uploadUrl: await storage.signUpload(r.path), contentType: TYPES[ext] };
}

async function complete(body, rpc) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text(body.id, 40))) {
    return { ok: false, reason: 'bad_request' };
  }
  const r = await rpc('complete_ppt', { p_id: body.id.trim() });
  if (!r.ok) return r;
  await cleanUp(r.cleanup);
  return { ok: true };
}

module.exports = studentApi('api/ppt', (body, rpc) => {
  if (body.action === 'list') return rpc('get_my_ppt');
  if (body.action === 'prepare') return prepare(body, rpc);
  if (body.action === 'complete') return complete(body, rpc);
  return { ok: false, reason: 'bad_request' };
});
