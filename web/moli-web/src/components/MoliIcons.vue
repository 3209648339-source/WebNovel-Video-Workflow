<script setup lang="ts">
defineProps<{
  name:
    | 'home'
    | 'intel'
    | 'studio'
    | 'script'
    | 'video'
    | 'edit'
    | 'works'
    | 'shop'
    | 'account'
    | 'gear'
    | 'download'
    | 'bell'
    | 'spark'
    | 'crown'
    | 'key'
    | 'cloud'
    | 'refresh'
    | 'search'
    | 'external'
    | 'close'
    | 'chevron-left'
    | 'chevron-right'
    | 'chevron-down'
    | 'send-koi'
    | 'moon-star'
    | 'sun-warm';
  size?: number;
}>();
</script>

<template>
  <!-- 锁定官方：零线框 26px 星海蓝紫渐变双星月牙 -->
  <svg v-if="name === 'moon-star'" :width="size || 24" :height="size || 24" viewBox="0 0 28 28" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="moliMoonGrad" x1="4" y1="3" x2="24" y2="24" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#0284c7" />
        <stop offset="55%" stop-color="#4f46e5" />
        <stop offset="100%" stop-color="#9333ea" />
      </linearGradient>
    </defs>
    <path d="M21.2 17.5A8.4 8.4 0 0 1 10.5 6.8a8.6 8.6 0 1 0 10.7 10.7Z" fill="url(#moliMoonGrad)" />
    <path d="M20.2 5.4l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z" fill="#38bdf8" />
    <circle cx="23.4" cy="11.2" r="1.2" fill="#a855f7" />
  </svg>

  <!-- 锁定官方：零线框 26px 暖金太阳 -->
  <svg v-else-if="name === 'sun-warm'" :width="size || 24" :height="size || 24" viewBox="0 0 28 28" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="moliSunGrad" x1="5" y1="5" x2="23" y2="23" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#fde047" />
        <stop offset="60%" stop-color="#f59e0b" />
        <stop offset="100%" stop-color="#f97316" />
      </linearGradient>
    </defs>
    <circle cx="14" cy="14" r="5.5" fill="url(#moliSunGrad)" />
    <g stroke="#fbbf24" stroke-width="2" stroke-linecap="round">
      <line x1="14" y1="3.4" x2="14" y2="5.8" />
      <line x1="14" y1="22.2" x2="14" y2="24.6" />
      <line x1="3.4" y1="14" x2="5.8" y2="14" />
      <line x1="22.2" y1="14" x2="24.6" y2="14" />
      <line x1="6.5" y1="6.5" x2="8.2" y2="8.2" />
      <line x1="19.8" y1="19.8" x2="21.5" y2="21.5" />
      <line x1="21.5" y1="6.5" x2="19.8" y2="8.2" />
      <line x1="8.2" y1="19.8" x2="6.5" y2="21.5" />
    </g>
  </svg>

  <!-- 锁定官方：跃鲤双翼流线上箭头 -->
  <svg v-else-if="name === 'send-koi'" :width="size || 18" :height="size || 18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M12 4.2L5.6 12.2c-.3.4 0 1 .5 1h3.6v5.2c0 .8.6 1.4 1.4 1.4h1.8c.8 0 1.4-.6 1.4-1.4v-5.2h3.6c.5 0 .8-.6.5-1L12 4.2Z" fill="currentColor" />
    <path d="M6.8 16.8c1.5 1.1 3.3 1.7 5.2 1.7s3.7-.6 5.2-1.7" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" opacity="0.72" />
  </svg>

  <svg
    v-else
    :width="size || 18"
    :height="size || 18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <template v-if="name === 'home'">
      <path d="M3 10.6L12 3.5l9 7.1" />
      <path d="M5.5 9.6V19a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5V9.6" />
      <path d="M9.8 20.5v-5.8h4.4v5.8" />
    </template>
    <template v-else-if="name === 'intel'">
      <path d="M4 19h16" />
      <path d="M4 5v14" />
      <path d="M7.5 14.5l3.5-3.8 3.2 2.4 4.8-5.6" />
    </template>
    <template v-else-if="name === 'studio'">
      <path d="M4.5 19.5l4.2-1.1L19 8.1a2.1 2.1 0 0 0-3-3L5.6 15.3 4.5 19.5Z" />
      <path d="M14.3 6.8l3 3" />
    </template>
    <template v-else-if="name === 'script'">
      <rect x="4" y="4.5" width="16" height="15" rx="2.5" />
      <path d="M4 9.5h16M8.5 4.5l2 5M14.5 4.5l2 5M8.5 14h7" />
    </template>
    <template v-else-if="name === 'video'">
      <rect x="3" y="6.5" width="13.5" height="11" rx="2.2" />
      <path d="M16.5 10.2l4.5-2.7v9l-4.5-2.7" />
    </template>
    <template v-else-if="name === 'edit'">
      <circle cx="6.5" cy="7" r="2.5" />
      <circle cx="6.5" cy="17" r="2.5" />
      <path d="M8.7 8.4L19.5 17M8.7 15.6L19.5 7" />
    </template>
    <template v-else-if="name === 'works'">
      <path d="M3.5 7.5a2 2 0 0 1 2-2h4.2l2 2h6.8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z" />
    </template>
    <template v-else-if="name === 'gear'">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </template>
    <template v-else-if="name === 'shop'">
      <rect x="3.5" y="6" width="17" height="12.5" rx="2.5" />
      <path d="M3.5 10.5h17M7.5 14.8h4.5" />
    </template>
    <template v-else-if="name === 'account'">
      <circle cx="12" cy="8.2" r="3.6" />
      <path d="M5 19.5c1.3-3.4 3.8-5 7-5s5.7 1.6 7 5" />
    </template>
    <template v-else-if="name === 'download'">
      <path d="M12 4v11.2M7.6 11.2L12 15.6l4.4-4.4M4.5 18.8h15" />
    </template>
    <template v-else-if="name === 'bell'">
      <path d="M6.5 10.2a5.5 5.5 0 0 1 11 0c0 4.5 1.8 5.8 1.8 5.8H4.7s1.8-1.3 1.8-5.8Z" />
      <path d="M10 19a2.2 2.2 0 0 0 4 0" />
    </template>
    <template v-else-if="name === 'spark'">
      <path d="M12 3l2.2 6.2L20.4 11.4l-6.2 2.2L12 19.8l-2.2-6.2-6.2-2.2 6.2-2.2L12 3Z" />
    </template>
    <template v-else-if="name === 'crown'">
      <path d="M3.5 17.5L5.2 7.8l4.4 3.8L12 6.5l2.4 5.1 4.4-3.8 1.7 9.7H3.5Z" />
      <path d="M4.5 20h15" />
    </template>
    <template v-else-if="name === 'key'">
      <circle cx="8.5" cy="12" r="3.8" />
      <path d="M12.3 12h8.2M17.5 12v3M20.5 12v2.2" />
    </template>
    <template v-else-if="name === 'cloud'">
      <path d="M7.2 18.5h10.2a4.1 4.1 0 0 0 .8-8.1A5.6 5.6 0 0 0 7.4 8.9 4.5 4.5 0 0 0 7.2 18.5Z" />
    </template>
    <template v-else-if="name === 'refresh'">
      <path d="M20 11a8 8 0 1 0 2 5.3M20 4.5V11h-6.5" />
    </template>
    <template v-else-if="name === 'search'">
      <circle cx="11" cy="11" r="6.8" />
      <path d="M20 20l-4.2-4.2" />
    </template>
    <template v-else-if="name === 'external'">
      <path d="M14 5h5v5M10 14L19 5M18.5 13.5v4a1.5 1.5 0 0 1-1.5 1.5H6.5A1.5 1.5 0 0 1 5 17.5V7a1.5 1.5 0 0 1 1.5-1.5h4" />
    </template>
    <template v-else-if="name === 'close'">
      <path d="M6 6l12 12M18 6L6 18" />
    </template>
    <template v-else-if="name === 'chevron-left'">
      <path d="M14.5 6.5L9 12l5.5 5.5" />
    </template>
    <template v-else-if="name === 'chevron-right'">
      <path d="M9.5 6.5L15 12l-5.5 5.5" />
    </template>
    <template v-else-if="name === 'chevron-down'">
      <path d="M6.5 9.5L12 15l5.5-5.5" />
    </template>
  </svg>
</template>
