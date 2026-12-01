import { useCallback, useState } from 'react';
import { supabase } from '../utils/supabaseClient';
import { useAuth } from '../contexts/AuthContext';
import { getWeatherByCoords } from '../api/weather';
import { logger } from '../utils/logger';
import { bakeExifOrientation } from '../utils/bakeExifOrientation';

const BUCKET = 'post-images';
const LJ_CATEGORY_LABEL = {
  nature: '개화·자연',
  weather: '날씨·체감',
  event: '이벤트·축제',
  crowd: '혼잡도·대기',
  sunset: '노을·야경',
  business: '영업·운영',
};

/** content-type 에서 코덱 등 파라미터를 떼어낸 기본 MIME (예: 'video/webm;codecs=vp9,opus' → 'video/webm') */
function baseMime(type) {
  return String(type || '').split(';')[0].trim().toLowerCase();
}

/** Blob/File에서 storage 경로 확장자 추론 */
function extOf(file) {
  const mime = baseMime(file?.type);
  if (!file) return 'jpg';
  if (mime.startsWith('video/')) {
    if (mime.includes('mp4')) return 'mp4';
    if (mime.includes('quicktime')) return 'mov';
    if (mime.includes('webm')) return 'webm';
    return 'mp4';
  }
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}

/**
 * 단일 파일을 Storage 에 업로드하고 public URL 반환.
 * 사진은 업로드 직전에 EXIF 방향을 픽셀에 반영해, 어디서 열어도 찍은 방향 그대로 보이게 한다.
 * (EXIF 는 이 시점 이전에 이미 추출돼 exif_data 로 따로 저장된다)
 */
async function uploadOneFile(rawFile, userId) {
  const file = await bakeExifOrientation(rawFile);
  const ext = extOf(file);
  const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
  const path = `${userId}/${filename}`;
  // 코덱 파라미터가 붙은 MIME 은 버킷의 allowed_mime_types 필터에 걸릴 수 있어 기본 MIME 만 사용.
  const stripped = baseMime(file?.type);
  const isVideoExt = ext === 'mp4' || ext === 'webm' || ext === 'mov';
  const contentType =
    (stripped.startsWith('video/') || stripped.startsWith('image/'))
      ? stripped
      : isVideoExt
        ? `video/${ext === 'mov' ? 'quicktime' : ext}`
        : 'image/jpeg';

  const { error: uploadError } = await supabase.storage
    .from(BUCKET)
    .upload(path, file, { contentType, upsert: false });
  if (uploadError) throw uploadError;

  const {
    data: { publicUrl },
  } = supabase.storage.from(BUCKET).getPublicUrl(path);
  return publicUrl;
}

/**
 * 업로드 훅 — 단일/다중 파일 묶음 업로드.
 *
 * 호출 형태 (둘 다 지원):
 *   upload({ file, ... })           // 단일
 *   upload({ files: File[], ... }) // 다중 (한 게시물에 캐러셀)
 *
 * 결과: 만들어진 단일 post id.
 */
export function useUpload() {
  const { user } = useAuth();
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState(null);

  const upload = useCallback(
    async ({
      file,
      files,
      category,
      title,
      body,
      tags,
      takenAt,
      lat,
      lng,
      placeName,
      region,
      source,
      mode,
      accuracy,
      exif,
      postType,
    }) => {
      if (!user) throw new Error('로그인이 필요해요');
      // 글 게시물은 사진 없이 제목+본문만 올린다
      const isTextPost = postType === 'text';
      const fileList = Array.isArray(files) && files.length > 0 ? files : file ? [file] : [];
      if (!isTextPost && fileList.length === 0) throw new Error('파일이 없어요');
      if (isTextPost && !(typeof title === 'string' && title.trim())) throw new Error('제목을 입력해 주세요');

      setIsUploading(true);
      setError(null);
      try {
        // 1) Storage 병렬 업로드 (한 게시물 묶음)
        const urls = isTextPost
          ? []
          : await Promise.all(fileList.map((f) => uploadOneFile(f, user.id)));
        const isVideo = (mode || '') === 'video';
        const imageUrls = isVideo ? [] : urls;
        const videoUrls = isVideo ? urls : [];

        // 2) posts insert
        const capturedIso =
          takenAt instanceof Date
            ? takenAt.toISOString()
            : typeof takenAt === 'string' && takenAt
              ? new Date(takenAt).toISOString()
              : new Date().toISOString();

        const categoryName = category ? LJ_CATEGORY_LABEL[category] || category : null;
        const hasCoords = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
        const cleanTitle = typeof title === 'string' && title.trim() ? title.trim() : null;
        // 사용자가 고른 상황 태그 — posts.tags(배열)에 저장 (# 접두사 없이 정규화)
        const cleanTags = Array.isArray(tags)
          ? Array.from(
              new Set(
                tags
                  .map((t) => (typeof t === 'string' ? t.replace(/^#+/, '').trim() : String(t || '').trim()))
                  .filter(Boolean)
              )
            )
          : [];
        const exifData = {
          taken_at: capturedIso,
          photoDate: capturedIso,
          // 제목은 posts 스키마 변경 없이 exif_data 에 저장 (홈 카드에서 노출)
          title: cleanTitle,
          // 'text' = 글 게시물 (피드에서 사진 없이 글 카드로 노출)
          post_type: isTextPost ? 'text' : 'media',
          lat: lat ?? null,
          lng: lng ?? null,
          map_pin: hasCoords ? { lat: Number(lat), lng: Number(lng) } : null,
          gps_accuracy_m: Number.isFinite(Number(accuracy)) ? Number(accuracy) : null,
          source,
          mode,
          uploaded_via: isTextPost ? 'lj-text-write-v1' : 'lj-camera-flow-v2',
          tags: exif && typeof exif === 'object' ? exif : null,
          photo_count: fileList.length,
        };

        const row = {
          user_id: user.id,
          content: body || '',
          tags: cleanTags,
          images: imageUrls,
          videos: videoUrls,
          location: placeName || null,
          place_name: placeName || null,
          region: region || null,
          category: category || null,
          category_name: categoryName,
          captured_at: capturedIso,
          is_in_app_camera: source === 'camera',
          exif_data: exifData,
          author_username:
            (typeof user?.username === 'string' && user.username.trim()) ||
            user.user_metadata?.nickname ||
            user.user_metadata?.name ||
            user.email?.split('@')[0] ||
            '익명',
          author_avatar_url:
            (typeof user?.profileImage === 'string' && user.profileImage !== 'default' && user.profileImage) ||
            user.user_metadata?.picture ||
            user.user_metadata?.avatar_url ||
            null,
          // 신규 RPC 가 photo_url 컬럼을 읽으므로 첫 컷을 대표로 세팅
          photo_url: imageUrls[0] || null,
          exif_taken_at: capturedIso,
        };

        const { data: inserted, error: insertError } = await supabase
          .from('posts')
          .insert(row)
          .select('id')
          .single();
        if (insertError) throw insertError;

        // weather 스냅샷은 best-effort
        if (hasCoords) {
          (async () => {
            try {
              const w = await getWeatherByCoords(Number(lat), Number(lng), { at: capturedIso });
              if (!w?.success || !w?.weather) return;
              const weatherSnapshot = {
                ...w.weather,
                observedAt: capturedIso,
                source: 'kma_ultra_ncst_coord',
                coord: { lat: Number(lat), lng: Number(lng) },
              };
              const { error: weatherErr } = await supabase
                .from('posts')
                .update({ weather: weatherSnapshot })
                .eq('id', inserted.id);
              if (weatherErr) {
                logger.warn('weather 업데이트 실패(무시):', weatherErr?.message || weatherErr);
              }
            } catch (e) {
              logger.warn('useUpload 날씨 스냅샷 실패:', e?.message || e);
            }
          })();
        }

        return inserted.id;
      } catch (e) {
        setError(e);
        throw e;
      } finally {
        setIsUploading(false);
      }
    },
    [user]
  );

  return { isUploading, error, upload };
}
