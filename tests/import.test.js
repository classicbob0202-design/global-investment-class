// 점수 CSV 올리기: DB 함수(import_scores)와 도구(tools/import-scores.js) 테스트
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDb } = require('./helpers/db.js');
const tool = require('../tools/import-scores.js');

const ROOT = path.join(__dirname, '..');
const A = '20990001';
const B = '20990002';

async function fresh() {
  const db = await openDb();
  await db.rpc('add_student', A, '가상학생A', 'AAAA2222');
  await db.rpc('add_student', B, '가상학생B', 'BBBB3333');
  await db.pg.query('update scores set midterm = 60, attendance = 90 where student_no = $1', [A]);
  db.scores = async () => (await db.pg.query('select student_no, attendance, ppt, midterm, final_exam from scores order by 1')).rows
    .map((r) => [r.student_no, ...['attendance', 'ppt', 'midterm', 'final_exam'].map((k) => (r[k] === null ? null : Number(r[k])))]);
  db.preview = (rows) => db.rpc('import_scores', rows, null, false);
  return db;
}
const row = (studentNo, values, name) => ({ studentNo, values, ...(name ? { name } : {}) });

test('DB: 미리보기는 바뀌는 칸만 돌려주고 DB 를 바꾸지 않는다', async () => {
  const db = await fresh();
  const before = await db.scores();
  const r = await db.preview([row(A, { midterm: 70, attendance: 90 }, '가상학생A'), row(B, { final_exam: 85.5 })]);
  assert.equal(r.ok, true); assert.equal(r.applied, false); assert.match(r.fingerprint, /^[0-9a-f]{32}$/);
  assert.deepEqual(r.changes, [
    { line: 1, studentNo: A, column: 'midterm', before: 60, after: 70 },
    { line: 2, studentNo: B, column: 'final_exam', before: null, after: 85.5 },
  ]); // 출석 90 → 90 은 바뀌지 않으므로 빠짐
  assert.deepEqual(await db.scores(), before);
});

test('DB: 적용은 미리보기와 같을 때만 한 번에 저장하고, 빈칸(보내지 않은 칸)은 그대로 둔다', async () => {
  const db = await fresh();
  const rows = [row(A, { midterm: 70 }), row(B, { final_exam: 85.5, ppt: 0 })];
  const p = await db.preview(rows);
  assert.deepEqual(await db.rpc('import_scores', rows, 'different', true), { ok: false, reason: 'changed' });
  await db.pg.query('update scores set midterm = 65 where student_no = $1', [A]); // 미리보기 뒤에 다른 곳에서 바뀜
  assert.deepEqual(await db.rpc('import_scores', rows, p.fingerprint, true), { ok: false, reason: 'changed' });
  assert.equal((await db.scores())[1][4], null);
  const p2 = await db.preview(rows);
  const done = await db.rpc('import_scores', rows, p2.fingerprint, true);
  assert.equal(done.ok, true); assert.equal(done.applied, true);
  assert.deepEqual(await db.scores(), [[A, 90, null, 70, null], [B, null, 0, null, 85.5]]);
  const again = await db.preview(rows); // 같은 파일을 다시 올리면 바뀌는 칸이 없음
  assert.deepEqual(again.changes, []);
});

test('DB: 문제가 하나라도 있으면 모든 줄의 문제를 알려 주고 아무것도 저장하지 않는다', async () => {
  const db = await fresh();
  const before = await db.scores();
  const r = await db.rpc('import_scores', [
    row(A, { midterm: 70 }, '다른이름'),
    row('20999999', { midterm: 70 }),
    row(B, { midterm: 101 }),
    row(B, { final_exam: 50 }),
    row(A, { midterm: 85.55 }),
    row(A, { quiz: 50 }),
    row(A, { midterm: '70' }),
    row(A, {}),
  ], null, true);
  assert.equal(r.ok, false); assert.equal(r.reason, 'invalid');
  const got = r.errors.map((e) => `${e.line}:${e.code}`).sort();
  assert.deepEqual(got, ['1:duplicate', '1:name_mismatch', '2:unknown_student', '3:bad_score', '3:duplicate', '4:duplicate', '5:bad_score', '5:duplicate', '6:bad_column', '6:duplicate', '7:bad_score', '7:duplicate', '8:duplicate', '8:no_scores'].sort());
  assert.deepEqual(await db.scores(), before);
  for (const bad of [null, '[]', '{"a":1}']) assert.equal((await db.rpc('import_scores', bad, null, false)).reason, 'bad_rows');
});

test('DB: 점수 행이 없는 학생도 저장되고, 공개 역할은 함수를 실행할 수 없다', async () => {
  const db = await fresh();
  await db.pg.query('delete from scores where student_no = $1', [B]);
  const rows = [row(B, { attendance: 100 })];
  const p = await db.preview(rows);
  assert.equal((await db.rpc('import_scores', rows, p.fingerprint, true)).ok, true);
  assert.deepEqual((await db.scores()).find((r) => r[0] === B), [B, 100, null, null, null]);
  for (const role of ['anon', 'authenticated']) {
    const { rows: [x] } = await db.pg.query("select has_function_privilege($1::name, 'public.import_scores(jsonb, text, boolean)', 'execute') as ok", [role]);
    assert.equal(x.ok, false, role);
  }
});

// ---------- 도구 ----------
function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scores-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('도구: CSV 를 읽고, 빈칸은 빼고, 형식 오류는 줄 번호와 함께 모은다', () => {
  const ok = tool.parseScores(Buffer.from('﻿학번,이름,중간,기말\r\n20990001,가상학생A,70,\r\n"20990002",,85.5,90\r\n'));
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.rows, [
    { line: 2, studentNo: A, name: '가상학생A', values: { midterm: 70 } },
    { line: 3, studentNo: B, values: { midterm: 85.5, final_exam: 90 } },
  ]);
  const cp949 = Buffer.from([0xc7, 0xd0, 0xb9, 0xf8, 0x2c, 0xc3, 0xe2, 0xbc, 0xae, 0x0a, 0x32, 0x30, 0x39, 0x39, 0x30, 0x30, 0x30, 0x31, 0x2c, 0x31, 0x30, 0x30]); // 학번,출석 / 20990001,100
  assert.deepEqual(tool.parseScores(cp949).rows, [{ line: 2, studentNo: A, values: { attendance: 100 } }]);
  const bad = tool.parseScores(Buffer.from('학번,PPT\n20990001,101\n20990002,abc\n20990002,85.55\nx,1\n20990001,\n'));
  assert.deepEqual(bad.errors.map((e) => e.line), [2, 3, 4, 5]);
  for (const head of ['이름,중간\n', '학번,이름\n', '학번,중간고사\n', '학번,중간,중간\n']) {
    assert.throws(() => tool.parseScores(Buffer.from(`${head}20990001,1\n`)), undefined, head);
  }
});

test('도구: 미리보기만 하면 저장하지 않고, 화면에 이름을 출력하지 않는다', async (t) => {
  const dir = tmp(t);
  const file = path.join(dir, '중간.csv');
  fs.writeFileSync(file, '학번,이름,중간\n20990001,가상학생A,70\n');
  const calls = [];
  const logs = [];
  const rpc = async (fn, a) => { calls.push(a); return { ok: true, applied: a.p_apply, fingerprint: 'f'.repeat(32), changes: [{ line: 1, studentNo: A, column: 'midterm', before: 60, after: 70 }] }; };
  await tool.run({ file, apply: false, rpc, log: (m) => logs.push(m) });
  assert.equal(calls.length, 1); assert.equal(calls[0].p_apply, false);
  assert.deepEqual(calls[0].p_rows, [{ studentNo: A, name: '가상학생A', values: { midterm: 70 } }]);
  const shown = logs.join('\n');
  assert.match(shown, /20990001 중간: 60 → 70/); assert.ok(!shown.includes('가상학생A'));
  assert.deepEqual(fs.readdirSync(dir), ['중간.csv']); // 백업도 만들지 않음
});

test('도구: 적용은 백업을 먼저 쓰고, 백업에 실패하면 저장하지 않는다', async (t) => {
  const dir = tmp(t);
  const file = path.join(dir, '기말.csv');
  fs.writeFileSync(file, '학번,기말,출석\n20990002,85.5,100\n');
  const changes = [{ line: 1, studentNo: B, column: 'final_exam', before: null, after: 85.5 }, { line: 1, studentNo: B, column: 'attendance', before: 90, after: 100 }];
  const calls = [];
  const rpc = async (fn, a) => { calls.push(a); return { ok: true, applied: a.p_apply, fingerprint: 'a'.repeat(32), changes }; };
  const now = new Date(2026, 11, 7, 10, 15, 0);
  await tool.run({ file, apply: true, rpc, log() {}, now });
  assert.deepEqual(calls.map((c) => [c.p_apply, c.p_expected]), [[false, null], [true, 'a'.repeat(32)]]);
  const backup = path.join(dir, '기말.backup-20261207-101500.csv');
  assert.equal(fs.readFileSync(backup, 'utf8'), '﻿학번,출석,기말\r\n20990002,90,\r\n');
  calls.length = 0; // 같은 이름의 백업이 이미 있으면 백업 실패 → 저장하지 않음
  await assert.rejects(tool.run({ file, apply: true, rpc, log() {}, now }), /백업/);
  assert.deepEqual(calls.map((c) => c.p_apply), [false]);
});

test('도구: 프로젝트 안의 파일은 읽지 않고, DB 가 거부하면 줄 번호와 함께 알려 준다', async (t) => {
  await assert.rejects(tool.run({ file: path.join(ROOT, 'x.csv'), apply: false, rpc: () => assert.fail(), log() {} }), /프로젝트 밖/);
  const dir = tmp(t);
  const file = path.join(dir, 's.csv');
  fs.writeFileSync(file, '학번,이름,출석\n20990001,틀린이름,90\n20999999,,80\n');
  const rpc = async () => ({ ok: false, reason: 'invalid', errors: [{ line: 1, code: 'name_mismatch' }, { line: 2, code: 'unknown_student' }] });
  await assert.rejects(tool.run({ file, apply: true, rpc, log() {} }), (e) => /2번째 줄: 이름이 DB 와 다릅니다/.test(e.message) && /3번째 줄: 등록되지 않은 학번/.test(e.message) && !e.message.includes('틀린이름'));
  assert.deepEqual(fs.readdirSync(dir), ['s.csv']);
});
