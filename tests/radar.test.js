const test = require('node:test');
const assert = require('node:assert/strict');
const Radar = require('../web/radar.js');

const res = (mine, avg) => ({
  items: ['attendance', 'quiz', 'ppt', 'midterm', 'final'].map((key, i) => ({ key, label: ['출석', '퀴즈', 'PPT', '중간', '기말'][i], score: mine[i] })),
  classAverage: ['attendance', 'quiz', 'ppt', 'midterm', 'final'].map((key, i) => ({ key, avg: avg && avg[i] })),
});

test('레이더: 꼭짓점 순서, 100점은 바깥, 미입력은 중심', () => {
  const m = Radar.model(res([100, null, 50, 0, 80], [80, null, null, 70, 60]));
  assert.deepEqual(m.map((a) => a.label), ['출석', '퀴즈', 'PPT', '중간', '기말']);
  const [cx, cy, r] = [Radar.CX, Radar.CY, Radar.R];
  assert.deepEqual(Radar.point(0, 100).map(Math.round), [cx, cy - r]); // 출석은 맨 위
  assert.deepEqual(Radar.point(1, null), [cx, cy]);
  assert.deepEqual(Radar.point(3, 0), [cx, cy]);
  const half = Radar.point(2, 50);
  assert.ok(Math.abs(Math.hypot(half[0] - cx, half[1] - cy) - r / 2) < 1e-9);
});

test('레이더: 평균은 이웃한 두 항목이 모두 있을 때만 잇고, 요약 문장에 모두 담는다', () => {
  const m = Radar.model(res([100, null, 50, 0, 80], [80, null, null, 70, 60]));
  assert.deepEqual(Radar.avgSegments(m), [[3, 4], [4, 0]]);
  assert.deepEqual(Radar.avgSegments(Radar.model(res([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]))).length, 5);
  assert.equal(Radar.summary(m),
    '출석 나 100점, 반 평균 80점. 퀴즈 나 미입력, 반 평균 비공개. PPT 나 50점, 반 평균 비공개. 중간 나 0점, 반 평균 70점. 기말 나 80점, 반 평균 60점.');
});

test('레이더: 점수와 평균이 모두 없어도 오류 없이 만든다', () => {
  const m = Radar.model({ items: res([null, null, null, null, null]).items });
  assert.ok(m.every((a) => a.mine == null && a.avg == null));
  assert.deepEqual(Radar.avgSegments(m), []);
});
