// POST /api/scores   body: { studentNo, code }
// 학번과 확인코드가 맞을 때만 본인 점수를 돌려줍니다. 총점은 DB 함수가 계산합니다.

const { studentApi } = require('./_lib/student.js');

module.exports = studentApi('api/scores', (body, rpc) => rpc('get_my_scores'));
