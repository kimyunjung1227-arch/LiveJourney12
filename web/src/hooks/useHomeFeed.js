import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../utils/supabaseClient';
import { normalizePostRow, mapCategoryToLj } from './ljPostsMapping';
import { getFreshnessTier } from '../components/lj/tokens';
import { fetchProfilesByIdsSupabase } from '../api/profilesSupabase';

const PAGE_SIZE = 20;

// 실시간성이 핵심 가치 — 업로드 후 48시간이 지난 게시물은 피드에서 내린다.
// (created_at desc 로 가져온 뒤 핫스코어로 정렬, 커서가 cutoff 이전이면 페이징 종료)
const FEED_WINDOW_HOURS = 48;
const FEED_TIMEOUT_MS = 12000;

// 핫스코어 = (인기 + 1) / (경과시간 + 2)^중력
// - 인기(좋아요 + 댓글*2)가 높을수록 위로
// - 시간이 흐를수록 분모가 커져 점수가 떨어지고 자연히 아래로 가라앉는다
// - 중력 2.2: 최신성을 최우선으로 — 시간이 지나면 빠르게 가라앉아 방금 올라온 글이
//   같은 등급 안에서 위로 온다. 인기는 가산점이지만 신선도를 거의 뒤집지 못한다.
//   (예: 6시간 전 글이 1시간 전 글을 이기려면 좋아요+댓글*2 ≈ 8 이상 필요)
const HOT_GRAVITY = 2.2;
const COMMENT_WEIGHT = 2;

function computeHotScore(post, nowMs) {
  const created = post.created_at ? new Date(post.created_at).getTime() : nowMs;
  const ageHours = Math.max(0, (nowMs - created) / 3_600_000);
  const popularity = (post.like_count ?? 0) + (post.comment_count ?? 0) * COMMENT_WEIGHT;
  return (popularity + 1) / Math.pow(ageHours + 2, HOT_GRAVITY);
}

// 노출 파워 등급 우선순위 — LIVE(0~8h) 최상단 고정, 어제 참고(24~48h)는 하단.
// 같은 등급 안에서는 핫스코어(인기+신선도)로 정렬.
const TIER_RANK = { live: 0, today: 1, ref: 2 };
function tierRank(post) {
  return TIER_RANK[getFreshnessTier(post.created_at)] ?? 3;
}

// 피드 노출 대상: 사진/영상이 있는 게시물, 또는 제목·본문이 있는 글 게시물.
// (표식 없이 미디어만 빠진 예전 잡글은 계속 제외)
function isFeedVisible(p) {
  if (!p) return false;
  if (p.cover_url) return true;
  return !!p.is_text_post && !!(p.title || p.body);
}

const SELECT_COLUMNS = `
  id,
  user_id,
  content,
  images,
  videos,
  location,
  detailed_location,
  place_name,
  region,
  category,
  category_name,
  tags,
  likes_count,
  comments_count,
  captured_at,
  created_at,
  exif_data,
  weather,
  author_username,
  author_avatar_url,
  is_in_app_camera
`;

/**
 * 홈 피드 — 실제 Supabase posts 테이블에서 가져온다.
 * - 사진·영상 게시물 + 글 게시물(exif_data.post_type='text') 노출. 표식 없는 미디어 없는 글은 제외
 * - PostCard가 기대하는 형태로 normalizePostRow 매핑
 * - 페이지네이션: created_at desc 커서
 */
export function useHomeFeed(selectedCategory = 'all') {
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState(null);
  const cursorRef = useRef(null);

  const fetchPage = useCallback(
    async ({ reset = false } = {}) => {
      if (reset) {
        setLoading(true);
        cursorRef.current = null;
        setHasMore(true);
      } else {
        if (!hasMore) return;
        setLoadingMore(true);
      }
      setError(null);

      try {
        // 48시간 이내 게시물만 — 시차 없는 실시간 피드
        const windowStart = new Date(
          Date.now() - FEED_WINDOW_HOURS * 60 * 60 * 1000,
        ).toISOString();

        // posts.category가 자유 텍스트/혼합 언어라 서버 필터 대신 클라이언트에서 매핑/필터
        let query = supabase
          .from('posts')
          .select(SELECT_COLUMNS)
          .gte('created_at', windowStart) // 업로드 48시간 지난 글은 노출 X
          .order('created_at', { ascending: false })
          .limit(PAGE_SIZE);
        if (cursorRef.current) {
          query = query.lt('created_at', cursorRef.current);
        }

        // 응답이 오지 않으면(토큰 갱신 대기·네트워크 정지 등) 스켈레톤에 갇히지 않게 시간 제한
        let timer;
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('feed_timeout')), FEED_TIMEOUT_MS);
        });
        const { data: rows, error: feedError } = await Promise.race([query, timeout]).finally(() =>
          clearTimeout(timer),
        );
        if (feedError) throw feedError;

        const raw = rows || [];
        if (raw.length > 0) cursorRef.current = raw[raw.length - 1].created_at;
        if (raw.length < PAGE_SIZE) setHasMore(false);

        const normalized = raw
          .map(normalizePostRow)
          .filter(isFeedVisible); // 사진·영상 게시물 + 글 게시물만 노출

        // 카테고리 필터링 (클라 사이드, normalized.category는 lj_category id로 매핑됨)
        const filtered =
          selectedCategory === 'all'
            ? normalized
            : normalized.filter((p) => p.category === selectedCategory);

        // 핫스코어 부여 (fetch 시점 기준으로 1회 계산 — 세션 중 순서 안정)
        const nowMs = Date.now();
        const scored = filtered.map((p) => ({ ...p, hot_score: computeHotScore(p, nowMs) }));

        // 1차: 즉시 렌더 (사진 빨리 띄움)
        // 정렬: 노출 파워 등급(LIVE→오늘→어제) 우선, 같은 등급 안에서 핫스코어 내림차순
        setPosts((prev) => {
          const merged = reset ? scored : [...prev, ...scored];
          return merged
            .slice()
            .sort((a, b) => tierRank(a) - tierRank(b) || b.hot_score - a.hot_score);
        });

        // 첫 페이지가 채워졌으니 스켈레톤 종료
        if (reset) setLoading(false);

        // 2차: 작성자별 글 수는 백그라운드로 받아 패치 (블로킹 X)
        void enrichWithAuthorPostCount(filtered).then((enriched) => {
          if (!enriched || enriched.length === 0) return;
          const countById = new Map(
            enriched.map((p) => [p.id, p.author?.post_count ?? 0]),
          );
          setPosts((prev) =>
            prev.map((p) =>
              countById.has(p.id)
                ? { ...p, author: { ...p.author, post_count: countById.get(p.id) } }
                : p,
            ),
          );
        });

        // 3차: 댓글 미리보기 1개 — 백그라운드로 받아 패치 (블로킹 X)
        void fetchCommentPreviews(filtered).then((previewById) => {
          if (!previewById || previewById.size === 0) return;
          setPosts((prev) =>
            prev.map((p) =>
              previewById.has(String(p.id))
                ? { ...p, comment_preview: previewById.get(String(p.id)) }
                : p,
            ),
          );
        });
      } catch (e) {
        setError(e);
        if (reset) setPosts([]);
        if (reset) setLoading(false);
      } finally {
        setLoadingMore(false);
      }
    },
    [selectedCategory, hasMore]
  );

  useEffect(() => {
    fetchPage({ reset: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCategory]);

  // 실시간 반영 — 다른 사용자가 올린 게시물을 새로고침 없이 피드에 붙인다.
  // - 화면 상단을 보고 있으면 즉시 맨 위에 삽입
  // - 아래로 스크롤 중이면 화면이 튀지 않게 대기열에 쌓고 "새 사진" 버튼으로 노출
  const [pendingNew, setPendingNew] = useState([]);
  const postsRef = useRef(posts);
  postsRef.current = posts;
  const pendingRef = useRef(pendingNew);
  pendingRef.current = pendingNew;
  useEffect(() => {
    setPendingNew([]);
    const upsertIncoming = (row) => {
      const p = normalizePostRow(row);
      if (!isFeedVisible(p)) return; // fetchPage와 동일 규칙
      if (selectedCategory !== 'all' && p.category !== selectedCategory) return;
      const created = p.created_at ? new Date(p.created_at).getTime() : Date.now();
      if (Date.now() - created > FEED_WINDOW_HOURS * 3_600_000) return;
      const scored = { ...p, hot_score: computeHotScore(p, Date.now()) };

      const sameId = (x) => String(x.id) === String(p.id);
      // 이미 피드에 있는 글이면 내용만 갱신 (작성자 글 수는 유지)
      if (postsRef.current.some(sameId)) {
        setPosts((prev) =>
          prev.map((x) =>
            sameId(x)
              ? {
                  ...x,
                  ...scored,
                  author: { ...scored.author, post_count: x.author?.post_count },
                  comment_preview: x.comment_preview,
                }
              : x,
          ),
        );
        return;
      }
      if (pendingRef.current.some(sameId)) {
        setPendingNew((prev) => prev.map((x) => (sameId(x) ? scored : x)));
        return;
      }

      const nearTop = typeof window === 'undefined' || window.scrollY < 120;
      if (nearTop) {
        setPosts((prev) =>
          prev.some((x) => String(x.id) === String(p.id)) ? prev : [scored, ...prev],
        );
      } else {
        setPendingNew((prev) =>
          prev.some((x) => String(x.id) === String(p.id)) ? prev : [scored, ...prev],
        );
      }
    };

    const channel = supabase
      .channel(`home-feed:${selectedCategory}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'posts' }, (payload) =>
        upsertIncoming(payload?.new),
      )
      // 업로드 직후 이미지가 UPDATE로 채워지는 경우도 커버
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'posts' }, (payload) =>
        upsertIncoming(payload?.new),
      )
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'posts' }, (payload) => {
        const id = payload?.old?.id;
        if (!id) return;
        setPosts((prev) => prev.filter((p) => String(p.id) !== String(id)));
        setPendingNew((prev) => prev.filter((p) => String(p.id) !== String(id)));
      })
      .subscribe();

    return () => {
      try {
        supabase.removeChannel(channel);
      } catch {
        // ignore
      }
    };
  }, [selectedCategory]);

  // "새 사진 N개" 버튼 — 대기열을 맨 위에 합치고 상단으로 이동
  const showPendingNew = useCallback(() => {
    const pending = pendingRef.current;
    if (pending.length > 0) {
      setPosts((prev) => {
        const ids = new Set(prev.map((x) => String(x.id)));
        return [...pending.filter((x) => !ids.has(String(x.id))), ...prev];
      });
    }
    setPendingNew([]);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const loadMore = useCallback(() => {
    if (!loadingMore && hasMore && !loading) {
      fetchPage({ reset: false });
    }
  }, [fetchPage, hasMore, loading, loadingMore]);

  // 삭제된 게시물을 재조회 없이 목록에서 즉시 제거 (본인 게시물 삭제 후 호출)
  const removePost = useCallback((postId) => {
    if (!postId) return;
    setPosts((prev) => prev.filter((p) => String(p.id) !== String(postId)));
  }, []);

  return {
    posts,
    loading,
    loadingMore,
    hasMore,
    error,
    refresh: () => fetchPage({ reset: true }),
    loadMore,
    removePost,
    newPostCount: pendingNew.length,
    showPendingNew,
  };
}

// 외부에서도 쓸 수 있도록 재노출
export { mapCategoryToLj };

/**
 * 작성자별 게시물 수를 병렬 head 조회로 채워 author.post_count에 붙인다.
 * 동일 author가 여러 게시물에 있으면 한 번만 카운트.
 */
async function enrichWithAuthorPostCount(rows) {
  if (!rows || rows.length === 0) return rows || [];
  const authorIds = Array.from(new Set(rows.map((r) => r.author_id).filter(Boolean)));
  if (authorIds.length === 0) return rows;

  const counts = await Promise.all(
    authorIds.map(async (id) => {
      try {
        const { count } = await supabase
          .from('posts')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', id)
          // 글 게시물은 사진 수에서 제외 (post_type 이 없거나 'text' 가 아닌 것만)
          .or('exif_data->>post_type.is.null,exif_data->>post_type.neq.text');
        return [id, count ?? 0];
      } catch (_) {
        return [id, 0];
      }
    })
  );
  const map = new Map(counts);
  return rows.map((r) => ({
    ...r,
    author: { ...r.author, post_count: map.get(r.author_id) ?? 0 },
  }));
}

/**
 * 피드 카드용 댓글 미리보기 — 게시물마다 가장 최근 최상위 댓글 1개.
 * 댓글 있는 게시물만 한 번에 조회하고, 작성자 이름은 profiles 우선.
 * 반환: Map<postId, { id, nickname, body, has_images }>
 */
async function fetchCommentPreviews(rows) {
  const ids = (rows || [])
    .filter((r) => (r.comment_count ?? 0) > 0)
    .map((r) => String(r.id));
  if (ids.length === 0) return new Map();
  try {
    const { data, error } = await supabase
      .from('post_comments')
      .select('id, post_id, user_id, username, content, images, created_at')
      .in('post_id', ids)
      .is('parent_comment_id', null)
      .order('created_at', { ascending: false })
      .limit(Math.min(400, ids.length * 10));
    if (error || !Array.isArray(data)) return new Map();

    const latest = new Map();
    data.forEach((c) => {
      const pid = String(c.post_id);
      if (!latest.has(pid)) latest.set(pid, c);
    });

    const authorIds = [...new Set([...latest.values()].map((c) => c.user_id).filter(Boolean))];
    const nameById = new Map();
    if (authorIds.length > 0) {
      try {
        const profiles = await fetchProfilesByIdsSupabase(authorIds);
        profiles.forEach((p) => {
          const n = typeof p?.username === 'string' ? p.username.trim() : '';
          if (p?.id && n) nameById.set(String(p.id), n);
        });
      } catch (_) {
        // 이름은 댓글 행의 username 으로 폴백
      }
    }

    const out = new Map();
    latest.forEach((c, pid) => {
      out.set(pid, {
        id: c.id,
        nickname: nameById.get(String(c.user_id)) || c.username || '여행자',
        body: typeof c.content === 'string' ? c.content.trim() : '',
        has_images: Array.isArray(c.images) && c.images.length > 0,
      });
    });
    return out;
  } catch (_) {
    return new Map();
  }
}
