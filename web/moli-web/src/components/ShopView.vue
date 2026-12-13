<script setup lang="ts">
import { ref } from 'vue';
import { redeemRightsCode, type MoliUser, type PublicSettings, type ShopStatusData } from '../services/api';

const props = defineProps<{
  user: MoliUser | null;
  shopStatus: ShopStatusData | null;
  settings: PublicSettings;
  liveConnected: boolean;
}>();

const emit = defineEmits<{
  (e: 'open-login'): void;
  (e: 'refresh-account'): void;
}>();

const redeemCode = ref('');
const redeemBusy = ref(false);
const redeemMsg = ref('');
const redeemOk = ref(false);


async function handleRedeem() {
  if (!props.user) {
    emit('open-login');
    return;
  }
  const raw = redeemCode.value.trim();
  if (!raw) {
    redeemOk.value = false;
    redeemMsg.value = '请输入有效的权益激活码。';
    return;
  }
  redeemBusy.value = true;
  redeemMsg.value = '';
  try {
    await redeemRightsCode(raw);
    redeemOk.value = true;
    redeemCode.value = '';
    redeemMsg.value = '兑换成功，请在账号页面查看权益。';
    emit('refresh-account');
  } catch (err) {
    redeemOk.value = false;
    redeemMsg.value = (err as Error).message || '密钥无效或已被使用，请核对后重试。';
  } finally {
    redeemBusy.value = false;
  }
}
</script>

<template>
  <div class="shop-page">
    <section class="shop-block moli-card">
      <h2>账号权益</h2>
      <p>如已配置会员服务，可用激活码兑换权益。实际额度和使用规则以所连接的服务为准。</p>
      <form class="redeem-bar" @submit.prevent="handleRedeem">
        <label for="rights-code">权益激活码</label>
        <div class="redeem-input-row">
          <input id="rights-code" v-model.trim="redeemCode" class="moli-input mono"
            maxlength="48" autocomplete="off" required :disabled="redeemBusy" />
          <button class="moli-btn primary" type="submit" :disabled="redeemBusy">
            {{ redeemBusy ? '正在核验…' : '兑换权益' }}
          </button>
        </div>
        <p role="status" :class="{ ok: redeemOk, err: !redeemOk }">{{ redeemMsg }}</p>
      </form>
    </section>
  </div>
</template>

<style scoped>
.shop-page { padding: 24px; max-width: 760px; margin: 0 auto; }
.shop-block { padding: clamp(16px, 4vw, 32px); }
.shop-block h2 { margin: 0 0 12px; }
.shop-block p { color: var(--text-secondary); line-height: 1.7; }
.redeem-bar { margin-top: 24px; }
.redeem-input-row { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; }
.redeem-input-row input { flex: 1 1 240px; min-width: 0; }
.shop-block .ok { color: var(--ok); }
.shop-block .err { color: var(--danger); }
</style>
