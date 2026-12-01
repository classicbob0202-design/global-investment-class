-- 테스트용 가상 데이터입니다. 실제 학생은 넣지 마세요.
-- ⚠️ 이 파일의 확인코드와 정답은 GitHub에 공개되어 있습니다. 로컬 데모와 테스트에만 사용하고, 실제 Supabase에서는 실행하지 마세요.
--    실제 DB의 가상 학생은 다른 코드를 사용합니다. 학생을 삭제한 뒤 이 파일을 실행하면 공개된 코드로 다시 등록됩니다.

select public.add_student('20990001', '가상학생하나', 'DEMQ2345');
select public.add_student('20990002', '가상학생둘', 'DEMQ6789');

update public.course_settings
set ppt_opens_at = now(), ppt_due_at = now() + interval '30 days'
where ppt_opens_at is null and ppt_due_at is null;

do $$
declare
  v_quiz_id bigint;
begin
  if exists (select 1 from public.quizzes where title = '[예시] 국제금융 기초') then
    return;
  end if;

  insert into public.quizzes (title, opens_at, closes_at)
  values ('[예시] 국제금융 기초', now(), now() + interval '30 days')
  returning id into v_quiz_id;

  insert into public.quiz_questions
    (quiz_id, position, prompt, choice_1, choice_2, choice_3, choice_4, correct_choice, points)
  values
    (v_quiz_id, 1, '상품과 서비스의 수출입이 기록되는 국제수지 항목은 무엇입니까?',
      '경상수지', '금융계정', '준비자산', '오차 및 누락', 1, 1),
    (v_quiz_id, 2, 'J-Curve 효과에 따르면 자국 통화 가치가 하락한 뒤 무역수지는 일반적으로 어떻게 변합니까?',
      '바로 개선된 뒤 변하지 않는다', '처음에는 악화되다가 점차 개선된다', '계속 악화된다', '아무 변화가 없다', 2, 1),
    (v_quiz_id, 3, '자유변동환율제도에서 환율은 주로 무엇에 따라 결정됩니까?',
      '정부가 정한 고정 가격', '금의 보유량', '외환시장의 수요와 공급', '수출 기업의 협의', 3, 1);

  update public.quizzes set published = true where id = v_quiz_id;
end;
$$;
