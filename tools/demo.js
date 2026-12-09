// 데모 모드: Supabase 없이 가상 데이터로 강의실을 써 봅니다.   실행: npm run demo
// 실제 setup/*.sql 과 api/*.js 를 그대로 쓰고, DB 와 파일 저장소만 이 컴퓨터의 메모리로 대신합니다.
// 끄면(Ctrl+C) 모든 데이터가 사라집니다. 실제 학생 정보는 넣지 마세요.

const http = require('http');
const { openDb } = require('../tests/helpers/db.js');

const PORT = 5601;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MAX_BYTES = 20 * 1024 * 1024;

// 데모에만 넣는 마감된 퀴즈: 첫 번째 가상 학생은 1문제를 틀린 상태로 제출했고, 두 번째 학생은 내지 않았습니다.
const CLOSED_QUIZ = `
do $$
declare
  v_quiz_id bigint;
  v_submission_id bigint;
begin
  insert into public.quizzes (title, opens_at, closes_at)
  values ('[데모] 마감된 퀴즈', now() - interval '2 days', now() - interval '1 day')
  returning id into v_quiz_id;

  insert into public.quiz_questions (quiz_id, position, prompt, choice_1, choice_2, choice_3, correct_choice) values
    (v_quiz_id, 1, '한 나라 통화와 다른 나라 통화의 교환 비율을 무엇이라고 합니까?', '금리', '환율', '물가', 2),
    (v_quiz_id, 2, '선물환 거래의 주된 목적으로 알맞은 것은 무엇입니까?', '환위험 관리', '세금 납부', '주식 발행', 1);
  update public.quizzes set published = true where id = v_quiz_id;

  -- 제출이 시작되면 문제를 추가할 수 없으므로 제출 기록은 마지막에 넣습니다.
  insert into public.quiz_submissions (quiz_id, student_no, submitted_at)
  values (v_quiz_id, '20990001', now() - interval '30 hours')
  returning id into v_submission_id;
  insert into public.quiz_answers (submission_id, question_id, choice)
  select v_submission_id, q.id, 2 from public.quiz_questions q where q.quiz_id = v_quiz_id;

  -- 총점 계산을 볼 수 있게 첫 번째 학생의 점수를 넣습니다. 퀴즈 50점과 합치면 79.0점(잠정)입니다.
  update public.scores set attendance = 100, ppt = 90, midterm = 70, final_exam = 85 where student_no = '20990001';
end;
$$;
`;

// 레이더 차트의 반 평균(입력된 학생 5명 이상)을 볼 수 있게 가상 학생 4명을 더 넣습니다. 기말은 4명뿐이라 평균이 비공개로 나옵니다.
const DEMO_CLASS = `
select public.add_student(no, '가상학생' || right(no, 1), 'DEMR' || right(no, 1) || 'XYZ')
  from unnest(array['20990003', '20990004', '20990005', '20990006']) as no;
update public.scores s set attendance = v.att, ppt = v.ppt, midterm = v.mid, final_exam = v.fin
  from (values ('20990002', 80, 70, 60, null), ('20990003', 90, 85, 75, 80), ('20990004', 70, 60, 55, 65),
               ('20990005', 95, 80, 90, 88), ('20990006', 60, null, 45, null)) as v (no, att, ppt, mid, fin)
  where s.student_no = v.no;
`;

async function startFakeSupabase() {
  const { pg, setup } = await openDb();
  await pg.exec(setup('sample-data.sql'));
  await pg.exec(CLOSED_QUIZ);
  await pg.exec("select public.add_student('PRACTICE01', '연습 계정', 'PRAC2345')"); // 데모 전용 연습 계정
  await pg.exec(DEMO_CLASS);
  await pg.exec(setup('faq-data.sql'));

  async function handle(req, body) {
    const url = new URL(req.url, ORIGIN);
    // 가짜 AI: "날씨"가 들어간 질문은 근거 없음, 나머지는 1번 자료를 쓴 것처럼 답합니다.
    if (url.pathname === '/v1/messages' && req.method === 'POST') {
      const q = JSON.parse(body.toString()).messages.at(-1).content;
      const out = /날씨/.test(q) ? { answer: '', refs: [] } : { answer: `[데모 답변] "${q}"에 대한 가짜 답입니다. 실제로는 공개 FAQ를 근거로 AI가 답합니다.`, refs: [1] };
      return [200, { id: 'msg_demo', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify(out) }], usage: { input_tokens: 0, output_tokens: 0 } }];
    }
    const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
    if (rpc && req.method === 'POST') {
      const entries = Object.entries(JSON.parse(body.toString()));
      const args = entries.map(([k], i) => `${k.replace(/[^a-z_]/g, '')} => $${i + 1}`).join(', ');
      const values = entries.map(([, v]) => (v && typeof v === 'object' ? JSON.stringify(v) : v));
      return [200, (await pg.query(`select public.${rpc[1]}(${args}) as r`, values)).rows[0].r];
    }
    const sign = url.pathname.match(/^\/storage\/v1(\/object\/upload\/sign\/ppt\/(.+))$/);
    if (sign && req.method === 'POST') return [200, { url: `${sign[1]}?token=demo` }];
    if (sign && req.method === 'PUT') {
      if (!body.length || body.length > MAX_BYTES) return [413, { error: 'size' }];
      const { rows } = await pg.query(`insert into storage.objects (bucket_id, name, metadata)
        values ('ppt', $1, jsonb_build_object('size', $2::bigint)) on conflict do nothing returning id`, [sign[2], body.length]);
      return rows.length ? [200, { Key: sign[2] }] : [409, { error: 'Duplicate' }];
    }
    if (url.pathname === '/storage/v1/object/ppt' && req.method === 'DELETE') {
      await pg.query("delete from storage.objects where bucket_id = 'ppt' and name = any($1::text[])", [JSON.parse(body.toString()).prefixes]);
      return [200, []];
    }
    return [404, {}];
  }

  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'PUT');
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    if (req.method === 'OPTIONS') return res.end();
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      handle(req, Buffer.concat(chunks))
        .catch((err) => { console.error('[demo]', err.message); return [500, {}]; })
        .then(([code, out]) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(out)); });
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(PORT, '127.0.0.1', resolve));
}

module.exports = { CLOSED_QUIZ, DEMO_CLASS };

if (require.main === module) startFakeSupabase().then(() => {
  // .env 의 실제 값이 있어도 쓰지 않도록 덮어씁니다.
  Object.assign(process.env, { DATA_BACKEND: 'supabase', SUPABASE_URL: ORIGIN, SUPABASE_SECRET_KEY: 'demo-only',
    PRACTICE_STUDENT_NO: 'PRACTICE01', PRACTICE_CODE: 'PRAC2345', ANTHROPIC_API_KEY: 'demo-only', ANTHROPIC_BASE_URL: ORIGIN });
  require('./dev-server.js');
  console.log('데모 로그인은 setup/sample-data.sql 의 가상 학생을 사용하세요.');
}).catch((err) => { console.error('데모를 시작하지 못했습니다:', err.message); process.exit(1); });
