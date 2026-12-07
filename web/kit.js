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

  // 항목별 안내: 점수가 아직 없을 때와 계산 방식
  var ITEM_HINTS = {
    quiz: ['아직 마감된 퀴즈가 없습니다.', '공개된 퀴즈 중 마감된 퀴즈의 평균입니다. 제출하지 않고 마감된 퀴즈는 0점입니다.'],
    ppt: ['아직 채점되지 않았습니다.', '마지막으로 제출 완료된 PPT로 채점합니다.'],
    midterm: ['아직 입력되지 않았습니다.', ''],
    final: ['아직 입력되지 않았습니다.', ''],
    attendance: ['아직 입력되지 않았습니다.', ''],
  };

  function scoreCard(out, label, value, sub) {
    var card = out.appendChild(el('div', 'kit-score-total'));
    card.appendChild(el('span', 'kit-score-label', label));
    card.appendChild(el('strong', null, fmt(value)));
    card.appendChild(el('span', 'kit-muted', sub));
    return card;
  }

  // 한 항목의 점수 (res: /api/scores 의 응답, key: attendance | quiz | ppt | midterm | final)
  function renderItem(out, res, key) {
    var item = res.items.filter(function (i) { return i.key === key; })[0];
    out.textContent = '';
    if (!item) return;
    var sub = '100점 만점 · 총점 반영 ' + item.weight + '%';
    if (item.score != null) sub += ' (' + (Math.round(item.score * item.weight) / 100) + '점)';
    scoreCard(out, item.label + ' 점수', item.score, sub);
    var hint = ITEM_HINTS[key] || ['', ''];
    if (item.score == null && hint[0]) out.appendChild(el('p', 'kit-hint', hint[0]));
    if (hint[1]) out.appendChild(el('p', 'kit-hint', hint[1]));
  }

  // 내 점수: 총점 숫자와 레이더 차트(web/radar.js)를 보여 줍니다. 항목별 숫자 목록은 각 메뉴에서 봅니다.
  function renderTotal(out, res) {
    out.textContent = '';
    scoreCard(out, res.provisional ? '현재 총점 (잠정)' : '총점', res.total, '100점 만점 · 반영된 배점 ' + res.coveredWeight + '%');
    if (window.Radar) window.Radar.draw(out, res);
    if (res.provisional) {
      out.appendChild(el('p', 'kit-hint', '아직 입력되지 않은 점수나 마감되지 않은 퀴즈가 있거나, 마감된 퀴즈가 없어 총점이 바뀔 수 있습니다. 입력되지 않은 항목은 0점으로 계산됩니다.'));
    }
    if (res.note) out.appendChild(el('p', 'kit-notes', '비고: ' + res.note));
    out.appendChild(el('p', 'kit-hint', '공식 성적은 학교 시스템을 따릅니다.'));
  }

  window.Kit = { el: el, postJSON: postJSON, status: status, renderItem: renderItem, renderTotal: renderTotal };
})();
