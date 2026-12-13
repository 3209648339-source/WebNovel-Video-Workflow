(function (global) {
  'use strict';
  function create({ command, account, onState = () => {} }) {
    const states = new Map();
    const copy = (value) => JSON.parse(JSON.stringify(value));
    function state(kind) {
      const owner = account();
      const key = JSON.stringify([owner, kind]);
      if (!states.has(key))
        states.set(key, {
          owner,
          kind,
          revision: 0,
          loaded: false,
          draft: null,
          dirty: false,
          serial: 0
        });
      return states.get(key);
    }
    function emit(s) {
      if (s.owner === account()) onState(s.kind, snapshot(s));
    }
    function snapshot(s) {
      return {
        loaded: s.loaded,
        dirty: s.dirty,
        saving: !!s.saving,
        error: s.error || '',
        draft: copy(s.draft)
      };
    }
    function check(result, s) {
      if (
        !result ||
        result.kind !== s.kind ||
        !Number.isSafeInteger(result.revision) ||
        result.revision < 0 ||
        !Object.hasOwn(result, 'draft')
      )
        throw Error('草稿保存回执不完整，请重试；当前填写仍保留。');
      return result;
    }
    function checkpoint(s) {
      if (!s.recovery || s.blocked) return;
      try {
        s.raw = s.recovery.save(s.revision, s.draft);
      } catch (error) {
        s.error = error.message;
      }
    }
    function restore(s) {
      s.recovery = global.SJEditorRecovery?.bind({
        kind: 'writing-intake', projectId: 'workspace', slot: s.kind
      });
      if (!s.recovery) return;
      try {
        const local = s.recovery.read();
        if (!local) return;
        if (JSON.stringify(local.data) === JSON.stringify(s.draft)) {
          s.recovery.clear(local.raw);
        } else if (local.basis === s.revision) {
          s.raw = local.raw;
          s.draft = local.data;
          s.dirty = true;
        } else {
          s.blocked = true;
          s.error = '已保留旧版本的写作要求，现有要求未被覆盖。';
        }
      } catch (error) {
        s.blocked = true;
        s.error = error.message;
      }
    }
    async function load(kind) {
      const s = state(kind);
      if (!s.loaded) {
        s.loading ||= (async () => {
          const result = check(await command('writing.draft.get', { accountId: s.owner, kind }), s);
          if (s.owner !== account()) return;
          s.revision = result.revision;
          s.draft = copy(result.draft);
          s.loaded = true;
          s.error = '';
          restore(s);
          emit(s);
        })().finally(() => {
          s.loading = null;
        });
        await s.loading;
      }
      return s.owner === account() ? copy(s.draft) : null;
    }
    function save(s) {
      clearTimeout(s.timer);
      if (s.saving) return s.saving;
      s.saving = (async () => {
        while (s.dirty && s.owner === account()) {
          const serial = s.serial,
            draft = copy(s.draft),
            raw = s.raw;
          const result = check(
            await command(draft === null ? 'writing.draft.clear' : 'writing.draft.save', {
              accountId: s.owner,
              kind: s.kind,
              expectedRevision: s.revision,
              ...(draft === null ? {} : { draft })
            }),
            s
          );
          if (result.revision <= s.revision) throw Error('草稿版本没有更新，请重新读取后核对。');
          if (s.owner !== account()) return;
          s.revision = result.revision;
          s.error = '';
          if (s.serial === serial) {
            s.dirty = false;
            if (raw) {
              try {
                s.recovery.clear(raw);
                s.raw = null;
              } catch (error) {
                s.error = error.message;
              }
            }
          } else checkpoint(s);
          emit(s);
        }
      })()
        .catch((error) => {
          s.error = error.message || String(error);
          emit(s);
          throw error;
        })
        .finally(() => {
          s.saving = null;
          emit(s);
        });
      emit(s);
      return s.saving;
    }
    function set(kind, draft) {
      const s = state(kind);
      if (!s.loaded) throw Error('草稿还未读取，暂不覆盖保存。');
      if (JSON.stringify(draft) === JSON.stringify(s.draft)) return;
      s.draft = copy(draft);
      s.serial++;
      s.dirty = true;
      s.error = '';
      checkpoint(s);
      clearTimeout(s.timer);
      s.timer = setTimeout(() => {
        void save(s).catch(() => {});
      }, 250);
      emit(s);
    }
    return {
      load,
      set,
      getState: (kind) => snapshot(state(kind)),
      hasUnsaved: () =>
        [...states.values()].some((s) => s.owner === account() && (s.dirty || s.saving)),
      async flush() {
        for (const s of states.values())
          if (s.owner === account() && (s.dirty || s.saving)) await save(s);
      },
      async clear(kind) {
        const s = state(kind);
        if (!s.loaded) await load(kind);
        set(kind, null);
        if (s.dirty || s.saving) await save(s);
      }
    };
  }
  global.SJWritingDrafts = { create };
})(window);
