-- 댓글에 사진 첨부.
-- 사진은 post_comments.images 에만 저장한다 (posts 행을 만들지 않음) →
-- 사용자 게시물/사진 카운트(posts 기준)에는 잡히지 않는다.

alter table public.post_comments
  add column if not exists images text[] not null default '{}';

alter table public.post_comments
  drop constraint if exists post_comments_images_max;
alter table public.post_comments
  add constraint post_comments_images_max check (coalesce(array_length(images, 1), 0) <= 4);

CREATE OR REPLACE FUNCTION public.get_post_comments(p_post_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  result json;
begin
  if p_post_id is null then
    return '[]'::json;
  end if;

  select coalesce(json_agg(c order by c.created_at asc), '[]'::json)
  into result
  from (
    select
      pc.id,
      pc.post_id,
      pc.user_id,
      pc.parent_comment_id,
      pc.content,
      coalesce(pc.images, '{}') as images,
      pc.created_at,
      pc.updated_at,
      coalesce(pc.likes_count, 0) as likes_count,
      -- 표시 이름: 사용자가 직접 설정한 프로필 이름이 최우선
      coalesce(
        nullif(au.raw_user_meta_data->>'name', ''),
        nullif(au.raw_user_meta_data->>'full_name', ''),
        nullif(pr.username, ''),
        case when us.username ~ '^user_[0-9a-f]{8}$' then null else nullif(us.username, '') end,
        nullif(pc.username, ''),
        nullif(split_part(coalesce(au.email, us.email, ''), '@', 1), ''),
        '여행자'
      ) as username,
      -- 프로필 사진: 편집한 사진(picture) → profiles → users → OAuth 원본 → 작성 시점 스냅샷
      coalesce(
        nullif(au.raw_user_meta_data->>'picture', ''),
        nullif(pr.avatar_url, ''),
        nullif(us.avatar_url, ''),
        nullif(au.raw_user_meta_data->>'avatar_url', ''),
        nullif(pc.avatar_url, '')
      ) as avatar_url,
      (v_uid is not null and exists (
        select 1 from post_comment_likes pcl
        where pcl.comment_id = pc.id and pcl.user_id = v_uid
      )) as liked_by_me,
      coalesce((
        select count(*)::int from posts po where po.user_id = pc.user_id and coalesce(po.exif_data->>'post_type', '') <> 'text'
      ), 0) as post_count,
      (pc.user_id is not null and pc.user_id = (
        select po2.user_id from posts po2 where po2.id = pc.post_id
      )) as is_author
    from post_comments pc
    left join auth.users au on au.id = pc.user_id
    left join profiles pr on pr.id = pc.user_id
    left join users us on us.id = pc.user_id
    where pc.post_id = p_post_id
    order by pc.created_at asc
  ) c;

  return result;
end $function$;
