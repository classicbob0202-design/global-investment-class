/* 홈페이지 연락처: 수강생 상담 신청과 FAQ 질문봇
 *
 * 학번과 확인코드는 이 페이지가 열려 있는 동안 메모리(me)에만 둡니다. 새로고침하거나 나가기를 누르면 사라집니다.
 * 학생에게는 학생이 쓴 칸과 상태만 옵니다. 교수 전용 칸은 서버가 보내지 않습니다.
 * 화면에 넣는 글자는 모두 textContent 로 넣습니다 (Kit.el).
 */
(function () {
  'use strict';

  var Kit = window.Kit;
  var el = Kit.el;
  var status = Kit.status;
  var $ = function (id) { return document.getElementById(id); };

  var NETWORK = '네트워크 오류로 처리하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.';
  var me = null;
  var session = 0; // 나가기를 누른 뒤 늦게 도착한 응답을 버리기 위한 번호

  // 응답을 done(res) 로 넘깁니다. 네트워크 오류는 { ok:false, network:true } 로 바꿉니다.
  function api(path, data, done) {
    var mine = session;
    Kit.postJSON('/api/' + path, Object.assign({}, data, me))
      .catch(function () { return { ok: false, network: true, message: NETWORK }; })
      .then(function (res) {
        if (mine !== session) return;
        if (!res.ok && !res.message) res.message = '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';
        if (res.reason === 'auth' && me && !$('desk-room').hidden) { // 사용 중 확인코드가 다시 발급된 경우
          leave();
          status($('desk-login-status'), 'err', res.message);
          return;
        }
        done(res);
      });
  }

  /* ---------- 본인 확인 ---------- */
  // 상담 목록을 불러오는 요청으로 본인 확인을 합니다 (이름과 내 신청 목록이 함께 옴).
  $('desk-login').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    var button = form.querySelector('button');
    if (button.disabled) return;
    var creds = { studentNo: form.studentNo.value.trim(), code: form.code.value.trim() };
    if (!creds.studentNo || !creds.code) { status($('desk-login-status'), 'err', '학번과 확인코드를 입력해 주세요.'); return; }
    me = creds;
    button.disabled = true;
    status($('desk-login-status'), '', '확인하는 중입니다…');
    api('counseling', { action: 'list' }, function (res) {
      button.disabled = false;
      if (!res.ok) { me = null; status($('desk-login-status'), 'err', res.message); return; }
      form.reset();
      status($('desk-login-status'), '', '');
      $('desk-who').textContent = res.student.name + ' (' + res.student.studentNo + ')';
      form.hidden = true;
      $('desk-room').hidden = false;
      renderCounsel(res.requests);
      $('counsel-phone').focus();
    });
  });

  function leave() {
    session += 1;
    me = null;
    $('desk-who').textContent = '';
    $('counsel-list').textContent = '';
    $('faq-log').textContent = '';
    $('counsel-form').reset();
    $('faq-form').reset();
    ['counsel-status', 'counsel-list-status', 'faq-status', 'desk-login-status'].forEach(function (id) { status($(id), '', ''); });
    document.querySelectorAll('#desk button').forEach(function (b) { b.disabled = false; });
    $('desk-room').hidden = true;
    $('desk-login').hidden = false;
    $('desk-no').focus();
  }
  $('desk-leave').addEventListener('click', leave);

  /* ---------- 상담 신청 ---------- */
  var COUNSEL_BADGE = { '신청': '', '확정': ' is-open', '완료': ' is-done', '취소': '' };
  function seoulDay(plus) { return new Date(Date.now() + 9 * 3600e3 + plus * 86400e3).toISOString().slice(0, 10); }
  function weekday(v) { return new Date(v + 'T00:00:00Z').getUTCDay(); } // 0 = 일요일
  function day(v) {
    return new Date(v + 'T00:00:00+09:00').toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
  }
  function time(v) {
    return new Date(v).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  }

  $('counsel-date').min = seoulDay(0);
  $('counsel-date').max = seoulDay(60);

  function renderCounsel(requests) {
    var list = $('counsel-list');
    list.textContent = '';
    if (!requests.length) list.appendChild(el('li', 'desk-muted', '아직 신청한 상담이 없습니다.'));
    requests.forEach(function (r) {
      var li = list.appendChild(el('li'));
      var head = li.appendChild(el('div', 'desk-row'));
      head.appendChild(el('strong', null, day(r.date) + ' · ' + r.time));
      head.appendChild(el('span', 'badge' + (COUNSEL_BADGE[r.status] || ''), r.status));
      li.appendChild(el('p', 'desk-message', r.message));
      li.appendChild(el('span', 'desk-hint', '신청: ' + time(r.createdAt)));
    });
  }

  function loadCounsel() {
    status($('counsel-list-status'), '', '불러오는 중입니다…');
    api('counseling', { action: 'list' }, function (res) {
      if (!res.ok) { status($('counsel-list-status'), 'err', res.message); return; }
      status($('counsel-list-status'), '', '');
      renderCounsel(res.requests);
    });
  }

  // 서버에서 다시 검사하지만, 어느 칸이 틀렸는지 바로 알려 주려고 화면에서도 확인합니다.
  function counselProblem(f) {
    var phone = f.phone.value.replace(/[\s-]/g, '');
    if (!/^01[016789]\d{7,8}$/.test(phone)) return [f.phone, '휴대폰 번호를 확인해 주세요. 010으로 시작하는 10~11자리 숫자입니다.'];
    if (!f.date.value || f.date.value < seoulDay(0) || f.date.value > seoulDay(60)) return [f.date, '희망 날짜는 오늘부터 60일 안에서 골라 주세요.'];
    if ([2, 4].indexOf(weekday(f.date.value)) < 0) return [f.date, '면담은 화요일과 목요일에만 합니다. 화요일이나 목요일을 골라 주세요.'];
    if (!f.time.value) return [f.time, '희망 시간을 골라 주세요.'];
    if (!f.message.value.trim()) return [f.message, '상담하고 싶은 내용을 적어 주세요.'];
    if (!f.agree.checked) return [f.agree, '개인정보 수집·이용에 동의해야 신청할 수 있습니다.'];
    return null;
  }

  $('counsel-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.currentTarget;
    var button = $('counsel-submit');
    if (button.disabled || !me) return;
    var problem = counselProblem(f);
    if (problem) { status($('counsel-status'), 'err', problem[1]); problem[0].focus(); return; }
    button.disabled = true;
    status($('counsel-status'), '', '신청하는 중입니다…');
    api('counseling', {
      action: 'submit', phone: f.phone.value.trim(), date: f.date.value, time: f.time.value, message: f.message.value.trim(), agree: true,
    }, function (res) {
      button.disabled = false;
      if (!res.ok) { status($('counsel-status'), 'err', res.message); return; }
      f.reset();
      status($('counsel-status'), 'ok', '상담 신청이 접수되었습니다. 일정이 정해지면 교수가 연락합니다.');
      loadCounsel();
    });
  });

  /* ---------- FAQ 질문봇 ---------- */
  // 질문과 답은 이 화면에만 쌓이고, 나가기나 새로고침하면 사라집니다.
  $('faq-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var input = $('faq-question');
    var button = $('faq-submit');
    var question = input.value.trim();
    if (button.disabled || !me) return;
    if (!question) { status($('faq-status'), 'err', '질문을 입력해 주세요.'); input.focus(); return; }
    button.disabled = true;
    status($('faq-status'), '', '답을 찾는 중입니다…');
    api('faq', { question: question }, function (res) {
      button.disabled = false;
      if (!res.ok) { status($('faq-status'), 'err', res.message); return; }
      $('faq-log').appendChild(el('li', 'faq-q', '질문: ' + question));
      $('faq-log').appendChild(el('li', 'faq-a' + (res.grounded ? '' : ' is-fallback'), res.answer));
      input.value = '';
      status($('faq-status'), '', '오늘 남은 질문 ' + res.remaining + '개');
      input.focus();
    });
  });
})();
