const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const WEEKS = ['국제수지와 환율', '국민소득과 국제수지', '통화량, 국제수지 및 물가수준', '환율변화와 개방경제', '자본이동과 국제금융시장',
  '파생금융상품', '국제자본이동과 경제정책효과 분석', '변동환율제도하에서의 경제정책의 국제전파와 경제협력', '중간고사', '자산시장접근 환율결정유형',
  '환율예측과 포트폴리오의 국제화', '환율제도분석과 자본자유화', '국제통화제도의 변천과 국제유동성', '외환위기', '기말고사'];

test('홈페이지: 15주 계획, 배점, 강의실 링크가 있다', () => {
  const html = read('index.html');
  const rows = [...html.matchAll(/<tr data-week="(\d+)"[^>]*>([\s\S]*?)<\/tr>/g)];
  assert.deepEqual(rows.map((r) => Number(r[1])), WEEKS.map((_, i) => i + 1));
  rows.forEach((r, i) => assert.ok(r[2].includes(WEEKS[i]), WEEKS[i]));
  const weights = [...html.matchAll(/data-weight="(\w+)"[^>]*>(\d+)%</g)].map((m) => [m[1], Number(m[2])]);
  assert.deepEqual(weights, [['attendance', 10], ['quiz', 5], ['ppt', 5], ['midterm', 40], ['final', 40]]);
  assert.ok(html.includes('href="classroom.html"'));
  assert.ok(html.includes('추후 안내'));
  assert.ok(!html.includes('말고사</') || html.includes('기말고사</'));
});

test('홈페이지: 저장되지 않던 문의 폼과 다른 교수의 정보가 없다', () => {
  const html = read('index.html');
  assert.ok(!/tasteContactForm|tasteSuccessNotice|contactForm/.test(html));
  // 폼은 연락처의 본인 확인·상담·질문 3개뿐이고, 모두 서버 함수로만 보냄 (action 없음)
  assert.deepEqual([...html.matchAll(/<form id="([\w-]+)"[^>]*>/g)].map((m) => m[1]), ['desk-login', 'counsel-form', 'faq-form']);
  for (const m of html.matchAll(/<form[^>]*>/g)) assert.ok(/method="post"/.test(m[0]) && !/action=/.test(m[0]), m[0]);
  assert.ok(html.trimEnd().endsWith('</html>'));
  assert.ok(html.includes('김태완') && html.includes('id="contact"'));
  for (const f of ['index.html', 'classroom.html']) {
    const page = read(f);
    assert.ok(!/01\d[- ]?\d{4}[- ]?\d{4}/.test(page), f);
    // 학과 공용 이메일만 허용합니다.
    assert.ok((page.match(/[\w.-]+\s*@\s*[\w.-]+\.\w+/g) || []).every((m) => m === 'deu_finance@deu.ac.kr'), f);
    assert.ok(!/(^|[^\d])\d{1,2}\/\d{1,2}\s*\((수|목)\)/.test(page), `${f}: 2024년 날짜`);
  }
});

test('홈페이지: 페이지 안의 링크가 모두 실제 위치로 연결된다', () => {
  const html = read('index.html');
  for (const m of html.matchAll(/href="#([\w-]+)"/g)) assert.ok(html.includes(`id="${m[1]}"`), m[1]);
});

test('강의실: 외부 코드와 브라우저 저장소를 쓰지 않는다', () => {
  const html = read('classroom.html');
  assert.ok(!/(src|href)="(https?:)?\/\//.test(html));
  assert.ok(!/<script(?![^>]*\ssrc=)|\sstyle=|\son\w+=/.test(html), '인라인 코드');
  assert.match(html, /noindex/);
  for (const m of html.matchAll(/<form[^>]*>/g)) assert.match(m[0], /method="post"/);
  for (const m of html.matchAll(/(?:src|href)="((?:web\/)[^"]+)"/g)) assert.ok(fs.existsSync(path.join(__dirname, '..', m[1])), m[1]);
  for (const f of ['web/kit.js', 'web/classroom.js', 'web/radar.js']) {
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|localStorage|sessionStorage|document\.cookie|indexedDB|eval\(/.test(read(f)), f);
  }
});

test('강의실: 메뉴 6개를 순서대로 나누고, 메뉴마다 점수 칸을 둔다', () => {
  const html = read('classroom.html');
  const tabs = [...html.matchAll(/<button id="tab-(\w+)"[^>]*role="tab"[^>]*>([^<]+)<\/button>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(tabs, [['quiz', '퀴즈'], ['ppt', 'PPT 제출'], ['midterm', '중간'], ['final', '기말'], ['attendance', '출석'], ['total', '내 점수']]);
  for (const [id] of tabs) {
    assert.match(html, new RegExp(`id="panel-${id}" role="tabpanel" aria-labelledby="tab-${id}"`), id);
    assert.ok(html.includes(`id="score-${id}"`), `score-${id}`);
  }
  const js = read('web/classroom.js');
  assert.match(js, /var tabs = \['quiz', 'ppt', 'midterm', 'final', 'attendance', 'total'\]/);
  const kit = read('web/kit.js');
  const total = kit.slice(kit.indexOf('function renderTotal'), kit.indexOf('window.Kit'));
  assert.ok(total.length > 50 && !/items|table\(/.test(total), '내 점수에는 항목별 점수 목록이 없어야 함');
  assert.match(total, /Radar\.draw\(out, res\)/); // 항목별 강약은 레이더 차트로만 보여 줌
});

test('강의실: 로그인 화면에 연습 입장 버튼이 있다', () => {
  const html = read('classroom.html');
  assert.match(html, /<button id="practice-login" type="button"[^>]*>연습 입장<\/button>/);
  assert.match(read('web/classroom.js'), /enter\(\{ practice: true \}/);
});

test('강의실: 보안 헤더', () => {
  const rule = JSON.parse(read('vercel.json')).headers.find((h) => h.source === '/classroom.html');
  const get = (k) => rule.headers.find((h) => h.key === k).value;
  const csp = get('Content-Security-Policy');
  for (const part of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "form-action 'none'", "frame-ancestors 'none'"]) assert.ok(csp.includes(part), part);
  assert.match(csp, /connect-src 'self' https:\/\/[A-Za-z0-9-]+\.supabase\.co(;|$)/);
  assert.ok(!/unsafe|\*/.test(csp));
  assert.equal(get('Referrer-Policy'), 'no-referrer'); assert.match(get('X-Robots-Tag'), /noindex/);
});

test('홈페이지 상담: 필수 칸, 화·목 30분 단위 시간, 동의 문구가 있고 교수 전용 칸은 화면 코드에 없다', () => {
  const html = read('index.html');
  for (const name of ['studentNo', 'code', 'phone', 'date', 'time', 'message', 'agree', 'question']) assert.match(html, new RegExp(`name="${name}"`), name);
  const times = [...html.matchAll(/<option>([^<]+)<\/option>/g)].map((m) => m[1]);
  assert.deepEqual(times, ['14:00', '14:30', '15:00', '15:30', '16:00']);
  assert.match(html, /화요일·목요일/);
  assert.match(html, /수집 항목[\s\S]*보관 기간[\s\S]*거부/);
  assert.match(html, /<textarea id="faq-question" name="question" maxlength="500"/);
  assert.match(html, /하루 20개[\s\S]*기록[\s\S]*삭제/);
  assert.ok(!/(src|href)="(https?:)?\/\//.test(html));
  assert.ok(!/<script(?![^>]*\ssrc=)|\sstyle=|\son\w+=/.test(html), '인라인 코드');
  for (const m of html.matchAll(/(?:src|href)="((?:web\/)[^"]+)"/g)) assert.ok(fs.existsSync(path.join(__dirname, '..', m[1])), m[1]);
  const js = read('web/desk.js');
  assert.ok(!/result|high_school|highSchool|grades|innerHTML|outerHTML|insertAdjacentHTML|document\.write|localStorage|sessionStorage|document\.cookie|eval\(/.test(js));
  assert.match(js, /api\('faq', \{ question: question \}/);
  assert.match(js, /el\('li', 'faq-a'.*, res\.answer\)\);/);
  assert.match(js, /\[2, 4\]\.indexOf\(weekday/);
  const classroom = read('classroom.html') + read('web/classroom.js');
  assert.ok(!/counsel|faq-/.test(classroom), '강의실에서는 뺐음');
});

test('홈페이지: 보안 헤더', () => {
  for (const source of ['/', '/index.html']) {
    const rule = JSON.parse(read('vercel.json')).headers.find((h) => h.source === source);
    const csp = rule.headers.find((h) => h.key === 'Content-Security-Policy').value;
    for (const part of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'", "form-action 'none'", "frame-ancestors 'none'"]) assert.ok(csp.includes(part), part);
    assert.ok(!/unsafe|\*/.test(csp));
  }
});
