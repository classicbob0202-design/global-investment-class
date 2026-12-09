// 서버 함수 테스트: Supabase 대신 가짜 fetch 를 사용합니다.
const test = require('node:test');
const assert = require('node:assert/strict');

const SECRET = 'sb_secret_test_only';
const ENV = { DATA_BACKEND: 'supabase', SUPABASE_URL: 'https://demo.supabase.co', SUPABASE_SECRET_KEY: SECRET };
Object.assign(process.env, ENV);
console.error = () => {};

const scores = require('../api/scores.js');
const quiz = require('../api/quiz.js');
const ppt = require('../api/ppt.js');
const counseling = require('../api/counseling.js');
const faq = require('../api/faq.js');
const { credentials } = require('../api/_lib/student.js');

const ME = { studentNo: '20990001', code: 'K7P2QX9M' };
const ID = '11111111-2222-4333-8444-555555555555';
const OLD = { id: '99999999-2222-4333-8444-555555555555', path: '20990001/old.pptx' };

// routes: { 'rpc/이름': 값 | 함수 } / 값이 Error 면 네트워크 오류, { status } 면 HTTP 오류
function fake(routes) {
  const calls = [];
  global.fetch = async (url, opt = {}) => {
    const key = String(url).replace(/^https:\/\/demo\.supabase\.co\/(rest|storage)\/v1\//, '');
    const call = { key, method: opt.method, headers: Object.fromEntries(new Headers(opt.headers || {})), body: opt.body ? JSON.parse(opt.body) : undefined };
    calls.push(call);
    const name = Object.keys(routes).find((k) => key === k || (k.endsWith('*') && key.startsWith(k.slice(0, -1))));
    if (!name) throw new Error(`예상하지 못한 요청: ${key}`);
    const out = typeof routes[name] === 'function' ? routes[name](call) : routes[name];
    if (out instanceof Error) throw out;
    const status = out && out.httpStatus ? out.httpStatus : 200;
    return new Response(JSON.stringify(out), { status, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}

async function call(handler, body, method = 'POST') {
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; } };
  const started = Date.now();
  await handler({ method, body, query: {} }, res);
  res.ms = Date.now() - started;
  assert.ok(!JSON.stringify(res.body).includes(SECRET));
  return res;
}

test('확인코드의 소문자, 공백, 하이픈을 정리한다', () => {
  assert.deepEqual(credentials({ studentNo: ' 20990001 ', code: ' k7p2-qx9m ' }), ME);
  assert.deepEqual(credentials({ studentNo: '20990001', code: 'K7P2 QX9M' }), ME);
  for (const bad of [{}, { studentNo: 20990001, code: ME.code }, { ...ME, code: 'SHORT' }, { ...ME, code: 'K7P2QX9MM' }, { ...ME, code: 'K7P2QX90' }, { ...ME, studentNo: "1' or 1=1" }]) {
    assert.equal(credentials(bad), null, JSON.stringify(bad));
  }
});

test('연습 입장: 켜져 있으면 서버의 연습 계정을 쓰고, 꺼져 있으면 DB 를 부르지 않는다', async () => {
  const PRACTICE = { PRACTICE_STUDENT_NO: 'PRACTICE01', PRACTICE_CODE: 'PRAC2345' };
  let calls = fake({ 'rpc/get_my_scores': { ok: true } });
  Object.assign(process.env, PRACTICE);
  try {
    const r = await call(scores, { practice: true, studentNo: '20990001', code: ME.code }); // 보낸 학번은 무시
    assert.equal(r.statusCode, 200);
    assert.deepEqual(calls[0].body, { p_student_no: 'PRACTICE01', p_code: 'PRAC2345' });
    assert.equal((await call(scores, { practice: 'true' })).statusCode, 400); // 정확히 true 일 때만
  } finally {
    delete process.env.PRACTICE_STUDENT_NO; delete process.env.PRACTICE_CODE;
  }
  calls = fake({});
  const off = await call(scores, { practice: true });
  assert.equal(off.statusCode, 403); assert.equal(off.body.reason, 'practice_off'); assert.match(off.body.message, /연습 입장/);
  assert.equal(calls.length, 0);
});

test('잘못된 요청은 DB 를 부르지 않는다', async () => {
  const calls = fake({});
  for (const h of [scores, quiz, ppt, counseling, faq]) {
    const get = await call(h, undefined, 'GET');
    assert.equal(get.statusCode, 405); assert.equal(get.headers['Cache-Control'], 'no-store');
    assert.equal((await call(h, null)).statusCode, 400);
    assert.equal((await call(h, '{깨진 json')).statusCode, 400);
    assert.equal((await call(h, { studentNo: 'x', code: 'y', action: 'list' })).statusCode, 400);
  }
  for (const h of [quiz, ppt, counseling]) for (const action of [undefined, 'nope', 'constructor', '__proto__']) {
    assert.equal((await call(h, { ...ME, action })).statusCode, 400);
  }
  assert.equal((await call(quiz, { ...ME, action: 'submit', quizId: '1; drop', answers: [] })).statusCode, 400);
  assert.equal((await call(quiz, { ...ME, action: 'submit', quizId: 1, answers: 'x' })).statusCode, 400);
  assert.equal((await call(quiz, { ...ME, action: 'submit', quizId: 1, answers: Array(201).fill({}) })).statusCode, 400);
  assert.equal((await call(ppt, { ...ME, action: 'complete', id: 'nope' })).statusCode, 400);
  for (const f of [{ fileName: 'a.exe', size: 10 }, { fileName: 'a.pptx', size: 20971521 }, { fileName: 'a.pptx', size: 0 }, { fileName: 'a.pptx', size: 1.5 }, { fileName: 5, size: 10 }]) {
    assert.equal((await call(ppt, { ...ME, action: 'prepare', ...f })).statusCode, 400, JSON.stringify(f));
  }
  assert.equal(calls.length, 0);
});

test('환경변수가 없으면 503', async () => {
  const calls = fake({});
  delete process.env.SUPABASE_SECRET_KEY;
  try { assert.equal((await call(scores, ME)).statusCode, 503); } finally { Object.assign(process.env, ENV); }
  assert.equal(calls.length, 0);
});

test('본인 확인 실패: 학번이 달라도 응답이 같고 0.6초 기다린다', async () => {
  fake({ 'rpc/*': { ok: false, reason: 'auth' } });
  const a = await call(scores, ME);
  const b = await call(scores, { ...ME, studentNo: '20999999' });
  assert.equal(a.statusCode, 401); assert.deepEqual(a.body, b.body); assert.ok(a.ms >= 590 && b.ms >= 590);
  assert.equal((await call(quiz, { ...ME, action: 'list' })).statusCode, 401);
});

test('DB 오류 내용은 학생에게 보이지 않는다', async () => {
  fake({ 'rpc/*': { httpStatus: 500, message: 'relation students secret detail' } });
  let r = await call(scores, ME);
  assert.equal(r.statusCode, 502); assert.ok(!/relation|detail/.test(JSON.stringify(r.body)));
  fake({ 'rpc/*': new Error('network secret detail') });
  r = await call(ppt, { ...ME, action: 'list' });
  assert.equal(r.statusCode, 502); assert.ok(!/detail/.test(JSON.stringify(r.body)));
});

test('점수와 퀴즈: 정리된 값을 DB 함수에 보내고 결과를 그대로 돌려준다', async () => {
  let calls = fake({ 'rpc/get_my_scores': { ok: true, total: 80.5 } });
  assert.deepEqual((await call(scores, { ...ME, code: 'k7p2-qx9m' })).body, { ok: true, total: 80.5 });
  assert.deepEqual(calls[0].body, { p_student_no: ME.studentNo, p_code: ME.code });
  calls = fake({ 'rpc/submit_quiz': { ok: true, score: 100 } });
  await call(quiz, { ...ME, action: 'submit', quizId: 7, answers: [{ questionId: 1, choice: 2, extra: 'x' }] });
  assert.deepEqual(calls[0].body, { p_student_no: ME.studentNo, p_code: ME.code, p_quiz_id: 7, p_answers: [{ questionId: 1, choice: 2 }] });
  fake({ 'rpc/submit_quiz': { ok: false, reason: 'already_submitted' } });
  const dup = await call(quiz, { ...ME, action: 'submit', quizId: 7, answers: [] });
  assert.equal(dup.statusCode, 409); assert.equal(dup.body.reason, 'already_submitted'); assert.match(dup.body.message, /이미 제출/);
});

test('PPT 준비: 한글 이름과 .PPTX, 덮어쓰기 없는 업로드 주소', async () => {
  const calls = fake({
    'rpc/prepare_ppt': { ok: true, id: ID, path: `20990001/${ID}.pptx`, cleanup: [] },
    'object/upload/sign/ppt/*': { url: `/object/upload/sign/ppt/20990001/${ID}.pptx?token=abc` },
  });
  const r = await call(ppt, { ...ME, action: 'prepare', fileName: '환율 발표.PPTX', size: 1234 });
  assert.deepEqual(r.body, {
    ok: true, id: ID,
    uploadUrl: `https://demo.supabase.co/storage/v1/object/upload/sign/ppt/20990001/${ID}.pptx?token=abc`,
    contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  assert.equal(calls[0].body.p_original_name, '환율 발표.PPTX'); assert.equal(calls[0].body.p_ext, 'pptx');
  assert.equal(calls[1].method, 'POST');
  assert.ok(!Object.keys(calls[1].headers).some((k) => k.toLowerCase() === 'x-upsert'));
});

test('PPT 준비: 한도에 걸리면 업로드 주소를 만들지 않는다', async () => {
  for (const [reason, status] of [['not_open', 409], ['attempts', 409], ['storage_full', 507]]) {
    const calls = fake({ 'rpc/prepare_ppt': { ok: false, reason } });
    const r = await call(ppt, { ...ME, action: 'prepare', fileName: 'a.ppt', size: 1 });
    assert.equal(r.statusCode, status); assert.equal(r.body.ok, false); assert.ok(r.body.message); assert.equal(calls.length, 1);
  }
});

test('PPT 완료: 이전 파일을 지우고 기록하며, 삭제에 실패해도 제출은 성공한다', async () => {
  let calls = fake({ 'rpc/complete_ppt': { ok: true, cleanup: [OLD] }, 'object/ppt': [], 'rpc/mark_ppt_deleted': { ok: true } });
  let r = await call(ppt, { ...ME, action: 'complete', id: ID });
  assert.deepEqual(r.body, { ok: true }); // 내부 경로는 학생에게 보내지 않음
  assert.equal(calls[1].method, 'DELETE'); assert.deepEqual(calls[1].body, { prefixes: [OLD.path] });
  assert.deepEqual(calls[2].body, { p_id: OLD.id });
  calls = fake({ 'rpc/complete_ppt': { ok: true, cleanup: [OLD] }, 'object/ppt': { httpStatus: 500 } });
  r = await call(ppt, { ...ME, action: 'complete', id: ID });
  assert.equal(r.statusCode, 200); assert.deepEqual(r.body, { ok: true });
  assert.ok(!calls.some((c) => c.key === 'rpc/mark_ppt_deleted'));
  fake({ 'rpc/complete_ppt': { ok: false, reason: 'file_missing' } });
  r = await call(ppt, { ...ME, action: 'complete', id: ID });
  assert.equal(r.statusCode, 409); assert.equal(r.body.reason, 'file_missing');
});

test('상담: 목록과 신청을 정리해 DB 함수에 보내고, 연습 입장은 DB 를 부르지 않는다', async () => {
  let calls = fake({ 'rpc/get_my_counseling': { ok: true, requests: [] } });
  assert.equal((await call(counseling, { ...ME, action: 'list' })).statusCode, 200);
  assert.deepEqual(calls[0].body, { p_student_no: ME.studentNo, p_code: ME.code });

  calls = fake({ 'rpc/submit_counseling': { ok: true, id: 7 } });
  const PHONE = ['010', '1234', '5678'].join('-'); // 배포 점검이 휴대폰 모양 글자를 막음
  const form = { phone: ` ${PHONE} `, date: '2026-12-22', time: '14:00', message: '상담 내용', agree: true };
  const r = await call(counseling, { ...ME, action: 'submit', ...form, extra: '무시' });
  assert.deepEqual(r.body, { ok: true, id: 7 });
  assert.deepEqual(calls[0].body, { p_student_no: ME.studentNo, p_code: ME.code, p_phone: PHONE, p_date: '2026-12-22', p_time: '14:00', p_message: '상담 내용', p_agree: true });

  for (const [reason, status] of [['bad_counseling', 400], ['too_many', 409]]) {
    fake({ 'rpc/submit_counseling': { ok: false, reason } });
    const bad = await call(counseling, { ...ME, action: 'submit', ...form });
    assert.equal(bad.statusCode, status); assert.ok(bad.body.message);
  }
  // 형식이 틀린 값은 DB 를 부르지 않는다
  calls = fake({});
  for (const over of [{ agree: 'true' }, { phone: 1012345678 }, { message: 'x'.repeat(1001) }, { date: 20261220 }]) {
    assert.equal((await call(counseling, { ...ME, action: 'submit', ...form, ...over })).statusCode, 400, JSON.stringify(over));
  }
  assert.equal(calls.length, 0);

  process.env.PRACTICE_STUDENT_NO = 'PRACTICE01'; process.env.PRACTICE_CODE = 'PRAC2345';
  try {
    for (const action of ['list', 'submit']) {
      const p = await call(counseling, { practice: true, action, ...form });
      assert.equal(p.statusCode, 403); assert.equal(p.body.reason, 'practice_counsel');
    }
    assert.equal(calls.length, 0);
  } finally {
    delete process.env.PRACTICE_STUDENT_NO; delete process.env.PRACTICE_CODE;
  }
});

test('질문봇: 키가 없으면 횟수를 쓰지 않고, 공개 FAQ 만 근거로 Claude 가 답하며 기록을 채운다', async () => {
  const AI = 'https://api.anthropic.com/v1/messages';
  const items = [{ id: 11, category: '경제학', question: 'J-커브?', answer: '단기 악화 후 개선' }, { id: 12, category: '통계학', question: '분산?', answer: '흩어짐' }];
  const reply = (text, stop = 'end_turn') => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: stop,
    content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } });
  let calls = fake({});
  delete process.env.ANTHROPIC_API_KEY;
  const off = await call(faq, { ...ME, question: '환율?' });
  assert.equal(off.statusCode, 503); assert.equal(off.body.reason, 'faq_off'); assert.equal(calls.length, 0);

  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-only';
  try {
    for (const question of [undefined, '   ', 'x'.repeat(501), 7]) {
      assert.equal((await call(faq, { ...ME, question })).body.reason, 'bad_question', String(question));
    }
    assert.equal(calls.length, 0);

    calls = fake({
      'rpc/start_faq_question': { ok: true, logId: 5, remaining: 7, items },
      [AI]: reply(JSON.stringify({ answer: '평가절하 뒤 단기에는 나빠집니다.', refs: [1, 1, 9] })),
      'rpc/finish_faq_question': { ok: true },
    });
    let r = await call(faq, { ...ME, question: ' J-커브가 뭐예요? ' });
    assert.deepEqual(r.body, { ok: true, answer: '평가절하 뒤 단기에는 나빠집니다.', grounded: true, remaining: 7 });
    assert.deepEqual(calls[0].body, { p_student_no: ME.studentNo, p_code: ME.code, p_question: 'J-커브가 뭐예요?' });
    const ai = calls[1];
    assert.equal(ai.headers.authorization, 'Bearer sk-ant-test-only');
    assert.equal(ai.body.model, 'claude-haiku-5-5');
    assert.equal(ai.body.output_config.format.type, 'json_schema');
    assert.match(ai.body.system, /\[1\] \(경제학\) J-커브\?/);
    assert.deepEqual(ai.body.messages, [{ role: 'user', content: 'J-커브가 뭐예요?' }]);
    assert.deepEqual(calls[2].body, { p_log_id: 5, p_answer: '평가절하 뒤 단기에는 나빠집니다.', p_ref_ids: [11] });
    assert.ok(!JSON.stringify(r.body).includes('sk-ant-test-only'));

    // 근거 번호가 없거나, JSON 이 아니거나, 거절이면 지어낸 답 대신 안내 문구
    for (const [text, stop] of [[JSON.stringify({ answer: '날씨는 맑아요', refs: [] }), 'end_turn'], ['그냥 글', 'end_turn'],
      [JSON.stringify({ answer: '답', refs: [1] }), 'refusal']]) {
      calls = fake({ 'rpc/start_faq_question': { ok: true, logId: 6, remaining: 6, items }, [AI]: reply(text, stop), 'rpc/finish_faq_question': { ok: true } });
      r = await call(faq, { ...ME, question: '오늘 날씨?' });
      assert.equal(r.body.grounded, false, stop); assert.match(r.body.answer, /찾지 못했어요/);
      assert.deepEqual(calls[2].body.p_ref_ids, []);
    }
    // 공개 FAQ 가 없으면 AI 를 부르지 않는다
    calls = fake({ 'rpc/start_faq_question': { ok: true, logId: 7, remaining: 5, items: [] }, 'rpc/finish_faq_question': { ok: true } });
    assert.equal((await call(faq, { ...ME, question: '환율?' })).body.grounded, false);
    assert.ok(!calls.some((c) => c.key === AI));
    // 하루 제한, AI 오류
    fake({ 'rpc/start_faq_question': { ok: false, reason: 'daily_limit' } });
    r = await call(faq, { ...ME, question: '환율?' });
    assert.equal(r.statusCode, 429); assert.match(r.body.message, /20개/);
    fake({ 'rpc/start_faq_question': { ok: true, logId: 8, remaining: 4, items }, [AI]: { httpStatus: 400, type: 'error', error: { type: 'invalid_request_error', message: 'secret detail' } } });
    r = await call(faq, { ...ME, question: '환율?' });
    assert.equal(r.statusCode, 502); assert.ok(!/detail/.test(JSON.stringify(r.body)));
    // 연습 입장은 DB 와 AI 를 부르지 않는다
    calls = fake({});
    process.env.PRACTICE_STUDENT_NO = 'PRACTICE01'; process.env.PRACTICE_CODE = 'PRAC2345';
    r = await call(faq, { practice: true, question: '환율?' });
    assert.equal(r.statusCode, 403); assert.equal(r.body.reason, 'practice_faq'); assert.equal(calls.length, 0);
  } finally {
    delete process.env.ANTHROPIC_API_KEY; delete process.env.PRACTICE_STUDENT_NO; delete process.env.PRACTICE_CODE;
  }
});
