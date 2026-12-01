// POST /api/quiz   body: { studentNo, code, action, … }
// - action: 'list'    퀴즈 목록 (열린 퀴즈만 문제 포함, 정답은 보내지 않음)
// - action: 'submit'  { quizId, answers: [{ questionId, choice }] }  채점은 DB 함수가 합니다.

const { studentApi } = require('./_lib/student.js');

module.exports = studentApi('api/quiz', (body, rpc) => {
  if (body.action === 'list') return rpc('get_my_quizzes');
  if (body.action === 'submit' && Number.isSafeInteger(body.quizId) && Array.isArray(body.answers) && body.answers.length <= 200) {
    return rpc('submit_quiz', {
      p_quiz_id: body.quizId,
      p_answers: body.answers.map((a) => ({ questionId: a && a.questionId, choice: a && a.choice })),
    });
  }
  return { ok: false, reason: 'bad_request' };
});
