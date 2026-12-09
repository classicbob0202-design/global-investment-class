const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('./helpers/db.js');

const A = ['20990001', 'AAAA2222'];
const B = ['20990002', 'BBBB3333'];
const MB = 1024 * 1024;

async function fresh() {
  const db = await openDb();
  assert.deepEqual(await db.rpc('add_student', A[0], '가상학생A', A[1]), { ok: true, status: 'created' });
  await db.rpc('add_student', B[0], '가상학생B', B[1]);
  // 퀴즈 1개와 문제 2개(4점, 1점)를 만든다. state: open | closed | upcoming
  db.quiz = async (state = 'open', publish = true) => {
    const span = {
      open: ["- interval '1 hour'", "+ interval '1 hour'"],
      closed: ["- interval '2 hours'", "- interval '1 hour'"],
      upcoming: ["+ interval '1 hour'", "+ interval '2 hours'"],
    }[state];
    const made = await db.pg.query(`insert into quizzes (title, opens_at, closes_at) values ('퀴즈', now() ${span[0]}, now() ${span[1]}) returning id`);
    const id = Number(made.rows[0].id);
    const added = await db.pg.query(`insert into quiz_questions (quiz_id, position, prompt, choice_1, choice_2, choice_3, correct_choice, points)
      values ($1, 1, '문제1', '가', '나', '다', 2, 4), ($1, 2, '문제2', '가', '나', null, 1, 1) returning id`, [id]);
    if (publish) await db.pg.query('update quizzes set published = true where id = $1', [id]);
    return { id, qs: added.rows.map((r) => Number(r.id)) };
  };
  db.closeQuiz = (id) => db.pg.query("update quizzes set opens_at = now() - interval '2 hours', closes_at = now() - interval '1 second' where id = $1", [id]);
  db.marks = (v) => db.pg.query('update scores set attendance=$2, ppt=$3, midterm=$4, final_exam=$5 where student_no=$1', [A[0], ...v]);
  db.pptOpen = () => db.pg.query("update course_settings set ppt_opens_at = now() - interval '1 day', ppt_due_at = now() + interval '1 day'");
  db.put = (path, size = 1000) => db.pg.query("insert into storage.objects (bucket_id, name, metadata) values ('ppt', $1, jsonb_build_object('size', $2::bigint))", [path, size]);
  db.prep = (who = A, name = '발표.pptx', ext = 'pptx', size = 1000) => db.rpc('prepare_ppt', ...who, name, ext, size);
  return db;
}
const score = (r, key) => r.items.find((i) => i.key === key).score;

test('총점: 설계서 검산 예시, 빈칸과 0점', async () => {
  const db = await fresh();
  const q = await db.quiz('open');
  assert.deepEqual(await db.rpc('submit_quiz', ...A, q.id, [{ questionId: q.qs[0], choice: 2 }, { questionId: q.qs[1], choice: 2 }]), { ok: true, score: 80 });
  await db.closeQuiz(q.id);
  await db.marks([100, 90, 70, 85]);
  let r = await db.rpc('get_my_scores', ...A);
  assert.equal(r.total, 80.5); assert.equal(r.coveredWeight, 100); assert.equal(r.provisional, false);
  assert.deepEqual(r.items.map((i) => [i.key, i.weight]), [['attendance', 10], ['quiz', 5], ['ppt', 5], ['midterm', 40], ['final', 40]]);
  await db.marks([100, 90, 70, null]);
  r = await db.rpc('get_my_scores', ...A);
  assert.equal(r.total, 46.5); assert.equal(r.coveredWeight, 60); assert.equal(r.provisional, true); assert.equal(score(r, 'final'), null);
  await db.marks([100, 90, 70, 0]);
  r = await db.rpc('get_my_scores', ...A);
  assert.equal(r.total, 46.5); assert.equal(r.coveredWeight, 100); assert.equal(r.provisional, false); assert.equal(score(r, 'final'), 0);
});

test('교수용 총점표: 학생 화면과 총점이 같고, 점수를 고치면 바로 바뀌며, 교수만 볼 수 있다', async () => {
  const db = await fresh();
  const q = await db.quiz('open');
  await db.rpc('submit_quiz', ...A, q.id, [{ questionId: q.qs[0], choice: 2 }, { questionId: q.qs[1], choice: 2 }]);
  await db.closeQuiz(q.id);
  const rows = async () => (await db.pg.query('select * from public.score_summary order by "학번"')).rows
    .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, ['학번', '이름', '상태', '비고'].includes(k) || v === null ? v : Number(v)])));

  await db.marks([100, 90, 70, 85]);
  let [one, two] = await rows();
  assert.deepEqual(one, { 학번: A[0], 이름: '가상학생A', 출석: 100, 퀴즈: 80, PPT: 90, 중간: 70, 기말: 85, 총점: 80.5, '반영 배점(%)': 100, 상태: '모두 반영', 비고: null });
  assert.deepEqual(two, { 학번: B[0], 이름: '가상학생B', 출석: null, 퀴즈: 0, PPT: null, 중간: null, 기말: null, 총점: 0, '반영 배점(%)': 5, 상태: '잠정', 비고: null });

  await db.marks([100, 90, 70, null]); // 기말을 지우면 바로 잠정 총점으로 바뀐다
  [one] = await rows();
  assert.equal(one.총점, 46.5); assert.equal(one.기말, null); assert.equal(one.상태, '잠정'); assert.equal(one['반영 배점(%)'], 60);

  await db.pg.query('delete from scores where student_no = $1', [B[0]]); // 점수 행이 없어도 표에는 나온다
  for (const [who, row] of [[A, (await rows())[0]], [B, (await rows())[1]]]) {
    const mine = await db.rpc('get_my_scores', ...who);
    assert.equal(row.총점, mine.total); assert.equal(row['반영 배점(%)'], mine.coveredWeight);
    assert.equal(row.상태 === '잠정', mine.provisional); assert.equal(row.퀴즈, score(mine, 'quiz'));
  }

  for (const role of ['anon', 'authenticated', 'service_role']) {
    const { rows: [r] } = await db.pg.query("select has_table_privilege($1::name, 'public.score_summary', 'select, insert, update, delete') as ok", [role]);
    assert.equal(r.ok, false, role);
  }
  const { rows: [v] } = await db.pg.query("select reloptions from pg_class where oid = 'public.score_summary'::regclass");
  assert.ok(v.reloptions.includes('security_invoker=true'));
});

test('점수 행과 퀴즈가 없어도 조회된다', async () => {
  const db = await fresh();
  await db.pg.query('delete from scores where student_no = $1', [A[0]]);
  const r = await db.rpc('get_my_scores', ...A);
  assert.equal(r.ok, true); assert.ok(r.items.every((i) => i.score === null));
  assert.equal(r.total, 0); assert.equal(r.coveredWeight, 0); assert.equal(r.provisional, true); assert.deepEqual(r.quizzes, []);
});

test('퀴즈 평균: 마감된 미제출은 0점, 열린 퀴즈와 비공개 퀴즈는 제외, 정답 수정 반영', async () => {
  const db = await fresh();
  const q1 = await db.quiz('open');
  await db.rpc('submit_quiz', ...A, q1.id, [{ questionId: q1.qs[0], choice: 2 }, { questionId: q1.qs[1], choice: 2 }]);
  await db.marks([100, 90, 70, 85]);
  let r = await db.rpc('get_my_scores', ...A);
  assert.equal(score(r, 'quiz'), null); assert.equal(r.quizzes[0].score, 80); assert.equal(r.provisional, true);
  await db.closeQuiz(q1.id);
  await db.quiz('closed');
  r = await db.rpc('get_my_scores', ...A);
  assert.equal(score(r, 'quiz'), 40); assert.equal(r.provisional, false);
  await db.quiz('open');
  r = await db.rpc('get_my_scores', ...A);
  assert.equal(score(r, 'quiz'), 40); assert.equal(r.provisional, true);
  await db.quiz('closed', false);
  assert.equal(score(await db.rpc('get_my_scores', ...A), 'quiz'), 40);
  await db.pg.query('update quiz_questions set correct_choice = 2 where id = $1', [q1.qs[1]]);
  assert.equal(score(await db.rpc('get_my_scores', ...A), 'quiz'), 50);
});

test('총점은 마지막에만 반올림한다', async () => {
  // 퀴즈 33.33…×5% + 출석 99.6×10% = 11.6267 → 11.6 (항목마다 먼저 반올림하면 11.7)
  const db = await fresh();
  const q = await db.quiz('open', false);
  await db.pg.query('update quiz_questions set points = case position when 1 then 2 else 1 end where quiz_id = $1', [q.id]);
  await db.pg.query('update quizzes set published = true where id = $1', [q.id]);
  await db.rpc('submit_quiz', ...A, q.id, [{ questionId: q.qs[0], choice: 1 }, { questionId: q.qs[1], choice: 1 }]);
  await db.closeQuiz(q.id);
  await db.marks([99.6, null, null, null]);
  const r = await db.rpc('get_my_scores', ...A);
  assert.equal(score(r, 'quiz'), 33.3); assert.equal(r.total, 11.6);
});

test('반 평균: 입력된 학생만 넣고, 5명 미만 항목은 보내지 않으며, 다른 학생 정보는 없다', async () => {
  const db = await fresh();
  const more = [3, 4, 5, 6].map((i) => [`2099000${i}`, `KKKK${i}${i}${i}${i}`]);
  for (const [no, code] of more) await db.rpc('add_student', no, `가상학생${no.slice(-1)}`, code);
  const set = (no, att, mid) => db.pg.query('update scores set attendance = $2, midterm = $3 where student_no = $1', [no, att, mid]);
  const avg = async (who = A) => Object.fromEntries((await db.rpc('get_my_scores', ...who)).classAverage.map((a) => [a.key, a.avg]));

  // 출석 5명, 중간 4명 입력. 여섯 번째 학생은 아무 점수도 없다.
  const all = [A[0], B[0], ...more.map((m) => m[0])];
  await Promise.all([[100, 60], [90, 70], [80, 80], [70, 90], [60, null]].map(([att, mid], i) => set(all[i], att, mid)));
  assert.deepEqual(await avg(), { attendance: 80, quiz: null, ppt: null, midterm: null, final: null });

  await set(all[4], 60, 50); // 중간 5명째 → 평균 공개
  assert.deepEqual(await avg(more[3]), { attendance: 80, quiz: null, ppt: null, midterm: 70, final: null });

  // 퀴즈: 총점과 같은 계산(마감된 미제출은 0점)이라 여섯 명 모두 들어간다.
  const q = await db.quiz('open');
  await db.rpc('submit_quiz', ...A, q.id, [{ questionId: q.qs[0], choice: 2 }, { questionId: q.qs[1], choice: 1 }]); // 100점
  await db.closeQuiz(q.id);
  const r = await db.rpc('get_my_scores', ...B);
  assert.equal(r.classAverage.find((a) => a.key === 'quiz').avg, 16.7);
  assert.deepEqual(r.classAverage.map((a) => a.key), ['attendance', 'quiz', 'ppt', 'midterm', 'final']);
  assert.deepEqual(Object.keys(r.classAverage[0]).sort(), ['avg', 'key']); // 학생 수(n)는 보내지 않는다
  const text = JSON.stringify(r);
  for (const no of all.filter((n) => n !== B[0])) assert.ok(!text.includes(no), no);
  assert.ok(!text.includes('가상학생A'));

  assert.deepEqual(await db.rpc('get_my_scores', B[0], 'ZZZZ9999'), { ok: false, reason: 'auth' });
});

test('본인 확인: 없는 학번과 틀린 코드가 같고, 다른 학생의 코드는 모두 거부', async () => {
  const db = await fresh();
  const q = await db.quiz('open');
  await db.pptOpen();
  const mine = await db.prep(B);
  const fail = { ok: false, reason: 'auth' };
  assert.deepEqual(await db.rpc('get_my_scores', '20999999', A[1]), fail);
  assert.deepEqual(await db.rpc('get_my_scores', A[0], 'ZZZZ9999'), fail);
  assert.deepEqual(await db.rpc('get_my_scores', null, null), fail);
  const mixed = [B[0], A[1]];
  assert.deepEqual(await db.rpc('get_my_scores', ...mixed), fail);
  assert.deepEqual(await db.rpc('get_my_quizzes', ...mixed), fail);
  assert.deepEqual(await db.rpc('submit_quiz', ...mixed, q.id, []), fail);
  assert.deepEqual(await db.rpc('get_my_ppt', ...mixed), fail);
  assert.deepEqual(await db.prep(mixed), fail);
  assert.deepEqual(await db.rpc('complete_ppt', ...mixed, mine.id), fail);
  const { rows } = await db.pg.query('select code_hash from students');
  assert.ok(rows.every((r) => r.code_hash.startsWith('$2') && !/AAAA2222|BBBB3333/.test(r.code_hash)));
});

test('퀴즈 목록: 정답을 보내지 않고 열린 퀴즈만 문제를 보낸다', async () => {
  const db = await fresh();
  const open = await db.quiz('open');
  await db.quiz('upcoming'); await db.quiz('closed'); await db.quiz('open', false);
  let r = await db.rpc('get_my_quizzes', ...A);
  assert.equal(r.student.name, '가상학생A');
  assert.deepEqual(r.quizzes.map((x) => x.status).sort(), ['missed', 'open', 'upcoming']);
  assert.ok(!/correct/i.test(JSON.stringify(r)));
  const o = r.quizzes.find((x) => x.status === 'open');
  assert.deepEqual(o.questions.map((x) => x.choices), [['가', '나', '다'], ['가', '나']]);
  assert.ok(r.quizzes.filter((x) => x.status !== 'open').every((x) => !x.questions));
  await db.rpc('submit_quiz', ...A, open.id, open.qs.map((id) => ({ questionId: id, choice: 1 })));
  r = await db.rpc('get_my_quizzes', ...A);
  const s = r.quizzes.find((x) => x.id === open.id);
  assert.equal(s.status, 'submitted'); assert.equal(s.score, 20); assert.ok(!s.questions);
  assert.equal((await db.rpc('get_my_quizzes', ...B)).quizzes.find((x) => x.id === open.id).status, 'open');
});

test('퀴즈 결과: 마감 후 제출한 본인에게만 문제, 내 답, 맞음/틀림, 정답을 보여 준다', async () => {
  const db = await fresh();
  const q = await db.quiz('open');
  const mine = async (who) => (await db.rpc('get_my_quizzes', ...who)).quizzes.find((x) => x.id === q.id);
  const hidden = (x) => assert.ok(!('review' in x) && !/correct|myChoice/i.test(JSON.stringify(x)), JSON.stringify(x));
  await db.rpc('submit_quiz', ...A, q.id, [{ questionId: q.qs[0], choice: 3 }, { questionId: q.qs[1], choice: 1 }]);
  hidden(await mine(A)); // 제출했지만 마감 전
  hidden(await mine(B)); // 응시 전

  await db.closeQuiz(q.id);
  const done = await mine(A);
  assert.equal(done.status, 'submitted'); assert.equal(done.score, 20); assert.ok(!done.questions);
  assert.deepEqual(done.review, [
    { position: 1, prompt: '문제1', points: 4, choices: ['가', '나', '다'], myChoice: 3, correctChoice: 2, isCorrect: false },
    { position: 2, prompt: '문제2', points: 1, choices: ['가', '나'], myChoice: 1, correctChoice: 1, isCorrect: true },
  ]);
  const missed = await mine(B); // 제출하지 않은 학생에게는 마감 후에도 숨김
  assert.equal(missed.status, 'missed'); assert.ok(!missed.questions); hidden(missed);
  assert.deepEqual(await db.rpc('get_my_quizzes', A[0], B[1]), { ok: false, reason: 'auth' });

  await db.pg.query('update quiz_questions set correct_choice = 3 where id = $1', [q.qs[0]]);
  const fixed = await mine(A);
  assert.equal(fixed.score, 100); assert.equal(fixed.review[0].isCorrect, true); assert.equal(fixed.review[0].correctChoice, 3);

  await db.pg.query('update quizzes set published = false where id = $1', [q.id]);
  assert.equal(await mine(A), undefined);
});

test('퀴즈 제출: 잘못된 답, 기간 외, 두 번째 제출 거부', async () => {
  const db = await fresh();
  const q = await db.quiz('open');
  const other = await db.quiz('open');
  const [a, b] = q.qs;
  const bad = [
    [],
    [{ questionId: a, choice: 1 }],
    [{ questionId: a, choice: 1 }, { questionId: a, choice: 1 }],
    [{ questionId: a, choice: 1 }, { questionId: other.qs[0], choice: 1 }],
    [{ questionId: a, choice: 1 }, { questionId: b, choice: 3 }],
    [{ questionId: a, choice: 0 }, { questionId: b, choice: 1 }],
    [{ questionId: a, choice: 1.5 }, { questionId: b, choice: 1 }],
    [{ questionId: 'x', choice: 'y' }, 5],
    [{ questionId: a, choice: 1 }, { questionId: b }],
    [{ questionId: 1e30, choice: 1 }, { questionId: b, choice: 1e30 }],
  ];
  for (const ans of bad) {
    assert.deepEqual(await db.rpc('submit_quiz', ...A, q.id, ans), { ok: false, reason: 'bad_answers' }, JSON.stringify(ans));
  }
  assert.equal((await db.rpc('submit_quiz', ...A, q.id, '{"a":1}')).reason, 'bad_answers');
  assert.equal((await db.rpc('submit_quiz', ...A, q.id, null)).reason, 'bad_answers');
  assert.equal((await db.pg.query('select count(*)::int as n from quiz_submissions')).rows[0].n, 0);
  for (const args of [['closed'], ['upcoming'], ['open', false]]) {
    const x = await db.quiz(...args);
    const ans = x.qs.map((id) => ({ questionId: id, choice: 1 }));
    assert.equal((await db.rpc('submit_quiz', ...A, x.id, ans)).reason, 'not_open');
  }
  assert.equal((await db.rpc('submit_quiz', ...A, 999999, [])).reason, 'not_open');
  const good = [{ questionId: a, choice: 2 }, { questionId: b, choice: 1 }];
  assert.equal((await db.rpc('submit_quiz', ...A, q.id, good)).score, 100);
  assert.deepEqual(await db.rpc('submit_quiz', ...A, q.id, good), { ok: false, reason: 'already_submitted' });
  assert.equal((await db.pg.query('select count(*)::int as n from quiz_answers')).rows[0].n, 2);
});

test('퀴즈 트리거와 입력 제약', async () => {
  const db = await fresh();
  const run = (sql, args) => db.pg.query(sql, args);
  await assert.rejects(run("insert into quizzes (title, opens_at, closes_at, published) values ('빈 퀴즈', now(), now() + interval '1 hour', true)"), /문제/);
  await assert.rejects(run("insert into quizzes (title, opens_at, closes_at) values ('거꾸로', now(), now() - interval '1 hour')"));
  const q = await db.quiz('open');
  const o = await db.quiz('open', false);
  const ins = (pos, c3, c4, ok) => run("insert into quiz_questions (quiz_id, position, prompt, choice_1, choice_2, choice_3, choice_4, correct_choice) values ($1,$2,'p','a','b',$3,$4,$5)", [o.id, pos, c3, c4, ok]);
  await assert.rejects(ins(3, null, null, 3)); // 빈 보기가 정답
  await assert.rejects(ins(3, null, 'd', 1)); // 중간 보기를 비움
  await assert.rejects(ins(1, 'c', null, 1)); // 문제 번호 중복
  await ins(3, 'c', 'd', 4);
  await assert.rejects(run('update quiz_questions set quiz_id = $1, position = 8 where id = $2', [o.id, q.qs[0]]), /옮길 수 없/);
  await run('delete from quiz_questions where id = $1', [q.qs[1]]);
  await assert.rejects(run('delete from quiz_questions where id = $1', [q.qs[0]]), /마지막 문제/);
  await db.rpc('submit_quiz', ...A, q.id, [{ questionId: q.qs[0], choice: 1 }]);
  await assert.rejects(run("insert into quiz_questions (quiz_id, position, prompt, choice_1, choice_2, correct_choice) values ($1, 9, 'p', 'a', 'b', 1)", [q.id]), /제출/);
  await assert.rejects(run('delete from quiz_questions where id = $1', [q.qs[0]]), /제출/);
  await assert.rejects(run("update quiz_questions set choice_1 = '바꿈' where id = $1", [q.qs[0]]), /제출/);
  await assert.rejects(run('update quiz_questions set points = 9 where id = $1', [q.qs[0]]), /제출/);
  await run("update quiz_questions set correct_choice = 1, prompt = '오타 수정' where id = $1", [q.qs[0]]);
  assert.equal((await db.rpc('get_my_scores', ...A)).quizzes[0].score, 100);
  await assert.rejects(run('delete from quizzes where id = $1', [q.id]));
  await run('delete from quizzes where id = $1', [o.id]); // 제출이 없는 비공개 퀴즈는 문제와 함께 삭제 가능
  await assert.rejects(db.marks([101, 0, 0, 0]));
  await assert.rejects(db.marks([0, -1, 0, 0]));
});

test('PPT: 기간, 파일, 횟수, 소유자 확인', async () => {
  const db = await fresh();
  assert.equal((await db.prep()).reason, 'not_open'); // 기간 미설정
  assert.equal((await db.rpc('get_my_ppt', ...A)).open, false);
  await db.pptOpen();
  assert.equal((await db.prep(A, 'a.exe', 'exe')).reason, 'bad_file');
  assert.equal((await db.prep(A, 'a.pptx', 'pptx', 20 * MB + 1)).reason, 'bad_file');
  assert.equal((await db.prep(A, 'a.pptx', 'pptx', 0)).reason, 'bad_file');
  const p = await db.prep(A, '환율 발표(최종).pptx', 'pptx', 20 * MB);
  assert.match(p.path, /^20990001\/[0-9a-f-]{36}\.pptx$/);
  const row = (await db.pg.query('select * from ppt_submissions where id = $1', [p.id])).rows[0];
  assert.equal(row.student_name, '가상학생A'); assert.equal(row.original_name, '환율 발표(최종).pptx');
  assert.equal((await db.rpc('complete_ppt', ...A, p.id)).reason, 'file_missing');
  await db.put(p.path);
  assert.equal((await db.rpc('complete_ppt', ...B, p.id)).reason, 'not_found');
  assert.deepEqual(await db.rpc('complete_ppt', ...A, p.id), { ok: true, cleanup: [] });
  for (let i = 0; i < 4; i++) assert.equal((await db.prep()).ok, true);
  assert.equal((await db.prep()).reason, 'attempts');
  assert.equal((await db.rpc('get_my_ppt', ...A)).attemptsLeft, 0);
  assert.equal((await db.prep(B)).ok, true);
});

test('PPT: 교체, 재완료, 마감 후 완료, 정리 재시도', async () => {
  const db = await fresh();
  await db.pptOpen();
  const one = await db.prep();
  await db.put(one.path);
  await db.rpc('complete_ppt', ...A, one.id);
  const two = await db.prep(A, '둘째.ppt', 'ppt');
  assert.match(two.path, /\.ppt$/);
  let list = (await db.rpc('get_my_ppt', ...A)).submissions;
  assert.deepEqual(list.map((s) => [s.originalName, s.current]), [['발표.pptx', true]]); // 새 파일이 완료되기 전에는 유지
  await db.put(two.path);
  assert.deepEqual((await db.rpc('complete_ppt', ...A, two.id)).cleanup, [{ id: one.id, path: one.path }]);
  list = (await db.rpc('get_my_ppt', ...A)).submissions;
  assert.deepEqual(list.map((s) => [s.originalName, s.current]), [['둘째.ppt', true], ['발표.pptx', false]]);
  const three = await db.prep();
  assert.deepEqual(three.cleanup, [{ id: one.id, path: one.path }]); // 지우지 못한 파일을 다시 알려 줌
  assert.equal((await db.rpc('mark_ppt_deleted', two.id)).ok, false); // 현재 파일은 삭제 처리 불가
  assert.equal((await db.rpc('mark_ppt_deleted', one.id)).ok, true);
  await db.put(three.path);
  await db.pg.query("update course_settings set ppt_due_at = now() - interval '1 second'");
  assert.equal((await db.rpc('complete_ppt', ...A, three.id)).reason, 'not_open');
  assert.equal((await db.rpc('complete_ppt', ...A, two.id)).ok, true); // 이미 완료된 요청은 마감 후에도 같은 결과
  assert.equal((await db.rpc('complete_ppt', ...A, one.id)).ok, true);
  const current = (await db.pg.query("select id from ppt_submissions where status = 'uploaded'")).rows;
  assert.deepEqual(current.map((r) => r.id), [two.id]);
});

test('PPT: 전체 900MB 제한에 진행 중인 업로드도 포함', async () => {
  const db = await fresh();
  await db.pptOpen();
  await db.put('x/filler', 861 * MB);
  const p = await db.prep(); // 861 + 20 ≤ 900
  assert.equal(p.ok, true);
  assert.equal((await db.prep(B)).reason, 'storage_full'); // 861 + 진행 중 20 + 새 파일 20 > 900
  await db.put(p.path, 19 * MB); // 파일이 생기면 실제 크기로 계산: 861 + 19 + 20 = 900
  assert.equal((await db.prep(B)).ok, true); // 정확히 900MB 는 허용
  await db.pg.query("update ppt_submissions set created_at = now() - interval '3 hours'"); // 만료된 pending 은 제외
  await db.put('x/one-more-byte', 1);
  assert.equal((await db.prep(B)).reason, 'storage_full');
});

test('PPT: 교체된 파일의 예전 업로드 주소도 용량에 포함하고, 다시 올라온 파일은 정리한다', async () => {
  const db = await fresh();
  await db.pptOpen();
  const one = await db.prep();
  await db.put(one.path);
  await db.rpc('complete_ppt', ...A, one.id);
  const two = await db.prep();
  await db.put(two.path, 1 * MB);
  await db.rpc('complete_ppt', ...A, two.id);
  await db.pg.query('delete from storage.objects where name = $1', [one.path]);
  await db.rpc('mark_ppt_deleted', one.id);
  await db.put('x/filler', 860 * MB);
  assert.equal((await db.prep(B)).reason, 'storage_full'); // 861 + 예전 주소 20 + 새 파일 20 > 900
  const aged = (t) => db.pg.query('update ppt_submissions set created_at = now() - $1::interval where id = $2', [t, one.id]);
  await aged('2 hours 5 minutes'); // 주소는 기록보다 조금 늦게 발급되므로 여유를 둔다
  assert.equal((await db.prep(B)).reason, 'storage_full');
  await aged('3 hours');
  assert.equal((await db.prep(B)).ok, true);
  await db.pg.query("delete from storage.objects where name = 'x/filler'");
  assert.deepEqual((await db.prep()).cleanup, []);
  await db.put(one.path); // 예전 주소로 다시 올린 경우
  assert.deepEqual((await db.prep()).cleanup, [{ id: one.id, path: one.path }]);
});

test('학생 등록: 다시 실행해도 점수와 코드를 유지하고, 명시할 때만 재발급', async () => {
  const db = await fresh();
  await db.marks([100, null, null, null]);
  assert.deepEqual(await db.rpc('add_student', A[0], '다른이름', 'CCCC4444'), { ok: true, status: 'exists' });
  assert.equal((await db.rpc('get_my_scores', ...A)).student.name, '가상학생A');
  assert.deepEqual(await db.rpc('add_student', A[0], '가상학생A', 'CCCC4444', true), { ok: true, status: 'reset' });
  assert.equal((await db.rpc('get_my_scores', ...A)).reason, 'auth');
  assert.equal(score(await db.rpc('get_my_scores', A[0], 'CCCC4444'), 'attendance'), 100);
  await assert.rejects(db.rpc('add_student', '20990003', '이름', 'weak'));
});

test('권한: 표는 모두 닫고, 서버용 함수만 service_role 에 연다', async () => {
  const db = await fresh();
  const tables = (await db.pg.query("select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'")).rows;
  assert.equal(tables.length, 11);
  assert.ok(tables.every((t) => t.relrowsecurity));
  for (const role of ['anon', 'authenticated', 'service_role']) {
    for (const t of tables) {
      const { rows } = await db.pg.query("select has_table_privilege($1::name, $2::text, 'select, insert, update, delete, truncate') as ok", [role, `public.${t.relname}`]);
      assert.equal(rows[0].ok, false, `${role} ${t.relname}`);
    }
  }
  const fns = (await db.pg.query(`select p.oid::regprocedure::text as sig, p.proname, p.proconfig,
      has_function_privilege('anon', p.oid, 'execute') as anon,
      has_function_privilege('authenticated', p.oid, 'execute') as auth,
      has_function_privilege('service_role', p.oid, 'execute') as svc
    from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)`)).rows;
  assert.deepEqual(fns.filter((f) => f.svc).map((f) => f.proname).sort(),
    ['add_student', 'complete_ppt', 'finish_faq_question', 'get_my_counseling', 'get_my_ppt', 'get_my_quizzes', 'get_my_scores', 'import_scores', 'mark_ppt_deleted', 'prepare_ppt', 'start_faq_question', 'submit_counseling', 'submit_quiz']);
  for (const f of fns) {
    assert.equal(f.anon || f.auth, false, f.sig);
    assert.ok((f.proconfig || []).some((c) => /^search_path=("")?$/.test(c)), f.sig);
  }
  await db.pg.exec('set role service_role');
  assert.equal((await db.rpc('get_my_scores', ...A)).ok, true);
  await assert.rejects(db.pg.query('select * from students'), /permission denied/);
  await db.pg.exec('reset role; set role anon');
  await assert.rejects(db.rpc('get_my_scores', ...A), /permission denied/);
  await db.pg.exec('reset role');
});

test('비공개 버킷, SQL 재실행, 예시 데이터', async () => {
  const db = await fresh();
  const b = (await db.pg.query("select * from storage.buckets where id = 'ppt'")).rows[0];
  assert.equal(b.public, false); assert.equal(Number(b.file_size_limit), 20971520); assert.equal(b.allowed_mime_types.length, 2);
  await db.pg.exec(db.setup('supabase.sql'));
  await db.pg.exec(db.setup('sample-data.sql'));
  await db.pg.exec(db.setup('sample-data.sql'));
  const n = (await db.pg.query('select (select count(*)::int from quizzes) as q, (select count(*)::int from quiz_questions) as qq')).rows[0];
  assert.deepEqual(n, { q: 1, qq: 3 });
  assert.match((await db.pg.query('select title from quizzes')).rows[0].title, /예시/);
});

test('데모의 마감된 퀴즈: 제출한 학생만 결과를 본다', async () => {
  const { CLOSED_QUIZ } = require('../tools/demo.js');
  const db = await openDb();
  await db.pg.exec(db.setup('sample-data.sql'));
  await db.pg.exec(CLOSED_QUIZ);
  const closed = async (no, code) => (await db.rpc('get_my_quizzes', no, code)).quizzes.find((q) => q.title.startsWith('[데모]'));
  const one = await closed('20990001', 'DEMQ2345');
  assert.equal(one.score, 50); assert.deepEqual(one.review.map((r) => r.isCorrect), [true, false]);
  const total = await db.rpc('get_my_scores', '20990001', 'DEMQ2345');
  assert.equal(total.total, 79); assert.equal(total.coveredWeight, 100); assert.equal(total.provisional, true); // 예시 퀴즈가 아직 마감 전
  const two = await closed('20990002', 'DEMQ6789');
  assert.equal(two.status, 'missed'); assert.ok(!two.review && !two.questions);
});

test('데모 반 평균: 기말만 4명이라 비공개', async () => {
  const { CLOSED_QUIZ, DEMO_CLASS } = require('../tools/demo.js');
  const db = await openDb();
  await db.pg.exec(db.setup('sample-data.sql'));
  await db.pg.exec(CLOSED_QUIZ);
  await db.pg.exec(DEMO_CLASS);
  const r = await db.rpc('get_my_scores', '20990003', 'DEMR3XYZ');
  assert.deepEqual(r.classAverage.map((a) => a.avg), [82.5, 8.3, 77, 65.8, null]); // 퀴즈: 6명 중 1명만 50점
});

// ---------- 상담 신청 ----------
const kst = (days) => new Date(Date.now() + 9 * 3600e3 + days * 86400e3).toISOString().slice(0, 10); // 한국 날짜 + days
const TIME = '14:30';
// 한국 날짜로 today+from 부터(back=true 면 거꾸로) 찾은 첫 화·목요일 (isodow 2, 4)
const tueThu = (from, back = false) => { for (let d = from; ; d += back ? -1 : 1) if ([2, 4].includes(new Date(kst(d)).getUTCDay())) return kst(d); };
const monday = (() => { for (let d = 1; ; d += 1) if (new Date(kst(d)).getUTCDay() === 1) return kst(d); })();
const PHONE = ['010', '1234', '5678'].join('-'); // 휴대폰 모양 글자를 파일에 그대로 두지 않음 (배포 점검)
const ask = (db, who = A, over = {}) => {
  const v = { phone: PHONE.replace(/-/g, ' '), date: tueThu(1), time: TIME, message: '  진로 상담을 받고 싶습니다.  ', agree: true, ...over };
  return db.rpc('submit_counseling', ...who, v.phone, v.date, v.time, v.message, v.agree);
};

test('상담 신청: 본인 이름으로 저장하고, 본인 신청만 학생 칸만 보여 준다', async () => {
  const db = await fresh();
  const r = await ask(db);
  assert.equal(r.ok, true); assert.ok(Number.isSafeInteger(r.id));
  await ask(db, B, { message: 'B의 상담' });
  // 교수가 결과와 교수 전용 칸을 적는다
  await db.pg.query("update counseling_requests set status = '확정', result = '비밀 결과', high_school = '가상고', grades = '내신 2등급' where student_no = $1", [A[0]]);
  const mine = await db.rpc('get_my_counseling', ...A);
  assert.equal(mine.ok, true);
  assert.deepEqual(mine.student, { studentNo: A[0], name: '가상학생A' });
  assert.equal(mine.requests.length, 1);
  assert.deepEqual(Object.keys(mine.requests[0]).sort(), ['createdAt', 'date', 'id', 'message', 'status', 'time']);
  assert.deepEqual([mine.requests[0].date, mine.requests[0].time, mine.requests[0].message, mine.requests[0].status], [tueThu(1), TIME, '진로 상담을 받고 싶습니다.', '확정']);
  const text = JSON.stringify(mine);
  for (const secret of ['비밀 결과', '가상고', '내신 2등급', PHONE, 'B의 상담', B[0]]) assert.ok(!text.includes(secret), secret);
  const row = (await db.pg.query('select phone, agreed_at from counseling_requests where student_no = $1', [A[0]])).rows[0];
  assert.equal(row.phone, PHONE); assert.ok(row.agreed_at);
  // 교수용 목록: 이름은 students 표에서
  const list = (await db.pg.query('select * from counseling_list order by "번호"')).rows;
  assert.deepEqual(list.map((x) => [x['이름'], x['휴대폰'], x['상담결과'], x['출신고교'], x['성적']]),
    [['가상학생A', PHONE, '비밀 결과', '가상고', '내신 2등급'], ['가상학생B', PHONE, null, null, null]]);
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const { rows: [p] } = await db.pg.query("select has_table_privilege($1::name, 'public.counseling_list', 'select') as ok", [role]);
    assert.equal(p.ok, false, role);
  }
  const { rows: [v] } = await db.pg.query("select reloptions from pg_class where oid = 'public.counseling_list'::regclass");
  assert.ok(v.reloptions.includes('security_invoker=true'));
});

test('상담 신청: 확인코드가 틀리면 저장·조회하지 않는다', async () => {
  const db = await fresh();
  assert.deepEqual(await ask(db, [A[0], 'ZZZZ9999']), { ok: false, reason: 'auth' });
  assert.deepEqual(await db.rpc('get_my_counseling', A[0], 'ZZZZ9999'), { ok: false, reason: 'auth' });
  assert.equal((await db.pg.query('select count(*)::int as n from counseling_requests')).rows[0].n, 0);
});

test('상담 신청: 휴대폰, 날짜, 시간, 내용, 동의를 서버에서 다시 검사한다', async () => {
  const db = await fresh();
  const bad = [
    { phone: '02-123-4567' }, { phone: '010-12-34' }, { phone: null }, { phone: PHONE + '9' },
    { date: tueThu(-1, true) }, { date: tueThu(61) }, { date: monday }, { date: '2026-02-30' }, { date: '내일' }, { date: null },
    { time: '16:30' }, { time: '오후 (13~15시)' }, { time: null },
    { message: '   ' }, { message: 'x'.repeat(1001) }, { message: null },
    { agree: false }, { agree: null },
  ];
  for (const over of bad) assert.deepEqual(await ask(db, A, over), { ok: false, reason: 'bad_counseling' }, JSON.stringify(over));
  for (const over of [{ date: tueThu(0) }, { date: tueThu(60, true) }, { phone: '01198765432' }, { message: 'x'.repeat(1000) }]) {
    assert.equal((await ask(db, B, over)).ok, true, JSON.stringify(over));
    await db.pg.query("update counseling_requests set status = '완료'");
  }
  assert.equal((await db.pg.query('select count(*)::int as n from counseling_requests where student_no = $1', [A[0]])).rows[0].n, 0);
});

test('상담 신청: 처리 전(신청) 상태는 3개까지, 확정·완료·취소는 세지 않는다', async () => {
  const db = await fresh();
  for (let i = 0; i < 3; i += 1) assert.equal((await ask(db)).ok, true);
  assert.deepEqual(await ask(db), { ok: false, reason: 'too_many' });
  assert.equal((await ask(db, B)).ok, true); // 다른 학생은 영향 없음
  await db.pg.query("update counseling_requests set status = '취소' where id = (select min(id) from counseling_requests where student_no = $1)", [A[0]]);
  assert.equal((await ask(db)).ok, true);
});

test('상담 신청: 학생을 삭제하면 상담 기록도 함께 삭제된다', async () => {
  const db = await fresh();
  await ask(db);
  await db.pg.query('delete from students where student_no = $1', [A[0]]);
  assert.equal((await db.pg.query('select count(*)::int as n from counseling_requests')).rows[0].n, 0);
});

// ---------- FAQ 질문봇 ----------
const addFaq = (db, q, pub) => db.pg.query("insert into faq (category, question, answer, is_public) values ('경제학', $1, '답', $2) returning id", [q, pub]);
const finish = (db, id, answer, refs) => db.pg.query('select public.finish_faq_question($1, $2, $3::jsonb) as r', [id, answer, JSON.stringify(refs)]).then((x) => x.rows[0].r);

test('질문봇: 본인 확인 후 공개 FAQ 만 돌려주고, 답은 한 번만 기록한다', async () => {
  const db = await fresh();
  const open = Number((await addFaq(db, '공개 질문', true)).rows[0].id);
  await addFaq(db, '비공개 질문', false);
  assert.deepEqual(await db.rpc('start_faq_question', A[0], 'ZZZZ9999', '환율?'), { ok: false, reason: 'auth' });
  for (const q of ['   ', 'x'.repeat(501), null]) assert.deepEqual(await db.rpc('start_faq_question', ...A, q), { ok: false, reason: 'bad_request' });
  assert.equal((await db.pg.query('select count(*)::int as n from faq_logs')).rows[0].n, 0);

  const r = await db.rpc('start_faq_question', ...A, '  환율이 뭐예요?  ');
  assert.equal(r.ok, true); assert.equal(r.remaining, 19);
  assert.deepEqual(r.items, [{ id: open, category: '경제학', question: '공개 질문', answer: '답' }]);
  assert.ok(!JSON.stringify(r).includes('source'));
  assert.deepEqual(await finish(db, r.logId, '답변', [open, open, 'x', 9.5]), { ok: true });
  assert.deepEqual(await finish(db, r.logId, '덮어쓰기', []), { ok: false });
  const log = (await db.pg.query('select student_no, question, answer, ref_ids from faq_logs')).rows[0];
  assert.deepEqual([log.student_no, log.question, log.answer, log.ref_ids.map(Number)], [A[0], '환율이 뭐예요?', '답변', [open]]);
});

test('질문봇: 하루 20개까지, 다른 학생과 어제 기록은 세지 않는다', async () => {
  const db = await fresh();
  await db.pg.query("insert into faq_logs (student_no, question, created_at) select $1, 'q', now() - interval '2 days' from generate_series(1, 30)", [A[0]]);
  for (let i = 0; i < 20; i += 1) assert.equal((await db.rpc('start_faq_question', ...A, `질문 ${i}`)).remaining, 19 - i);
  assert.deepEqual(await db.rpc('start_faq_question', ...A, '21번째'), { ok: false, reason: 'daily_limit' });
  assert.equal((await db.rpc('start_faq_question', ...B, '질문')).ok, true);
  await db.pg.query('delete from students where student_no = $1', [A[0]]); // 학생을 지우면 기록도 지워짐
  assert.equal((await db.pg.query('select count(*)::int as n from faq_logs where student_no = $1', [A[0]])).rows[0].n, 0);
});

test('질문봇 자료: 모두 비공개로 들어가고, 다시 실행해도 늘지 않는다', async () => {
  const db = await openDb();
  await db.pg.exec(db.setup('faq-data.sql'));
  await db.pg.exec(db.setup('faq-data.sql'));
  const rows = (await db.pg.query('select category, is_public from faq')).rows;
  assert.ok(rows.length >= 50, String(rows.length));
  assert.ok(rows.every((r) => r.is_public === false));
  assert.deepEqual([...new Set(rows.map((r) => r.category))].sort(), ['경제학', '금융학', '수업 운영', '재무학', '통계학']);
});