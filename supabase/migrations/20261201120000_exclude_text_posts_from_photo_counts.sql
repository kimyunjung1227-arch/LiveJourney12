-- 글 게시물(exif_data.post_type = 'text')은 사진 카운트·사진 목록에서 제외한다.

-- 프로필 사진 수/그리드, 댓글 작성자 게시물 수, 검색·여행자 허브 집계에 텍스트 글이 섞이지 않게.



CREATE OR REPLACE FUNCTION public.get_profile(p_user_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  result json;
begin
  with user_posts as (
    select
      p.*,
      coalesce(
        (p.exif_data->'tags'->>'DateTimeOriginal')::timestamptz,
        (p.exif_data->>'photoDate')::timestamptz,
        p.exif_taken_at,
        p.captured_at,
        p.created_at
      ) as photo_at,
      coalesce(
        pl.city,
        case
          when p.region is null or p.region = '' then null
          when position(' ' in p.region) > 0 then split_part(p.region, ' ', 1)
          else p.region
        end
      ) as city_resolved,
      coalesce(pl.name, p.place_name) as place_resolved
    from posts p
    left join places pl on pl.id = p.place_id
    where p.user_id = p_user_id
      and coalesce(p.exif_data->>'post_type', '') <> 'text'
  ),
  live_posts as (
    select * from user_posts
    where is_live = true or photo_at > now() - interval '48 hours'
  ),
  archive_posts as (
    select * from user_posts
    where not (is_live = true or photo_at > now() - interval '48 hours')
  ),
  primary_city as (
    select city_resolved as city, count(*)::int as visit_count
    from user_posts
    where city_resolved is not null
    group by city_resolved
    order by count(*) desc
    limit 1
  )
  select json_build_object(
    'user', (
      select row_to_json(u) from (
        select
          us.id,
          -- 표시 이름 우선순위:
          -- 1) auth.users.raw_user_meta_data.name / full_name / user_name
          -- 2) public.users.username (단, 자동 생성된 user_xxxxx 패턴이면 건너뜀)
          -- 3) 이메일 로컬파트
          -- 4) '여행자'
          coalesce(
            nullif(au.raw_user_meta_data->>'name', ''),
            nullif(au.raw_user_meta_data->>'full_name', ''),
            nullif(au.raw_user_meta_data->>'user_name', ''),
            case
              when us.username ~ '^user_[0-9a-f]{8}$' then null
              else nullif(us.username, '')
            end,
            split_part(coalesce(au.email, us.email, ''), '@', 1),
            '여행자'
          ) as name,
          coalesce(
            us.avatar_url,
            au.raw_user_meta_data->>'avatar_url',
            au.raw_user_meta_data->>'picture'
          ) as avatar_url,
          us.bio,
          '#4DB8E8' as avatar_color,
          coalesce(us.helped_count, 0) as helped_count,
          (select count(*)::int from user_posts where is_best_cut = true) as best_cut_count,
          (select count(*)::int from user_posts where is_best_cut = true) > 0 as is_best_cut_artist,
          (select city from primary_city) as primary_city,
          coalesce((select visit_count from primary_city), 0) as primary_city_count,
          (select count(*)::int from user_posts) as photo_count,
          (
            select count(*)::int from follows
            where following_id = us.id
          ) as follower_count,
          (
            select count(*)::int from follows
            where follower_id = us.id
          ) as following_count,
          (us.id = v_uid) as is_me,
          case
            when v_uid is null or us.id = v_uid then false
            else exists(
              select 1 from follows
              where follower_id = v_uid and following_id = us.id
            )
          end as is_following
        from users us
        left join auth.users au on au.id = us.id
        where us.id = p_user_id
      ) u
    ),
    'best_cuts', coalesce(
      (select json_agg(b order by b.helped_count desc, b.photo_at desc) from (
        select
          up.id as post_id,
          up.photo_url as thumbnail_url,
          up.place_resolved as place_name,
          up.city_resolved as city,
          up.photo_at,
          coalesce((
            select sum(qa.helpful_count)::int from question_answers qa
            where qa.post_id = up.id
          ), 0) as helped_count
        from user_posts up
        where up.is_best_cut = true
      ) b),
      '[]'::json
    ),
    'live_posts', coalesce(
      (select json_agg(lp order by lp.photo_at desc) from (
        select
          id as post_id,
          photo_url as thumbnail_url,
          photo_at as exif_taken_at,
          photo_at,
          place_resolved as place_name,
          city_resolved as city
        from live_posts
        order by photo_at desc
        limit 30
      ) lp),
      '[]'::json
    ),
    'archive_posts', coalesce(
      (select json_agg(ap order by ap.photo_at desc) from (
        select
          id as post_id,
          photo_url as thumbnail_url,
          photo_at as exif_taken_at,
          photo_at,
          place_resolved as place_name,
          city_resolved as city
        from archive_posts
        order by photo_at desc
        limit 60
      ) ap),
      '[]'::json
    ),
    'by_city', coalesce(
      (select json_agg(c order by c.live_count desc) from (
        select
          city_resolved as city,
          count(*)::int as live_count,
          json_agg(json_build_object(
            'post_id', id,
            'thumbnail_url', photo_url,
            'exif_taken_at', photo_at,
            'place_name', place_resolved,
            'is_live', (is_live = true or photo_at > now() - interval '48 hours')
          ) order by photo_at desc) as photos
        from user_posts
        where city_resolved is not null
        group by city_resolved
      ) c),
      '[]'::json
    )
  )
  into result;

  return result;
end;
$function$
;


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
end $function$
;


CREATE OR REPLACE FUNCTION public.search_all(p_query text)
 RETURNS json
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with live as (
    select
      p.*,
      coalesce(
        (p.exif_data->'tags'->>'DateTimeOriginal')::timestamptz,
        (p.exif_data->>'photoDate')::timestamptz,
        p.captured_at,
        p.created_at
      ) as photo_at,
      (p.images->>0)::text as thumb_url
    from posts p
    where p.exif_data is not null
      and coalesce(p.exif_data->>'post_type', '') <> 'text'
  ),
  live_active as (
    select * from live where photo_at > now() - interval '48 hours'
  ),
  place_groups as (
    select
      place_name,
      max(region) as region,
      count(*)::int as live_count,
      (array_agg(thumb_url order by photo_at desc))[1] as thumb_url
    from live_active
    where place_name is not null and place_name <> ''
      and (place_name ilike '%' || p_query || '%' or region ilike '%' || p_query || '%')
    group by place_name
    order by live_count desc
    limit 10
  ),
  photo_rows as (
    select id, thumb_url, photo_at, content
    from live_active
    where (content ilike '%' || p_query || '%'
        or place_name ilike '%' || p_query || '%'
        or region ilike '%' || p_query || '%')
    order by photo_at desc
    limit 30
  ),
  photo_total as (
    select count(*)::int as n
    from live_active
    where (content ilike '%' || p_query || '%'
        or place_name ilike '%' || p_query || '%'
        or region ilike '%' || p_query || '%')
  ),
  question_rows as (
    select
      q.id,
      q.body,
      q.created_at,
      coalesce(q.answer_count, 0) as answer_count,
      coalesce(q.is_answered, false) as is_answered,
      json_build_object(
        'id', q.user_id,
        'name', coalesce(nullif(pr.username, ''), nullif(u.username, ''), '익명'),
        'avatar_url', nullif(pr.avatar_url, ''),
        'avatar_color', '#4DB8E8'
      ) as author,
      case when q.place_name is not null and q.place_name <> ''
        then json_build_object('id', q.place_name, 'name', q.place_name)
        else null
      end as place
    from questions q
    left join users u on u.id = q.user_id
    left join profiles pr on pr.id = q.user_id
    where (q.body ilike '%' || p_query || '%'
        or q.place_name ilike '%' || p_query || '%')
      and q.created_at > now() - interval '48 hours'
    order by q.created_at desc
    limit 10
  ),
  -- 여행자(사용자) 검색: 프로필 이름으로 매칭. 팔로워 많은 순.
  user_rows as (
    select
      pr.id,
      coalesce(nullif(pr.username, ''), nullif(u.username, ''), '여행자') as name,
      nullif(pr.avatar_url, '') as avatar_url,
      coalesce((select count(*) from follows f where f.following_id = pr.id), 0)::int as follower_count,
      coalesce((select count(*) from posts p2 where p2.user_id = pr.id and coalesce(p2.exif_data->>'post_type', '') <> 'text'), 0)::int as post_count
    from profiles pr
    left join users u on u.id = pr.id
    where pr.username ilike '%' || p_query || '%'
       or u.username ilike '%' || p_query || '%'
    order by follower_count desc, post_count desc
    limit 10
  )
  select json_build_object(
    'places', coalesce((
      select json_agg(json_build_object(
        'id', place_name,
        'name', place_name,
        'city', region,
        'district', null,
        'live_count', live_count,
        'thumbnail_url', thumb_url
      )) from place_groups
    ), '[]'::json),
    'photos', coalesce((
      select json_agg(json_build_object(
        'post_id', id,
        'thumbnail_url', thumb_url,
        'exif_taken_at', photo_at,
        'body', content
      )) from photo_rows
    ), '[]'::json),
    'photos_total', (select n from photo_total),
    'questions', coalesce((select json_agg(q) from question_rows q), '[]'::json),
    'users', coalesce((
      select json_agg(json_build_object(
        'id', id,
        'name', name,
        'avatar_url', avatar_url,
        'follower_count', follower_count,
        'post_count', post_count
      )) from user_rows
    ), '[]'::json)
  );
$function$
;


CREATE OR REPLACE FUNCTION public.get_search_hub()
 RETURNS json
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with live as (
    select
      p.*,
      coalesce(
        (p.exif_data->'tags'->>'DateTimeOriginal')::timestamptz,
        (p.exif_data->>'photoDate')::timestamptz,
        p.captured_at,
        p.created_at
      ) as photo_at,
      (p.images->>0)::text as thumb_url
    from posts p
    where p.exif_data is not null
      and coalesce(p.exif_data->>'post_type', '') <> 'text'
  ),
  live_active as (
    select * from live where photo_at > now() - interval '48 hours'
  ),
  seasonal_data as (
    select
      sh.id,
      sh.title,
      sh.period_label,
      sh.cover_color_start,
      sh.cover_color_end,
      sh.starts_at,
      sh.ends_at,
      coalesce((
        select count(*)::int from live_active la
        where la.place_name = any(sh.related_place_names)
      ), 0) as live_count,
      (sh.starts_at <= current_date and sh.ends_at >= current_date) as is_active,
      (sh.starts_at > current_date) as is_upcoming
    from seasonal_highlights sh
    where sh.is_active = true
      and (sh.ends_at is null or sh.ends_at >= current_date)
    order by sh.display_order
    limit 10
  ),
  question_data as (
    select
      q.id,
      q.body,
      q.created_at,
      coalesce(q.answer_count, 0) as answer_count,
      coalesce(q.is_answered, false) as is_answered,
      json_build_object(
        'id', q.user_id,
        'name', coalesce(nullif(pr.username, ''), nullif(u.username, ''), '익명'),
        'avatar_url', nullif(pr.avatar_url, ''),
        'avatar_color', '#4DB8E8'
      ) as author,
      case when q.place_name is not null and q.place_name <> ''
        then json_build_object('id', q.place_name, 'name', q.place_name)
        else null
      end as place
    from questions q
    left join users u on u.id = q.user_id
    left join profiles pr on pr.id = q.user_id
    where q.created_at > now() - interval '48 hours'
    order by q.created_at desc
    limit 5
  ),
  -- 라이브 수 상위 4개 지역
  city_counts as (
    select region, count(*)::int as live_count
    from live_active
    where region is not null and region <> ''
    group by region
    order by live_count desc
    limit 4
  ),
  -- 후보 지역의 사진을 최신순/인기순으로 각각 랭크
  city_photos as (
    select
      la.region,
      la.thumb_url,
      la.photo_at,
      row_number() over (partition by la.region order by la.photo_at desc) as recency_rank,
      row_number() over (
        partition by la.region
        order by coalesce(la.likes_count, 0) desc, la.photo_at desc
      ) as popular_rank
    from live_active la
    join city_counts cc on cc.region = la.region
    where la.thumb_url is not null and la.thumb_url <> ''
  ),
  -- 최신 6 + 인기 6을 합치고 같은 사진은 하나로 (더 좋은 랭크 유지)
  city_pool as (
    select
      region,
      thumb_url,
      min(least(recency_rank, popular_rank)) as best_rank,
      max(photo_at) as photo_at
    from city_photos
    where recency_rank <= 6 or popular_rank <= 6
    group by region, thumb_url
  ),
  -- 지역별 대표 사진 풀(최대 8장) — 인기/최신이 앞쪽에 오도록 정렬
  city_thumbs as (
    select
      region,
      (array_agg(thumb_url order by best_rank asc, photo_at desc))[1:8] as thumbnails
    from city_pool
    group by region
  ),
  city_data as (
    select
      cc.region as city,
      cc.live_count,
      coalesce(ct.thumbnails, array[]::text[]) as thumbnails,
      (ct.thumbnails)[1] as thumbnail_url   -- 구버전 호환용 대표 1장
    from city_counts cc
    left join city_thumbs ct on ct.region = cc.region
    order by cc.live_count desc
  ),
  category_data as (
    select category, count(*)::int as live_count
    from live_active
    where category is not null
    group by category
  ),
  -- 팔로워/게시물/실시간 라이브 수를 여행자 단위로 1회 집계
  follow_counts as (
    select following_id as uid, count(*)::int as follower_count
    from follows
    group by following_id
  ),
  post_stats as (
    select
      p.user_id as uid,
      count(*)::int as post_count,
      count(*) filter (
        where coalesce(p.exif_taken_at, p.captured_at, p.created_at) > now() - interval '48 hours'
      )::int as live_count
    from posts p
    where p.user_id is not null
      and coalesce(p.exif_data->>'post_type', '') <> 'text'
    group by p.user_id
  ),
  traveler_data as (
    select
      pr.id,
      coalesce(nullif(pr.username, ''), nullif(u.username, ''), '여행자') as name,
      nullif(pr.avatar_url, '') as avatar_url,
      coalesce(fc.follower_count, 0) as follower_count,
      coalesce(ps.live_count, 0) as live_count,
      coalesce(array_length(pr.earned_badges, 1), 0) as badge_count
    from profiles pr
    join post_stats ps on ps.uid = pr.id          -- 활동 이력이 있는 여행자만
    left join users u on u.id = pr.id
    left join follow_counts fc on fc.uid = pr.id
    where ps.post_count > 0
    order by
      (coalesce(fc.follower_count, 0) * 5
        + coalesce(ps.live_count, 0) * 3
        + coalesce(array_length(pr.earned_badges, 1), 0) * 3) desc,
      coalesce(fc.follower_count, 0) desc,
      ps.post_count desc
    limit 8
  )
  select json_build_object(
    'seasonal', coalesce((select json_agg(s) from seasonal_data s), '[]'::json),
    'questions', coalesce((select json_agg(q) from question_data q), '[]'::json),
    'cities', coalesce((select json_agg(c) from city_data c), '[]'::json),
    'categories', coalesce((select json_agg(c) from category_data c), '[]'::json),
    'travelers', coalesce((select json_agg(t) from traveler_data t), '[]'::json)
  );
$function$
;


CREATE OR REPLACE FUNCTION public.get_traveler_hub(p_limit integer DEFAULT 10)
 RETURNS json
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with me as (
    select auth.uid() as uid
  ),
  post_stats as (
    select
      p.user_id as uid,
      count(*)::int as post_count,
      count(*) filter (
        where coalesce(p.exif_taken_at, p.captured_at, p.created_at) > now() - interval '48 hours'
      )::int as live_count,
      max(coalesce(p.exif_taken_at, p.captured_at, p.created_at)) as last_post_at
    from posts p
    where p.user_id is not null
      and coalesce(p.exif_data->>'post_type', '') <> 'text'
    group by p.user_id
  ),
  follow_counts as (
    select following_id as uid, count(*)::int as follower_count
    from follows
    group by following_id
  ),
  base as (
    select
      pr.id,
      coalesce(nullif(pr.username, ''), nullif(u.username, ''), '여행자') as name,
      nullif(pr.avatar_url, '') as avatar_url,
      ps.post_count,
      ps.live_count,
      ps.last_post_at,
      coalesce(fc.follower_count, 0) as follower_count,
      coalesce(array_length(pr.earned_badges, 1), 0) as badge_count,
      exists (
        select 1 from follows f
        where f.follower_id = (select uid from me)
          and f.following_id = pr.id
      ) as is_following
    from profiles pr
    join post_stats ps on ps.uid = pr.id
    left join users u on u.id = pr.id
    left join follow_counts fc on fc.uid = pr.id
    where ps.post_count > 0
      and ((select uid from me) is null or pr.id <> (select uid from me))
  ),
  recommended as (
    select
      b.*,
      (b.live_count * 5 + b.badge_count * 3 + b.post_count) as score
    from base b
    where not b.is_following
    order by score desc, b.last_post_at desc nulls last
    limit greatest(p_limit, 1)
  ),
  popular as (
    select b.*
    from base b
    where b.id not in (select r.id from recommended r)
    order by b.follower_count desc, b.post_count desc, b.last_post_at desc nulls last
    limit greatest(p_limit, 1)
  )
  select json_build_object(
    'recommended', coalesce((
      select json_agg(
        json_build_object(
          'id', r.id,
          'name', r.name,
          'avatar_url', r.avatar_url,
          'post_count', r.post_count,
          'live_count', r.live_count,
          'follower_count', r.follower_count,
          'is_following', r.is_following
        )
        order by r.score desc, r.last_post_at desc nulls last
      )
      from recommended r
    ), '[]'::json),
    'popular', coalesce((
      select json_agg(
        json_build_object(
          'id', p.id,
          'name', p.name,
          'avatar_url', p.avatar_url,
          'post_count', p.post_count,
          'live_count', p.live_count,
          'follower_count', p.follower_count,
          'is_following', p.is_following
        )
        order by p.follower_count desc, p.post_count desc
      )
      from popular p
    ), '[]'::json)
  );
$function$
;

