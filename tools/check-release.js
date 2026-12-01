// GitHub 업로드·배포 전 점검: 비밀 키, 학생 명단, 개인 연락처, 바꾸지 않은 설정을 찾습니다.   실행: npm run check
// 찾은 값은 출력하지 않고 파일 이름과 이유만 보여 줍니다.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.vercel', '.omc']);

const BAD_NAMES = [
  [/(^|\/)\.env(?!\.example$)[^/]*$/i, '비밀 설정 파일'],
  [/\.(xlsx?|csv|hwpx?)$/i, '학생 명단이나 원본 자료일 수 있는 파일'],
  [/codes[^/]*\.txt$/i, '확인코드 목록일 수 있는 파일'],
];
const BAD_TEXT = [
  [/sb_secret_[A-Za-z0-9_-]{16,}/, 'Supabase 비밀 키'],
  [/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, '로그인 토큰 또는 예전 Supabase 키'],
  [/\bpat[A-Za-z0-9]{10,}\.[A-Za-z0-9]{20,}/, 'Airtable 토큰'],
  [/\bsk-[A-Za-z0-9_-]{20,}/, 'OpenAI 키'],
  [/\b01\d[- ]\d{3,4}[- ]\d{4}\b/, '휴대폰 번호'],
];

function check(files) {
  const problems = [];
  for (const f of files) {
    for (const [re, why] of BAD_NAMES) if (re.test(f.path)) problems.push(`${f.path}: ${why}`);
    for (const [re, why] of BAD_TEXT) if (re.test(f.text)) problems.push(`${f.path}: ${why}`);
    if (f.path === '.env.example' && /^(SUPABASE_URL|SUPABASE_SECRET_KEY)[ \t]*=[ \t]*\S/m.test(f.text)) {
      problems.push(`${f.path}: 빈 칸이어야 하는 값이 들어 있음 (.env 로 옮기고 비우기)`);
    }
    if (f.path === 'vercel.json' && f.text.includes('REPLACE-PROJECT-REF')) {
      problems.push(`${f.path}: CSP 의 REPLACE-PROJECT-REF 를 실제 Supabase 주소로 바꿔야 PPT 업로드가 됩니다`);
    }
  }
  return problems;
}

// Git 저장소라면 올라갈 파일(추적 중이거나 무시되지 않은 파일)을, 아니면 .env 를 뺀 모든 파일을 봅니다.
function projectFiles() {
  let names;
  if (fs.existsSync(path.join(ROOT, '.git'))) {
    names = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  } else {
    names = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(rel); } else if (rel !== '.env') names.push(rel);
      }
    };
    walk('');
  }
  return names.filter((n) => fs.existsSync(path.join(ROOT, n))).map((n) => ({ path: n, text: fs.readFileSync(path.join(ROOT, n), 'utf8') }));
}

module.exports = { check, projectFiles };

if (require.main === module) {
  const files = projectFiles();
  const problems = check(files);
  if (problems.length) {
    console.error(`문제 ${problems.length}개를 먼저 해결하세요:\n- ${problems.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log(`점검 통과: 파일 ${files.length}개에서 문제를 찾지 못했습니다.`);
  }
}
