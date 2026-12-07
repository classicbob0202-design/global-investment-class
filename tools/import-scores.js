// 점수 CSV 올리기: 엑셀에서 "CSV UTF-8"로 저장한 파일의 출석·PPT·중간·기말 점수를 한 번에 저장합니다.
//
// 사용: node --env-file=.env tools/import-scores.js <점수.csv>            미리보기 (DB 는 바뀌지 않음)
//       node --env-file=.env tools/import-scores.js <점수.csv> --apply    바뀌기 전 점수를 백업한 뒤 저장
//
// 첫 줄 열 이름: 학번(필수), 이름(선택, DB 와 비교만 함), 출석·PPT·중간·기말 중 하나 이상
// 빈칸은 기존 점수를 그대로 둡니다. 문제가 하나라도 있으면 아무것도 저장하지 않습니다.
// 화면에는 학번과 바뀌는 점수만 보여 주고 이름은 출력하지 않습니다.

const fs = require('fs');
const path = require('path');
const { assertOutside, decodeCsv } = require('./issue-codes.js');

const COLUMNS = { 출석: 'attendance', PPT: 'ppt', 중간: 'midterm', 기말: 'final_exam' };
const LABELS = { attendance: '출석', ppt: 'PPT', midterm: '중간', final_exam: '기말' };
const ORDER = ['attendance', 'ppt', 'midterm', 'final_exam'];
const DB_ERRORS = {
  unknown_student: '등록되지 않은 학번입니다.',
  duplicate: '같은 학번이 두 번 이상 있습니다.',
  name_mismatch: '이름이 DB 와 다릅니다. 줄이 밀리지 않았는지 확인해 주세요.',
  no_scores: '점수가 하나도 없습니다.',
  bad_column: '알 수 없는 점수 항목입니다.',
  bad_score: '점수는 0~100, 소수 첫째 자리까지만 쓸 수 있습니다.',
};

// CSV 를 읽어 { rows, errors } 로 돌려줍니다. 열 이름이 잘못되면 예외를 던집니다.
function parseScores(buffer) {
  const lines = decodeCsv(buffer).split(/\r?\n/)
    .map((l, i) => ({ line: i + 1, cells: l.split(',').map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim()) }))
    .filter((l) => l.cells.some((c) => c));
  const head = lines.shift();
  const allowed = ['학번', '이름', ...Object.keys(COLUMNS)];
  if (!head) throw new Error('파일이 비어 있습니다.');
  const unknown = head.cells.filter((c) => !allowed.includes(c));
  if (unknown.length) throw new Error(`쓸 수 없는 열 이름이 있습니다. 쓸 수 있는 이름: ${allowed.join(', ')}`);
  if (new Set(head.cells).size !== head.cells.length) throw new Error('같은 열 이름이 두 번 있습니다.');
  if (!head.cells.includes('학번')) throw new Error('"학번" 열이 필요합니다.');
  if (!head.cells.some((c) => COLUMNS[c])) throw new Error('출석, PPT, 중간, 기말 중 하나 이상의 열이 필요합니다.');

  const rows = [];
  const errors = [];
  for (const { line, cells } of lines) {
    const get = (name) => cells[head.cells.indexOf(name)] || '';
    const studentNo = get('학번');
    const problems = [];
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{3,19}$/.test(studentNo)) problems.push('학번 형식이 맞지 않습니다.');
    const values = {};
    for (const [label, column] of Object.entries(COLUMNS)) {
      if (!head.cells.includes(label) || get(label) === '') continue; // 빈칸은 그대로 둠
      const v = get(label);
      if (!/^\d{1,3}(\.\d)?$/.test(v) || Number(v) > 100) problems.push(`${label} 점수 "${v}"는 0~100, 소수 첫째 자리까지만 쓸 수 있습니다.`);
      else values[column] = Number(v);
    }
    if (cells.length > head.cells.length) problems.push('열 개수가 첫 줄보다 많습니다. 칸 안에 쉼표가 있는지 확인해 주세요.');
    if (problems.length) { errors.push({ line, message: problems.join(' ') }); continue; }
    if (!Object.keys(values).length) continue; // 점수 칸이 모두 빈 줄(예: 미응시)은 건너뜀
    const name = get('이름');
    rows.push({ line, studentNo, ...(name ? { name } : {}), values });
  }
  return { rows, errors };
}

const fmt = (v) => (v == null ? '–' : String(Number(v)));
const stamp = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('')
  + '-' + [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');

function fail(lines) {
  throw new Error(`아무것도 저장하지 않았습니다. 아래를 고친 뒤 다시 실행해 주세요.\n- ${lines.join('\n- ')}`);
}

async function run({ file, apply = false, rpc, log, now = new Date() }) {
  assertOutside(file);
  const { rows, errors } = parseScores(fs.readFileSync(file));
  if (errors.length) fail(errors.map((e) => `${e.line}번째 줄: ${e.message}`));
  if (!rows.length) fail(['점수가 있는 줄이 없습니다.']);

  const send = rows.map(({ line, ...r }) => r);
  const ask = (args) => rpc('import_scores', { p_rows: send, ...args });
  const preview = await ask({ p_expected: null, p_apply: false });
  if (!preview.ok) {
    if (preview.reason === 'invalid') fail(preview.errors.map((e) => `${rows[e.line - 1].line}번째 줄: ${DB_ERRORS[e.code] || e.code}`));
    fail([`DB 가 요청을 거부했습니다 (${preview.reason}).`]);
  }

  const changes = preview.changes;
  log(`바뀌는 칸: ${changes.length}개 (${new Set(changes.map((c) => c.studentNo)).size}명)`);
  for (const c of changes) log(`  ${c.studentNo} ${LABELS[c.column]}: ${fmt(c.before)} → ${fmt(c.after)}`);
  if (!changes.length) { log('바뀌는 점수가 없어 저장할 것이 없습니다.'); return; }
  if (!apply) { log('미리보기입니다. 내용이 맞으면 같은 명령 끝에 --apply 를 붙여 저장하세요.'); return; }

  // 저장 직전, 바뀌기 전 점수를 입력 파일 옆에 백업합니다. 백업에 실패하면 저장하지 않습니다.
  const cols = ORDER.filter((c) => changes.some((x) => x.column === c));
  const students = [...new Set(changes.map((c) => c.studentNo))];
  const before = (no, col) => { const c = changes.find((x) => x.studentNo === no && x.column === col); return c && c.before != null ? String(Number(c.before)) : ''; };
  const backup = path.join(path.dirname(file), `${path.basename(file, path.extname(file))}.backup-${stamp(now)}.csv`);
  try {
    assertOutside(backup);
    fs.writeFileSync(backup, `﻿학번,${cols.map((c) => LABELS[c]).join(',')}\r\n`
      + students.map((no) => [no, ...cols.map((c) => before(no, c))].join(',')).join('\r\n') + '\r\n', { flag: 'wx' });
  } catch (err) {
    fail([`바뀌기 전 점수를 백업하지 못했습니다 (${err.code || err.message}).`]);
  }

  const done = await ask({ p_expected: preview.fingerprint, p_apply: true });
  if (!done.ok && done.reason === 'changed') fail(['미리보기 뒤에 점수가 바뀌었습니다. 다시 실행해 미리보기를 확인해 주세요.']);
  if (!done.ok) fail([`DB 가 저장을 거부했습니다 (${done.reason}).`]);
  log(`저장했습니다: ${changes.length}칸. 바뀌기 전 점수 백업: ${backup}`);
  log('되돌리려면 백업 파일을 같은 방법으로 올리세요. 원래 비어 있던 칸은 Table Editor 에서 지워야 합니다.');
}

module.exports = { parseScores, run };

if (require.main === module) {
  const args = process.argv.slice(2);
  const files = args.filter((a) => !a.startsWith('--'));
  if (files.length !== 1 || args.some((a) => a.startsWith('--') && a !== '--apply')) {
    console.error('사용: node --env-file=.env tools/import-scores.js <프로젝트 밖의 점수.csv> [--apply]');
    process.exit(1);
  }
  const db = require('../api/_lib/backend.js');
  const missing = db.missingEnv();
  if (missing.length) {
    console.error(`.env 값을 확인해 주세요: ${missing.join(', ')}`);
    process.exit(1);
  }
  run({ file: files[0], apply: args.includes('--apply'), rpc: db.rpc, log: console.log })
    .catch((err) => { console.error(err.message); process.exitCode = 1; });
}
