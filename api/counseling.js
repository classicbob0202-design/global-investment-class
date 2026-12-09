// POST /api/counseling   body: { studentNo, code, action, … }
// - action: 'list'    본인 상담 신청 목록 (학생이 쓴 칸과 상태만)
// - action: 'submit'  { phone, date, time, message, agree }  검사와 저장은 DB 함수가 합니다.
// 연습 입장은 여러 학생이 한 계정을 함께 쓰므로 상담에 쓰지 않습니다.

const { studentApi } = require('./_lib/student.js');

const str = (v, max) => (typeof v === 'string' && v.length <= max ? v.trim() : null);

module.exports = studentApi('api/counseling', (body, rpc) => {
  if (body.practice === true) return { ok: false, reason: 'practice_counsel' };
  if (body.action === 'list') return rpc('get_my_counseling');
  if (body.action === 'submit') {
    const v = { phone: str(body.phone, 20), date: str(body.date, 10), time: str(body.time, 20), message: str(body.message, 1000) };
    if (Object.values(v).some((x) => x === null) || body.agree !== true) return { ok: false, reason: 'bad_request' };
    return rpc('submit_counseling', { p_phone: v.phone, p_date: v.date, p_time: v.time, p_message: v.message, p_agree: true });
  }
  return { ok: false, reason: 'bad_request' };
});
