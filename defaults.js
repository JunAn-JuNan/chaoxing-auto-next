(function (global) {
  if (global.CXAN_CONFIG) return;

  global.CXAN_CONFIG = {
    STORAGE_KEY_SETTINGS: 'cxan_settings',
    STORAGE_KEY_STATE: 'cxan_runtime_state',
    MSG_SOURCE: 'CX_AUTO_NEXT_EXT',
    DEFAULT_SETTINGS: {
      enabled: true,
      delaySeconds: 3,
      autoPlayNext: true,
      autoSkipNoVideo: true,
      muteFallback: true,
      showHud: true,
      hudCollapsed: false
    },
    MSG: {
      VIDEO_READY: 'VIDEO_READY',
      VIDEO_STATUS: 'VIDEO_STATUS',
      VIDEO_ENDED: 'VIDEO_ENDED',
      REQUEST_NEXT: 'REQUEST_NEXT',
      CONFIRM_SAME_PAGE_NEXT: 'CONFIRM_SAME_PAGE_NEXT',
      CMD_PLAY: 'CMD_PLAY',
      NOTICE: 'NOTICE',
      CARD_INFO: 'CARD_INFO'
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
