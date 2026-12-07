// 확인코드 발급: 명단의 학생을 등록하고, 개별 배포용 목록을 "프로젝트 밖"에 저장합니다.
//
// 사용: node --env-file=.env tools/issue-codes.js <명단.csv> <결과.csv> [--reset]
//   명단.csv   열은 "학번,이름" 두 개만 (프로젝트 밖에 두기)
//   --reset    명단에 있는 기존 학생의 코드를 모두 다시 발급 (예전 코드는 바로 못 쓰게 됨, 점수는 유지)
//
// 화면에는 이름, 학번, 코드를 출력하지 않습니다. 결과 파일은 코드를 나눠 준 뒤 삭제하세요.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = fs.realpathSync(path.resolve(__dirname, '..'));
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function generateCode() {
  return Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
}

// 바로가기(링크)나 대소문자를 바꾼 경로도 실제 위치로 확인합니다.
function assertOutside(file) {
  const dir = fs.realpathSync.native(path.dirname(path.resolve(file)));
  const rel = path.relative(ROOT, dir);
  if (rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))) {
    throw new Error('명단·점수 파일과 결과 파일은 프로젝트 밖의 폴더에 두어야 합니다 (GitHub 에 올라가는 것을 막기 위함).');
  }
}

// UTF-8 이 아니면 한글 엑셀의 CP949(euc-kr)로 읽습니다.
function decodeCsv(buffer) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { text = new TextDecoder('euc-kr', { fatal: true }).decode(buffer); }
  return text.replace(/^﻿/, '');
}

function parseRoster(buffer) {
  const rows = decodeCsv(buffer).split(/\r?\n/).filter((l) => l.trim())
    .map((l) => l.split(',').map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim()));
  const head = rows.shift();
  if (!head || head.length !== 2 || head[0] !== '학번' || head[1] !== '이름') {
    throw new Error('첫 줄은 "학번,이름"이어야 합니다. 학과, 학년 같은 다른 열은 빼 주세요.');
  }
  if (!rows.length) throw new Error('명단에 학생이 없습니다.');
  const seen = new Set();
  return rows.map(([studentNo, name, ...rest], i) => {
    const where = `명단의 ${i + 1}번째 학생`;
    if (rest.length || !/^[A-Za-z0-9][A-Za-z0-9-]{3,19}$/.test(studentNo)) throw new Error(`${where}: 학번을 확인해 주세요.`);
    if (!/^\p{L}[\p{L}\p{M} .'-]{0,49}$/u.test(name || '')) throw new Error(`${where}: 이름을 확인해 주세요.`);
    if (seen.has(studentNo)) throw new Error(`${where}: 학번이 중복되었습니다.`);
    seen.add(studentNo);
    return { studentNo, name };
  });
}

async function run({ roster, out, reset = false, rpc, log }) {
  assertOutside(roster);
  assertOutside(out);
  const students = parseRoster(fs.readFileSync(roster));

  let fd;
  try {
    fd = fs.openSync(out, 'wx', 0o600); // 이미 있는 파일은 덮어쓰지 않음
  } catch (err) {
    if (err.code === 'EEXIST') throw new Error('결과 파일이 이미 있습니다. 다른 이름을 쓰거나 기존 파일을 먼저 정리해 주세요.');
    throw err;
  }
  const count = { created: 0, reset: 0, exists: 0 };
  try {
    fs.writeSync(fd, '﻿학번,이름,확인코드\r\n');
    for (const [i, s] of students.entries()) {
      const code = generateCode();
      let r;
      try {
        r = await rpc('add_student', { p_student_no: s.studentNo, p_name: s.name, p_code: code, p_reset: reset });
        if (!r || !r.ok || !Object.hasOwn(count, r.status)) throw new Error('응답을 알 수 없음');
      } catch {
        throw new Error(`명단의 ${i + 1}번째 학생에서 중단되었습니다. 그 앞까지 발급한 코드는 결과 파일에 있습니다. `
          + '새 결과 파일 이름으로 다시 실행하세요. 이 학생이 "이미 등록됨"으로 나오면, 이 학생만 있는 명단으로 --reset 을 실행하세요.');
      }
      count[r.status] += 1;
      // DB 에는 해시만 남아 코드를 되찾을 수 없으므로, 한 명씩 바로 저장합니다.
      if (r.status !== 'exists') { fs.writeSync(fd, `${s.studentNo},${s.name},${code}\r\n`); fs.fsyncSync(fd); }
    }
  } finally {
    fs.closeSync(fd);
  }
  log(`완료: 새로 등록 ${count.created}명, 다시 발급 ${count.reset}명, 이미 등록되어 건너뜀 ${count.exists}명`);
  log('결과 파일의 코드를 학생마다 따로 전달한 뒤 파일을 삭제하세요. 단체방에는 올리지 마세요.');
}

module.exports = { generateCode, parseRoster, run, assertOutside, decodeCsv };

if (require.main === module) {
  const args = process.argv.slice(2);
  const files = args.filter((a) => !a.startsWith('--'));
  if (files.length !== 2 || args.some((a) => a.startsWith('--') && a !== '--reset')) {
    console.error('사용: node --env-file=.env tools/issue-codes.js <명단.csv> <프로젝트 밖의 결과.csv> [--reset]');
    process.exit(1);
  }
  const db = require('../api/_lib/backend.js');
  const missing = db.missingEnv();
  if (missing.length) {
    console.error(`.env 값을 확인해 주세요: ${missing.join(', ')}`);
    process.exit(1);
  }
  run({ roster: files[0], out: files[1], reset: args.includes('--reset'), rpc: db.rpc, log: console.log })
    .catch((err) => { console.error(err.message); process.exitCode = 1; });
}
