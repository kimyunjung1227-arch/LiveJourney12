import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  IconArrowLeft,
  IconMapPin,
  IconMessageCircle,
} from '@tabler/icons-react';
import {
  LJ,
  categoryLabel,
  formatRelative,
  pickWeatherDisplay,
} from '../components/lj/tokens';
import { AuthorMetaRow, LikeHeart, ReactionButton } from '../components/lj/PostCard';
import { postRegionLabel } from '../utils/postRegionLabel';
import MoreMenuDropdown from '../components/lj/MoreMenuDropdown';
import ReportModal from '../components/lj/ReportModal';
import PostPhotoGallery from '../components/lj/PostPhotoGallery';
import CommentList from '../components/lj/CommentList';
import CommentInput from '../components/lj/CommentInput';
import { usePostDetail } from '../hooks/usePostDetail';
import { useReactions } from '../hooks/useReactions';
import { useAuth } from '../contexts/AuthContext';
import { useFollow } from '../hooks/useFollow';
import { isFollowingSupabase } from '../api/socialSupabase';
import { deletePostSupabase } from '../api/postsSupabase';
import { supabase } from '../utils/supabaseClient';
import { logger } from '../utils/logger';
import { uploadCommentImages } from '../api/commentImages';
import WeatherIcon from '../components/WeatherIcon';

/**
 * PostDetailScreen (라우트: /post/:id).
 * - 게시물 영역 (PostCard 유사, 사진 320px, 헤더에 점 세개)
 * - 댓글 영역 (트리, 회색 배경)
 * - 고정 하단 CommentInput
 */
function PostDetailScreen() {
  const { id: postId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { post, comments, loading, addCommentLocal, updateCommentLocal, removeCommentLocal } =
    usePostDetail(postId, user?.id || null);
  // 댓글 추가로 post 객체만 바뀔 때 좋아요 상태가 초기화되지 않도록 id 기준으로만 갱신
  const postArr = useMemo(() => (post ? [post] : []), [post?.id]);
  const { state, toggleLike } = useReactions(postArr);

  const [replyingTo, setReplyingTo] = useState(null);
  const [showReport, setShowReport] = useState(false);
  // 좋아요 애니메이션 — 사용자가 눌렀을 때만 재생 (PostCard 와 동일)
  const [likeAnim, setLikeAnim] = useState(null);

  const isAuthor = !!(user && post && post.author_id && user.id === post.author_id);
  const authorId = post?.author_id || null;

  // 작성자를 이미 팔로우 중인지 실제 DB에서 확인 → 팔로잉/팔로우 표기 정확하게
  const [authorFollowed, setAuthorFollowed] = useState(false);
  useEffect(() => {
    let active = true;
    if (!user?.id || !authorId || user.id === authorId) {
      setAuthorFollowed(false);
      return undefined;
    }
    (async () => {
      const followed = await isFollowingSupabase(user.id, authorId);
      if (active) setAuthorFollowed(followed);
    })();
    return () => {
      active = false;
    };
  }, [user?.id, authorId]);

  const { isFollowing, pending: followPending, toggleFollow, canFollow } = useFollow({
    targetUserId: authorId,
    initialFollowing: authorFollowed,
  });

  const handleEdit = () => {
    if (!post) return;
    navigate(`/post/${post.id}/edit`);
  };

  const [deleting, setDeleting] = useState(false);
  const handleDelete = async () => {
    if (!post || !user || deleting) return;
    if (!window.confirm('이 게시물을 삭제할까요? 되돌릴 수 없어요.')) return;
    setDeleting(true);
    try {
      // 카드에서 지울 때와 같은 경로 — 사진/영상 Storage 파일까지 함께 지운다.
      // 예전처럼 직접 delete 하면 RLS 로 0행이 지워져도 error 가 null 이라
      // 실패를 성공으로 착각하고 홈으로 나가버린다.
      const { success } = await deletePostSupabase(String(post.id));
      if (!success) {
        window.alert('삭제하지 못했어요. 잠시 후 다시 시도해 주세요.');
        return;
      }
      navigate('/', { replace: true });
    } catch (e) {
      window.alert('삭제 중 문제가 발생했어요. 다시 시도해주세요.');
    } finally {
      setDeleting(false);
    }
  };

  const handleShare = async () => {
    if (!post) return;
    const url = `${window.location.origin}/post/${post.id}`;
    const title = post.place_name || 'Live Journey';
    const text = post.body ? `${title} — ${post.body.slice(0, 80)}` : title;
    try {
      if (navigator.share) {
        await navigator.share({ title, text, url });
        return;
      }
    } catch (_) {}
    try {
      await navigator.clipboard.writeText(url);
      alert('링크를 복사했어요');
    } catch (_) {}
  };

  if (loading && !post) return <LoadingState />;
  if (!post) return <NotFoundState onBack={() => navigate(-1)} />;

  const author = post.author || {};
  const reaction = state[post.id] || {};
  const liked = !!reaction.liked;
  const likeCount = reaction.likeCount ?? post.like_count ?? 0;
  const commentCount = post.comment_count ?? comments.length;

  const goAuthor = () => navigate(`/user/${author.id || post.author_id}`);
  const goPlace = () => post.place_id && navigate(`/place/${post.place_id}`);
  const handleLike = () => {
    setLikeAnim((prev) => ({ phase: liked ? 'unlike' : 'like', key: (prev?.key || 0) + 1 }));
    toggleLike(post.id);
  };
  const focusComment = () => document.getElementById('comment-input')?.focus();

  // 반응 줄 — 내용 바로 아래에 붙는다 (사진/글 상세 공용)
  const reactions = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginTop: 8 }}>
      <ReactionButton
        active={liked}
        icon={
          <LikeHeart
            liked={liked}
            anim={likeAnim}
            size={19}
            colorOff={LJ.textSecondary}
            colorOn={LJ.key}
          />
        }
        count={likeCount}
        onClick={handleLike}
        ariaLabel={liked ? '좋아요 취소' : '좋아요'}
      />
      <ReactionButton
        active={false}
        icon={<IconMessageCircle size={19} stroke={2} />}
        count={commentCount}
        onClick={focusComment}
        ariaLabel="댓글 쓰기"
      />
    </div>
  );

  const handleSubmitComment = async ({ body, parent_id, files = [], previewUrls = [] }) => {
    const hasPhotos = Array.isArray(files) && files.length > 0;
    if (hasPhotos && !user) {
      alert('로그인 후 사진을 올릴 수 있어요.');
      return;
    }
    // 내 댓글도 가입 계정 이름이 아니라 프로필에서 설정한 이름/사진으로 표시
    const myNickname =
      (typeof user?.username === 'string' && user.username.trim()) ||
      user?.email?.split('@')[0] ||
      '나';
    const myAvatar =
      user?.profileImage && user.profileImage !== 'default' ? user.profileImage : null;

    const optimistic = {
      id: `temp-${Date.now()}`,
      post_id: post.id,
      parent_id,
      author_id: user?.id || 'guest',
      author: {
        id: user?.id || 'guest',
        nickname: myNickname,
        avatar_url: myAvatar,
      },
      body,
      images: hasPhotos ? previewUrls : [],
      like_count: 0,
      created_at: new Date().toISOString(),
    };
    addCommentLocal(optimistic);
    setReplyingTo(null);

    if (!user) return; // 비로그인은 낙관적 표시만
    try {
      // 댓글 사진은 Storage 에만 올리고 post_comments.images 에 URL 저장 — posts 행을 만들지 않아
      // 작성자의 게시물/사진 카운트에 잡히지 않는다.
      const images = hasPhotos ? await uploadCommentImages(files, user.id) : [];
      const row = {
        post_id: post.id,
        parent_comment_id: parent_id,
        user_id: user.id,
        username: optimistic.author.nickname,
        avatar_url: optimistic.author.avatar_url,
        content: body || '',
      };
      if (images.length) row.images = images;
      const { error } = await supabase.from('post_comments').insert(row);
      if (error) throw error;
    } catch (err) {
      // 글 댓글은 실패해도 UI 유지(기존 동작). 사진 댓글은 올라가지 않았으니 되돌리고 알린다.
      if (hasPhotos) {
        removeCommentLocal(optimistic.id);
        logger.warn('사진 댓글 등록 실패:', err?.message || err);
        alert('사진 댓글을 올리지 못했어요. 잠시 후 다시 시도해 주세요.');
      }
    }
  };

  const handleEditComment = async (comment, nextBody) => {
    const body = (nextBody || '').trim();
    const hasImages = Array.isArray(comment.images) && comment.images.length > 0;
    if ((!body && !hasImages) || body === comment.body) return;
    updateCommentLocal(comment.id, body); // 낙관적
    if (!user) return;
    try {
      await supabase
        .from('post_comments')
        .update({ content: body })
        .eq('id', comment.id)
        .eq('user_id', user.id);
    } catch (_) {
      // 실패해도 UI 유지
    }
  };

  const handleDeleteComment = async (comment) => {
    if (!window.confirm('이 댓글을 삭제할까요?')) return;
    removeCommentLocal(comment.id); // 낙관적
    if (!user) return;
    try {
      await supabase
        .from('post_comments')
        .delete()
        .eq('id', comment.id)
        .eq('user_id', user.id);
    } catch (_) {
      // 실패해도 UI 유지
    }
  };

  return (
    <div
      style={{
        background: '#fff',
        minHeight: '100vh',
        fontFamily: LJ.fontStack,
        color: LJ.textPrimary,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* 헤더: [back] (중앙 제목) [dots] */}
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 30,
          background: '#fff',
          borderBottom: `1px solid ${LJ.borderLight}`,
        }}
      >
        <div
          style={{
            position: 'relative',
            height: 56,
            display: 'flex',
            alignItems: 'center',
            padding: '0 12px',
          }}
        >
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="뒤로"
            style={{
              width: 32,
              height: 32,
              padding: 0,
              background: 'transparent',
              border: 'none',
              borderRadius: 8,
              cursor: 'pointer',
              color: LJ.textPrimary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <IconArrowLeft size={18} stroke={2} />
          </button>
          <span
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              transform: 'translate(-50%, -50%)',
              fontSize: 14,
              fontWeight: 600,
              color: LJ.textPrimary,
              lineHeight: 1,
              pointerEvents: 'none',
            }}
          >
            게시물
          </span>
          <div style={{ marginLeft: 'auto' }}>
            <MoreMenuDropdown
              postId={post.id}
              size={20}
              isAuthor={isAuthor}
              onShare={handleShare}
              onReport={() => setShowReport(true)}
              onEdit={handleEdit}
              onDelete={handleDelete}
            />
          </div>
        </div>
      </header>

      {/* 게시물 영역 */}
      {post.is_text_post ? (
        <TextPostBody
          post={post}
          author={author}
          onAuthor={goAuthor}
          onPlace={goPlace}
          follow={
            !isAuthor && canFollow ? (
              <FollowButton following={isFollowing} pending={followPending} onClick={toggleFollow} />
            ) : null
          }
          reactions={reactions}
        />
      ) : (
      <article style={{ padding: '16px 18px 8px' }}>
        {/* 사진 갤러리 (개수별 적응형 레이아웃) */}
        <div style={{ position: 'relative' }}>
          <PostPhotoGallery
            media={post.media && post.media.length > 0 ? post.media : undefined}
            photos={post.photos && post.photos.length > 0 ? post.photos : [post.photo_url].filter(Boolean)}
            onPhotoClick={(i) => {
              // i는 통합 미디어 인덱스 → 사진 뷰어는 사진만 받으므로 사진 인덱스로 환산
              const mediaArr =
                post.media && post.media.length > 0
                  ? post.media
                  : (post.photos && post.photos.length > 0 ? post.photos : [post.photo_url].filter(Boolean)).map((url) => ({ type: 'image', url }));
              const photosOnly = mediaArr.filter((m) => m.type !== 'video').map((m) => m.url);
              const clickedUrl = mediaArr[i]?.url;
              const startIndex = Math.max(0, photosOnly.indexOf(clickedUrl));
              if (photosOnly.length === 0) return;
              navigate(`/photo/${post.id}`, { state: { photos: photosOnly, startIndex } });
            }}
            onShowAll={() => {
              const photosOnly = post.photos && post.photos.length > 0 ? post.photos : [post.photo_url].filter(Boolean);
              if (photosOnly.length === 0) return;
              navigate(`/photo/${post.id}`, { state: { photos: photosOnly, startIndex: 5 } });
            }}
          />
        </div>

        {/* 위치명 (좌) + 기온 (우) */}
        {(post.place_name || post.weather || post.weatherSnapshot) && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              margin: '14px 0 8px',
            }}
          >
            {post.place_name ? (
              <button
                type="button"
                onClick={goPlace}
                style={{
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  cursor: post.place_id ? 'pointer' : 'default',
                  fontFamily: LJ.fontStack,
                  fontSize: 15,
                  fontWeight: 600,
                  color: LJ.textPrimary,
                  letterSpacing: -0.3,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  textAlign: 'left',
                  minWidth: 0,
                  flex: '1 1 auto',
                }}
              >
                <IconMapPin size={15} stroke={2} color={LJ.key} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {post.place_name}
                </span>
              </button>
            ) : (
              <span />
            )}
            <DetailWeatherInlineChip weather={post.weather || post.weatherSnapshot} />
          </div>
        )}

        {/* 작성자 + 팔로우 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 12,
            marginTop: 14,
          }}
        >
          <button
            type="button"
            onClick={goAuthor}
            aria-label={`${author.nickname || '작성자'} 프로필`}
            style={{
              width: 32,
              height: 32,
              minWidth: 32,
              minHeight: 32,
              flexShrink: 0,
              aspectRatio: '1 / 1',
              borderRadius: '50%',
              background: LJ.key,
              border: 'none',
              cursor: 'pointer',
              color: '#fff',
              fontWeight: 700,
              fontSize: 13,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
              padding: 0,
            }}
          >
            {author.avatar_url ? (
              <img
                src={author.avatar_url}
                alt=""
                referrerPolicy="no-referrer"
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  display: 'block',
                }}
                onError={(e) => {
                  e.currentTarget.style.display = 'none';
                }}
              />
            ) : (
              (author.nickname || '?').slice(0, 1)
            )}
          </button>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={goAuthor}
                style={{
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  fontSize: 13,
                  fontWeight: 600,
                  color: LJ.textPrimary,
                  fontFamily: LJ.fontStack,
                }}
              >
                {author.nickname || '작성자'}
              </button>
            </div>
          </div>
          {!isAuthor && canFollow && (
            <FollowButton
              following={isFollowing}
              pending={followPending}
              onClick={toggleFollow}
            />
          )}
        </div>

        {/* 선택한 상황 태그 — 프로필 바로 아래 */}
        {Array.isArray(post.tags) && post.tags.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
            {post.tags.map((t) => (
              <span
                key={t}
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: LJ.keyTextDark,
                  background: LJ.keyBgLight,
                  padding: '4px 9px',
                  borderRadius: 999,
                  lineHeight: 1,
                }}
              >
                {typeof t === 'string' ? t.replace(/^#+/, '') : t}
              </span>
            ))}
          </div>
        )}

        {/* 제목 */}
        {post.title && (
          <h2
            style={{
              margin: '14px 0 0',
              fontSize: 15.5,
              fontWeight: 700,
              lineHeight: 1.4,
              letterSpacing: -0.3,
              color: LJ.textPrimary,
              wordBreak: 'break-word',
            }}
          >
            {post.title}
          </h2>
        )}

        {/* 본문 */}
        {post.body && (
          <p style={{ marginTop: 8, fontSize: 13, lineHeight: 1.6, color: LJ.textPrimary }}>
            {post.body}
          </p>
        )}

        {reactions}
      </article>
      )}

      {/* 댓글 영역 (흰 배경) */}
      <section style={{ background: '#fff', flex: 1, borderTop: `1px solid ${LJ.borderLight}` }}>
        <div
          style={{
            padding: '12px 18px 4px',
            fontSize: 12.5,
            fontWeight: 600,
            color: LJ.textPrimary,
          }}
        >
          댓글 {commentCount}
        </div>
        <CommentList
          comments={comments}
          postAuthorId={author.id || post.author_id}
          currentUserId={user?.id}
          onReply={setReplyingTo}
          onEditComment={handleEditComment}
          onDeleteComment={handleDeleteComment}
        />
      </section>

      {/* 고정 하단 입력 */}
      <CommentInput
        replyingTo={replyingTo}
        onCancelReply={() => setReplyingTo(null)}
        onSubmit={handleSubmitComment}
      />

      {showReport && (
        <ReportModal postId={post.id} onClose={() => setShowReport(false)} />
      )}
    </div>
  );
}

/**
 * 글 게시물 상세 — 홈 피드 글 카드와 같은 구조.
 * 작성자 한 줄(장소·시간·카테고리) → 제목 → 본문(전체) → #태그 → 반응.
 */
function TextPostBody({ post, author, onAuthor, onPlace, follow, reactions }) {
  const tags = Array.isArray(post.tags) ? post.tags : [];
  const ago = formatRelative(post.created_at);
  return (
    <article style={{ padding: '14px 18px 8px' }}>
      <AuthorMetaRow
        author={author}
        onAuthor={onAuthor}
        category={post.category_raw || (post.category ? categoryLabel(post.category) : '')}
        place={post.place_name || postRegionLabel(post) || ''}
        onPlace={post.place_id ? onPlace : undefined}
        time={ago && ago !== '방금' ? `${ago} 전` : ago}
        trailing={follow}
        style={{ marginBottom: 10 }}
      />

      {post.title && (
        <h2
          style={{
            margin: 0,
            fontSize: 15.5,
            fontWeight: 700,
            lineHeight: 1.4,
            letterSpacing: -0.3,
            color: LJ.textPrimary,
            wordBreak: 'break-word',
          }}
        >
          {post.title}
        </h2>
      )}

      {post.body && (
        <p
          style={{
            margin: post.title ? '8px 0 0' : 0,
            fontSize: 13,
            lineHeight: 1.6,
            color: LJ.textPrimary,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {post.body}
        </p>
      )}

      {tags.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '2px 8px',
            marginTop: 8,
            fontSize: 12.5,
            fontWeight: 600,
            color: LJ.textSecondary,
          }}
        >
          {tags.map((t) => (
            <span key={t}>#{typeof t === 'string' ? t.replace(/^#+/, '') : t}</span>
          ))}
        </div>
      )}

      {reactions}
    </article>
  );
}

function DetailWeatherInlineChip({ weather }) {
  const display = pickWeatherDisplay(weather);
  if (!display) return null;
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: 0,
        fontFamily: LJ.fontStack,
        fontSize: 12,
        color: LJ.textSecondary,
        flexShrink: 0,
        whiteSpace: 'nowrap',
      }}
    >
      {display.icon && (
        <WeatherIcon icon={display.icon} condition={display.condition} size={14} />
      )}
      {display.temperature && (
        <span
          style={{
            color: LJ.textPrimary,
            fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {display.temperature}
        </span>
      )}
      {display.condition && (
        <span style={{ color: LJ.textSecondary, fontWeight: 500 }}>{display.condition}</span>
      )}
    </span>
  );
}

function FollowButton({ following, pending, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={pending}
      style={{
        opacity: pending ? 0.6 : 1,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 28,
        padding: '0 11px',
        borderRadius: 6,
        border: following ? `1px solid ${LJ.borderLight}` : 'none',
        background: following ? '#fff' : LJ.key,
        color: following ? LJ.textSecondary : '#fff',
        fontFamily: LJ.fontStack,
        fontSize: 12,
        fontWeight: 600,
        lineHeight: 1,
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      {following ? '팔로잉' : '팔로우'}
    </button>
  );
}

function LoadingState() {
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontFamily: LJ.fontStack,
        color: LJ.textSecondary,
        fontSize: 13,
      }}
    >
      게시물을 불러오는 중...
    </div>
  );
}

function NotFoundState({ onBack }) {
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        fontFamily: LJ.fontStack,
        padding: 24,
      }}
    >
      <p style={{ color: LJ.textPrimary, fontSize: 15, fontWeight: 600 }}>
        게시물을 찾을 수 없어요
      </p>
      <button
        type="button"
        onClick={onBack}
        style={{
          padding: '10px 18px',
          background: LJ.key,
          color: '#fff',
          border: 'none',
          borderRadius: 10,
          fontSize: 13,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        돌아가기
      </button>
    </div>
  );
}

export default PostDetailScreen;
