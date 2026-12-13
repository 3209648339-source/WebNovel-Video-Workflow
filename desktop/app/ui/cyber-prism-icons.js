/* 墨鲤（REIGNIX）· 全站统一矢量图标库（23 枚不重样导航裸图标 + 01 品牌彩釉 13 平台图标 + 官方跃鲤发送/昼夜图标） */
(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  /* 23+ 枚 100% 不重样 1.65px 线性裸图标（与墨鲤全站蓝图一一对应） */
  const LINEAR_PATHS = Object.freeze({
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V19a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/><path d="M9.5 20v-6h5v6"/>',
    intelRadar:
      '<circle cx="12" cy="12" r="9"/><path d="M12 12 17.5 6.5"/><circle cx="12" cy="12" r="4.5" stroke-dasharray="3 2.5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
    novelRank:
      '<path d="M4 20h16"/><rect x="4.5" y="12" width="4" height="8" rx="1"/><rect x="10" y="7" width="4" height="13" rx="1"/><rect x="15.5" y="10" width="4" height="10" rx="1"/><path d="m12 2.5.7 1.4 1.5.2-1.1 1 .3 1.5-1.4-.7-1.4.7.3-1.5-1.1-1 1.5-.2Z"/>',
    hot: '<path d="M12 2c.6 3.2-1.2 5.4-2.8 7-1.6 1.5-2.7 3.2-2.7 5.3a5.5 5.5 0 0 0 11 0c0-2.6-1.4-4.8-3.3-6.4-.3 1.4-1.2 2.4-2.2 2.9.6-2.4.6-5.2 0-8.8Z"/>',
    penNib:
      '<path d="M12 19 19 12 22 15 15 22Z"/><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18Z"/><path d="m2 2 7.5 7.5"/><circle cx="11" cy="11" r="1.5"/>',
    topic:
      '<path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.7.6 1 1.3 1 2.3h6c0-1 .3-1.7 1-2.3A7 7 0 0 0 12 2Z"/>',
    bookStack:
      '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/><path d="M8 7h8"/><path d="M8 11h6"/>',
    bookOpen:
      '<path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H11a2 2 0 0 1 2 2v15a2 2 0 0 0-2-2H4.5A2.5 2.5 0 0 1 2 15.5Z"/><path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H13a2 2 0 0 0-2 2v15a2 2 0 0 1 2-2h6.5a2.5 2.5 0 0 0 2.5-2.5Z"/>',
    searchBook:
      '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/><path d="M11 8v6M8 11h6"/>',
    archive:
      '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
    feather:
      '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/>',
    storyBranch:
      '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6H12a3 3 0 0 1 3 3v.5"/><path d="M6 8.5V15a3 3 0 0 0 3 3h6.5"/>',
    scriptScroll:
      '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h6"/>',
    dialoguePage:
      '<path d="M21 12a7.5 7.5 0 0 1-7.5 7.5H7l-4 2.5 1.2-4.2A7.5 7.5 0 1 1 21 12Z"/><path d="M8.5 10.5h7"/><path d="M8.5 14h4.5"/>',
    choiceScript:
      '<path d="m12 3 4.5 4.5L12 12 7.5 7.5Z"/><path d="M12 12v4"/><path d="M6 20v-2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2"/><circle cx="6" cy="20.5" r="1.2" fill="currentColor"/><circle cx="18" cy="20.5" r="1.2" fill="currentColor"/>',
    clapper:
      '<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 10h18"/><path d="m7.5 5 2 5"/><path d="m13 5 2 5"/><path d="m10 13.5 4.5 2.5-4.5 2.5Z"/>',
    aiFilm:
      '<rect x="2.5" y="6" width="13.5" height="12" rx="2"/><path d="m16 10 5.5-3v10L16 14"/><path d="m9.2 9 .6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6Z"/>',
    dramaPhone:
      '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="m10.5 9.2 4.2 2.8-4.2 2.8Z"/><line x1="10" y1="18.2" x2="14" y2="18.2"/>',
    interactivePlay:
      '<path d="m12 3 9 4.5-9 4.5-9-4.5Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>',
    scissors:
      '<circle cx="6" cy="6.5" r="2.5"/><circle cx="6" cy="17.5" r="2.5"/><path d="M8.2 8.2 19.5 18"/><path d="M8.2 15.8 19.5 6"/>',
    timelineEdit:
      '<rect x="3" y="6" width="7" height="4" rx="1"/><rect x="13" y="6" width="8" height="4" rx="1"/><rect x="3" y="14" width="11" height="4" rx="1"/><rect x="17" y="14" width="4" height="4" rx="1"/><line x1="11.5" y1="3" x2="11.5" y2="21"/>',
    branchTimeline:
      '<rect x="3" y="9.5" width="6" height="5" rx="1"/><rect x="15" y="4" width="6" height="5" rx="1"/><rect x="15" y="15" width="6" height="5" rx="1"/><path d="M9 12h2.5c1.2 0 1.8-.8 1.8-2.5V8c0-1 .7-1.5 1.7-1.5"/><path d="M11.5 12c1.2 0 1.8.8 1.8 2.5V16c0 1 .7 1.5 1.7 1.5"/>',
    folder:
      '<path d="M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    manual:
      '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.6 2.6 0 0 1 5 .8c0 1.8-2.5 2.1-2.5 3.7"/><circle cx="12" cy="17" r=".6" fill="currentColor"/>',
    downloadUpdate:
      '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    palette:
      '<circle cx="13.5" cy="6.5" r="1.2" fill="currentColor"/><circle cx="17.5" cy="10.5" r="1.2" fill="currentColor"/><circle cx="8.5" cy="7.5" r="1.2" fill="currentColor"/><circle cx="6.5" cy="12.5" r="1.2" fill="currentColor"/><path d="M12 2a10 10 0 0 0 0 20h1.5a2.5 2.5 0 0 0 2.5-2.5c0-.6-.2-1.1-.6-1.5-.4-.4-.6-.9-.6-1.5A2.5 2.5 0 0 1 17.3 14H19a3 3 0 0 0 3-3A9 9 0 0 0 12 2Z"/>',
    sliders:
      '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="2" y1="14" x2="6" y2="14"/><line x1="10" y1="8" x2="14" y2="8"/><line x1="18" y1="16" x2="22" y2="16"/>',
    key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
    terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
    database:
      '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
    credits:
      '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18m-5 5h2"/>',
    sparkles:
      '<path d="m12 3 1.9 4.9L19 9.8l-5.1 1.9L12 16.8l-1.9-5.1L5 9.8l5.1-1.9Z"/><path d="M18.5 16.5 19.3 18l1.5.8-1.5.8-.8 1.5-.8-1.5-1.5-.8 1.5-.8Z"/>',
    user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5a7 7 0 0 1 14 0"/>',
    settings:
      '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1Z"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    chevRight: '<path d="m9 6 6 6-6 6"/>',
    chevLeft: '<path d="m15 6-6 6 6 6"/>',
    shield: '<path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6Z"/><path d="m9.5 12 1.7 1.7 3.5-3.7"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
    lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    eyeOff: '<path d="m3 3 18 18M9 6.5a11.7 11.7 0 0 1 3-.5c6.5 0 10 6 10 6a17.4 17.4 0 0 1-3.3 3.9M6.3 7.5A17 17 0 0 0 2 12s3.5 6 10 6a12.5 12.5 0 0 0 4-.7"/>',
    eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/>',
    paperclip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    bot: '<rect x="3" y="8" width="18" height="12" rx="3"/><path d="M12 8V4"/><circle cx="12" cy="3" r="1.2"/><circle cx="9" cy="14" r="1.3" fill="currentColor"/><circle cx="15" cy="14" r="1.3" fill="currentColor"/>'
  });

  /* 兼容旧键名映射 */
  const ALIAS = Object.freeze({
    intel: 'intelRadar',
    trend: 'hot',
    rank: 'novelRank',
    story: 'penNib',
    spark: 'topic',
    book: 'bookStack',
    longBook: 'bookOpen',
    vault: 'archive',
    dissect: 'searchBook',
    branchStory: 'storyBranch',
    script: 'scriptScroll',
    branchScript: 'choiceScript',
    video: 'clapper',
    film: 'aiFilm',
    bolt: 'dramaPhone',
    branchVideo: 'interactivePlay',
    cut: 'scissors',
    branchEdit: 'branchTimeline',
    gear: 'settings'
  });

  /* 01 品牌彩釉 · 小说 7 城 & 自媒体国内 6 站定制矢量图标（17px 零包裹） */
  const BRAND_GLAZE_STORES = Object.freeze({
    fanqie:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_fq" x1="4" y1="6" x2="20" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#ff6b4a"/><stop offset="100%" stop-color="#e11d48"/></linearGradient></defs><path d="M12 6.8c-4.7 0-8.2 3.1-8.2 7.4 0 4.2 3.3 7.3 8.2 7.3s8.2-3.1 8.2-7.3c0-4.3-3.5-7.4-8.2-7.4Z" fill="url(#mg_fq)"/><path d="M8.6 10.6c.8-1 2.2-1.6 3.7-1.6" stroke="#fff" stroke-opacity=".45" stroke-width="1.6" stroke-linecap="round"/><path d="M12 7.2c-.2-2 1.2-3.6 3.1-4.1" stroke="#10b981" stroke-width="2" stroke-linecap="round"/><path d="M12 7.4c-1.8-1.4-3.7-1.7-5.1-.8 1.4.9 3.1 1.4 5.1.8Zm0 0c1.8-1.4 3.7-1.7 5.1-.8-1.4.9-3.1 1.4-5.1.8Z" fill="#10b981"/></svg>',
    qidian:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_qd" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f97316"/><stop offset="55%" stop-color="#e11d48"/><stop offset="100%" stop-color="#9f1239"/></linearGradient></defs><path d="M12 2.6 15 9.2l6.6 2.8-6.6 2.8L12 21.4 9 14.8 2.4 12 9 9.2 12 2.6Z" fill="url(#mg_qd)"/><path d="M12 7.2 13.4 10.6 16.8 12l-3.4 1.4L12 16.8l-1.4-3.4L7.2 12l3.4-1.4L12 7.2Z" fill="#fff" fill-opacity=".85"/></svg>',
    jinjiang:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_jj" x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#34d399"/><stop offset="100%" stop-color="#059669"/></linearGradient></defs><path d="M19.5 4.5C13 4.5 7.5 8 5.2 14.2c-.8 2.1-.6 4.2-.2 5.3 1.2.4 3.4.5 5.6-.3C16.8 17 19.5 11.4 19.5 4.5Z" fill="url(#mg_jj)"/><path d="M5.5 19c2.8-3.6 6.6-7.4 11.4-11.2" stroke="#ecfdf5" stroke-width="1.7" stroke-linecap="round"/><circle cx="15.4" cy="15.2" r="2.1" fill="#fb7185"/></svg>',
    qimao:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_qm" x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fbbf24"/><stop offset="100%" stop-color="#d97706"/></linearGradient></defs><path d="M4.2 13V5.4c0-.6.7-1 1.2-.6l3.9 3.1a7.8 7.8 0 0 1 5.4 0l3.9-3.1c.5-.4 1.2 0 1.2.6V13a7.8 7.8 0 0 1-15.6 0Z" fill="url(#mg_qm)"/><circle cx="9.2" cy="13.2" r="1.35" fill="#fff"/><circle cx="14.8" cy="13.2" r="1.35" fill="#fff"/><path d="M10.4 16.2c.9.8 2.3.8 3.2 0" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/></svg>',
    shuqi:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_sq" x1="5" y1="4" x2="20" y2="17" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#2563eb"/></linearGradient></defs><path d="M5.5 3.5v17" stroke="#0284c7" stroke-width="2.1" stroke-linecap="round"/><path d="M6.5 4.5h12.2c.7 0 1.1.8.7 1.4l-2.6 3.9 2.6 3.9c.4.6 0 1.4-.7 1.4H6.5V4.5Z" fill="url(#mg_sq)"/><path d="M9.5 8.5h4.2M9.5 11.3h3" stroke="#fff" stroke-opacity=".8" stroke-width="1.4" stroke-linecap="round"/></svg>',
    zongheng:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_zh" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#4f46e5"/><stop offset="100%" stop-color="#1e1b4b"/></linearGradient></defs><path d="M19.8 4.2 11.2 19.6 8.8 14.8 4.2 12.6 19.8 4.2Z" fill="url(#mg_zh)"/><path d="M19.8 4.2 8.8 14.8" stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round"/><circle cx="17.8" cy="17.4" r="2.2" fill="#f59e0b"/></svg>',
    faloo:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_fl" x1="3" y1="19" x2="21" y2="4" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f59e0b"/><stop offset="55%" stop-color="#ec4899"/><stop offset="100%" stop-color="#7c3aed"/></linearGradient></defs><path d="M20.5 3.8C13.8 4.4 8.5 8.2 5.4 14.4L3.6 20.4l6-1.8c6.2-3.1 10-8.4 10.9-14.8Z" fill="url(#mg_fl)"/><path d="M8.8 15.2 15.2 8.8" stroke="#fff" stroke-opacity=".82" stroke-width="1.6" stroke-linecap="round"/></svg>'
  });

  const BRAND_GLAZE_MEDIA = Object.freeze({
    douyin:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M15.2 3.5v10.2a4.3 4.3 0 1 1-3.4-4.2v2.4a2 2 0 1 0 1.4 1.9V3.5h2c.4 2.1 2 3.6 4.1 3.9v2.1a6.4 6.4 0 0 1-4.1-1.5Z" fill="currentColor"/><path d="M14.3 3.5v10.2a4.3 4.3 0 1 1-3.4-4.2v2.4a2 2 0 1 0 1.4 1.9V3.5h2Z" fill="#25f4ee" opacity=".76"/><path d="M16 4.1v10.2a4.3 4.3 0 0 1-5.8 4 4.3 4.3 0 0 0 4.8-4.2V4.1h1c.4 2 2 3.4 4 3.7v1.7a6.3 6.3 0 0 1-4-1.5Z" fill="#fe2c55" opacity=".9"/></svg>',
    kuaishou:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_ks" x1="3" y1="5" x2="21" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fb923c"/><stop offset="100%" stop-color="#ea580c"/></linearGradient></defs><circle cx="8.5" cy="8.2" r="3.4" fill="url(#mg_ks)"/><circle cx="15.5" cy="8.2" r="3.4" fill="url(#mg_ks)"/><rect x="4" y="12.2" width="12.5" height="7.4" rx="2.4" fill="url(#mg_ks)"/><path d="M16.5 14.3 20.8 12v7.6l-4.3-2.3v-3Z" fill="#f97316"/></svg>',
    xiaohongshu:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_xhs" x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#ff4d6d"/><stop offset="100%" stop-color="#e11d48"/></linearGradient></defs><path d="M5 4.5A2.5 2.5 0 0 1 7.5 2h9A2.5 2.5 0 0 1 19 4.5V21l-7-3.6L5 21V4.5Z" fill="url(#mg_xhs)"/><path d="m12 6.4 1.1 2.5 2.7.3-2 1.8.6 2.7-2.4-1.4-2.4 1.4.6-2.7-2-1.8 2.7-.3L12 6.4Z" fill="#fff"/></svg>',
    bilibili:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_bl" x1="3" y1="6" x2="21" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fb7185"/><stop offset="100%" stop-color="#ec4899"/></linearGradient></defs><path d="m8 4 2.5 2.8M16 4l-2.5 2.8" stroke="#ec4899" stroke-width="1.9" stroke-linecap="round"/><rect x="3.5" y="7" width="17" height="12.5" rx="3.4" fill="url(#mg_bl)"/><path d="M8.5 12.2v2M15.5 12.2v2" stroke="#fff" stroke-width="2.1" stroke-linecap="round"/></svg>',
    weibo:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_wb" x1="3" y1="8" x2="18" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f87171"/><stop offset="100%" stop-color="#dc2626"/></linearGradient></defs><ellipse cx="10.8" cy="14.4" rx="7.6" ry="5.6" fill="url(#mg_wb)"/><circle cx="10.2" cy="14.6" r="2.2" fill="#fff"/><circle cx="10.6" cy="14.6" r="1" fill="#0f172a"/><path d="M15.4 6.2a5.5 5.5 0 0 1 5.4 5.4M15.4 9a2.8 2.8 0 0 1 2.7 2.7" stroke="#f59e0b" stroke-width="1.8" stroke-linecap="round"/></svg>',
    zhihu:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="mg_zh2" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#2563eb"/></linearGradient></defs><path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h10a2.5 2.5 0 0 1 2.5 2.5v9A2.5 2.5 0 0 1 17 17h-5.6L7 20.6V17A2.5 2.5 0 0 1 4.5 14.5v-9Z" fill="url(#mg_zh2)"/><path d="M8.5 8.2h7M8.5 11.8h4.5" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>',
    baidu:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><circle cx="7.5" cy="9.5" r="2" fill="#2563eb"/><circle cx="16.5" cy="9.5" r="2" fill="#2563eb"/><circle cx="10.2" cy="6.2" r="1.8" fill="#38bdf8"/><circle cx="13.8" cy="6.2" r="1.8" fill="#38bdf8"/><path d="M6.8 16.4c0-2.4 2.3-4.2 5.2-4.2s5.2 1.8 5.2 4.2c0 1.8-1.6 3.1-5.2 3.1s-5.2-1.3-5.2-3.1Z" fill="#2563eb"/></svg>',
    toutiao:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="18" height="16" rx="3.5" fill="#ef4444"/><path d="M7 9.5h10M7 13.5h6M14.5 13.5h2.5" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/></svg>'
  });

  /* 零线框 26px 星海蓝紫渐变双星月牙 ↔ 暖金太阳 */
  const THEME_ICONS = Object.freeze({
    moon:
      '<svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true"><defs><linearGradient id="moliMoonTop" x1="4" y1="4" x2="24" y2="24" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38bdf8"/><stop offset="55%" stop-color="#3b82f6"/><stop offset="100%" stop-color="#6366f1"/></linearGradient></defs><path d="M21.8 16.4A9.2 9.2 0 0 1 11.6 6.2a9.2 9.2 0 1 0 10.2 10.2Z" fill="url(#moliMoonTop)"/><path d="M19.5 4.8L20.3 7.4L22.9 8.2L20.3 9L19.5 11.6L18.7 9L16.1 8.2L18.7 7.4Z" fill="#6366f1"/><path d="M23.6 10.8L24.1 12.1L25.4 12.6L24.1 13.1L23.6 14.4L23.1 13.1L21.8 12.6L23.1 12.1Z" fill="#38bdf8"/></svg>',
    sun:
      '<svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true"><defs><linearGradient id="moliSunTop" x1="5" y1="5" x2="23" y2="23" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fde047"/><stop offset="100%" stop-color="#f59e0b"/></linearGradient></defs><circle cx="14" cy="14" r="5.6" fill="url(#moliSunTop)"/><g stroke="#fbbf24" stroke-width="2.2" stroke-linecap="round"><line x1="14" y1="3.2" x2="14" y2="5.6"/><line x1="14" y1="22.4" x2="14" y2="24.8"/><line x1="3.2" y1="14" x2="5.6" y2="14"/><line x1="22.4" y1="14" x2="24.8" y2="14"/><line x1="6.4" y1="6.4" x2="8.1" y2="8.1"/><line x1="19.9" y1="19.9" x2="21.6" y2="21.6"/><line x1="21.6" y1="6.4" x2="19.9" y2="8.1"/><line x1="8.1" y1="19.9" x2="6.4" y2="21.6"/></g></svg>'
  });

  /* 唯一官定小鱼助手发送 / 运行停止图标（星海跃鲤双翼上箭头 ↔ 240° 极光旋转光环+圆角停止核） */
  const SEND_ICONS = Object.freeze({
    idle:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="M5.5 11.5 12 4.5l6.5 7"/><path d="M8.5 16.5 12 13l3.5 3.5" opacity="0.6"/></svg>',
    running:
      '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.22" stroke-width="2"/><path class="moli-spin-arc" d="M12 3a9 9 0 1 1-7.8 4.5" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/><rect x="9" y="9" width="6" height="6" rx="1.6" fill="currentColor"/></svg>'
  });

  function resolveKey(key) {
    if (LINEAR_PATHS[key]) return key;
    if (ALIAS[key] && LINEAR_PATHS[ALIAS[key]]) return ALIAS[key];
    return 'sparkles';
  }

  function svgMarkup(key, size) {
    const px = size || 16;
    const inner = LINEAR_PATHS[resolveKey(key)] || LINEAR_PATHS.sparkles;
    return `<svg width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  }

  function createIconSvg(key, size) {
    const px = size || 16;
    const tpl = document.createElement('template');
    tpl.innerHTML = svgMarkup(key, px);
    const node = tpl.content.firstElementChild;
    if (node) return node;
    const fallback = document.createElementNS(SVG_NS, 'svg');
    fallback.setAttribute('width', String(px));
    fallback.setAttribute('height', String(px));
    fallback.setAttribute('viewBox', '0 0 24 24');
    return fallback;
  }

  function platformIcon(id) {
    const key = String(id || '')
      .toLowerCase()
      .replace(/-.*$/, '');
    if (BRAND_GLAZE_STORES[key]) return BRAND_GLAZE_STORES[key];
    if (BRAND_GLAZE_MEDIA[key]) return BRAND_GLAZE_MEDIA[key];
    const map = {
      'fanqie-novel': 'fanqie',
      'qidian-yuepiao': 'qidian',
      'jinjiang-points': 'jinjiang',
      'qimao-hot': 'qimao',
      'shuqi-click': 'shuqi',
      'zongheng-hot': 'zongheng',
      'faloo-hot': 'faloo',
      'douyin-hot': 'douyin',
      'kuaishou-hot': 'kuaishou',
      'xiaohongshu-hot': 'xiaohongshu',
      'bilibili-hot': 'bilibili',
      'weibo-hot': 'weibo',
      'zhihu-hot': 'zhihu'
    };
    const mapped = map[String(id || '').toLowerCase()];
    if (mapped && BRAND_GLAZE_STORES[mapped]) return BRAND_GLAZE_STORES[mapped];
    if (mapped && BRAND_GLAZE_MEDIA[mapped]) return BRAND_GLAZE_MEDIA[mapped];
    return svgMarkup('intelRadar', 17);
  }

  const registry = Object.freeze({
    LINEAR_PATHS,
    BRAND_GLAZE_STORES,
    BRAND_GLAZE_MEDIA,
    THEME_ICONS,
    SEND_ICONS,
    svg: svgMarkup,
    createIconSvg,
    platformIcon
  });

  window.__reignixCyberIcons = registry;
  window.MoliIcons = registry;
})();
