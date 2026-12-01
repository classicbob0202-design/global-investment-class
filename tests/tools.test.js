const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const issue = require('../tools/issue-codes.js');
const release = require('../tools/check-release.js');

const ROOT = path.join(__dirname, '..');
function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('확인코드: 헷갈리는 글자 없는 8자, 매번 다름', () => {
  const codes = Array.from({ length: 500 }, issue.generateCode);
  assert.ok(codes.every((c) => /^[2-9A-HJKMNP-Z]{8}$/.test(c)));
  assert.equal(new Set(codes).size, 500);
});

test('명단: UTF-8 과 한글 엑셀(CP949)을 읽고, 잘못된 줄과 불필요한 열을 거부한다', () => {
  const ok = [{ studentNo: '20990001', name: '홍가상' }, { studentNo: '20990002', name: 'Kim Test' }];
  assert.deepEqual(issue.parseRoster(Buffer.from('﻿학번,이름\r\n20990001,홍가상\r\n"20990002","Kim Test"\r\n\r\n')), ok);
  const cp949 = Buffer.from([0xc7, 0xd0, 0xb9, 0xf8, 0x2c, 0xc0, 0xcc, 0xb8, 0xa7, 0x0a, 0x32, 0x30, 0x39, 0x39, 0x30, 0x30, 0x30, 0x31, 0x2c, 0xb0, 0xa1, 0xbb, 0xf3]);
  assert.deepEqual(issue.parseRoster(cp949), [{ studentNo: '20990001', name: '가상' }]);
  for (const bad of ['이름,학번\n홍가상,20990001', '학번,이름,학과\n20990001,홍가상,금융', '학번,이름\n', '학번,이름\n20990001,홍가상\n20990001,김가상', '학번,이름\n20990001,=1+1', '학번,이름\n2.099E+07,홍가상', '학번,이름\n20990001,']) {
    assert.throws(() => issue.parseRoster(Buffer.from(bad)), undefined, bad);
  }
});

test('발급: 새 학생만 목록에 쓰고, 화면에는 이름과 코드를 출력하지 않는다', async (t) => {
  const dir = tmp(t);
  const roster = path.join(dir, 'in.csv');
  const out = path.join(dir, 'out.csv');
  fs.writeFileSync(roster, '학번,이름\n20990001,홍가상\n20990002,김가상\n');
  const calls = [];
  const logs = [];
  const rpc = async (fn, a) => { calls.push([fn, a]); return { ok: true, status: a.p_student_no === '20990002' ? 'exists' : 'created' }; };
  await issue.run({ roster, out, reset: false, rpc, log: (m) => logs.push(m) });
  const text = fs.readFileSync(out, 'utf8');
  assert.equal(text, `﻿학번,이름,확인코드\r\n20990001,홍가상,${calls[0][1].p_code}\r\n`);
  assert.deepEqual(calls.map((c) => [c[0], c[1].p_reset]), [['add_student', false], ['add_student', false]]);
  const shown = logs.join('\n');
  for (const c of calls) assert.ok(!shown.includes(c[1].p_code));
  assert.ok(!/홍가상|김가상|2099/.test(shown));
  await assert.rejects(issue.run({ roster, out, rpc, log() {} }), /이미 있습니다/); // 덮어쓰지 않음
  assert.equal(fs.readFileSync(out, 'utf8'), text);
});

test('발급: 중간에 실패해도 이미 등록한 학생의 코드는 남는다', async (t) => {
  const dir = tmp(t);
  const roster = path.join(dir, 'in.csv');
  const out = path.join(dir, 'out.csv');
  fs.writeFileSync(roster, '학번,이름\n20990001,홍가상\n20990002,김가상\n');
  let n = 0;
  const rpc = async () => { n += 1; if (n === 2) throw new Error('끊김'); return { ok: true, status: 'created' }; };
  await assert.rejects(issue.run({ roster, out, rpc, log() {} }), /2번째/);
  assert.match(fs.readFileSync(out, 'utf8'), /20990001,홍가상,[2-9A-Z]{8}/);
});

test('발급: 명단과 결과 파일이 프로젝트 안에 있으면 거부한다', async (t) => {
  const dir = tmp(t);
  const roster = path.join(dir, 'in.csv');
  fs.writeFileSync(roster, '학번,이름\n20990001,홍가상\n');
  const rpc = () => assert.fail('DB 를 부르면 안 됨');
  const inside = [path.join(ROOT, 'x.csv'), path.join(ROOT, 'docs', '..', 'x.csv'), path.join(ROOT.toUpperCase(), 'x.csv')];
  for (const out of process.platform === 'win32' ? inside : inside.slice(0, 2)) {
    await assert.rejects(issue.run({ roster, out, rpc, log() {} }), /프로젝트 밖/);
  }
  await assert.rejects(issue.run({ roster: path.join(ROOT, 'x.csv'), out: path.join(dir, 'o.csv'), rpc, log() {} }), /프로젝트 밖/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'x.csv')));
});

test('배포 점검: 비밀 키, 명단, 연락처, CSP 임시 주소를 찾는다', () => {
  const has = (p, text = '') => release.check([{ path: p, text }]).length > 0;
  for (const p of ['.env', '.env.local', 'a/1학년.xls', 'x.XLSX', 'students.csv', 'plan.hwpx', 'my-codes.txt']) assert.ok(has(p), p);
  // 이 파일 자체가 점검에 걸리지 않도록 문자열을 나눠서 만듭니다.
  assert.ok(has('a.js', 'sb_sec' + 'ret_' + 'a'.repeat(24)));
  assert.ok(has('a.js', 'eyJ' + 'a'.repeat(30) + '.' + 'b'.repeat(30)));
  assert.ok(has('a.html', '010' + '-1234-' + '5678'));
  assert.ok(has('.env.example', 'SUPABASE_SECRET_KEY=abc'));
  assert.ok(has('vercel.json', 'https://REPLACE-PROJECT' + '-REF.supabase.co'));
  assert.ok(!has('.env.example', 'DATA_BACKEND=supabase\r\nSUPABASE_URL=\r\nSUPABASE_SECRET_KEY=\r\n'));
  assert.ok(!has('index.html', '문의: 890-1956'));
});

test('배포 점검: 지금 프로젝트에서 남은 문제는 CSP 임시 주소뿐이거나 없다', () => {
  const problems = release.check(release.projectFiles());
  assert.ok(problems.every((p) => p.startsWith('vercel.json:')), problems.join('\n'));
});
