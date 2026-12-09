-- 글로벌 투자 경영론 강의실 (Supabase)
-- 표 11개, 함수, 권한, PPT 비공개 버킷을 만듭니다. 다시 실행해도 기존 데이터는 지워지지 않습니다.
--
-- 보안 구조
-- - 모든 표에 RLS 를 켜고 정책을 만들지 않습니다. 공개 키로는 아무것도 읽거나 쓸 수 없습니다.
--   서버 키(service_role)도 표에 직접 접근하지 못하고, 아래 "서버용 함수"만 실행할 수 있습니다.
-- - 학생용 함수는 모두 첫 단계에서 학번 + 확인코드를 다시 확인합니다.
-- - 교수는 Supabase 표 편집기(Table Editor)에서 scores, quizzes, quiz_questions, course_settings, counseling_requests, faq 를 고칩니다.

create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;
revoke all on schema private from public, anon, authenticated, service_role;

-- ---------- 표 ----------
create table if not exists public.students (
  student_no text primary key check (student_no ~ '^[A-Za-z0-9-]{4,20}$'),
  name text not null check (length(btrim(name)) between 1 and 50),
  code_hash text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.scores (
  student_no text primary key references public.students (student_no) on update cascade on delete cascade,
  attendance numeric(4,1) check (attendance between 0 and 100),
  ppt        numeric(4,1) check (ppt between 0 and 100),
  midterm    numeric(4,1) check (midterm between 0 and 100),
  final_exam numeric(4,1) check (final_exam between 0 and 100),
  note text
);

create table if not exists public.quizzes (
  id bigint generated always as identity primary key,
  title text not null check (length(btrim(title)) between 1 and 200),
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  published boolean not null default false,
  check (closes_at > opens_at)
);

create table if not exists public.quiz_questions (
  id bigint generated always as identity primary key,
  quiz_id bigint not null references public.quizzes (id) on delete cascade,
  position integer not null check (position > 0),
  prompt text not null check (length(btrim(prompt)) > 0),
  choice_1 text not null check (btrim(choice_1) <> ''),
  choice_2 text not null check (btrim(choice_2) <> ''),
  choice_3 text check (btrim(choice_3) <> ''),
  choice_4 text check (btrim(choice_4) <> ''),
  choice_5 text check (btrim(choice_5) <> ''),
  correct_choice integer not null check (correct_choice between 1 and 5),
  points numeric(5,1) not null default 1 check (points > 0),
  unique (quiz_id, position),
  constraint choices_without_gap check (
    (choice_4 is null or choice_3 is not null) and (choice_5 is null or choice_4 is not null)),
  constraint correct_choice_exists check (
    (correct_choice < 3 or choice_3 is not null)
    and (correct_choice < 4 or choice_4 is not null)
    and (correct_choice < 5 or choice_5 is not null))
);

create table if not exists public.quiz_submissions (
  id bigint generated always as identity primary key,
  quiz_id bigint not null references public.quizzes (id) on delete restrict,
  student_no text not null references public.students (student_no) on update cascade on delete cascade,
  submitted_at timestamptz not null default now(),
  unique (quiz_id, student_no)
);
create index if not exists quiz_submissions_student_idx on public.quiz_submissions (student_no);

create table if not exists public.quiz_answers (
  submission_id bigint not null references public.quiz_submissions (id) on delete cascade,
  question_id bigint not null references public.quiz_questions (id) on delete restrict,
  choice integer not null check (choice between 1 and 5),
  primary key (submission_id, question_id)
);
create index if not exists quiz_answers_question_idx on public.quiz_answers (question_id);

create table if not exists public.ppt_submissions (
  id uuid primary key default gen_random_uuid(),
  -- 파일이 저장소에 남아 있는데 기록만 사라지지 않도록 학생 삭제를 막습니다 (파일과 행을 먼저 정리).
  student_no text not null references public.students (student_no) on update cascade on delete restrict,
  student_name text not null,
  original_name text not null,
  object_path text not null unique,
  status text not null default 'pending' check (status in ('pending', 'uploaded', 'replaced')),
  size_bytes bigint check (size_bytes > 0),
  created_at timestamptz not null default now(),
  uploaded_at timestamptz,
  file_deleted_at timestamptz
);
create index if not exists ppt_submissions_student_idx on public.ppt_submissions (student_no, created_at desc);
create unique index if not exists ppt_one_current_per_student on public.ppt_submissions (student_no) where status = 'uploaded';

create table if not exists public.course_settings (
  id boolean primary key default true check (id), -- 한 행만 허용
  ppt_opens_at timestamptz,
  ppt_due_at timestamptz,
  check (ppt_due_at > ppt_opens_at)
);
insert into public.course_settings (id) values (true) on conflict do nothing;

-- 상담 신청. 학생은 홈페이지 연락처에서 학번·확인코드로 본인 확인 후 휴대폰·희망 날짜·시간·내용만 쓰고, 이름은 students 표의 것을 씁니다.
-- 면담 시간(화·목 14:00~16:30)에 맞춰 화·목요일, 14:00~16:00 사이 30분 단위로만 받습니다.
-- result, high_school, grades 는 교수만 적고 보는 칸입니다. 학생용 함수는 이 칸과 휴대폰 번호를 돌려주지 않습니다.
create table if not exists public.counseling_requests (
  id bigint generated always as identity primary key,
  student_no text not null references public.students (student_no) on update cascade on delete cascade,
  phone text not null check (phone ~ '^01[016789]-[0-9]{3,4}-[0-9]{4}$'),
  preferred_date date not null,
  preferred_time text not null check (preferred_time in ('14:00', '14:30', '15:00', '15:30', '16:00')),
  message text not null check (length(btrim(message)) between 1 and 1000),
  agreed_at timestamptz not null,
  status text not null default '신청' check (status in ('신청', '확정', '완료', '취소')),
  result text,
  high_school text,
  grades text,
  created_at timestamptz not null default now()
);
create index if not exists counseling_requests_student_idx on public.counseling_requests (student_no);

-- FAQ 질문봇의 근거 자료. 교수가 확인한 행만 is_public 을 켭니다 (기본은 꺼짐).
create table if not exists public.faq (
  id bigint generated always as identity primary key,
  question text not null check (length(btrim(question)) between 1 and 300),
  answer text not null check (length(btrim(answer)) between 1 and 2000),
  category text not null check (category in ('경제학', '재무학', '금융학', '통계학', '수업 운영')),
  source text,
  is_public boolean not null default false,
  created_at timestamptz not null default now()
);

-- 질문봇 기록: 하루 질문 수를 세고, 교수가 틀린 답을 찾아 FAQ 를 고치는 데 씁니다.
create table if not exists public.faq_logs (
  id bigint generated always as identity primary key,
  student_no text not null references public.students (student_no) on update cascade on delete cascade,
  question text not null,
  answer text,
  ref_ids bigint[] not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists faq_logs_student_idx on public.faq_logs (student_no, created_at);

-- 표 편집기에서 보이는 한글 설명
comment on table public.students is '학생 (직접 고치지 말고 add_student 함수나 tools/issue-codes.js 사용)';
comment on table public.scores is '점수: 각 100점 만점. 빈칸 = 미입력, 0 = 0점';
comment on column public.scores.attendance is '출석';
comment on column public.scores.ppt is 'PPT (미제출이면 0을 직접 입력)';
comment on column public.scores.midterm is '중간고사';
comment on column public.scores.final_exam is '기말고사';
comment on column public.scores.note is '비고 (학생에게 보임)';
comment on table public.quizzes is '퀴즈. 문제를 모두 넣은 뒤 published 를 켜세요';
comment on column public.quizzes.opens_at is '응시 시작';
comment on column public.quizzes.closes_at is '응시 마감';
comment on column public.quizzes.published is '공개 여부';
comment on table public.quiz_questions is '객관식 문제. 제출이 시작되면 지문, 번호, 정답만 고칠 수 있음';
comment on column public.quiz_questions.position is '문제 번호';
comment on column public.quiz_questions.prompt is '문제';
comment on column public.quiz_questions.correct_choice is '정답 보기 번호 (1~5)';
comment on column public.quiz_questions.points is '배점';
comment on table public.quiz_submissions is '퀴즈 제출 (자동 저장, 고치지 않음)';
comment on table public.quiz_answers is '퀴즈 답안 (자동 저장, 고치지 않음)';
comment on table public.ppt_submissions is 'PPT 제출 기록. status: uploaded=채점 대상, replaced=교체됨, pending=미완료';
comment on table public.course_settings is 'PPT 접수 기간';
comment on table public.counseling_requests is '상담 신청. 학생이 홈페이지에서 신청하고, 교수가 상태와 교수 전용 칸을 적습니다';
comment on column public.counseling_requests.phone is '휴대폰 (학생 입력)';
comment on column public.counseling_requests.preferred_date is '희망 날짜 (학생 입력)';
comment on column public.counseling_requests.preferred_time is '희망 시간 (학생 입력)';
comment on column public.counseling_requests.message is '상담하고 싶은 내용 (학생 입력)';
comment on column public.counseling_requests.agreed_at is '개인정보 수집·이용 동의 시각';
comment on column public.counseling_requests.status is '신청 / 확정 / 완료 / 취소 (학생에게 보임)';
comment on column public.counseling_requests.result is '상담 결과 (교수만)';
comment on column public.counseling_requests.high_school is '출신 고교 (교수만)';
comment on column public.counseling_requests.grades is '성적 메모 (교수만)';
comment on table public.faq is 'FAQ 질문봇 자료. 확인한 행만 is_public 을 켜세요 (켜진 행만 답의 근거가 됨)';
comment on column public.faq.question is '질문';
comment on column public.faq.answer is '답변';
comment on column public.faq.category is '경제학 / 재무학 / 금융학 / 통계학 / 수업 운영';
comment on column public.faq.source is '출처·참고 (학생에게 보이지 않음)';
comment on column public.faq.is_public is '공개 (켜면 질문봇이 사용)';
comment on table public.faq_logs is '질문봇 기록 (자동 저장). ref_ids = 답에 쓴 faq 번호, 비어 있으면 답을 못 찾은 질문';

alter table public.students enable row level security;
alter table public.scores enable row level security;
alter table public.quizzes enable row level security;
alter table public.quiz_questions enable row level security;
alter table public.quiz_submissions enable row level security;
alter table public.quiz_answers enable row level security;
alter table public.ppt_submissions enable row level security;
alter table public.course_settings enable row level security;
alter table public.counseling_requests enable row level security;
alter table public.faq enable row level security;
alter table public.faq_logs enable row level security;

revoke all on table public.students, public.scores, public.quizzes, public.quiz_questions, public.quiz_submissions,
  public.quiz_answers, public.ppt_submissions, public.course_settings, public.counseling_requests,
  public.faq, public.faq_logs
  from public, anon, authenticated, service_role;

-- ---------- 내부 함수 (외부에서 호출할 수 없음) ----------

-- 학번 + 확인코드가 맞으면 이름, 아니면 null.
-- 없는 학번도 가짜 salt 로 같은 bcrypt 계산을 해서, 응답 시간으로 학번 존재 여부를 알기 어렵게 합니다.
create or replace function private.verify_student(p_student_no text, p_code text)
returns text
language plpgsql stable
set search_path = ''
as $$
declare
  v_name text;
  v_hash text;
  v_try text;
begin
  select s.name, s.code_hash into v_name, v_hash from public.students s where s.student_no = p_student_no;
  v_try := extensions.crypt(coalesce(p_code, ''), coalesce(v_hash, '$2a$08$abcdefghijklmnopqrstuu'));
  if v_hash is not null and v_try = v_hash then
    return v_name;
  end if;
  return null;
end;
$$;

-- 퀴즈 점수(0~100). 제출하지 않았으면 null. 저장된 답안과 현재 정답을 비교하므로 정답을 고치면 바로 반영됩니다.
create or replace function private.quiz_score(p_quiz_id bigint, p_student_no text)
returns numeric
language sql stable
set search_path = ''
as $$
  select sum(case when a.choice = q.correct_choice then q.points else 0 end) * 100.0 / sum(q.points)
  from public.quiz_submissions s
  join public.quiz_answers a on a.submission_id = s.id
  join public.quiz_questions q on q.id = a.question_id
  where s.quiz_id = p_quiz_id and s.student_no = p_student_no;
$$;

-- 지워야 할 교체된 파일 목록. 업로드 주소는 2시간 동안 유효해서, 지운 자리에 다시 올라온 파일도 포함합니다.
create or replace function private.ppt_cleanup(p_student_no text)
returns jsonb
language sql stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'path', p.object_path) order by p.created_at), '[]'::jsonb)
  from public.ppt_submissions p
  where p.student_no = p_student_no and p.status = 'replaced'
    and (p.file_deleted_at is null
         or exists (select 1 from storage.objects o where o.bucket_id = 'ppt' and o.name = p.object_path));
$$;

create or replace function private.guard_quiz()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.published and not exists (select 1 from public.quiz_questions q where q.quiz_id = new.id) then
    raise exception '문제를 1개 이상 넣은 뒤 공개(published)하세요.';
  end if;
  return new;
end;
$$;

create or replace function private.guard_question()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_quiz_id bigint;
  v_published boolean;
begin
  if tg_op = 'UPDATE' and new.quiz_id <> old.quiz_id then
    raise exception '문제를 다른 퀴즈로 옮길 수 없습니다. 새 퀴즈에 문제를 다시 만드세요.';
  end if;
  if tg_op = 'DELETE' then v_quiz_id := old.quiz_id; else v_quiz_id := new.quiz_id; end if;

  -- submit_quiz 의 FOR SHARE 와 겹치지 않게 잠급니다.
  select q.published into v_published from public.quizzes q where q.id = v_quiz_id for update;
  if found then -- 퀴즈 자체를 지우는 중이면 퀴즈 행이 이미 없으므로 건너뜁니다.
    if exists (select 1 from public.quiz_submissions s where s.quiz_id = v_quiz_id) then
      if tg_op <> 'UPDATE' then
        raise exception '제출이 시작된 퀴즈에는 문제를 추가하거나 삭제할 수 없습니다.';
      end if;
      if (new.id, new.choice_1, new.choice_2, new.choice_3, new.choice_4, new.choice_5, new.points)
         is distinct from
         (old.id, old.choice_1, old.choice_2, old.choice_3, old.choice_4, old.choice_5, old.points) then
        raise exception '제출이 시작된 퀴즈는 보기와 배점을 바꿀 수 없습니다. 지문, 번호, 정답만 고칠 수 있습니다.';
      end if;
    end if;
    if tg_op = 'DELETE' and v_published
       and not exists (select 1 from public.quiz_questions q where q.quiz_id = v_quiz_id and q.id <> old.id) then
      raise exception '공개된 퀴즈의 마지막 문제는 삭제할 수 없습니다. 먼저 공개(published)를 끄세요.';
    end if;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

drop trigger if exists guard_quiz on public.quizzes;
create trigger guard_quiz before insert or update on public.quizzes
  for each row execute function private.guard_quiz();
drop trigger if exists guard_question on public.quiz_questions;
create trigger guard_question before insert or update or delete on public.quiz_questions
  for each row execute function private.guard_question();

-- ---------- 점수 계산과 교수용 총점표 ----------
-- 총점 = 출석 10% + 퀴즈 5% + PPT 5% + 중간 40% + 기말 40% (배점은 이 함수에서만 정합니다)
-- 학생 화면(get_my_scores)과 교수용 총점표(score_summary)가 함께 쓰므로 두 총점은 항상 같습니다.
create or replace function private.score_details(p_student_no text)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_s public.scores%rowtype;
  v_quiz numeric;
  v_closed integer;
  v_not_closed integer;
  v_quizzes jsonb;
  v_result jsonb;
begin
  -- 점수 행이 없어도 모든 값이 null 인 채로 계속 진행합니다.
  select * into v_s from public.scores s where s.student_no = p_student_no;

  select avg(coalesce(private.quiz_score(q.id, p_student_no), 0)) filter (where q.closes_at <= now()),
         count(*) filter (where q.closes_at <= now()),
         count(*) filter (where q.closes_at > now()),
         coalesce(jsonb_agg(jsonb_build_object(
           'title', q.title,
           'score', round(private.quiz_score(q.id, p_student_no), 1),
           'submitted', exists (select 1 from public.quiz_submissions s where s.quiz_id = q.id and s.student_no = p_student_no),
           'closed', q.closes_at <= now()
         ) order by q.opens_at, q.id) filter (where q.opens_at <= now()), '[]'::jsonb)
    into v_quiz, v_closed, v_not_closed, v_quizzes
  from public.quizzes q
  where q.published;

  select jsonb_build_object(
      'items', jsonb_agg(jsonb_build_object('key', i.key, 'label', i.label, 'weight', i.weight, 'score', round(i.score, 1)) order by i.ord),
      'quizzes', v_quizzes,
      'total', round(sum(coalesce(i.score, 0) * i.weight) / 100, 1),
      'coveredWeight', coalesce(sum(i.weight) filter (where i.score is not null), 0),
      'provisional', bool_or(i.score is null) or v_closed = 0 or v_not_closed > 0,
      'note', v_s.note)
    into v_result
  from (values
    (1, 'attendance', '출석', 10, v_s.attendance::numeric),
    (2, 'quiz',       '퀴즈',  5, v_quiz),
    (3, 'ppt',        'PPT',   5, v_s.ppt::numeric),
    (4, 'midterm',    '중간', 40, v_s.midterm::numeric),
    (5, 'final',      '기말', 40, v_s.final_exam::numeric)
  ) as i (ord, key, label, weight, score);

  return v_result;
end;
$$;

-- 학생 화면 레이더 차트의 반 평균. 항목마다 점수가 입력된 학생만 넣고, 5명 미만이면 null 을 보냅니다
-- (적은 인원의 평균으로 다른 학생 점수를 짐작하지 못하게). 총점과 같은 score_details 를 써서 계산이 어긋나지 않습니다.
-- shortcut: 조회할 때마다 전원을 계산합니다. 한 반 수십 명이면 충분하고, 수백 명이 되면 평균을 미리 저장하세요.
create or replace function private.class_average()
returns jsonb
language sql stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('key', a.key, 'avg', case when a.n >= 5 then round(a.avg, 1) end)
                            order by array_position(array['attendance', 'quiz', 'ppt', 'midterm', 'final'], a.key)), '[]'::jsonb)
  from (
    select i.key, avg(i.score) as avg, count(i.score) as n
    from public.students s
    cross join lateral jsonb_to_recordset(private.score_details(s.student_no) -> 'items') as i (key text, score numeric)
    group by i.key
  ) a;
$$;

-- 교수용 총점표 (보기 전용). 점수는 scores 표에 입력하고, 여기서는 자동으로 계산된 총점을 봅니다.
-- security_invoker: 보는 사람의 권한으로 조회하므로, 대시보드에 로그인한 교수(postgres 역할)만 볼 수 있습니다.
create or replace view public.score_summary
with (security_invoker = true)
as
select s.student_no as "학번",
       s.name as "이름",
       max(i.score) filter (where i.key = 'attendance') as "출석",
       max(i.score) filter (where i.key = 'quiz') as "퀴즈",
       max(i.score) filter (where i.key = 'ppt') as "PPT",
       max(i.score) filter (where i.key = 'midterm') as "중간",
       max(i.score) filter (where i.key = 'final') as "기말",
       (d.details ->> 'total')::numeric as "총점",
       (d.details ->> 'coveredWeight')::integer as "반영 배점(%)",
       case when (d.details ->> 'provisional')::boolean then '잠정' else '모두 반영' end as "상태",
       d.details ->> 'note' as "비고"
from public.students s
cross join lateral (select private.score_details(s.student_no) as details) d
cross join lateral jsonb_to_recordset(d.details -> 'items') as i (key text, score numeric)
group by s.student_no, s.name, d.details;
comment on view public.score_summary is '교수용 총점표 (보기 전용). 점수는 scores 표에 입력하세요';
revoke all on table public.score_summary from public, anon, authenticated, service_role;

-- ---------- 서버용 함수: 점수 ----------
create or replace function public.get_my_scores(p_student_no text, p_code text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_name text := private.verify_student(p_student_no, p_code);
begin
  if v_name is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;

  return jsonb_build_object('ok', true, 'student', jsonb_build_object('studentNo', p_student_no, 'name', v_name))
    || private.score_details(p_student_no)
    || jsonb_build_object('classAverage', private.class_average());
end;
$$;

-- ---------- 서버용 함수: 퀴즈 ----------
-- 정답은 "제출했고 마감된" 퀴즈의 문제별 결과(review)에서만 본인에게 반환합니다. 마감 전과 미제출 학생에게는 보내지 않습니다.
create or replace function public.get_my_quizzes(p_student_no text, p_code text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_name text := private.verify_student(p_student_no, p_code);
  v_quizzes jsonb;
begin
  if v_name is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;

  select coalesce(jsonb_agg(
      jsonb_build_object('id', x.id, 'title', x.title, 'opensAt', x.opens_at, 'closesAt', x.closes_at, 'status', x.status,
                         'score', round(private.quiz_score(x.id, p_student_no), 1))
      || case when x.status = 'open' then jsonb_build_object('questions', (
           select jsonb_agg(jsonb_build_object(
                    'id', qq.id, 'position', qq.position, 'prompt', qq.prompt, 'points', qq.points,
                    'choices', to_jsonb(array_remove(array[qq.choice_1, qq.choice_2, qq.choice_3, qq.choice_4, qq.choice_5], null))
                  ) order by qq.position)
           from public.quiz_questions qq where qq.quiz_id = x.id))
         when x.status = 'submitted' and x.closes_at <= now() then jsonb_build_object('review', (
           select jsonb_agg(jsonb_build_object(
                    'position', qq.position, 'prompt', qq.prompt, 'points', qq.points,
                    'choices', to_jsonb(array_remove(array[qq.choice_1, qq.choice_2, qq.choice_3, qq.choice_4, qq.choice_5], null)),
                    'myChoice', a.choice, 'correctChoice', qq.correct_choice, 'isCorrect', a.choice = qq.correct_choice
                  ) order by qq.position)
           from public.quiz_submissions s
           join public.quiz_answers a on a.submission_id = s.id
           join public.quiz_questions qq on qq.id = a.question_id
           where s.quiz_id = x.id and s.student_no = p_student_no))
         else '{}'::jsonb end
      order by x.opens_at, x.id), '[]'::jsonb)
    into v_quizzes
  from (
    select q.*, case
        when exists (select 1 from public.quiz_submissions s where s.quiz_id = q.id and s.student_no = p_student_no) then 'submitted'
        when now() < q.opens_at then 'upcoming'
        when now() < q.closes_at then 'open'
        else 'missed' end as status
    from public.quizzes q
    where q.published
  ) x;

  return jsonb_build_object('ok', true,
    'student', jsonb_build_object('studentNo', p_student_no, 'name', v_name),
    'quizzes', v_quizzes);
end;
$$;

-- p_answers: [{"questionId": 1, "choice": 2}, …]  모든 문제에 정확히 한 번씩 답해야 합니다.
create or replace function public.submit_quiz(p_student_no text, p_code text, p_quiz_id bigint, p_answers jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_quiz public.quizzes%rowtype;
  v_total integer;
  v_valid integer;
  v_submission_id bigint;
begin
  if private.verify_student(p_student_no, p_code) is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;

  select * into v_quiz from public.quizzes q where q.id = p_quiz_id for share;
  -- 잠금을 기다리는 동안 마감될 수 있으므로 now() 대신 실제 현재 시각을 씁니다.
  if not found or not v_quiz.published
     or clock_timestamp() < v_quiz.opens_at or clock_timestamp() >= v_quiz.closes_at then
    return jsonb_build_object('ok', false, 'reason', 'not_open');
  end if;
  if exists (select 1 from public.quiz_submissions s where s.quiz_id = p_quiz_id and s.student_no = p_student_no) then
    return jsonb_build_object('ok', false, 'reason', 'already_submitted');
  end if;

  select count(*) into v_total from public.quiz_questions q where q.quiz_id = p_quiz_id;
  if p_answers is null or jsonb_typeof(p_answers) <> 'array' then
    return jsonb_build_object('ok', false, 'reason', 'bad_answers');
  end if;
  if jsonb_array_length(p_answers) <> v_total then
    return jsonb_build_object('ok', false, 'reason', 'bad_answers');
  end if;

  -- 문자열로 비교하므로 이상한 값이 들어와도 숫자 변환 오류가 나지 않습니다.
  select count(distinct q.id) into v_valid
  from jsonb_array_elements(p_answers) a (item)
  join public.quiz_questions q
    on q.quiz_id = p_quiz_id
   and q.id::text = a.item ->> 'questionId'
   and case a.item ->> 'choice'
         when '1' then q.choice_1 when '2' then q.choice_2 when '3' then q.choice_3
         when '4' then q.choice_4 when '5' then q.choice_5 end is not null;
  if v_valid <> v_total then
    return jsonb_build_object('ok', false, 'reason', 'bad_answers');
  end if;

  insert into public.quiz_submissions (quiz_id, student_no, submitted_at)
  values (p_quiz_id, p_student_no, clock_timestamp())
  on conflict (quiz_id, student_no) do nothing
  returning id into v_submission_id;
  if v_submission_id is null then -- 동시에 두 번 제출한 경우
    return jsonb_build_object('ok', false, 'reason', 'already_submitted');
  end if;

  insert into public.quiz_answers (submission_id, question_id, choice)
  select v_submission_id, (a.item ->> 'questionId')::bigint, (a.item ->> 'choice')::integer
  from jsonb_array_elements(p_answers) a (item);

  return jsonb_build_object('ok', true, 'score', round(private.quiz_score(p_quiz_id, p_student_no), 1));
end;
$$;

-- ---------- 서버용 함수: PPT ----------
create or replace function public.get_my_ppt(p_student_no text, p_code text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_c public.course_settings%rowtype;
  v_used integer;
  v_list jsonb;
begin
  if private.verify_student(p_student_no, p_code) is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;
  select * into v_c from public.course_settings;
  select count(*),
         coalesce(jsonb_agg(jsonb_build_object(
           'originalName', p.original_name, 'uploadedAt', p.uploaded_at, 'current', p.status = 'uploaded'
         ) order by p.uploaded_at desc) filter (where p.status in ('uploaded', 'replaced')), '[]'::jsonb)
    into v_used, v_list
  from public.ppt_submissions p where p.student_no = p_student_no;

  return jsonb_build_object('ok', true, 'opensAt', v_c.ppt_opens_at, 'dueAt', v_c.ppt_due_at,
    'open', coalesce(now() >= v_c.ppt_opens_at and now() <= v_c.ppt_due_at, false),
    'attemptsLeft', greatest(5 - v_used, 0), 'submissions', v_list);
end;
$$;

-- 업로드 시작: 한도 안이면 pending 행과 파일 경로를 만듭니다.
create or replace function public.prepare_ppt(p_student_no text, p_code text, p_original_name text, p_ext text, p_size bigint)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  c_max_file constant bigint := 20971520;   -- 파일당 20MB (버킷 제한과 같게)
  c_max_all  constant bigint := 943718400;  -- 전체 900MB (무료 플랜은 조직 전체 1GB)
  v_name text := private.verify_student(p_student_no, p_code);
  v_file_name text := left(btrim(coalesce(p_original_name, '')), 200);
  v_c public.course_settings%rowtype;
  v_used bigint;
  v_reserved bigint;
  v_id uuid := gen_random_uuid();
  v_path text;
begin
  if v_name is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;
  if v_file_name = '' or p_ext is null or p_ext not in ('ppt', 'pptx')
     or p_size is null or p_size < 1 or p_size > c_max_file then
    return jsonb_build_object('ok', false, 'reason', 'bad_file');
  end if;

  -- 같은 학생의 동시 요청, 그다음 전체 용량 계산을 차례로 처리합니다.
  perform 1 from public.students s where s.student_no = p_student_no for update;
  perform pg_advisory_xact_lock(hashtextextended('ppt_storage', 0));

  select * into v_c from public.course_settings;
  if v_c.ppt_opens_at is null or v_c.ppt_due_at is null
     or clock_timestamp() < v_c.ppt_opens_at or clock_timestamp() > v_c.ppt_due_at then
    return jsonb_build_object('ok', false, 'reason', 'not_open');
  end if;
  if (select count(*) from public.ppt_submissions p where p.student_no = p_student_no) >= 5 then
    return jsonb_build_object('ok', false, 'reason', 'attempts');
  end if;

  select coalesce(sum((o.metadata ->> 'size')::bigint), 0) into v_used
  from storage.objects o where o.bucket_id = 'ppt';
  -- 업로드 주소가 아직 유효하지만 파일이 없는 건은 최대 크기로 예약합니다. 교체되어 지운 파일의 주소도 포함합니다.
  -- 주소는 2시간 유효하고 기록보다 조금 늦게 발급되므로 10분 여유를 둡니다.
  select count(*) * c_max_file into v_reserved
  from public.ppt_submissions p
  where p.status in ('pending', 'replaced') and p.created_at > clock_timestamp() - interval '130 minutes'
    and not exists (select 1 from storage.objects o where o.bucket_id = 'ppt' and o.name = p.object_path);
  if v_used + v_reserved + c_max_file > c_max_all then
    return jsonb_build_object('ok', false, 'reason', 'storage_full');
  end if;

  v_path := p_student_no || '/' || v_id::text || '.' || p_ext;
  insert into public.ppt_submissions (id, student_no, student_name, original_name, object_path, created_at)
  values (v_id, p_student_no, v_name, v_file_name, v_path, clock_timestamp());

  return jsonb_build_object('ok', true, 'id', v_id, 'path', v_path, 'cleanup', private.ppt_cleanup(p_student_no));
end;
$$;

-- 업로드 완료: 파일이 실제로 있을 때만 새 제출로 바꾸고, 이전 제출은 replaced 로 바꿉니다.
create or replace function public.complete_ppt(p_student_no text, p_code text, p_id uuid)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_p public.ppt_submissions%rowtype;
  v_c public.course_settings%rowtype;
  v_size bigint;
begin
  if private.verify_student(p_student_no, p_code) is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;

  perform 1 from public.students s where s.student_no = p_student_no for update;
  select * into v_p from public.ppt_submissions p where p.id = p_id and p.student_no = p_student_no;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_p.status <> 'pending' then -- 이미 완료된 요청을 다시 보낸 경우
    return jsonb_build_object('ok', true, 'cleanup', private.ppt_cleanup(p_student_no));
  end if;

  select * into v_c from public.course_settings;
  if v_c.ppt_opens_at is null or v_c.ppt_due_at is null
     or clock_timestamp() < v_c.ppt_opens_at or clock_timestamp() > v_c.ppt_due_at then
    return jsonb_build_object('ok', false, 'reason', 'not_open');
  end if;

  select (o.metadata ->> 'size')::bigint into v_size
  from storage.objects o where o.bucket_id = 'ppt' and o.name = v_p.object_path;
  if v_size is null or v_size < 1 then
    return jsonb_build_object('ok', false, 'reason', 'file_missing');
  end if;

  update public.ppt_submissions p set status = 'replaced'
  where p.student_no = p_student_no and p.status = 'uploaded';
  update public.ppt_submissions p set status = 'uploaded', size_bytes = v_size, uploaded_at = clock_timestamp()
  where p.id = p_id;

  return jsonb_build_object('ok', true, 'cleanup', private.ppt_cleanup(p_student_no));
end;
$$;

-- 서버가 교체된 파일을 저장소에서 지운 뒤 기록합니다. 학생 요청으로 직접 실행되지 않습니다.
create or replace function public.mark_ppt_deleted(p_id uuid)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.ppt_submissions p set file_deleted_at = now() where p.id = p_id and p.status = 'replaced';
  return jsonb_build_object('ok', found);
end;
$$;

-- ---------- 서버용 함수: 상담 신청 ----------
-- 처리 전(신청) 상태는 한 학생당 3개까지. 날짜는 한국 날짜로 오늘부터 60일 안의 화·목요일.
create or replace function public.submit_counseling(p_student_no text, p_code text, p_phone text, p_date text,
  p_time text, p_message text, p_agree boolean)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_digits text := regexp_replace(coalesce(p_phone, ''), '[\s-]', '', 'g');
  v_date date;
  v_id bigint;
begin
  if private.verify_student(p_student_no, p_code) is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;

  if coalesce(p_date, '') ~ '^\d{4}-\d{2}-\d{2}$' then
    begin
      v_date := p_date::date;
    exception when others then
      v_date := null;
    end;
  end if;
  if v_digits !~ '^01[016789][0-9]{7,8}$'
     or v_date is null or v_date < v_today or v_date > v_today + 60 or extract(isodow from v_date) not in (2, 4)
     or p_time is null or p_time not in ('14:00', '14:30', '15:00', '15:30', '16:00')
     or length(btrim(coalesce(p_message, ''))) not between 1 and 1000
     or p_agree is not true then
    return jsonb_build_object('ok', false, 'reason', 'bad_counseling');
  end if;

  -- 같은 학생의 신청을 한 줄로 세워, 동시에 여러 번 눌러도 3개를 넘지 않게 합니다.
  perform 1 from public.students s where s.student_no = p_student_no for update;
  if (select count(*) from public.counseling_requests c where c.student_no = p_student_no and c.status = '신청') >= 3 then
    return jsonb_build_object('ok', false, 'reason', 'too_many');
  end if;

  insert into public.counseling_requests (student_no, phone, preferred_date, preferred_time, message, agreed_at)
  values (p_student_no,
          regexp_replace(v_digits, '^(01[016789])([0-9]{3,4})([0-9]{4})$', '\1-\2-\3'),
          v_date, p_time, btrim(p_message), now())
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- 본인 신청만, 학생이 쓴 칸과 상태만 돌려줍니다 (휴대폰과 교수 전용 칸은 보내지 않음).
create or replace function public.get_my_counseling(p_student_no text, p_code text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_name text := private.verify_student(p_student_no, p_code);
begin
  if v_name is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;
  return jsonb_build_object('ok', true,
    'student', jsonb_build_object('studentNo', p_student_no, 'name', v_name),
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'date', c.preferred_date, 'time', c.preferred_time,
                                          'message', c.message, 'status', c.status, 'createdAt', c.created_at)
                       order by c.created_at desc, c.id desc)
      from public.counseling_requests c where c.student_no = p_student_no), '[]'::jsonb));
end;
$$;

-- 교수용 상담 목록 (보기 전용). 고칠 때는 counseling_requests 표에서 고칩니다.
create or replace view public.counseling_list
with (security_invoker = true)
as
select c.id as "번호", c.student_no as "학번", s.name as "이름", c.phone as "휴대폰",
       c.preferred_date as "희망날짜", c.preferred_time as "희망시간", c.message as "상담내용", c.status as "상태",
       c.result as "상담결과", c.high_school as "출신고교", c.grades as "성적", c.created_at as "신청시각"
from public.counseling_requests c
join public.students s on s.student_no = c.student_no
order by c.preferred_date, c.preferred_time, c.id;
comment on view public.counseling_list is '교수용 상담 목록 (보기 전용). 고칠 때는 counseling_requests 표에서';
revoke all on table public.counseling_list from public, anon, authenticated, service_role;

-- ---------- 서버용 함수: FAQ 질문봇 ----------
-- 본인 확인 → 하루(한국 날짜) 20개 제한 → 기록을 먼저 남기고 공개 FAQ 를 돌려줍니다.
-- 기록을 AI 호출 전에 남기므로, AI 가 실패해도 횟수에 들어갑니다 (비용 보호).
create or replace function public.start_faq_question(p_student_no text, p_code text, p_question text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_limit constant int := 20;
  v_today timestamptz := ((now() at time zone 'Asia/Seoul')::date)::timestamp at time zone 'Asia/Seoul';
  v_used int;
  v_id bigint;
begin
  if private.verify_student(p_student_no, p_code) is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;
  if length(btrim(coalesce(p_question, ''))) not between 1 and 500 then
    return jsonb_build_object('ok', false, 'reason', 'bad_request');
  end if;

  -- 같은 학생의 질문을 한 줄로 세워, 동시에 여러 번 보내도 제한을 넘지 않게 합니다.
  perform 1 from public.students s where s.student_no = p_student_no for update;
  select count(*) into v_used from public.faq_logs l where l.student_no = p_student_no and l.created_at >= v_today;
  if v_used >= v_limit then
    return jsonb_build_object('ok', false, 'reason', 'daily_limit');
  end if;

  insert into public.faq_logs (student_no, question) values (p_student_no, btrim(p_question)) returning id into v_id;
  return jsonb_build_object('ok', true, 'logId', v_id, 'remaining', v_limit - v_used - 1,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', f.id, 'category', f.category, 'question', f.question, 'answer', f.answer) order by f.id)
      from public.faq f where f.is_public), '[]'::jsonb));
end;
$$;

-- AI 답을 기록에 채웁니다. 한 번만 채울 수 있습니다. p_ref_ids: 답에 쓴 faq 번호 JSON 배열.
create or replace function public.finish_faq_question(p_log_id bigint, p_answer text, p_ref_ids jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.faq_logs l
  set answer = left(p_answer, 4000),
      ref_ids = coalesce((select array_agg(distinct (e #>> '{}')::bigint) from jsonb_array_elements(
                  case when jsonb_typeof(p_ref_ids) = 'array' then p_ref_ids else '[]'::jsonb end) e
                  where jsonb_typeof(e) = 'number' and (e #>> '{}') ~ '^[0-9]{1,15}$'), '{}')
  where l.id = p_log_id and l.answer is null;
  return jsonb_build_object('ok', found);
end;
$$;

-- ---------- 서버용 함수: 학생 등록 ----------
-- 예: select public.add_student('20990001', '가상학생', 'ABCD2345');
-- 이미 있는 학생은 건너뜁니다. 코드를 다시 발급할 때만 마지막에 true 를 넣습니다. 점수는 항상 유지됩니다.
create or replace function public.add_student(p_student_no text, p_name text, p_code text, p_reset boolean default false)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_status text := 'created';
begin
  if p_code is null or p_code !~ '^[2-9A-HJKMNP-Z]{8}$' then
    raise exception '확인코드는 0, 1, I, L, O 를 뺀 숫자와 영어 대문자 8자여야 합니다.';
  end if;

  insert into public.students (student_no, name, code_hash)
  values (p_student_no, btrim(p_name), extensions.crypt(p_code, extensions.gen_salt('bf', 8)))
  on conflict (student_no) do nothing;
  if not found then
    v_status := 'exists';
    if p_reset then
      update public.students s
      set name = btrim(p_name), code_hash = extensions.crypt(p_code, extensions.gen_salt('bf', 8))
      where s.student_no = p_student_no;
      v_status := 'reset';
    end if;
  end if;

  insert into public.scores (student_no) values (p_student_no) on conflict (student_no) do nothing;
  return jsonb_build_object('ok', true, 'status', v_status);
end;
$$;

-- ---------- 서버용 함수: 점수 CSV 올리기 (tools/import-scores.js) ----------
-- p_rows: [{"studentNo": "...", "name": "...(선택)", "values": {"midterm": 70, ...}}, ...]
-- 미리보기(p_apply=false)와 저장(p_apply=true)이 같은 검사를 거칩니다. 보내지 않은 칸(빈칸)은 그대로 둡니다.
-- 저장은 미리보기의 지문(p_expected)과 같을 때만 하며, 모든 줄을 한 번에 저장하거나 하나도 저장하지 않습니다.
create or replace function public.import_scores(p_rows jsonb, p_expected text, p_apply boolean default false)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_errors jsonb;
  v_changes jsonb;
  v_fingerprint text;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 2000 then
    return jsonb_build_object('ok', false, 'reason', 'bad_rows');
  end if;

  create temp table if not exists pg_temp.import_rows (line int, student_no text, name text, vals jsonb) on commit drop;
  truncate pg_temp.import_rows;
  insert into pg_temp.import_rows
  select t.ord::int, t.e ->> 'studentNo', nullif(btrim(t.e ->> 'name'), ''),
         case when jsonb_typeof(t.e -> 'values') = 'object' then t.e -> 'values' else '{}'::jsonb end
  from jsonb_array_elements(p_rows) with ordinality as t (e, ord);

  -- 저장할 때는 해당 학생의 점수 행을 잠가, 확인과 저장 사이에 다른 곳에서 바뀌지 않게 합니다.
  if p_apply then
    perform 1 from public.scores s where s.student_no in (select r.student_no from pg_temp.import_rows r) for update;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('line', x.line, 'code', x.code) order by x.line, x.code), '[]'::jsonb)
    into v_errors
  from (
    select r.line, 'unknown_student' as code from pg_temp.import_rows r
      where not exists (select 1 from public.students s where s.student_no = r.student_no)
    union all
    select r.line, 'duplicate' from pg_temp.import_rows r
      where (select count(*) from pg_temp.import_rows o where o.student_no = r.student_no) > 1
    union all
    select r.line, 'name_mismatch' from pg_temp.import_rows r join public.students s on s.student_no = r.student_no
      where r.name is not null and r.name <> s.name
    union all
    select r.line, 'no_scores' from pg_temp.import_rows r where r.vals = '{}'::jsonb
    union all
    select distinct r.line, 'bad_column' from pg_temp.import_rows r, jsonb_each(r.vals) k
      where k.key not in ('attendance', 'ppt', 'midterm', 'final_exam')
    union all
    select distinct r.line, 'bad_score' from pg_temp.import_rows r, jsonb_each(r.vals) k
      where k.key in ('attendance', 'ppt', 'midterm', 'final_exam')
        and (jsonb_typeof(k.value) <> 'number' or (k.value #>> '{}')::numeric not between 0 and 100
             or (k.value #>> '{}')::numeric <> round((k.value #>> '{}')::numeric, 1))
  ) x;
  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid', 'errors', v_errors);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('line', c.line, 'studentNo', c.student_no, 'column', c.col,
                                               'before', c.before, 'after', c.after) order by c.line, c.ord), '[]'::jsonb)
    into v_changes
  from (
    select r.line, r.student_no, k.col, k.ord, (r.vals ->> k.col)::numeric as after,
           case k.col when 'attendance' then s.attendance when 'ppt' then s.ppt
                      when 'midterm' then s.midterm else s.final_exam end as before
    from pg_temp.import_rows r
    cross join (values ('attendance', 1), ('ppt', 2), ('midterm', 3), ('final_exam', 4)) as k (col, ord)
    left join public.scores s on s.student_no = r.student_no
    where r.vals ? k.col
  ) c
  where c.after is distinct from c.before;
  v_fingerprint := md5(v_changes::text);

  if p_apply then
    if p_expected is distinct from v_fingerprint then
      return jsonb_build_object('ok', false, 'reason', 'changed');
    end if;
    insert into public.scores (student_no)
    select distinct c ->> 'studentNo' from jsonb_array_elements(v_changes) c
    on conflict (student_no) do nothing;
    update public.scores s set
      attendance = coalesce((select (c ->> 'after')::numeric from jsonb_array_elements(v_changes) c where c ->> 'studentNo' = s.student_no and c ->> 'column' = 'attendance'), s.attendance),
      ppt        = coalesce((select (c ->> 'after')::numeric from jsonb_array_elements(v_changes) c where c ->> 'studentNo' = s.student_no and c ->> 'column' = 'ppt'), s.ppt),
      midterm    = coalesce((select (c ->> 'after')::numeric from jsonb_array_elements(v_changes) c where c ->> 'studentNo' = s.student_no and c ->> 'column' = 'midterm'), s.midterm),
      final_exam = coalesce((select (c ->> 'after')::numeric from jsonb_array_elements(v_changes) c where c ->> 'studentNo' = s.student_no and c ->> 'column' = 'final_exam'), s.final_exam)
    where s.student_no in (select c ->> 'studentNo' from jsonb_array_elements(v_changes) c);
  end if;

  return jsonb_build_object('ok', true, 'applied', p_apply, 'changes', v_changes, 'fingerprint', v_fingerprint);
end;
$$;

-- ---------- 함수 권한 ----------
revoke all on all functions in schema private from public, anon, authenticated, service_role;

revoke all on function
  public.get_my_scores(text, text),
  public.submit_counseling(text, text, text, text, text, text, boolean),
  public.get_my_counseling(text, text),
  public.start_faq_question(text, text, text),
  public.finish_faq_question(bigint, text, jsonb),
  public.import_scores(jsonb, text, boolean),
  public.get_my_quizzes(text, text),
  public.submit_quiz(text, text, bigint, jsonb),
  public.get_my_ppt(text, text),
  public.prepare_ppt(text, text, text, text, bigint),
  public.complete_ppt(text, text, uuid),
  public.mark_ppt_deleted(uuid),
  public.add_student(text, text, text, boolean)
  from public, anon, authenticated, service_role;

grant execute on function
  public.get_my_scores(text, text),
  public.submit_counseling(text, text, text, text, text, text, boolean),
  public.get_my_counseling(text, text),
  public.start_faq_question(text, text, text),
  public.finish_faq_question(bigint, text, jsonb),
  public.import_scores(jsonb, text, boolean),
  public.get_my_quizzes(text, text),
  public.submit_quiz(text, text, bigint, jsonb),
  public.get_my_ppt(text, text),
  public.prepare_ppt(text, text, text, text, bigint),
  public.complete_ppt(text, text, uuid),
  public.mark_ppt_deleted(uuid),
  public.add_student(text, text, text, boolean)
  to service_role;

-- ---------- PPT 비공개 버킷 ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ppt', 'ppt', false, 20971520, array[
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
