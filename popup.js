(function () {
  'use strict';

  const CONFIG = window.CXAN_CONFIG;
  if (!CONFIG) return;

  const { STORAGE_KEY_SETTINGS, DEFAULT_SETTINGS } = CONFIG;

  const els = {
    enabled: document.getElementById('enabled'),
    autoPlayNext: document.getElementById('autoPlayNext'),
    autoSkipNoVideo: document.getElementById('autoSkipNoVideo'),
    muteFallback: document.getElementById('muteFallback'),
    showHud: document.getElementById('showHud'),
    delaySeconds: document.getElementById('delaySeconds'),
    delayValue: document.getElementById('delayValue'),
    saveTip: document.getElementById('saveTip')
  };

  let currentSettings = Object.assign({}, DEFAULT_SETTINGS);
  let tipTimer = null;

  function render() {
    els.enabled.checked = Boolean(currentSettings.enabled);
    els.autoPlayNext.checked = Boolean(currentSettings.autoPlayNext);
    els.autoSkipNoVideo.checked = Boolean(currentSettings.autoSkipNoVideo);
    els.muteFallback.checked = Boolean(currentSettings.muteFallback);
    els.showHud.checked = Boolean(currentSettings.showHud);

    const delay = Math.max(0, Math.min(15, parseInt(currentSettings.delaySeconds, 10) || 0));
    els.delaySeconds.value = String(delay);
    els.delayValue.textContent = String(delay);
  }

  function flashSaved() {
    if (!els.saveTip) return;
    if (tipTimer) clearTimeout(tipTimer);
    els.saveTip.textContent = '已保存并实时生效';
    tipTimer = setTimeout(() => {
      els.saveTip.textContent = '设置已自动保存，并实时同步到学习页面';
    }, 1500);
  }

  function save(partial) {
    currentSettings = Object.assign({}, currentSettings, partial);
    render();
    chrome.storage.local.set({ [STORAGE_KEY_SETTINGS]: currentSettings }, () => {
      flashSaved();
    });
  }

  chrome.storage.local.get([STORAGE_KEY_SETTINGS], (res) => {
    const saved = res && res[STORAGE_KEY_SETTINGS];
    if (saved && typeof saved === 'object') {
      currentSettings = Object.assign({}, DEFAULT_SETTINGS, saved);
    }
    render();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[STORAGE_KEY_SETTINGS]) return;
    const newVal = changes[STORAGE_KEY_SETTINGS].newValue;
    if (newVal && typeof newVal === 'object') {
      currentSettings = Object.assign({}, DEFAULT_SETTINGS, newVal);
      render();
    }
  });

  els.enabled.addEventListener('change', () => {
    save({ enabled: els.enabled.checked });
  });

  els.autoPlayNext.addEventListener('change', () => {
    save({ autoPlayNext: els.autoPlayNext.checked });
  });

  els.autoSkipNoVideo.addEventListener('change', () => {
    save({ autoSkipNoVideo: els.autoSkipNoVideo.checked });
  });

  els.muteFallback.addEventListener('change', () => {
    save({ muteFallback: els.muteFallback.checked });
  });

  els.showHud.addEventListener('change', () => {
    save({ showHud: els.showHud.checked });
  });

  els.delaySeconds.addEventListener('input', () => {
    const delay = Math.max(0, Math.min(15, parseInt(els.delaySeconds.value, 10) || 0));
    els.delayValue.textContent = String(delay);
  });

  els.delaySeconds.addEventListener('change', () => {
    const delay = Math.max(0, Math.min(15, parseInt(els.delaySeconds.value, 10) || 0));
    save({ delaySeconds: delay });
  });
})();
