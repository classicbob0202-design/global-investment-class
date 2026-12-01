// 서버 함수 공통 도우미: 요청 본문 읽기, 글자 정리, 오류 응답

function text(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
}

function readBody(req) {
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
}

function onlyMethod(req, res, method) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== method) {
    res.setHeader('Allow', method);
    res.status(405).json({ ok: false, message: `${method} 요청만 받습니다.` });
    return false;
  }
  return true;
}

function notReady(res, where, missing) {
  console.error(`[${where}] 환경변수 확인 필요: ${missing.join(', ')}`);
  return res.status(503).json({ ok: false, message: '아직 준비 중이에요. 잠시 후 다시 시도해 주세요.' });
}

module.exports = { text, readBody, onlyMethod, notReady };
