/* 강의실 화면: 로그인, 퀴즈, PPT 제출, 내 점수 (상담 신청과 질문봇은 홈페이지의 web/desk.js)
 *
 * 학번과 확인코드는 이 페이지가 열려 있는 동안 메모리(me)에만 둡니다.
 * 새로고침하거나 나가기를 누르면 사라집니다.
 */
(function () {
  'use strict';

  var Kit = window.Kit;
  var el = Kit.el;
  var status = Kit.status;
  var $ = function (id) { return document.getElementById(id); };

  var MAX_BYTES = 20 * 1024 * 1024;
  var NETWORK = '네트워크 오류로 처리하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.';
  var me = null;
  var session = 0; // 나가기를 누른 뒤 늦게 도착한 응답을 버리기 위한 번호
  var uploading = false;
  var unfinished = null; // 파일은 올렸지만 제출 완료를 확인하지 못한 건의 id

  function time(v) {
    if (!v) return '미정';
    return new Date(v).toLocaleString('ko-KR', {
      timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
    });
  }

  // 응답을 done(res) 로 넘깁니다. 네트워크 오류는 { ok:false, network:true } 로 바꿉니다.
  function api(path, data, done) {
    var mine = session;
    Kit.postJSON('/api/' + path, Object.assign({}, data, me))
      .catch(function () { return { ok: false, network: true, message: NETWORK }; })
      .then(function (res) {
        if (mine !== session) return;
        if (!res.ok && !res.message) res.message = '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';
        if (res.reason === 'auth' && !$('room').hidden) { // 수업 중 확인코드가 다시 발급된 경우
          leave();
          status($('login-status'), 'err', res.message);
          return;
        }
        done(res);
      });
  }

  /* ---------- 로그인 ---------- */
  $('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    if (!form.studentNo.value.trim() || !form.code.value.trim()) {
      status($('login-status'), 'err', '학번과 확인코드를 입력해 주세요.');
      return;
    }
    enter({ studentNo: form.studentNo.value.trim(), code: form.code.value.trim() });
  });
  $('practice-login').addEventListener('click', function () { enter({ practice: true }); });

  function enter(creds) {
    var buttons = $('login-form').querySelectorAll('button');
    if (buttons[0].disabled) return;
    me = creds;
    buttons.forEach(function (b) { b.disabled = true; });
    status($('login-status'), '', '확인하는 중입니다…');
    api('quiz', { action: 'list' }, function (res) {
      buttons.forEach(function (b) { b.disabled = false; });
      if (!res.ok) { me = null; status($('login-status'), 'err', res.message); return; }
      $('login-form').reset();
      status($('login-status'), '', '');
      $('student').textContent = res.student.name + ' (' + res.student.studentNo + ')';
      $('login').hidden = true;
      $('room').hidden = false;
      renderQuizzes(res.quizzes);
      selectTab('quiz');
      $('tab-quiz').focus();
    });
  }

  function leave() {
    session += 1;
    me = null;
    unfinished = null;
    uploading = false;
    $('student').textContent = '';
    $('quiz-list').textContent = '';
    $('ppt-info').textContent = '';
    $('ppt-list').textContent = '';
    tabs.forEach(function (t) { $('score-' + t).textContent = ''; });
    $('ppt-form').reset();
    $('ppt-retry').hidden = true;
    $('ppt-progress').hidden = true;
    ['quiz-status', 'ppt-status', 'login-status'].forEach(function (id) { status($(id), '', ''); });
    document.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
    $('room').hidden = true;
    $('login').hidden = false;
    $('student-no').focus();
  }
  $('leave').addEventListener('click', function () {
    if (uploading && !window.confirm('파일을 올리는 중입니다. 지금 나가면 제출이 완료되지 않을 수 있습니다. 나갈까요?')) return;
    if (!uploading && hasDraft() && !window.confirm('제출하지 않은 퀴즈 답안이 사라집니다. 나갈까요?')) return;
    leave();
  });
  window.addEventListener('beforeunload', function (e) {
    if (uploading || unfinished || hasDraft()) { e.preventDefault(); e.returnValue = ''; }
  });

  /* ---------- 탭 ---------- */
  var tabs = ['quiz', 'ppt', 'midterm', 'final', 'attendance', 'total'];
  function selectTab(name) {
    tabs.forEach(function (t) {
      var on = t === name;
      $('tab-' + t).setAttribute('aria-selected', String(on));
      $('tab-' + t).tabIndex = on ? 0 : -1;
      $('panel-' + t).hidden = !on;
    });
    loadScore(name);
    if (name === 'ppt' && !uploading) loadPpt();
  }
  tabs.forEach(function (t, i) {
    $('tab-' + t).addEventListener('click', function () { selectTab(t); });
    $('tab-' + t).addEventListener('keydown', function (e) {
      var step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      var next = tabs[(i + step + tabs.length) % tabs.length];
      selectTab(next);
      $('tab-' + next).focus();
    });
  });

  /* ---------- 퀴즈 ---------- */
  var QUIZ_STATE = { open: '응시 가능', submitted: '제출 완료', upcoming: '시작 전', missed: '마감 (미제출)' };

  function hasDraft() { return !!document.querySelector('#quiz-list input:checked'); }

  function renderQuizzes(list) {
    $('quiz-list').textContent = '';
    if (!list.length) $('quiz-list').appendChild(el('p', 'kit-muted', '등록된 퀴즈가 없습니다.'));
    list.forEach(function (q) { $('quiz-list').appendChild(quizCard(q)); });
  }

  function quizCard(q) {
    var card = el('article', 'kit-panel quiz');
    var head = card.appendChild(el('div', 'quiz-head'));
    head.appendChild(el('h3', null, q.title));
    head.appendChild(el('span', 'badge is-' + q.status, QUIZ_STATE[q.status] || ''));
    card.appendChild(el('p', 'kit-hint', time(q.opensAt) + ' ~ ' + time(q.closesAt)));
    if (q.status === 'submitted') {
      card.appendChild(el('p', 'quiz-score', '점수 ' + q.score + ' / 100'));
      if (q.review) card.appendChild(quizReview(q.review));
      else card.appendChild(el('p', 'kit-hint', '문제별 결과와 정답은 마감 후에 볼 수 있습니다. 마감 후 "목록 새로고침"을 눌러 주세요.'));
    }
    if (q.status === 'open') card.appendChild(quizForm(q, card));
    return card;
  }

  // 마감된 퀴즈의 문제별 결과. 색만으로 구분하지 않도록 글자도 함께 표시합니다.
  function quizReview(review) {
    var box = el('details', 'review');
    box.appendChild(el('summary', null, '문제별 결과 보기'));
    review.forEach(function (item, i) {
      var section = box.appendChild(el('section', 'review-item'));
      section.appendChild(el('p', 'review-mark ' + (item.isCorrect ? 'is-right' : 'is-wrong'), item.isCorrect ? '✓ 맞음' : '✗ 틀림'));
      section.appendChild(el('h4', null, (i + 1) + '. ' + item.prompt + ' (배점 ' + item.points + ')'));
      var list = section.appendChild(el('ol'));
      item.choices.forEach(function (choice, c) {
        var mine = c + 1 === item.myChoice;
        var right = c + 1 === item.correctChoice;
        var li = list.appendChild(el('li', right ? 'is-right' : mine ? 'is-wrong' : null));
        li.appendChild(el('span', null, choice));
        if (mine) li.appendChild(el('strong', 'tag', '내 답'));
        if (right) li.appendChild(el('strong', 'tag', '정답'));
      });
    });
    return box;
  }

  function quizForm(q, card) {
    var form = el('form');
    form.method = 'post';
    q.questions.forEach(function (item, i) {
      var field = form.appendChild(el('fieldset'));
      field.appendChild(el('legend', null, (i + 1) + '. ' + item.prompt + ' (배점 ' + item.points + ')'));
      item.choices.forEach(function (choice, c) {
        var label = field.appendChild(el('label', 'choice'));
        var input = label.appendChild(el('input'));
        input.type = 'radio';
        input.name = 'q' + item.id;
        input.value = String(c + 1);
        label.appendChild(el('span', null, choice));
      });
    });
    var button = form.appendChild(el('button', 'kit-btn', '퀴즈 제출'));
    button.type = 'submit';
    var box = form.appendChild(el('p', 'kit-status'));
    box.setAttribute('role', 'status');

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (button.disabled) return;
      var answers = [];
      var firstEmpty = null;
      q.questions.forEach(function (item) {
        var picked = form.querySelector('input[name="q' + item.id + '"]:checked');
        if (picked) answers.push({ questionId: item.id, choice: Number(picked.value) });
        else firstEmpty = firstEmpty || form.querySelector('input[name="q' + item.id + '"]');
      });
      if (firstEmpty) {
        status(box, 'err', '아직 답하지 않은 문제가 있습니다.');
        firstEmpty.focus();
        return;
      }
      if (!window.confirm('한 번만 제출할 수 있고, 제출한 뒤에는 답을 바꿀 수 없습니다. 제출할까요?')) return;
      button.disabled = true;
      status(box, '', '제출하는 중입니다…');
      api('quiz', { action: 'submit', quizId: q.id, answers: answers }, function (res) {
        if (res.ok) {
          replaceCard(card, Object.assign({}, q, { status: 'submitted', score: res.score }), 'ok', '제출했습니다. 점수는 ' + res.score + '점입니다.');
        } else if (res.reason === 'already_submitted') {
          refreshCard(card, q.id, res.message, function () { button.disabled = false; status(box, 'err', res.message); });
        } else {
          button.disabled = false;
          status(box, 'err', res.network ? NETWORK + ' 이미 저장되었더라도 두 번 제출되지 않습니다.' : res.message);
        }
      });
    });
    return form;
  }

  // 다른 퀴즈에서 고른 답이 사라지지 않도록 해당 카드만 바꿉니다.
  function replaceCard(card, q, kind, message) {
    var next = quizCard(q);
    var box = next.appendChild(el('p'));
    box.setAttribute('role', 'status');
    status(box, kind, message);
    next.tabIndex = -1;
    card.replaceWith(next);
    next.focus();
  }
  function refreshCard(card, id, message, failed) {
    api('quiz', { action: 'list' }, function (res) {
      var q = res.ok && res.quizzes.find(function (x) { return x.id === id; });
      if (q) replaceCard(card, q, 'err', message); else failed();
    });
  }

  $('quiz-reload').addEventListener('click', function () {
    if (hasDraft() && !window.confirm('제출하지 않은 답안이 사라집니다. 새로고침할까요?')) return;
    var button = $('quiz-reload');
    button.disabled = true;
    status($('quiz-status'), '', '불러오는 중입니다…');
    api('quiz', { action: 'list' }, function (res) {
      button.disabled = false;
      if (!res.ok) { status($('quiz-status'), 'err', res.message); return; }
      status($('quiz-status'), '', '');
      renderQuizzes(res.quizzes);
    });
  });

  /* ---------- PPT ---------- */
  function loadPpt() {
    api('ppt', { action: 'list' }, function (res) {
      if (!res.ok) { status($('ppt-status'), 'err', res.message); return; }
      $('ppt-info').textContent = '접수 기간: ' + time(res.opensAt) + ' ~ ' + time(res.dueAt) + ' · 남은 업로드 ' + res.attemptsLeft + '번'
        + (res.open ? '' : ' · 지금은 접수 기간이 아닙니다');
      if (!uploading) $('ppt-submit').disabled = !res.open || res.attemptsLeft === 0;
      var list = $('ppt-list');
      list.textContent = '';
      if (!res.submissions.length) list.appendChild(el('li', 'kit-muted', '아직 제출한 파일이 없습니다.'));
      res.submissions.forEach(function (s) {
        var li = list.appendChild(el('li', s.current ? 'is-current' : 'kit-muted'));
        li.appendChild(el('strong', null, s.originalName));
        li.appendChild(el('span', null, time(s.uploadedAt) + (s.current ? ' · 현재 제출본 (채점 대상)' : ' · 새 파일로 교체됨')));
      });
    });
  }

  function pptBusy(on) {
    uploading = on;
    $('ppt-file').disabled = on;
    $('ppt-submit').disabled = on;
    $('ppt-retry').disabled = on;
    if (!on) $('ppt-progress').hidden = true;
  }
  function pptFailed(message) {
    pptBusy(false);
    status($('ppt-status'), 'err', message);
    loadPpt();
  }

  $('ppt-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (uploading || !me) return;
    var file = $('ppt-file').files[0];
    if (!file) { status($('ppt-status'), 'err', 'PPT 파일을 선택해 주세요.'); return; }
    if (!/\.pptx?$/i.test(file.name) || file.size < 1 || file.size > MAX_BYTES) {
      status($('ppt-status'), 'err', '20MB 이하의 .ppt 또는 .pptx 파일만 제출할 수 있습니다.');
      return;
    }
    if (!window.confirm('"' + file.name + '" 파일을 제출할까요? 제출이 완료되면 이전 파일을 대신합니다.')) return;
    unfinished = null;
    $('ppt-retry').hidden = true;
    pptBusy(true);
    status($('ppt-status'), '', '업로드를 준비하는 중입니다…');
    api('ppt', { action: 'prepare', fileName: file.name, size: file.size }, function (res) {
      if (!res.ok) { pptFailed(res.message); return; }
      upload(res, file);
    });
  });

  // 파일은 서버를 거치지 않고 저장소로 직접 보냅니다.
  function upload(target, file) {
    var mine = session;
    var bar = $('ppt-progress');
    var xhr = new XMLHttpRequest();
    bar.value = 0;
    bar.hidden = false;
    status($('ppt-status'), '', '파일을 올리는 중입니다. 이 창을 닫지 마세요.');
    xhr.open('PUT', target.uploadUrl);
    xhr.setRequestHeader('Content-Type', target.contentType);
    xhr.upload.onprogress = function (e) {
      if (mine === session && e.lengthComputable) bar.value = Math.round((e.loaded / e.total) * 100);
    };
    xhr.onload = function () {
      if (mine !== session) return;
      if (xhr.status >= 200 && xhr.status < 300) { unfinished = target.id; finish(); } else fail();
    };
    xhr.onerror = fail;
    xhr.send(file);
    function fail() {
      if (mine !== session) return;
      pptFailed('파일을 올리지 못했습니다. 이전에 제출한 파일은 그대로 있습니다. 다시 시도해 주세요.');
    }
  }

  function finish() {
    pptBusy(true);
    $('ppt-retry').hidden = true;
    status($('ppt-status'), '', '제출을 확인하는 중입니다…');
    api('ppt', { action: 'complete', id: unfinished }, function (res) {
      if (res.ok) {
        unfinished = null;
        $('ppt-form').reset();
        pptBusy(false);
        status($('ppt-status'), 'ok', '제출 완료되었습니다.');
        loadPpt();
        return;
      }
      if (res.reason) { // 마감, 파일 없음처럼 원인이 분명한 경우
        if (res.reason !== 'file_missing') unfinished = null;
        pptFailed('제출이 완료되지 않았습니다. ' + res.message + ' 이전에 제출한 파일은 그대로 있습니다.');
      } else {
        pptFailed('파일은 올라갔지만 제출 완료를 확인하지 못했습니다. 마감 전에 "제출 확인 다시 시도"를 눌러 주세요.');
      }
      $('ppt-retry').hidden = !unfinished;
    });
  }
  $('ppt-retry').addEventListener('click', function () { if (unfinished && !uploading) finish(); });

  /* ---------- 메뉴별 점수 ---------- */
  // 메뉴를 열 때마다 본인 점수를 새로 불러와 그 메뉴의 항목만 보여 줍니다. '내 점수'에는 총점만 보여 줍니다.
  function loadScore(name) {
    var out = $('score-' + name);
    var box = el('p', 'kit-status');
    box.setAttribute('role', 'status');
    out.textContent = '';
    out.appendChild(box);
    status(box, '', '점수를 불러오는 중입니다…');
    api('scores', {}, function (res) {
      if (!res.ok) { status(box, 'err', res.message); return; }
      if (name === 'total') Kit.renderTotal(out, res);
      else Kit.renderItem(out, res, name === 'attendance' ? 'attendance' : name);
    });
  }
})();
