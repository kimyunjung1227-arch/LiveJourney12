-- 홈 피드 실시간 반영: posts 변경(INSERT/UPDATE/DELETE)을 Realtime으로 브로드캐스트
-- 클라이언트 구독은 RLS(SELECT 정책)를 그대로 따른다.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'posts'
  ) then
    alter publication supabase_realtime add table public.posts;
  end if;
end $$;
