/* Desktop preferences belong to the profile, independent of the random HTTP port. */
(function (global) {
  'use strict';
  const native = global.localStorage;
  const bridge = global.studio?.uiPreference;
  function call(action, key, value) {
    const response = bridge(action, String(key), value);
    if (!response?.ok)
      throw Object.assign(new Error(response?.error || '界面设置未能保存，请检查资料目录。'), {
        code: response?.code
      });
    return response.result;
  }
  function warn() {
    global.SJPreferenceError = '界面设置暂无法保存。请保存作品并检查资料目录。';
    if (global.dispatchEvent && global.CustomEvent)
      global.dispatchEvent(new global.CustomEvent('sj-preference-warning'));
  }
  global.SJLocalStorage = bridge
    ? {
        getItem(key) {
          try {
            const saved = call('get', key);
            if (saved.found) return saved.value;
            const previous = native.getItem(key);
            if (previous !== null) call('set', key, previous);
            return previous;
          } catch {
            warn();
            return native.getItem(key);
          }
        },
        setItem(key, value) {
          try {
            call('set', key, String(value));
            return true;
          } catch (error) {
            if (error.code !== 'UI_PREFERENCES_UNAVAILABLE') throw error;
            warn();
            native.setItem(key, String(value));
            return false;
          }
        },
        removeItem(key) {
          try {
            call('set', key, null);
            return true;
          } catch (error) {
            if (error.code !== 'UI_PREFERENCES_UNAVAILABLE') throw error;
            warn();
            native.removeItem(key);
            return false;
          }
        },
        saveDraft(key, value) {
          const saved = call('get', key);
          if (saved.value !== value) call('set', key, value);
        }
      }
    : native;
})(window);
