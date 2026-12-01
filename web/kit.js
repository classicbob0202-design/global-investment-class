/* class-webapp kit (강의실용): 서버 요청, 상태 문구, 점수표 그리기
 *
 * 이 사이트에서 쓰지 않는 문의 폼, 과목 목록, 상담봇 코드는 뺐습니다.
 * 화면에 넣는 글자는 모두 textContent 로 넣습니다 (HTML 로 해석하지 않음 → 스크립트 주입 방지).
 */
(function () {
  'use strict';

  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function postJSON(url, data) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      .then(function (r) { return r.json().catch(function () { return { ok: false }; }); });
  }
  function status(box, kind, msg) {
    if (!box) return;
    box.className = 'kit-status' + (kind ? ' is-' + kind : '');
    box.textContent = msg || '';
  }
  function fmt(v) { return v == null ? '–' : String(v); }

  function table(caption, heads, rows) {
    var wrap = el('div', 'kit-table-wrap');
    var t = wrap.appendChild(el('table', 'kit-table'));
    t.appendChild(el('caption', null, caption));
    var hr = t.appendChild(el('thead')).appendChild(el('tr'));
    heads.forEach(function (h) { hr.appendChild(el('th', null, h)).scope = 'col'; });
    var tb = t.appendChild(el('tbody'));
    rows.forEach(function (r) {
      var tr = tb.appendChild(el('tr'));
      r.forEach(function (c, i) {
        if (i === 0) tr.appendChild(el('th', null, c)).scope = 'row';
        else tr.appendChild(el('td', null, c));
      });
    });
    return wrap;
  }

  // res: /api/scores 의 응답
  function renderScores(out, res) {
    out.textContent = '';
    var total = out.appendChild(el('div', 'kit-score-total'));
    total.appendChild(el('span', 'kit-score-label', res.provisional ? '현재 총점 (잠정)' : '총점'));
    total.appendChild(el('strong', null, fmt(res.total)));
    total.appendChild(el('span', 'kit-muted', '100점 만점 · 반영된 배점 ' + res.coveredWeight + '%'));
    if (res.provisional) {
      out.appendChild(el('p', 'kit-hint', '아직 입력되지 않은 점수나 마감되지 않은 퀴즈가 있거나, 마감된 퀴즈가 없어 총점이 바뀔 수 있습니다. "–"로 표시된 항목은 0점으로 계산됩니다.'));
    }
    out.appendChild(table('항목별 점수 (각 100점 만점)', ['항목', '반영 비율', '점수'], res.items.map(function (i) {
      return [i.label, i.weight + '%', fmt(i.score)];
    })));
    if (res.quizzes.length) {
      out.appendChild(table('퀴즈별 점수 (마감된 퀴즈만 평균에 반영)', ['퀴즈', '상태', '점수'], res.quizzes.map(function (q) {
        var state = q.submitted ? (q.closed ? '제출 · 반영' : '제출 · 마감 전') : (q.closed ? '미제출 · 0점 반영' : '진행 중');
        return [q.title, state, fmt(q.closed && !q.submitted ? 0 : q.score)];
      })));
      out.appendChild(el('p', 'kit-hint', '제출한 퀴즈의 문제별 결과와 정답은 마감 후 "퀴즈" 탭에서 볼 수 있습니다.'));
    }
    if (res.note) out.appendChild(el('p', 'kit-notes', '비고: ' + res.note));
    out.appendChild(el('p', 'kit-hint', '공식 성적은 학교 시스템을 따릅니다.'));
  }

  window.Kit = { el: el, postJSON: postJSON, status: status, renderScores: renderScores };
})();
