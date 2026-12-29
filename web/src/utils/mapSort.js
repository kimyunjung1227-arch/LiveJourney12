// 지도 핀(묶음) 정렬 — 지도 화면 정렬 필터와 목록보기 화면이 같은 규칙을 쓴다.
//   추천순: 인기(좋아요 + 댓글*2)를 신선도로 감쇠한 핫스코어 (홈 피드와 같은 공식)
//   최신순: 촬영 시각 최신
//   인기순: 좋아요 + 댓글*2 (같으면 최신)

export const MAP_SORT_OPTIONS = [
  { id: 'recommended', label: '추천순' },
  { id: 'latest', label: '최신순' },
  { id: 'popular', label: '인기순' },
];

export const DEFAULT_MAP_SORT = 'recommended';

export function mapSortLabel(id) {
  return (MAP_SORT_OPTIONS.find((o) => o.id === id) || MAP_SORT_OPTIONS[0]).label;
}

const HOT_GRAVITY = 2.2;
const COMMENT_WEIGHT = 2;

function takenMs(b) {
  const t = new Date(b?.primary_taken_at || 0).getTime();
  return Number.isFinite(t) ? t : 0;
}

function popularity(b) {
  return (Number(b?.likes_count) || 0) + (Number(b?.comments_count) || 0) * COMMENT_WEIGHT;
}

function hotScore(b, nowMs) {
  const ageHours = Math.max(0, (nowMs - (takenMs(b) || nowMs)) / 3_600_000);
  return (popularity(b) + 1) / Math.pow(ageHours + 2, HOT_GRAVITY);
}

/** 새 배열로 정렬해 반환 (원본 불변) */
export function sortMapBundles(bundles, sortId = DEFAULT_MAP_SORT) {
  const list = Array.isArray(bundles) ? [...bundles] : [];
  if (sortId === 'latest') {
    list.sort((a, b) => takenMs(b) - takenMs(a));
  } else if (sortId === 'popular') {
    list.sort((a, b) => popularity(b) - popularity(a) || takenMs(b) - takenMs(a));
  } else {
    const now = Date.now();
    list.sort((a, b) => hotScore(b, now) - hotScore(a, now) || takenMs(b) - takenMs(a));
  }
  return list;
}
