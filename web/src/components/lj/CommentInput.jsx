import React, { useState, useRef, useEffect } from 'react';
import { IconX, IconPhoto } from '@tabler/icons-react';
import { LJ } from './tokens';
import { COMMENT_IMAGE_MAX, isCommentPhotoTooOld } from '../../api/commentImages';

/**
 * 하단 고정 댓글 입력창.
 * - 기본 상태: 인풋만 (전송 버튼 없음)
 * - 사용자가 글자 입력 시작 → 우측에 [취소] [작성] 두 버튼 노출
 * - 답글 모드: 인풋 위에 "@닉네임에게 답글" + X 표시 (기존과 동일)
 */
export function CommentInput({ replyingTo, onCancelReply, onSubmit, disabled = false }) {
  const [value, setValue] = useState('');
  // 첨부 사진 — { file, url(미리보기 blob URL) }
  const [photos, setPhotos] = useState([]);
  const inputRef = useRef(null);
  const fileRef = useRef(null);

  const handlePickFiles = async (e) => {
    const all = Array.from(e.target.files || []).filter((f) => String(f.type || '').startsWith('image/'));
    e.target.value = '';
    if (!all.length) return;
    // 48시간 넘게 지난 사진은 뺀다 — 댓글도 "지금 현장" 정보만
    const oldFlags = await Promise.all(all.map((f) => isCommentPhotoTooOld(f)));
    const picked = all.filter((_, i) => !oldFlags[i]);
    const oldCount = all.length - picked.length;
    if (oldCount > 0) {
      alert(
        all.length === 1
          ? '찍은 지 48시간이 지난 사진은 댓글에 올릴 수 없어요.'
          : `찍은 지 48시간이 지난 사진 ${oldCount}장은 제외했어요.`,
      );
    }
    if (!picked.length) return;
    setPhotos((prev) => {
      const room = COMMENT_IMAGE_MAX - prev.length;
      const add = picked.slice(0, Math.max(0, room)).map((file) => ({ file, url: URL.createObjectURL(file) }));
      return [...prev, ...add];
    });
  };
  const removePhoto = (idx) => {
    setPhotos((prev) => prev.filter((_, i) => i !== idx));
  };

  useEffect(() => {
    if (replyingTo) inputRef.current?.focus();
  }, [replyingTo]);

  const hasContent = value.trim().length > 0 || photos.length > 0;

  const handleSubmit = (e) => {
    e?.preventDefault?.();
    const trimmed = value.trim();
    if (!trimmed && photos.length === 0) return;
    // 미리보기 blob URL 은 낙관적 표시에 그대로 쓰이므로 여기서 revoke 하지 않는다
    onSubmit?.({
      body: trimmed,
      parent_id: replyingTo?.id || null,
      files: photos.map((p) => p.file),
      previewUrls: photos.map((p) => p.url),
    });
    setValue('');
    setPhotos([]);
  };

  const handleCancel = () => {
    setValue('');
    photos.forEach((p) => URL.revokeObjectURL(p.url));
    setPhotos([]);
    onCancelReply?.();
    inputRef.current?.blur();
  };

  return (
    <div
      style={{
        position: 'sticky',
        bottom: 0,
        left: 0,
        right: 0,
        background: '#fff',
        borderTop: `1px solid ${LJ.borderLight}`,
        fontFamily: LJ.fontStack,
        boxShadow: '0 -2px 12px rgba(0,0,0,0.04)',
        zIndex: 10,
      }}
    >
      {replyingTo && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '8px 18px',
            background: LJ.keyBgLight,
            fontSize: 12,
            color: LJ.keyTextDark,
            fontWeight: 600,
          }}
        >
          <span>@{replyingTo.author?.nickname || '익명'}님에게 답글</span>
          <button
            type="button"
            onClick={onCancelReply}
            aria-label="답글 취소"
            style={{
              background: 'transparent',
              border: 'none',
              padding: 4,
              cursor: 'pointer',
              color: LJ.keyTextDark,
              display: 'inline-flex',
            }}
          >
            <IconX size={15} stroke={2} />
          </button>
        </div>
      )}
      {photos.length > 0 && (
        <div style={{ display: 'flex', gap: 8, padding: '10px 14px 0', overflowX: 'auto' }}>
          {photos.map((p, i) => (
            <div key={p.url} style={{ position: 'relative', flexShrink: 0 }}>
              <img
                src={p.url}
                alt=""
                style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 10, display: 'block' }}
              />
              <button
                type="button"
                onClick={() => removePhoto(i)}
                aria-label="사진 빼기"
                style={{
                  position: 'absolute',
                  top: 3,
                  right: 3,
                  width: 20,
                  height: 20,
                  minWidth: 20,
                  minHeight: 20,
                  padding: 0,
                  borderRadius: '50%',
                  border: 'none',
                  background: 'rgba(0,0,0,0.55)',
                  color: '#fff',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <IconX size={12} stroke={2.4} />
              </button>
            </div>
          ))}
        </div>
      )}
      <form
        onSubmit={handleSubmit}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 14px calc(10px + env(safe-area-inset-bottom))',
        }}
      >
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          onChange={handlePickFiles}
          style={{ display: 'none' }}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={disabled || photos.length >= COMMENT_IMAGE_MAX}
          aria-label="사진 첨부"
          style={{
            width: 36,
            height: 36,
            minWidth: 36,
            minHeight: 36,
            padding: 0,
            flexShrink: 0,
            borderRadius: '50%',
            border: 'none',
            background: 'transparent',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: photos.length >= COMMENT_IMAGE_MAX ? 'default' : 'pointer',
            opacity: photos.length >= COMMENT_IMAGE_MAX ? 0.4 : 1,
          }}
        >
          <IconPhoto size={22} stroke={1.8} color={photos.length ? LJ.key : LJ.textSecondary} />
        </button>
        <input
          id="comment-input"
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={replyingTo ? '답글 남기기' : '댓글 남기기'}
          disabled={disabled}
          style={{
            flex: 1,
            minHeight: 38,
            padding: '8px 14px',
            border: `1px solid ${LJ.borderLight}`,
            borderRadius: 999,
            background: LJ.bgSurface,
            fontFamily: LJ.fontStack,
            fontSize: 13,
            color: LJ.textPrimary,
            outline: 'none',
          }}
        />
        {hasContent && (
          <>
            <button
              type="button"
              onClick={handleCancel}
              style={{
                padding: '8px 12px',
                border: 'none',
                borderRadius: 999,
                background: 'transparent',
                color: LJ.textSecondary,
                fontFamily: LJ.fontStack,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              취소
            </button>
            <button
              type="submit"
              disabled={disabled}
              style={{
                padding: '8px 14px',
                border: 'none',
                borderRadius: 999,
                background: LJ.key,
                color: '#fff',
                fontFamily: LJ.fontStack,
                fontSize: 13,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              작성
            </button>
          </>
        )}
      </form>
    </div>
  );
}

export default CommentInput;
