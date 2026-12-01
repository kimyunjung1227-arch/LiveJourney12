import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  IconX,
  IconMapPin,
  IconLoader2,
  IconHash,
  IconSearch,
  IconMap2,
  IconCurrentLocation,
} from '@tabler/icons-react';
import { LJ, LJ_CATEGORIES } from '../components/lj/tokens';
import { useUpload } from '../hooks/useUpload';
import { useAuth } from '../contexts/AuthContext';
import { autoCategorize } from '../utils/autoCategorize';
import { reverseGeocodeToPlaceDetail, extractRegionFromAddress } from '../utils/locationFromGeocode';
import { searchPlacesKakao } from '../utils/kakaoPlacesGeocode';
import LocationMapPicker from '../components/lj/LocationMapPicker';
import { logger } from '../utils/logger';
import { supabase } from '../utils/supabaseClient';
import { updatePostSupabase } from '../api/postsSupabase';
import { normalizePostRow } from '../hooks/ljPostsMapping';

const TITLE_MAX = 60;
const BODY_MAX = 2000;
const TAG_MAX = 5;
const TAG_LEN_MAX = 15;

// 위치 보조 버튼 (현재 위치 · 지도에서 선택) — 같은 폭으로 나란히
const locOptionBtn = {
  flex: 1,
  minHeight: 0,
  height: 38,
  padding: '0 12px',
  borderRadius: 999,
  border: `1px solid ${LJ.borderLight}`,
  background: '#fff',
  color: LJ.textSecondary,
  fontFamily: LJ.fontStack,
  fontSize: 13,
  fontWeight: 600,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 5,
  cursor: 'pointer',
};

/**
 * 글 게시물 작성 (라우트: /write).
 * 사진 없이 제목 + 본문으로 "지금 거기" 소식·질문을 올린다.
 *  - 제목·본문 필수, 카테고리·위치·#태그는 선택
 *  - 카테고리를 안 고르면 제목/본문으로 자동 분류
 *  - 위치는 "현재 위치 추가"를 눌렀을 때만 측정 (진입 시 권한 팝업을 띄우지 않음)
 * 저장은 posts 테이블 그대로 — exif_data.post_type='text' 로 구분해 피드에서 글 카드로 노출.
 */
function WritePostScreen() {
  const navigate = useNavigate();
  const { isAuthenticated, user } = useAuth();
  const [searchParams] = useSearchParams();
  // /write?edit=<id> — 기존 글 게시물 수정
  const editId = searchParams.get('edit');
  const isEdit = !!editId;
  const [saving, setSaving] = useState(false);
  const { isUploading, upload } = useUpload();

  const [category, setCategory] = useState(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [tags, setTags] = useState([]);
  const [tagInput, setTagInput] = useState('');
  const [loc, setLoc] = useState(null); // { lat, lng, placeName, region }
  const [locLoading, setLocLoading] = useState(false);
  const [locError, setLocError] = useState('');
  // 장소 검색 (카카오 키워드) · 지도에서 직접 선택
  const [locQuery, setLocQuery] = useState('');
  const [locResults, setLocResults] = useState([]);
  const [locSearching, setLocSearching] = useState(false);
  const [mapPickerOpen, setMapPickerOpen] = useState(false);
  const bodyRef = useRef(null);
  // 위치 검색을 처음 입력할 때 한 번만 화면을 내려 결과가 보이게 한다 (이후엔 사용자 조작에 맡김)
  const locSectionRef = useRef(null);
  const locAutoScrolledRef = useRef(false);

  // 수정 모드 — 기존 글 불러와 폼 채우기
  useEffect(() => {
    if (!isEdit || !isAuthenticated) return undefined;
    let cancelled = false;
    (async () => {
      const { data: row, error } = await supabase.from('posts').select('*').eq('id', editId).maybeSingle();
      if (cancelled) return;
      if (error || !row || (user?.id && String(row.user_id) !== String(user.id))) {
        alert('수정할 수 없는 게시물이에요.');
        navigate(-1);
        return;
      }
      const p = normalizePostRow(row);
      setTitle(p.title || '');
      setBody(p.body || '');
      setTags(p.tags || []);
      const cat = LJ_CATEGORIES.find((c) => c.id === p.category);
      setCategory(cat ? cat.id : null);
      if (p.place_name) setLoc({ lat: null, lng: null, placeName: p.place_name, region: p.region || '' });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId, isAuthenticated]);

  // 비로그인 진입 — 로그인으로 유도
  useEffect(() => {
    if (isAuthenticated) return;
    const ok = window.confirm('글쓰기는 로그인 후 사용할 수 있어요.\n지금 로그인할까요?');
    if (ok) navigate('/start', { replace: true, state: { from: '/write' } });
    else navigate(-1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 본문 높이 자동 확장
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(160, el.scrollHeight)}px`;
  }, [body]);

  const busy = isUploading || saving;
  const canSubmit = title.trim().length > 0 && body.trim().length > 0 && !busy;
  const dirty = !!(title.trim() || body.trim() || tags.length);

  const close = () => {
    if (dirty && !window.confirm('작성 중인 글이 사라져요. 나갈까요?')) return;
    navigate(-1);
  };

  const commitTag = (raw) => {
    const t = String(raw || '')
      .replace(/^#+/, '')
      .replace(/[\s,#]+/g, '')
      .slice(0, TAG_LEN_MAX);
    if (!t) return;
    setTags((prev) => (prev.includes(t) || prev.length >= TAG_MAX ? prev : [...prev, t]));
  };

  const onTagKeyDown = (e) => {
    // 한글 조합 중 Enter 는 무시 (마지막 글자 중복 방지)
    if (e.nativeEvent?.isComposing) return;
    if (e.key === 'Enter' || e.key === ',' || e.key === ' ') {
      e.preventDefault();
      commitTag(tagInput);
      setTagInput('');
    } else if (e.key === 'Backspace' && !tagInput && tags.length) {
      setTags((prev) => prev.slice(0, -1));
    }
  };

  const addCurrentLocation = () => {
    if (locLoading) return;
    if (!navigator.geolocation) {
      setLocError('이 기기에서는 위치를 가져올 수 없어요');
      return;
    }
    setLocError('');
    setLocLoading(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        try {
          const detail = await reverseGeocodeToPlaceDetail(lat, lng);
          const placeName = detail?.name || detail?.region || '';
          if (!placeName) {
            setLocError('위치 이름을 찾지 못했어요');
            return;
          }
          setLoc({ lat, lng, placeName, region: detail?.region || '' });
        } catch (_) {
          setLocError('위치 이름을 찾지 못했어요');
        } finally {
          setLocLoading(false);
        }
      },
      () => {
        setLocLoading(false);
        setLocError('위치 권한을 허용하면 추가할 수 있어요');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  };

  // 장소 검색 — 입력 디바운스
  useEffect(() => {
    const q = locQuery.trim();
    if (q.length < 2) {
      setLocResults([]);
      setLocSearching(false);
      return undefined;
    }
    let cancelled = false;
    setLocSearching(true);
    const t = window.setTimeout(async () => {
      try {
        const list = await searchPlacesKakao(q, 8);
        if (!cancelled) setLocResults(Array.isArray(list) ? list : []);
      } catch (_) {
        if (!cancelled) setLocResults([]);
      } finally {
        if (!cancelled) setLocSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [locQuery]);

  useEffect(() => {
    if (locAutoScrolledRef.current || !locQuery.trim()) return;
    locAutoScrolledRef.current = true;
    // 모바일 키보드가 올라오는 시간을 조금 기다린 뒤 이동
    window.setTimeout(() => {
      locSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 250);
  }, [locQuery]);

  const selectLocResult = (r) => {
    const lat = parseFloat(r.y);
    const lng = parseFloat(r.x);
    const placeName = r.place_name || r.address_name || '';
    if (!placeName) return;
    setLoc({
      lat: Number.isFinite(lat) ? lat : null,
      lng: Number.isFinite(lng) ? lng : null,
      placeName,
      region: extractRegionFromAddress(r.road_address_name || r.address_name || ''),
    });
    setLocQuery('');
    setLocResults([]);
    setLocError('');
  };

  // 지도 시트에서 고른 위치 확정
  const applyPickedLocation = ({ lat, lng, placeName, region }) => {
    const name = String(placeName || '').trim() || String(region || '').trim();
    if (!name) return;
    setLoc({ lat, lng, placeName: name, region: String(region || '').trim() });
    setMapPickerOpen(false);
    setLocQuery('');
    setLocResults([]);
    setLocError('');
  };

  // 지도 시트의 "현재 위치" 버튼
  const getCurrentFix = () =>
    new Promise((resolve) => {
      if (!navigator.geolocation) {
        resolve(null);
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
      );
    });

  const handleSubmit = async () => {
    if (!canSubmit) return;
    // 입력창에 남아 있는 태그도 함께 반영
    const finalTags = [...tags];
    const pending = tagInput.replace(/^#+/, '').replace(/[\s,#]+/g, '').slice(0, TAG_LEN_MAX);
    if (pending && !finalTags.includes(pending) && finalTags.length < TAG_MAX) finalTags.push(pending);

    const finalCategory =
      category ||
      autoCategorize({
        title: `${title} ${finalTags.join(' ')}`,
        body,
        placeName: loc?.placeName,
        region: loc?.region,
        capturedAt: new Date().toISOString(),
      });
    if (isEdit) {
      setSaving(true);
      try {
        const res = await updatePostSupabase(String(editId), {
          title: title.trim(),
          content: body.trim(),
          tags: finalTags,
          place_name: loc?.placeName || null,
          location: loc?.placeName || null,
          region: loc?.region || null,
        });
        if (!res?.success) throw new Error('수정하지 못했어요. 잠시 후 다시 시도해 주세요.');
        // 카테고리는 updatePostSupabase 가 다루지 않아 직접 반영
        const catLabel = LJ_CATEGORIES.find((c) => c.id === finalCategory)?.label || finalCategory;
        await supabase.from('posts').update({ category: finalCategory, category_name: catLabel }).eq('id', editId);
        navigate(`/post/${encodeURIComponent(String(editId))}`, { replace: true });
      } catch (err) {
        logger.error('글 게시물 수정 실패:', err);
        alert(err?.message || '수정하지 못했어요.');
      } finally {
        setSaving(false);
      }
      return;
    }
    try {
      const postId = await upload({
        postType: 'text',
        title: title.trim(),
        body: body.trim(),
        tags: finalTags,
        category: finalCategory,
        takenAt: new Date(),
        lat: loc?.lat ?? null,
        lng: loc?.lng ?? null,
        placeName: loc?.placeName || null,
        region: loc?.region || null,
        source: 'write',
        mode: 'text',
      });
      navigate(`/post/${encodeURIComponent(String(postId))}`, { replace: true });
    } catch (err) {
      logger.error('글 게시물 등록 실패:', err);
      alert(err?.message || '등록하지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
  };

  return (
    <div
      style={{
        background: '#fff',
        minHeight: '100dvh',
        fontFamily: LJ.fontStack,
        color: LJ.textPrimary,
        paddingBottom: 40,
      }}
    >
      {/* 헤더: 닫기 | 글쓰기 | 등록 */}
      <header
        style={{
          height: 56,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 10px 0 6px',
          position: 'sticky',
          top: 0,
          background: '#fff',
          zIndex: 10,
          borderBottom: `1px solid ${LJ.borderLight}`,
        }}
      >
        <button
          type="button"
          onClick={close}
          aria-label="닫기"
          style={{
            width: 44,
            height: 44,
            border: 'none',
            background: 'transparent',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            color: LJ.textPrimary,
          }}
        >
          <IconX size={22} stroke={2} />
        </button>
        <span style={{ fontSize: 16, fontWeight: 700 }}>{isEdit ? '글 수정' : '글쓰기'}</span>
        <button
          type="button"
          onClick={handleSubmit}
          disabled={!canSubmit}
          style={{
            minHeight: 0,
            height: 34,
            padding: '0 16px',
            borderRadius: 999,
            border: 'none',
            background: canSubmit ? LJ.key : LJ.bgSurface,
            color: canSubmit ? '#fff' : LJ.textTertiary,
            fontFamily: LJ.fontStack,
            fontSize: 14,
            fontWeight: 700,
            cursor: canSubmit ? 'pointer' : 'default',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
          }}
        >
          {busy && <IconLoader2 size={15} className="animate-spin" />}
          {busy ? (isEdit ? '저장 중' : '등록 중') : isEdit ? '저장' : '등록'}
        </button>
      </header>

      <div style={{ padding: '16px 18px 0' }}>
        {/* 카테고리 (선택) */}
        <div style={{ fontSize: 13, fontWeight: 600, color: LJ.textSecondary, marginBottom: 8 }}>
          카테고리 <span style={{ fontWeight: 500, color: LJ.textTertiary }}>(선택 안 하면 자동 분류)</span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {LJ_CATEGORIES.map((c) => {
            const active = category === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setCategory(active ? null : c.id)}
                style={{
                  minHeight: 0,
                  height: 32,
                  padding: '0 12px',
                  borderRadius: 999,
                  border: `1px solid ${active ? LJ.key : LJ.borderLight}`,
                  background: active ? LJ.keyBgLight : '#fff',
                  color: active ? LJ.keyTextDark : LJ.textSecondary,
                  fontFamily: LJ.fontStack,
                  fontSize: 13,
                  fontWeight: active ? 700 : 500,
                  cursor: 'pointer',
                }}
              >
                {c.label}
              </button>
            );
          })}
        </div>

        {/* 제목 */}
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value.slice(0, TITLE_MAX))}
          placeholder="제목을 입력하세요"
          maxLength={TITLE_MAX}
          style={{
            display: 'block',
            width: '100%',
            marginTop: 22,
            padding: '6px 0 12px',
            border: 'none',
            borderBottom: `1px solid ${LJ.borderLight}`,
            outline: 'none',
            fontFamily: LJ.fontStack,
            fontSize: 18,
            fontWeight: 700,
            color: LJ.textPrimary,
            background: 'transparent',
            boxSizing: 'border-box',
          }}
        />

        {/* 본문 */}
        <textarea
          ref={bodyRef}
          value={body}
          onChange={(e) => setBody(e.target.value.slice(0, BODY_MAX))}
          placeholder={'지금 그곳 상황을 알려주거나 궁금한 걸 물어보세요.\n예) 성수동 ○○ 웨이팅 지금 30분 정도예요'}
          maxLength={BODY_MAX}
          style={{
            display: 'block',
            width: '100%',
            minHeight: 160,
            marginTop: 14,
            padding: 0,
            border: 'none',
            outline: 'none',
            resize: 'none',
            fontFamily: LJ.fontStack,
            fontSize: 15,
            lineHeight: 1.6,
            color: LJ.textPrimary,
            background: 'transparent',
            boxSizing: 'border-box',
            overflow: 'hidden',
          }}
        />
        <div style={{ textAlign: 'right', fontSize: 11.5, color: LJ.textTertiary, marginTop: 4 }}>
          {body.length}/{BODY_MAX}
        </div>

        {/* #태그 */}
        <div
          style={{
            marginTop: 16,
            padding: '10px 12px',
            borderRadius: 12,
            background: LJ.bgSurface,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <IconHash size={16} stroke={2} color={LJ.textSecondary} />
          {tags.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTags((prev) => prev.filter((x) => x !== t))}
              aria-label={`${t} 태그 삭제`}
              style={{
                minHeight: 0,
                height: 26,
                padding: '0 8px',
                borderRadius: 999,
                border: 'none',
                background: '#fff',
                color: LJ.textPrimary,
                fontFamily: LJ.fontStack,
                fontSize: 13,
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                cursor: 'pointer',
              }}
            >
              #{t}
              <IconX size={12} stroke={2.2} color={LJ.textTertiary} />
            </button>
          ))}
          {tags.length < TAG_MAX && (
            <input
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={onTagKeyDown}
              onBlur={() => {
                commitTag(tagInput);
                setTagInput('');
              }}
              placeholder={tags.length ? '' : '태그 입력 후 엔터 (최대 5개)'}
              style={{
                flex: '1 1 120px',
                minWidth: 80,
                border: 'none',
                outline: 'none',
                background: 'transparent',
                fontFamily: LJ.fontStack,
                fontSize: 13.5,
                color: LJ.textPrimary,
                padding: '4px 0',
              }}
            />
          )}
        </div>

        {/* 위치 (선택) */}
        <div ref={locSectionRef} style={{ marginTop: 12, scrollMarginTop: 68 }}>
          {loc ? (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                maxWidth: '100%',
                padding: '7px 8px 7px 12px',
                borderRadius: 999,
                background: LJ.keyBgLight,
                color: LJ.keyTextDark,
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              <IconMapPin size={15} stroke={2} style={{ flexShrink: 0 }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {loc.placeName}
              </span>
              <button
                type="button"
                onClick={() => setLoc(null)}
                aria-label="위치 삭제"
                style={{
                  minWidth: 0,
                  minHeight: 0,
                  width: 20,
                  height: 20,
                  borderRadius: '50%',
                  border: 'none',
                  background: 'transparent',
                  color: LJ.keyTextDark,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  padding: 0,
                  flexShrink: 0,
                }}
              >
                <IconX size={14} stroke={2.2} />
              </button>
            </div>
          ) : (
            <div>
              {/* 장소 검색 */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  height: 40,
                  padding: '0 12px',
                  borderRadius: 10,
                  border: `1px solid ${LJ.borderLight}`,
                  background: LJ.bgSurface,
                }}
              >
                <IconSearch size={16} stroke={2} color={LJ.textTertiary} style={{ flexShrink: 0 }} />
                <input
                  type="text"
                  value={locQuery}
                  onChange={(e) => setLocQuery(e.target.value)}
                  placeholder="장소 검색 (예: 성수동 카페)"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    fontFamily: LJ.fontStack,
                    fontSize: 13.5,
                    color: LJ.textPrimary,
                  }}
                />
                {locQuery && (
                  <button
                    type="button"
                    onClick={() => setLocQuery('')}
                    aria-label="검색어 지우기"
                    style={{
                      width: 20,
                      height: 20,
                      minWidth: 20,
                      minHeight: 20,
                      padding: 0,
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <IconX size={14} stroke={2} color={LJ.textTertiary} />
                  </button>
                )}
              </div>

              {/* 검색 결과 */}
              {locQuery.trim().length >= 2 && (
                <div
                  style={{
                    marginTop: 6,
                    border: `1px solid ${LJ.borderLight}`,
                    borderRadius: 10,
                    background: '#fff',
                    maxHeight: 260,
                    overflowY: 'auto',
                  }}
                >
                  {locSearching && locResults.length === 0 ? (
                    <div style={{ padding: 12, fontSize: 12.5, color: LJ.textTertiary }}>검색 중…</div>
                  ) : locResults.length === 0 ? (
                    <div style={{ padding: 12, fontSize: 12.5, color: LJ.textTertiary }}>
                      검색 결과가 없어요 — 지도에서 직접 골라 보세요
                    </div>
                  ) : (
                    locResults.map((r, i) => (
                      <button
                        key={r.id || `${r.x}|${r.y}|${r.place_name}`}
                        type="button"
                        onClick={() => selectLocResult(r)}
                        style={{
                          display: 'block',
                          width: '100%',
                          minHeight: 0,
                          textAlign: 'left',
                          background: 'transparent',
                          border: 'none',
                          borderTop: i === 0 ? 'none' : `1px solid ${LJ.borderLight}`,
                          padding: '10px 12px',
                          cursor: 'pointer',
                          fontFamily: LJ.fontStack,
                        }}
                      >
                        <div style={{ fontSize: 13.5, fontWeight: 600, color: LJ.textPrimary }}>
                          {r.place_name}
                        </div>
                        <div style={{ fontSize: 11.5, color: LJ.textSecondary, marginTop: 2 }}>
                          {r.road_address_name || r.address_name}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}

              {/* 현재 위치 · 지도에서 선택 */}
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <button
                  type="button"
                  onClick={addCurrentLocation}
                  disabled={locLoading}
                  style={{ ...locOptionBtn, cursor: locLoading ? 'default' : 'pointer' }}
                >
                  {locLoading ? (
                    <IconLoader2 size={15} className="animate-spin" />
                  ) : (
                    <IconCurrentLocation size={15} stroke={2} color={LJ.key} />
                  )}
                  {locLoading ? '위치 찾는 중' : '현재 위치'}
                </button>
                <button type="button" onClick={() => setMapPickerOpen(true)} style={locOptionBtn}>
                  <IconMap2 size={15} stroke={2} color={LJ.key} />
                  지도에서 선택
                </button>
              </div>
            </div>
          )}
          {locError && (
            <div style={{ marginTop: 6, fontSize: 12, color: LJ.error }}>{locError}</div>
          )}
        </div>

        <p style={{ marginTop: 22, fontSize: 12, lineHeight: 1.6, color: LJ.textTertiary }}>
          글 게시물도 사진처럼 올린 지 48시간 동안 피드에 노출돼요.
        </p>
      </div>

      {/* 지도에서 위치 선택 */}
      <LocationMapPicker
        open={mapPickerOpen}
        initial={loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng) ? loc : null}
        onClose={() => setMapPickerOpen(false)}
        onConfirm={applyPickedLocation}
        onRequestCurrentLocation={getCurrentFix}
      />
    </div>
  );
}

export default WritePostScreen;
