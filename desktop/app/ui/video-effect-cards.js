/* UI metadata for the ten ECutAuto-aligned video effect cards. */
(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  root.SJVideoEffectCards = value;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const CARDS = [
    {
      id: 'framerate',
      title: '视频帧操作',
      note: '重采样或间隔抽帧',
      group: '基础',
      defaults: { fps: 30, dropEvery: 1 },
      fields: [
        { key: 'fps', label: '目标帧率', type: 'number', min: 1, max: 120, step: 1, unit: 'fps' },
        { key: 'dropEvery', label: '每 N 帧取 1 帧', type: 'number', min: 1, max: 10, step: 1 }
      ]
    },
    {
      id: 'video_speed',
      title: '视频变速',
      note: '整体加速或放慢',
      group: '基础',
      defaults: { speed: 1.05 },
      fields: [{ key: 'speed', label: '倍率', type: 'range', min: 0.25, max: 4, step: 0.05 }]
    },
    {
      id: 'audio_settings',
      title: '音频设置',
      note: '音量与淡入淡出',
      group: '音频',
      defaults: { volume: 1, fadeIn: 0, fadeOut: 0 },
      fields: [
        { key: 'volume', label: '音量', type: 'range', min: 0, max: 2, step: 0.05 },
        { key: 'fadeIn', label: '淡入', type: 'range', min: 0, max: 10, step: 0.1, unit: '秒' },
        { key: 'fadeOut', label: '淡出', type: 'range', min: 0, max: 10, step: 0.1, unit: '秒' }
      ]
    },
    {
      id: 'cover',
      title: '视频封面',
      note: '抽一帧存成封面素材',
      group: '合成',
      defaults: { time: 1 },
      fields: [
        {
          key: 'time',
          label: '封面时间点',
          type: 'number',
          min: 0,
          max: 21600,
          step: 0.1,
          unit: '秒'
        }
      ]
    },
    {
      id: 'pip',
      title: '画中画',
      note: '小窗叠加 + 背景虚化',
      group: '合成',
      defaults: {
        materialAssetId: '',
        width: 0.32,
        x: 0.62,
        y: 0.62,
        blurBackground: true,
        opacity: 1
      },
      fields: [
        { key: 'materialAssetId', label: '叠加素材', type: 'asset' },
        { key: 'width', label: '小窗宽度', type: 'range', min: 0.05, max: 0.95, step: 0.01 },
        { key: 'x', label: '横坐标', type: 'range', min: 0, max: 1, step: 0.01 },
        { key: 'y', label: '纵坐标', type: 'range', min: 0, max: 1, step: 0.01 },
        { key: 'opacity', label: '透明度', type: 'range', min: 0.05, max: 1, step: 0.05 },
        { key: 'blurBackground', label: '背景虚化', type: 'checkbox' }
      ]
    },
    {
      id: 'fade_effect',
      title: '入场效果',
      note: '淡入淡出',
      group: '转场',
      defaults: { in: 0.6, out: 0.6 },
      fields: [
        { key: 'in', label: '淡入', type: 'range', min: 0, max: 10, step: 0.1, unit: '秒' },
        { key: 'out', label: '淡出', type: 'range', min: 0, max: 10, step: 0.1, unit: '秒' }
      ]
    },
    {
      id: 'picture_adjust',
      title: '画面调整',
      note: '亮度/对比/饱和/锐化',
      group: '增强',
      defaults: {
        brightness: 0,
        contrast: 1,
        saturation: 1,
        sharpen: 0,
        denoise: 0,
        temperature: 6500,
        vignette: false,
        grain: false,
        glow: false
      },
      fields: [
        { key: 'brightness', label: '亮度', type: 'range', min: -0.5, max: 0.5, step: 0.01 },
        { key: 'contrast', label: '对比度', type: 'range', min: 0.5, max: 2, step: 0.01 },
        { key: 'saturation', label: '饱和度', type: 'range', min: 0, max: 3, step: 0.05 },
        { key: 'sharpen', label: '锐化', type: 'range', min: 0, max: 3, step: 0.05 },
        { key: 'denoise', label: '降噪', type: 'range', min: 0, max: 20, step: 0.5 },
        {
          key: 'temperature',
          label: '色温',
          type: 'range',
          min: 3000,
          max: 10000,
          step: 100,
          unit: 'K'
        },
        { key: 'vignette', label: '暗角', type: 'checkbox' },
        { key: 'grain', label: '胶片颗粒', type: 'checkbox' },
        { key: 'glow', label: '柔光', type: 'checkbox' }
      ]
    },
    {
      id: 'pixel_blend',
      title: '像素融合',
      note: '时间域或素材叠加',
      group: '融合',
      defaults: { materialAssetId: '', mode: 'average', strength: 0.35 },
      fields: [
        { key: 'materialAssetId', label: '融合素材（可选）', type: 'asset' },
        {
          key: 'mode',
          label: '融合模式',
          type: 'select',
          options: [
            ['average', '平均'],
            ['overlay', '叠加'],
            ['screen', '滤色'],
            ['multiply', '正片叠底'],
            ['softlight', '柔光']
          ]
        },
        { key: 'strength', label: '强度', type: 'range', min: 0.05, max: 1, step: 0.05 }
      ]
    },
    {
      id: 'rotate_flip',
      title: '旋转镜像',
      note: '镜像、翻转、旋转、去黑边',
      group: '变换',
      defaults: { mirror: false, flip: false, rotate: 0, cropBlackBars: true },
      fields: [
        { key: 'mirror', label: '水平镜像', type: 'checkbox' },
        { key: 'flip', label: '垂直翻转', type: 'checkbox' },
        {
          key: 'rotate',
          label: '旋转',
          type: 'select',
          options: [
            [0, '不旋转'],
            [90, '顺时针 90°'],
            [180, '180°'],
            [270, '逆时针 90°']
          ]
        },
        { key: 'cropBlackBars', label: '裁掉边缘黑边', type: 'checkbox' }
      ]
    },
    {
      id: 'zoom_pan',
      title: '动态缩放',
      note: '推近、拉远、往返推拉；到时保持终点',
      group: '变换',
      defaults: { mode: 'pushIn', minZoom: 1.02, maxZoom: 1.08, duration: 8 },
      fields: [
        {
          key: 'mode',
          label: '运镜方式',
          type: 'select',
          options: [
            ['pushIn', '缓慢推近'],
            ['pullOut', '缓慢拉远'],
            ['random', '往返推拉']
          ]
        },
        { key: 'minZoom', label: '最小缩放', type: 'range', min: 1, max: 1.5, step: 0.01 },
        { key: 'maxZoom', label: '最大缩放', type: 'range', min: 1, max: 1.5, step: 0.01 },
        { key: 'duration', label: '运镜时长', type: 'number', min: 1, max: 60, step: 1, unit: '秒' }
      ]
    }
  ];
  const byId = (id) => CARDS.find((card) => card.id === id) || null;
  return { CARDS, byId };
});
