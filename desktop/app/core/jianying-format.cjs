'use strict';

// Jianying interchange serializer. JSON field conventions are adapted from
// pyJianYingDraft (Gary Guan, aoguai), Apache-2.0, commit
// 69cee12ae3f7442416df16acdf368ae574764811. This independent JavaScript adapter
// preserves REIGNIX timing and never reads or changes a user's draft library.
// See ../resources/jianying-format/LICENSE and NOTICE.txt.
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');

const SEC = 1_000_000;
const MATERIAL_TYPES = (
  'ai_translates audio_balances audio_effects audio_fades audio_track_indexes audios beats canvases ' +
  'chromas color_curves digital_humans drafts effects flowers green_screens handwrites hsl images ' +
  'log_color_wheels loudnesses manual_deformations material_animations material_colors multi_language_refs ' +
  'placeholders plugin_effects primary_color_wheels realtime_denoises shapes smart_crops smart_relights ' +
  'sound_channel_mappings speeds stickers tail_leaders text_templates texts time_marks transitions ' +
  'video_effects video_trackings videos vocal_beautifys vocal_separations audio_pannings common_mask ' +
  'digital_human_model_dressing hsl_curves manual_beautys video_strokes video_radius video_shadows ' +
  'audio_pitch_shifts placeholder_infos'
).split(' ');

function number(value, fallback, label, min = 0, max = Number.MAX_SAFE_INTEGER / SEC) {
  const n = value === undefined ? fallback : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) {
    throw new Error(`${label}超出有效范围`);
  }
  return n;
}

function micros(value, label) {
  const result = Math.round(number(value, undefined, label) * SEC);
  if (!Number.isSafeInteger(result)) throw new Error(`${label}超出有效范围`);
  return result;
}

function absolute(value, label) {
  if (
    typeof value !== 'string' ||
    !value ||
    /[\u0000-\u001f]/.test(value) ||
    (!path.isAbsolute(value) && !path.win32.isAbsolute(value))
  ) {
    throw new Error(`${label}必须是本机完整路径`);
  }
  return value.replace(/\\/g, '/');
}

function clipSettings(y = 0) {
  return {
    alpha: 1,
    flip: { horizontal: false, vertical: false },
    rotation: 0,
    scale: { x: 1, y: 1 },
    transform: { x: 0, y }
  };
}

function baseSegment(id, materialId, start, duration) {
  return {
    id,
    material_id: materialId,
    target_timerange: { start, duration },
    source_timerange: null,
    render_timerange: { start: 0, duration: 0 },
    speed: 1,
    volume: 1,
    last_nonzero_volume: 1,
    reverse: false,
    visible: true,
    track_attribute: 0,
    track_render_index: 0,
    common_keyframes: [],
    keyframe_refs: [],
    extra_material_refs: [],
    enable_adjust: true,
    enable_adjust_mask: false,
    enable_color_correct_adjust: false,
    enable_color_curves: true,
    enable_color_match_adjust: false,
    enable_color_wheels: true,
    enable_hsl: false,
    enable_hsl_curves: true,
    enable_lut: true,
    enable_smart_color_adjust: false,
    enable_video_mask: true,
    cartoon: false,
    caption_info: null,
    color_correct_alg_result: '',
    desc: '',
    digital_human_template_group_id: '',
    group_id: '',
    intensifies_audio: false,
    is_loop: false,
    is_placeholder: false,
    lyric_keyframes: null,
    raw_segment_id: '',
    source: 'segmentsourcenormal',
    state: 0,
    template_id: '',
    template_scene: 'default',
    is_tone_modify: false,
    responsive_layout: {
      enable: false,
      horizontal_pos_layout: 0,
      size_layout: 0,
      target_follow: '',
      vertical_pos_layout: 0
    }
  };
}

function subtitleAppearance(raw, height) {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('字幕样式无效');
  const color = (value, fallback) => {
    const hex = value === undefined ? fallback : value;
    if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) throw new Error('字幕颜色无效');
    return hex.toUpperCase();
  };
  const px =
    number(raw.fontSize, 0, '字幕字号', 0, 240) || Math.max(18, Math.round(height * 0.035));
  const outline = number(raw.outlineWidth, 2, '字幕描边', 0, 8);
  const position = raw.position || 'bottom';
  if (!['top', 'center', 'bottom'].includes(position)) throw new Error('字幕位置无效');
  const margin = Math.max(18, Math.round(height * 0.04));
  const offset = Math.max(0, 1 - (margin * 2 + px) / height);
  return {
    // Jianying uses a font size relative to a 1080-line canvas. Font metrics
    // differ between editors; preserve relative size, color and placement.
    size: (px * 1080) / height / 6,
    color: color(raw.color, '#FFFFFF'),
    outlineColor: color(raw.outlineColor, '#000000'),
    outline: outline * 0.03,
    y: position === 'center' ? 0 : position === 'top' ? offset : -offset
  };
}

function textMaterial(id, text, appearance) {
  const size = appearance?.size ?? 7;
  const rgb = (hex) => [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
  const color = appearance?.color || '#FFFFFF';
  const outlineColor = appearance?.outlineColor || '#000000';
  const outline = appearance?.outline ?? 0.06;
  const fill = {
    alpha: 1,
    content: { render_type: 'solid', solid: { alpha: 1, color: rgb(color) } }
  };
  const stroke = { content: { solid: { alpha: 1, color: rgb(outlineColor) } }, width: outline };
  return {
    id,
    type: 'subtitle',
    content: JSON.stringify({
      text,
      styles: [
        {
          fill,
          range: [0, Array.from(text).length],
          size,
          bold: !appearance,
          italic: false,
          underline: false,
          strokes: outline > 0 ? [stroke] : []
        }
      ]
    }),
    typesetting: 0,
    alignment: 1,
    letter_spacing: 0,
    line_spacing: 0.02,
    line_feed: 1,
    line_max_width: 0.85,
    force_apply_line_max_width: false,
    check_flag: 15,
    global_alpha: 1,
    add_type: 2,
    base_content: '',
    background_fill: '',
    background_style: 0,
    background_color: '',
    background_alpha: 1,
    background_height: 0.14,
    background_width: 0.14,
    background_horizontal_offset: 0,
    background_vertical_offset: 0,
    background_round_radius: 0,
    bold_width: 0,
    border_alpha: 1,
    border_color: outlineColor,
    border_width: outline,
    caption_template_info: {
      category_id: '',
      category_name: '',
      effect_id: '',
      is_new: false,
      path: '',
      request_id: '',
      resource_id: '',
      resource_name: '',
      source_platform: 0,
      third_resource_id: ''
    },
    combo_info: { text_templates: [] },
    current_words: { end_time: [], start_time: [], text: [] },
    cutoff_postfix: '',
    fixed_height: -1,
    fixed_width: -1,
    font_category_id: '',
    font_category_name: '',
    font_id: '',
    font_name: '',
    font_path: '',
    font_resource_id: '',
    font_size: size,
    font_source_platform: 0,
    font_team_id: '',
    font_third_resource_id: '',
    font_title: 'none',
    font_url: '',
    fonts: [],
    group_id: '',
    has_shadow: false,
    initial_scale: 1,
    inner_padding: -1,
    is_lyric_effect: false,
    is_rich_text: false,
    is_words_linear: false,
    italic_degree: 0,
    ktv_color: '',
    language: '',
    layer_weight: 1,
    lyric_group_id: '',
    lyrics_template: '',
    multi_language_current: 'none',
    name: '',
    oneline_cutoff: false,
    operation_type: 0,
    original_size: [],
    preset_category: '',
    preset_category_id: '',
    preset_has_set_alignment: false,
    preset_id: '',
    preset_index: 0,
    preset_name: '',
    recognize_task_id: '',
    recognize_text: '',
    recognize_type: 0,
    relevance_segment: [],
    shape_clip_x: false,
    shape_clip_y: false,
    source_from: '',
    ssml_content: '',
    style_name: '',
    sub_template_id: -1,
    sub_type: 0,
    subtitle_keywords: null,
    subtitle_keywords_config: null,
    subtitle_template_original_fontsize: 0,
    text_alpha: 1,
    text_color: color,
    text_curve: null,
    text_preset_resource_id: '',
    text_size: size * 6,
    text_to_audio_ids: [],
    translate_original_text: '',
    tts_auto_update: false,
    underline: false,
    underline_offset: 0.22,
    underline_width: 0.05,
    use_effect_default_color: true,
    words: { end_time: [], start_time: [], text: [] }
  };
}

/** Pure serializer. All time inputs are seconds; media files are already copied. */
function buildDraft(input) {
  if (!input || typeof input !== 'object') throw new Error('剪映工程参数不完整');
  const folder = absolute(input.folder, '工程目录');
  const root = folder.slice(0, folder.lastIndexOf('/'));
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : randomUUID();
  const name =
    typeof input.name === 'string' && input.name.trim() ? input.name.trim() : 'REIGNIX 剪映成稿';
  const width = number(input.width, 1920, '画面宽度', 1, 16384);
  const height = number(input.height, 1080, '画面高度', 1, 16384);
  const fps = number(input.fps, 30, '帧率', 1, 240);
  const subtitleStyle = subtitleAppearance(input.subtitleStyle, height);
  if (!Number.isInteger(width) || !Number.isInteger(height)) throw new Error('画面尺寸必须是整数');
  const materials = Object.fromEntries(MATERIAL_TYPES.map((type) => [type, []]));
  const uid = (kind, index) =>
    createHash('sha256').update(`${id}:${kind}:${index}`).digest('hex').slice(0, 32);
  const tracks = [];
  const laneGroups = new Map();
  const groupOrder = new Map();
  const trackOrder = new Map();
  let endUs = micros(number(input.duration, 0, '工程时长'), '工程时长');
  const items = (key) => {
    const list = input[key] === undefined ? [] : input[key];
    if (!Array.isArray(list) || list.length > 10000) throw new Error(`${key}素材列表无效`);
    return list;
  };
  // Overlapping material on the same requested track uses another lane. This
  // retains simultaneous sound/captions instead of silently moving or cutting it.
  const add = (type, requested, segment) => {
    const key = `${type}:${String(requested ?? '0')}`;
    if (!laneGroups.has(key)) {
      groupOrder.set(key, laneGroups.size);
      laneGroups.set(key, []);
    }
    const lanes = laneGroups.get(key);
    const begin = segment.target_timerange.start;
    const end = begin + segment.target_timerange.duration;
    let track = lanes.find((lane) =>
      lane.segments.every(
        (s) =>
          end <= s.target_timerange.start ||
          begin >= s.target_timerange.start + s.target_timerange.duration
      )
    );
    if (!track) {
      const label = type === 'video' ? '画面' : type === 'audio' ? '音频' : '字幕';
      track = {
        attribute: 0,
        flag: 0,
        id: uid('track', tracks.length),
        is_default_name: false,
        name: `${label}${tracks.filter((t) => t.type === type).length + 1}`,
        segments: [],
        type
      };
      trackOrder.set(track.id, {
        kind: type === 'video' ? 0 : type === 'audio' ? 1 : 2,
        requested: typeof requested === 'number' && Number.isFinite(requested) ? requested : 0,
        group: groupOrder.get(key),
        lane: lanes.length,
        sequence: tracks.length
      });
      lanes.push(track);
      tracks.push(track);
    }
    track.segments.push(segment);
    endUs = Math.max(endUs, end);
  };
  const timedMedia = (item, kind, index) => {
    if (!item || typeof item !== 'object') throw new Error('素材参数不完整');
    const start = micros(number(item.start, 0, '片段起点'), '片段起点');
    const duration = micros(number(item.duration, undefined, '片段时长', 0.000001), '片段时长');
    const sourceStart = micros(number(item.in, 0, '素材入点'), '素材入点');
    const isPhoto = kind === 'video' && item.type === 'image';
    const mediaDuration = isPhoto
      ? Math.max(
          duration,
          micros(number(item.mediaDuration, duration / SEC, '图片时长'), '图片时长')
        )
      : micros(
          number(item.mediaDuration, (sourceStart + duration) / SEC, '素材时长', 0.000001),
          '素材时长'
        );
    if (!isPhoto && sourceStart + duration > mediaDuration + 1)
      throw new Error('片段入点和时长超过素材范围');
    const file = absolute(item.path, '素材文件');
    const materialId = uid(`${kind}-material`, index);
    const segment = baseSegment(uid(`${kind}-segment`, index), materialId, start, duration);
    segment.source_timerange = { start: isPhoto ? 0 : sourceStart, duration };
    segment.volume = number(item.volume, 1, '音量', 0, 10);
    segment.last_nonzero_volume = segment.volume || 1;
    const speedId = uid(`${kind}-speed`, index);
    materials.speeds.push({ id: speedId, type: 'speed', mode: 0, speed: 1, curve_speed: null });
    segment.extra_material_refs.push(speedId);
    const materialName =
      typeof item.name === 'string' && item.name ? item.name : file.split('/').at(-1);
    if (kind === 'video') {
      if (!['video', 'image'].includes(item.type)) throw new Error('仅支持视频或图片画面');
      materials.videos.push({
        id: materialId,
        material_id: materialId,
        local_material_id: '',
        material_name: materialName,
        path: file,
        media_path: '',
        type: isPhoto ? 'photo' : 'video',
        duration: mediaDuration,
        width: number(item.width, width, '素材宽度', 1, 65536),
        height: number(item.height, height, '素材高度', 1, 65536),
        audio_fade: null,
        category_id: '',
        category_name: 'local',
        check_flag: 63487,
        crop: {
          upper_left_x: 0,
          upper_left_y: 0,
          upper_right_x: 1,
          upper_right_y: 0,
          lower_left_x: 0,
          lower_left_y: 1,
          lower_right_x: 1,
          lower_right_y: 1
        },
        crop_ratio: 'free',
        crop_scale: 1
      });
      segment.clip = clipSettings();
      segment.uniform_scale = { on: true, value: 1 };
      segment.hdr_settings = { intensity: 1, mode: 1, nits: 1000 };
    } else {
      materials.audios.push({
        id: materialId,
        local_material_id: materialId,
        music_id: materialId,
        name: materialName,
        path: file,
        duration: mediaDuration,
        type: 'extract_music',
        category_id: '',
        category_name: 'local',
        check_flag: 3,
        source_platform: 0,
        copyright_limit_type: 'none',
        resource_id: '',
        effect_id: '',
        wave_points: [],
        video_id: '',
        source_from: '',
        intensifies_path: '',
        is_ugc: false
      });
    }
    add(kind, item.track, segment);
  };
  items('clips').forEach((item, index) => timedMedia(item, 'video', index));
  items('audio').forEach((item, index) => timedMedia(item, 'audio', index));
  items('subtitles').forEach((cue, index) => {
    if (!cue || typeof cue.text !== 'string' || !cue.text.trim() || /\u0000/.test(cue.text)) {
      throw new Error('字幕内容不能为空');
    }
    const start = micros(number(cue.start, undefined, '字幕起点'), '字幕起点');
    const end = micros(number(cue.end, undefined, '字幕终点'), '字幕终点');
    if (end <= start) throw new Error('字幕终点必须晚于起点');
    const materialId = uid('subtitle-material', index);
    materials.texts.push(textMaterial(materialId, cue.text, subtitleStyle));
    const segment = baseSegment(uid('subtitle-segment', index), materialId, start, end - start);
    segment.clip = clipSettings(subtitleStyle?.y ?? -0.75);
    segment.uniform_scale = { on: true, value: 1 };
    add('text', cue.track, segment);
  });
  if (!tracks.length) throw new Error('请先加入画面、音频或字幕');
  // Numeric timeline track indices define the stacking order, regardless of the
  // order in which clips happen to be stored. Additional overlap lanes follow
  // their original track rather than jumping over the next requested track.
  tracks.sort((a, b) => {
    const left = trackOrder.get(a.id),
      right = trackOrder.get(b.id);
    return (
      left.kind - right.kind ||
      left.requested - right.requested ||
      left.group - right.group ||
      left.lane - right.lane ||
      left.sequence - right.sequence
    );
  });
  // Match the reference serializer's track-order render indices.
  tracks.forEach((track, index) => {
    track.segments.sort((a, b) => a.target_timerange.start - b.target_timerange.start);
    for (const segment of track.segments) segment.render_index = index;
  });
  const now = Date.now();
  const platform = {
    app_id: 3704,
    app_source: 'lv',
    app_version: '9.0.1',
    device_id: '',
    hard_disk_id: '',
    mac_address: '',
    os: 'windows',
    os_version: ''
  };
  const content = {
    id,
    name,
    canvas_config: { width, height, ratio: 'original' },
    color_space: -1,
    duration: endUs,
    fps,
    tracks,
    materials,
    version: 360000,
    new_version: '143.0.0',
    create_time: Math.floor(now / 1000),
    update_time: Math.floor(now / 1000),
    config: {
      maintrack_adsorb: false,
      material_save_mode: 0,
      video_mute: false,
      subtitle_sync: true,
      subtitle_recognition_id: '',
      subtitle_taskinfo: [],
      lyrics_sync: true,
      lyrics_recognition_id: '',
      lyrics_taskinfo: [],
      adjust_max_index: 1,
      attachment_info: [],
      combination_max_index: 1,
      extract_audio_last_index: 1,
      original_sound_last_index: 1,
      record_audio_last_index: 1,
      sticker_max_index: 1,
      system_font_list: [],
      use_float_render: false,
      multi_language_current: 'none',
      multi_language_list: [],
      multi_language_main: 'none',
      multi_language_mode: 'none'
    },
    keyframe_graph_list: [],
    keyframes: Object.fromEntries(
      ['adjusts', 'audios', 'effects', 'filters', 'handwrites', 'stickers', 'texts', 'videos'].map(
        (k) => [k, []]
      )
    ),
    platform: { ...platform },
    last_modified_platform: { ...platform },
    free_render_index_mode_on: false,
    render_index_track_mode_on: true,
    relationships: [],
    source: 'default',
    static_cover_image_path: '',
    draft_type: 'video',
    is_drop_frame_timecode: false,
    lyrics_effects: [],
    path: '',
    smart_ads_info: { draft_url: '', page_from: '', routine: '' },
    uneven_animation_template_info: {
      composition: '',
      content: '',
      order: '',
      sub_template_info_list: []
    }
  };
  const meta = {
    draft_id: id,
    draft_name: name,
    draft_fold_path: folder,
    draft_root_path: root,
    draft_json_file: `${folder}/draft_info.json`,
    draft_new_version: content.new_version,
    draft_cover: '',
    draft_removable_storage_device: /^[A-Za-z]:/.test(folder) ? `${folder.slice(0, 2)}\\` : '',
    draft_materials: [],
    draft_materials_copied_info: [],
    draft_segment_extra_info: [],
    draft_timeline_materials_size_: 0,
    draft_timeline_materials_size: 0,
    tm_duration: endUs,
    tm_draft_create: now * 1000,
    tm_draft_modified: now * 1000,
    tm_draft_removed: 0,
    streaming_edit_draft_ready: true,
    draft_need_rename_folder: false,
    draft_is_invisible: false,
    draft_is_pippit_draft: false,
    draft_is_ae_produce: false,
    draft_is_ai_packaging_used: false,
    draft_is_ai_shorts: false,
    draft_is_ai_translate: false,
    draft_is_article_video_draft: false,
    draft_is_cloud_temp_draft: false,
    draft_is_from_deeplink: 'false',
    draft_is_web_article_video: false,
    draft_type: '',
    draft_deeplink_url: '',
    cloud_draft_cover: false,
    cloud_draft_sync: false,
    draft_cloud_last_action_download: false,
    draft_cloud_purchase_info: '',
    draft_cloud_template_id: '',
    draft_cloud_tutorial_info: '',
    draft_cloud_videocut_purchase_info: '',
    tm_draft_cloud_completed: '',
    tm_draft_cloud_entry_id: -1,
    tm_draft_cloud_modified: 0,
    tm_draft_cloud_parent_entry_id: -1,
    tm_draft_cloud_space_id: -1,
    tm_draft_cloud_user_id: -1
  };
  return { content, meta };
}

module.exports = { buildDraft };
