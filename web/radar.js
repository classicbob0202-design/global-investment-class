/* 성적 레이더 차트: 출석·퀴즈·PPT·중간·기말을 100점 만점으로 그리고, 반 평균을 점선으로 겹칩니다.
 *
 * 차트 라이브러리 없이 SVG 를 직접 만듭니다(사이트 보안 설정이 외부 스크립트와 인라인 스타일을 막음).
 * 글자는 textContent 로만 넣고, 색과 선 모양은 web/classroom.css 의 .radar-* 에 있습니다.
 * Node 테스트(tests/radar.test.js)에서도 계산 부분을 불러 씁니다.
 */
(function () {
  'use strict';

  var KEYS = ['attendance', 'quiz', 'ppt', 'midterm', 'final'];
  var CX = 190, CY = 150, R = 95, LINE = 14;
  var NS = 'http://www.w3.org/2000/svg';

  // 응답(/api/scores)을 꼭짓점 순서의 [{ key, label, mine, avg }] 로 바꿉니다.
  function model(res) {
    var avgs = {};
    (res.classAverage || []).forEach(function (a) { avgs[a.key] = a.avg; });
    return KEYS.map(function (key) {
      var item = (res.items || []).filter(function (i) { return i.key === key; })[0] || {};
      return { key: key, label: item.label || key, mine: item.score == null ? null : item.score, avg: avgs[key] == null ? null : avgs[key] };
    });
  }

  // i 번째 꼭짓점(맨 위에서 시계 방향)의 v 점 위치. 미입력은 중심(0점)에 둡니다.
  function point(i, v) {
    var a = -Math.PI / 2 + i * 2 * Math.PI / KEYS.length;
    var d = R * (v == null ? 0 : v) / 100;
    return [CX + d * Math.cos(a), CY + d * Math.sin(a)];
  }

  // 평균 점선은 이웃한 두 항목의 평균이 모두 있을 때만 잇습니다.
  function avgSegments(axes) {
    var out = [];
    axes.forEach(function (a, i) {
      var j = (i + 1) % axes.length;
      if (a.avg != null && axes[j].avg != null) out.push([i, j]);
    });
    return out;
  }

  function word(v, none) { return v == null ? none : v + '점'; }
  function line(a) { return a.label + ' 나 ' + word(a.mine, '미입력') + ', 반 평균 ' + word(a.avg, '비공개'); }
  function summary(axes) { return axes.map(line).join('. ') + '.'; }

  function svg(tag, attrs, parent) {
    var e = document.createElementNS(NS, tag);
    Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(e);
    return e;
  }
  function pts(list) { return list.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' '); }
  function ring(v) { return pts(KEYS.map(function (_, i) { return point(i, v); })); }

  function draw(out, res) {
    var el = window.Kit.el;
    var axes = model(res);
    var anyAvg = axes.some(function (a) { return a.avg != null; });
    var box = out.appendChild(el('div', 'radar'));
    box.appendChild(el('h3', 'radar-title', '항목별 강약'));

    var legend = box.appendChild(el('p', 'radar-legend'));
    legend.appendChild(el('span', 'radar-key is-mine', '나'));
    if (anyAvg) legend.appendChild(el('span', 'radar-key is-avg', '반 평균'));

    var s = svg('svg', { viewBox: '8 0 350 300', 'class': 'radar-svg', role: 'group', 'aria-label': '성적 레이더 차트. ' + summary(axes) }, box);
    [25, 50, 75, 100].forEach(function (v) { svg('polygon', { points: ring(v), 'class': 'radar-grid' }, s); });
    axes.forEach(function (_, i) {
      var tip = point(i, 100);
      svg('line', { x1: CX, y1: CY, x2: tip[0].toFixed(1), y2: tip[1].toFixed(1), 'class': 'radar-grid' }, s);
    });
    [50, 100].forEach(function (v) {
      var p = point(0, v);
      svg('text', { x: (p[0] - 5).toFixed(1), y: (p[1] + 11).toFixed(1), 'text-anchor': 'end', 'class': 'radar-tick' }, s).textContent = String(v);
    });

    avgSegments(axes).forEach(function (seg) {
      var a = point(seg[0], axes[seg[0]].avg), b = point(seg[1], axes[seg[1]].avg);
      svg('line', { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1), 'class': 'radar-avg' }, s);
    });
    axes.forEach(function (a, i) {
      if (a.avg == null) return;
      var p = point(i, a.avg);
      svg('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 3.5, 'class': 'radar-avg-dot' }, s);
    });

    svg('polygon', { points: pts(axes.map(function (a, i) { return point(i, a.mine); })), 'class': 'radar-mine' }, s);
    axes.forEach(function (a, i) {
      if (a.mine == null) return;
      var p = point(i, a.mine);
      svg('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 4.5, 'class': 'radar-mine-dot' }, s);
    });

    // 항목 이름을 누르거나(키보드: Tab 후 Enter) 가리키면 그 항목의 숫자를 아래 한 줄에 보여 줍니다.
    var caption = el('p', 'radar-caption', '항목 이름을 누르면 점수가 보입니다.');
    caption.setAttribute('aria-live', 'polite');
    axes.forEach(function (a, i) {
      var ang = -Math.PI / 2 + i * 2 * Math.PI / KEYS.length;
      var tip = point(i, 118);
      var lines = [a.label];
      if (a.mine == null) lines.push('미입력');
      if (a.avg == null && anyAvg) lines.push('평균 비공개');
      var top = Math.sin(ang) < -0.5;
      var y0 = top ? tip[1] - (lines.length - 1) * LINE : tip[1] + (Math.sin(ang) > 0.5 ? 6 : 4);
      var anchor = Math.abs(Math.cos(ang)) < 0.3 ? 'middle' : (Math.cos(ang) > 0 ? 'start' : 'end');

      var g = svg('g', { 'class': 'radar-hit', tabindex: '0', role: 'button', 'aria-label': a.label + ' 점수 보기' }, s);
      svg('circle', { cx: tip[0].toFixed(1), cy: (y0 + (lines.length - 1) * LINE / 2 - 4).toFixed(1), r: 26, 'class': 'radar-hit-area' }, g);
      var t = svg('text', { x: tip[0].toFixed(1), y: y0.toFixed(1), 'text-anchor': anchor, 'class': 'radar-label' }, g);
      lines.forEach(function (txt, k) {
        var span = svg('tspan', { x: tip[0].toFixed(1), dy: k ? String(LINE) : '0', 'class': k ? 'radar-note' : '' }, t);
        span.textContent = txt;
      });
      function show() { caption.textContent = line(a).replace(' 나 ', ': 나 ').replace(', 반 평균', ' · 반 평균'); }
      g.addEventListener('click', show);
      g.addEventListener('focus', show);
      g.addEventListener('mouseenter', show);
      g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(); } });
    });

    box.appendChild(caption);
    box.appendChild(el('p', 'kit-hint', '각 항목을 100점 만점으로 그렸습니다. 총점 반영 비율은 항목마다 다릅니다.'
      + (anyAvg ? ' 반 평균은 점수가 입력된 학생이 5명 이상인 항목만 보입니다.' : ' 반 평균은 점수가 입력된 학생이 5명 이상이 되면 보입니다.')));
  }

  var Radar = { CX: CX, CY: CY, R: R, model: model, point: point, avgSegments: avgSegments, summary: summary, draw: draw };
  if (typeof module === 'object' && module.exports) module.exports = Radar;
  else window.Radar = Radar;
})();
