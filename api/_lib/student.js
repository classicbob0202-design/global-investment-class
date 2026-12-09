// 학생용 API 공통 처리: 요청 확인 → 학번·확인코드 정리 → 동작 실행 → 한글 안내로 응답
// 실제 본인 확인은 DB 함수 안에서 매번 합니다. 여기서는 형식만 확인합니다.

const db = require('./backend.js');
const { text, readBody, onlyMethod, notReady } = require('./http.js');

// DB 함수가 돌려주는 reason → [HTTP 상태, 안내 문구]
const REASONS = {
  auth: [401, '학번 또는 확인코드가 맞지 않아요. 다시 확인해 주세요.'],
  bad_request: [400, '요청 형식이 올바르지 않습니다.'],
  practice_off: [403, '연습 입장이 꺼져 있습니다. 학번과 확인코드로 들어와 주세요.'],
  bad_credentials: [400, '학번과 확인코드를 정확히 입력해 주세요. 확인코드는 8자입니다.'],
  not_open: [409, '지금은 제출 기간이 아닙니다.'],
  already_submitted: [409, '이미 제출한 퀴즈입니다. 처음 제출한 답안으로 채점됩니다.'],
  bad_answers: [400, '모든 문제에 답했는지 확인해 주세요. 문제가 바뀌었을 수 있으니 목록도 새로고침해 주세요.'],
  bad_file: [400, '20MB 이하의 .ppt 또는 .pptx 파일만 제출할 수 있습니다.'],
  attempts: [409, '업로드 5번을 모두 사용했습니다. 담당 교수에게 문의해 주세요.'],
  storage_full: [507, '저장 공간이 부족해 업로드할 수 없습니다. 담당 교수에게 문의해 주세요.'],
  not_found: [404, '제출 정보를 찾을 수 없습니다. 파일을 다시 선택해 주세요.'],
  file_missing: [409, '파일이 아직 저장되지 않았습니다. 다시 제출해 주세요.'],
  bad_counseling: [400, '휴대폰 번호, 희망 날짜(오늘부터 60일 안의 화·목요일), 희망 시간, 상담 내용(1000자까지), 개인정보 동의를 확인해 주세요.'],
  too_many: [409, '아직 처리되지 않은 상담 신청이 3개 있습니다. 상담이 확정되거나 끝난 뒤 다시 신청해 주세요.'],
  practice_counsel: [403, '연습 입장으로는 상담을 신청할 수 없습니다. 학번과 확인코드로 확인해 주세요.'],
  practice_faq: [403, '연습 입장으로는 질문봇을 쓸 수 없습니다. 학번과 확인코드로 확인해 주세요.'],
  bad_question: [400, '질문을 500자 안으로 입력해 주세요.'],
  daily_limit: [429, '오늘 질문 20개를 모두 썼습니다. 내일 다시 질문하거나 수업 시간에 물어봐 주세요.'],
  faq_off: [503, '질문봇이 아직 준비되지 않았습니다. 담당 교수에게 문의해 주세요.'],
};
const FAILED = '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 확인코드는 공백·하이픈을 빼고 대문자로 바꿉니다. 형식이 틀리면 null.
// 연습 입장(practice: true)은 서버 환경변수의 공용 연습 계정을 씁니다. 환경변수를 지우면 꺼집니다.
function credentials(body) {
  const src = body.practice === true
    ? { studentNo: process.env.PRACTICE_STUDENT_NO, code: process.env.PRACTICE_CODE }
    : body;
  const studentNo = text(src.studentNo, 21);
  const code = text(src.code, 32).replace(/[\s-]/g, '').toUpperCase();
  if (!/^[A-Za-z0-9-]{4,20}$/.test(studentNo) || !/^[2-9A-HJKMNP-Z]{8}$/.test(code)) return null;
  return { studentNo, code };
}

async function reply(res, result) {
  if (result && result.ok) return res.status(200).json(result);
  const reason = result && Object.hasOwn(REASONS, result.reason) ? result.reason : null;
  if (!reason) throw new Error('DB 함수의 응답을 알 수 없음');
  if (reason === 'auth') await wait(600); // 무작위 대입을 느리게
  const [status, message] = REASONS[reason];
  return res.status(status).json({ ok: false, reason, message });
}

// run(body, rpc): rpc(함수이름, 추가인자)는 학번과 확인코드를 자동으로 붙입니다.
function studentApi(where, run) {
  return async function handler(req, res) {
    if (!onlyMethod(req, res, 'POST')) return;
    try {
      const body = readBody(req);
      if (!body) return await reply(res, { ok: false, reason: 'bad_request' });
      const me = credentials(body);
      if (!me) return await reply(res, { ok: false, reason: body.practice === true ? 'practice_off' : 'bad_credentials' });

      const missing = db.missingEnv();
      if (missing.length) return notReady(res, where, missing);

      const rpc = (fn, args) => db.rpc(fn, { p_student_no: me.studentNo, p_code: me.code, ...args });
      await reply(res, await run(body, rpc));
    } catch (err) {
      console.error(`[${where}]`, err && err.message); // 확인코드와 업로드 주소는 기록하지 않음
      res.status(502).json({ ok: false, message: FAILED });
    }
  };
}

module.exports = { credentials, reply, studentApi };
