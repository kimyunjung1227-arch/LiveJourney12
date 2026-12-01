import { supabase } from '../utils/supabaseClient';
import { bakeExifOrientation } from '../utils/bakeExifOrientation';

const BUCKET = 'post-images';
const MAX_EDGE = 1600;
export const COMMENT_IMAGE_MAX = 4;

/** 긴 변을 MAX_EDGE 이하로 줄여 JPEG 로 재인코딩 (댓글 사진은 원본 화질까지 필요 없음) */
async function shrinkImage(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale >= 1 && /jpe?g/i.test(file.type) && file.size < 1.5 * 1024 * 1024) {
      bitmap.close?.();
      return file;
    }
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    return blob || file;
  } catch (_) {
    return file;
  }
}

/**
 * 댓글 사진 1장을 Storage 에 올리고 public URL 반환.
 * posts 행은 만들지 않는다 → 게시물/사진 카운트에 잡히지 않음.
 */
export async function uploadCommentImage(rawFile, userId) {
  const oriented = await bakeExifOrientation(rawFile);
  const file = await shrinkImage(oriented);
  const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}.jpg`;
  const path = `${userId}/comments/${filename}`;
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(path, file, { contentType: 'image/jpeg', upsert: false });
  if (error) throw error;
  const {
    data: { publicUrl },
  } = supabase.storage.from(BUCKET).getPublicUrl(path);
  return publicUrl;
}

export async function uploadCommentImages(files, userId) {
  const list = (files || []).slice(0, COMMENT_IMAGE_MAX);
  return Promise.all(list.map((f) => uploadCommentImage(f, userId)));
}
