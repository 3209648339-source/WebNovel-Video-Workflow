(function (global) {
  'use strict';
  // The synchronous bridge commits while the original window still owns the
  // workspace. Bound its payload to keep input responsive on large documents.
  const MAX_BYTES = 512 * 1024;
  const encode = (value) => encodeURIComponent(value).replace(/\./g, '%2E');

  function bind({ kind, projectId, slot = 'editor' }) {
    const currentOwner = () => global.SJAccess?.accountId?.() || null;
    const owner = currentOwner(), storage = global.SJLocalStorage;
    if (!owner || !projectId || !storage?.saveDraft) return null;
    const key = ['reignix.close-draft.active', encode(owner), kind, encode(projectId), encode(slot)].join('.');
    const assertOwner = () => {
      if (currentOwner() !== owner) throw Error('原账号已失效，草稿未写入其他工作区。');
    };

    function read() {
      assertOwner();
      const raw = storage.getItem(key);
      if (!raw) return null;
      const value = JSON.parse(raw);
      if (value?.schema !== 1 || value.owner !== owner || value.kind !== kind ||
          value.projectId !== projectId || value.slot !== slot || !Object.hasOwn(value, 'data'))
        throw Error('本机恢复草稿格式不匹配，原记录已保留。');
      return { ...value, raw };
    }

    function save(basis, data) {
      assertOwner();
      const raw = JSON.stringify({ schema: 1, owner, kind, projectId, slot, basis, data });
      if (raw.length > MAX_BYTES || new TextEncoder().encode(raw).byteLength > MAX_BYTES)
        throw Error('恢复草稿超过 512 KB，请使用作品的保存按钮。');
      storage.saveDraft(key, raw);
      return raw;
    }

    function clear(raw) {
      assertOwner();
      if (raw && storage.getItem(key) === raw) storage.saveDraft(key, null);
    }
    return { read, save, clear };
  }

  global.SJEditorRecovery = { bind };
})(window);
