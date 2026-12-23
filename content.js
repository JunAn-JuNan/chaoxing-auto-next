(function () {
  'use strict';

  const CONFIG = window.CXAN_CONFIG;
  if (!CONFIG || window.__cxanLoaded) return;
  window.__cxanLoaded = true;

  const { STORAGE_KEY_SETTINGS, STORAGE_KEY_STATE, MSG_SOURCE, DEFAULT_SETTINGS, MSG } = CONFIG;
  const HUD_TITLE = '超星自动连播 v1.0';
  const VIDEO_IFRAME_SELECTOR =
    'iframe[src*="modules/video"], iframe[src*="insertvideo"], iframe.ans-insertvideo-online, iframe[module="insertvideo"]';

  let settings = Object.assign({}, DEFAULT_SETTINGS);

  // Track trusted user gestures per document so programmatic/startup pauses are never mistaken for manual pause
  const trustedInputTimes = new WeakMap();
  const trustedInputBoundDocs = new WeakSet();

  function attachTrustedInputTracker(doc) {
    if (!doc || trustedInputBoundDocs.has(doc)) return;
    trustedInputBoundDocs.add(doc);

    const markInput = (event) => {
      if (!event || event.isTrusted !== true) return;
      if (event.target && isInsideHud(event.target)) return;
      trustedInputTimes.set(doc, Date.now());
    };

    const onKeyDown = (event) => {
      if (!event || event.isTrusted !== true) return;
      if (
        event.key === ' ' ||
        event.code === 'Space' ||
        event.key === 'k' ||
        event.key === 'K' ||
        event.key === 'MediaPlayPause'
      ) {
        trustedInputTimes.set(doc, Date.now());
      }
    };

    try {
      doc.addEventListener('pointerdown', markInput, true);
      doc.addEventListener('mousedown', markInput, true);
      doc.addEventListener('touchstart', markInput, true);
      doc.addEventListener('click', markInput, true);
      doc.addEventListener('keydown', onKeyDown, true);
    } catch (e) {
      // ignore listener errors
    }
  }

  function wasRecentTrustedUserInput(doc, windowMs) {
    if (!doc) return false;
    const ts = trustedInputTimes.get(doc) || 0;
    return ts > 0 && Date.now() - ts < (typeof windowMs === 'number' ? windowMs : 1500);
  }

  function debugLog() {
    try {
      const args = Array.prototype.slice.call(arguments);
      args.unshift('[CXAN]');
      console.debug.apply(console, args);
    } catch (e) {
      // ignore console errors
    }
  }

  function loadSettings() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([STORAGE_KEY_SETTINGS], (res) => {
          const saved = res && res[STORAGE_KEY_SETTINGS];
          if (saved && typeof saved === 'object') {
            settings = Object.assign({}, DEFAULT_SETTINGS, saved);
          }
          resolve(settings);
        });
      } catch (e) {
        resolve(settings);
      }
    });
  }

  function saveSettings(partial) {
    settings = Object.assign({}, settings, partial);
    try {
      chrome.storage.local.set({ [STORAGE_KEY_SETTINGS]: settings });
    } catch (e) {
      // ignore storage errors when extension context reloads
    }
  }

  function setPendingAutoPlay(durationMs) {
    try {
      const until = durationMs > 0 ? Date.now() + durationMs : 0;
      chrome.storage.local.set({
        [STORAGE_KEY_STATE]: { pendingAutoPlayUntil: until }
      });
    } catch (e) {
      // ignore
    }
  }

  function getPendingAutoPlayUntil() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([STORAGE_KEY_STATE], (res) => {
          const state = res && res[STORAGE_KEY_STATE];
          resolve(state && typeof state.pendingAutoPlayUntil === 'number' ? state.pendingAutoPlayUntil : 0);
        });
      } catch (e) {
        resolve(0);
      }
    });
  }

  function postMsg(targetWindow, type, payload) {
    if (!targetWindow || typeof targetWindow.postMessage !== 'function') return;
    try {
      targetWindow.postMessage(
        Object.assign({ source: MSG_SOURCE, type: type }, payload || {}),
        '*'
      );
    } catch (e) {
      // ignore cross-window failures
    }
  }

  function isValidMsg(event) {
    return Boolean(event && event.data && event.data.source === MSG_SOURCE && event.data.type);
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '--:--';
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => (n < 10 ? '0' + n : '' + n);
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
  }

  function isVisibleElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const doc = el.ownerDocument || document;
    const win = doc.defaultView || window;
    let style;
    try {
      style = win.getComputedStyle(el);
    } catch (e) {
      return false;
    }
    if (!style) return false;
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (parseFloat(style.opacity) <= 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isInsideHud(el) {
    return Boolean(el && el.closest && el.closest('#cxan-hud'));
  }

  function isQuizWarningModal(el) {
    if (!el || !el.closest) return false;
    const modal = el.closest('.maskDiv, .popDiv, .jobFinishTip, .ans-dialog, [role="dialog"]');
    if (!modal) return false;
    const text = (modal.innerText || modal.textContent || '').trim();
    return /测验|作业|考试/.test(text);
  }

  function hasVideoJsEnded(doc) {
    if (!doc || !doc.querySelector) return false;
    return Boolean(doc.querySelector('.video-js.vjs-ended, .vjs-play-control.vjs-ended'));
  }

  function getVideoElementInDoc(doc) {
    if (!doc || !doc.querySelector) return null;
    return doc.querySelector('#video_html5_api') || doc.querySelector('video');
  }

  function createVideoState(src) {
    return {
      lastSrc: src || '',
      hasPlayed: false,
      lastObservedTime: 0,
      endedNotified: false,
      userPaused: false,
      confirmedSteadyPlay: false,
      playingSince: 0,
      playStartTime: 0,
      playInFlight: false,
      playInFlightSince: 0,
      playAttemptCount: 0,
      playRetryTimer: null,
      verifyTimer: null,
      lastBigPlayClickAt: 0,
      readyNotifyCount: 0
    };
  }

  function clearStateTimers(st) {
    if (!st) return;
    if (st.playRetryTimer) {
      clearTimeout(st.playRetryTimer);
      st.playRetryTimer = null;
    }
    if (st.verifyTimer) {
      clearTimeout(st.verifyTimer);
      st.verifyTimer = null;
    }
  }

  function resetPlayState(st, newSrc) {
    if (!st) return;
    clearStateTimers(st);
    if (typeof newSrc === 'string') {
      st.lastSrc = newSrc;
    }
    st.hasPlayed = false;
    st.lastObservedTime = 0;
    st.endedNotified = false;
    st.userPaused = false;
    st.confirmedSteadyPlay = false;
    st.playingSince = 0;
    st.playStartTime = 0;
    st.playInFlight = false;
    st.playInFlightSince = 0;
    st.playAttemptCount = 0;
    st.lastBigPlayClickAt = 0;
    st.readyNotifyCount = 0;
  }

  function updateSteadyPlay(video, st) {
    if (!video || !st || video.paused || st.playingSince <= 0 || st.confirmedSteadyPlay) return;
    const ct = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    if (Date.now() - st.playingSince >= 2000 && (ct - st.playStartTime >= 1.2 || ct >= 1.5)) {
      st.confirmedSteadyPlay = true;
      debugLog('steady playback confirmed', { currentTime: ct });
    }
  }

  function attemptPlayOnVideo(video, doc, state, hooks) {
    const MAX_ATTEMPTS = 25;
    if (
      !video ||
      !state ||
      state.userPaused ||
      state.confirmedSteadyPlay ||
      video.ended ||
      !settings.enabled ||
      !settings.autoPlayNext
    ) {
      return;
    }

    if (!video.paused) {
      if (state.playRetryTimer) {
        clearTimeout(state.playRetryTimer);
        state.playRetryTimer = null;
      }
      state.playInFlight = false;
      state.playInFlightSince = 0;
      if (!state.playingSince) {
        state.playingSince = Date.now();
        state.playStartTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      }
      updateSteadyPlay(video, state);
      if (hooks && hooks.onStatus) hooks.onStatus(video, 'playing');
      return;
    }

    // Single-flight guard with 5s watchdog against hung video.play() promises
    if (state.playInFlight) {
      if (Date.now() - state.playInFlightSince < 5000) return;
      debugLog('playInFlight watchdog reset');
      state.playInFlight = false;
      state.playInFlightSince = 0;
    }

    if (state.verifyTimer) {
      clearTimeout(state.verifyTimer);
      state.verifyTimer = null;
    }

    const scheduleRetry = (delayMs) => {
      if (state.playRetryTimer) {
        clearTimeout(state.playRetryTimer);
        state.playRetryTimer = null;
      }
      state.playInFlight = true;
      state.playInFlightSince = Date.now();
      state.playRetryTimer = setTimeout(() => {
        state.playRetryTimer = null;
        state.playInFlight = false;
        state.playInFlightSince = 0;
        if (
          video.paused &&
          !video.ended &&
          !state.userPaused &&
          !state.confirmedSteadyPlay &&
          settings.enabled &&
          settings.autoPlayNext
        ) {
          attemptPlayOnVideo(video, doc, state, hooks);
        }
      }, delayMs);
    };

    const hasSource = Boolean(
      video.currentSrc ||
        video.getAttribute('src') ||
        (video.querySelector && video.querySelector('source[src]'))
    );
    const bigPlayBtn = doc && doc.querySelector ? doc.querySelector('.vjs-big-play-button') : null;
    const hasVisibleBigPlay = Boolean(bigPlayBtn && isVisibleElement(bigPlayBtn));

    // Wait patiently for Chaoxing XHR to populate source or player UI without burning attempts
    if (!hasSource && !hasVisibleBigPlay) {
      debugLog('attemptPlay waiting for video source/UI');
      scheduleRetry(600);
      return;
    }

    if (state.playAttemptCount >= MAX_ATTEMPTS) {
      state.playInFlight = false;
      state.playInFlightSince = 0;
      return;
    }

    state.playInFlight = true;
    state.playInFlightSince = Date.now();
    state.playAttemptCount += 1;
    if (video.preload === 'none') {
      video.preload = 'auto';
    }
    debugLog('attemptPlay', {
      attempt: state.playAttemptCount,
      readyState: video.readyState,
      muted: video.muted,
      hasSource: hasSource,
      hasVisibleBigPlay: hasVisibleBigPlay
    });

    const onPlayResolved = (wasMuted) => {
      clearStateTimers(state);
      state.playInFlight = false;
      state.playInFlightSince = 0;
      setPendingAutoPlay(0);
      if (!state.playingSince) {
        state.playingSince = Date.now();
        state.playStartTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      }
      if (hooks && hooks.onStatus) hooks.onStatus(video, 'playing');
      if (wasMuted && hooks && hooks.onNotice) {
        hooks.onNotice(
          '浏览器拦截了有声自动播放，已暂时静音起播，点视频音量可恢复声音',
          'warn'
        );
      }

      // Post-play verification: recover if Chaoxing pauses right after initial play() resolves
      state.verifyTimer = setTimeout(() => {
        state.verifyTimer = null;
        if (
          video.paused &&
          !video.ended &&
          !state.userPaused &&
          !state.confirmedSteadyPlay &&
          settings.enabled &&
          settings.autoPlayNext
        ) {
          debugLog('post-play verify detected pause, retrying');
          attemptPlayOnVideo(video, doc, state, hooks);
        }
      }, 650);
    };

    const tryDirectVideoPlay = (allowBigPlayFallback) => {
      state.playRetryTimer = null;
      if (!video.paused) {
        onPlayResolved(false);
        return;
      }
      if (
        video.ended ||
        state.userPaused ||
        state.confirmedSteadyPlay ||
        !settings.enabled ||
        !settings.autoPlayNext
      ) {
        state.playInFlight = false;
        state.playInFlightSince = 0;
        return;
      }

      let playPromise;
      try {
        playPromise = video.play();
      } catch (err) {
        playPromise = Promise.reject(err);
      }

      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            onPlayResolved(false);
          })
          .catch((err) => {
            const errName = err && err.name ? err.name : '';
            if (errName === 'NotAllowedError') {
              if (settings.muteFallback) {
                video.muted = true;
                video.defaultMuted = true;
                let mutedPromise;
                try {
                  mutedPromise = video.play();
                } catch (err2) {
                  mutedPromise = Promise.reject(err2);
                }
                Promise.resolve(mutedPromise)
                  .then(() => {
                    onPlayResolved(true);
                  })
                  .catch((err2) => {
                    const err2Name = err2 && err2.name ? err2.name : '';
                    if (
                      err2Name &&
                      err2Name !== 'NotAllowedError' &&
                      state.playAttemptCount < MAX_ATTEMPTS
                    ) {
                      scheduleRetry(800);
                    } else {
                      state.playInFlight = false;
                      state.playInFlightSince = 0;
                      if (hooks && hooks.onNotice) {
                        hooks.onNotice('浏览器拦截了自动播放，请点击视频播放按钮开始', 'warn');
                      }
                    }
                  });
              } else {
                state.playInFlight = false;
                state.playInFlightSince = 0;
                if (hooks && hooks.onNotice) {
                  hooks.onNotice('浏览器拦截了自动播放，请点击视频播放按钮开始', 'warn');
                }
              }
            } else if (
              allowBigPlayFallback &&
              hasVisibleBigPlay &&
              Date.now() - state.lastBigPlayClickAt > 2000
            ) {
              state.lastBigPlayClickAt = Date.now();
              try {
                bigPlayBtn.click();
              } catch (e) {
                // fallback to retry
              }
              state.playRetryTimer = setTimeout(() => tryDirectVideoPlay(false), 400);
            } else if (state.playAttemptCount < MAX_ATTEMPTS && video.paused && !video.ended) {
              scheduleRetry(800);
            } else {
              state.playInFlight = false;
              state.playInFlightSince = 0;
            }
          });
      } else {
        state.playInFlight = false;
        state.playInFlightSince = 0;
      }
    };

    // Call video.play() directly first when source/metadata exists to avoid unmuted big-play toggles
    if (video.readyState >= 1 || hasSource) {
      tryDirectVideoPlay(true);
    } else if (hasVisibleBigPlay && Date.now() - state.lastBigPlayClickAt > 2000) {
      state.lastBigPlayClickAt = Date.now();
      try {
        bigPlayBtn.click();
      } catch (e) {
        // fallback to video.play()
      }
      state.playRetryTimer = setTimeout(() => tryDirectVideoPlay(false), 400);
    } else {
      tryDirectVideoPlay(false);
    }
  }

  function detectRoles() {
    const href = location.href || '';
    const isTop = window === window.top;
    const hasVideoDom = Boolean(document.querySelector('video, .video-js, #video_html5_api'));
    const hasCardIframes = Boolean(document.querySelector(VIDEO_IFRAME_SELECTOR));
    const hasTopStudyDom = Boolean(
      document.querySelector('#prevNextFocusNext, .posCatalog_select, .prev_tab, #iframe[src*="knowledge/cards"]')
    );

    const isVideoFrame =
      href.includes('/ananas/modules/video') ||
      href.includes('/modules/video') ||
      (!isTop && !href.includes('/knowledge/cards') && hasVideoDom);

    const isCardFrame =
      href.includes('/knowledge/cards') ||
      (!isTop && !isVideoFrame && hasCardIframes);

    const isTopStudyFrame =
      isTop && (href.includes('/mycourse/studentstudy') || hasTopStudyDom || hasVideoDom);

    return { isTop, isVideoFrame, isCardFrame, isTopStudyFrame, hasVideoDom };
  }

  // ==================== Video Frame Controller ====================
  function initVideoController() {
    if (window.__cxanVideoInit) return;
    window.__cxanVideoInit = true;

    const doc = document;
    attachTrustedInputTracker(doc);
    const videoStates = new WeakMap();
    let boundVideo = null;
    let heartbeatTimer = null;
    let framePlayRequested = false;

    const hooks = {
      onStatus: function (video, forcedState) {
        reportStatus(video, forcedState);
      },
      onNotice: function (text, level) {
        postMsg(window.top, MSG.NOTICE, { level: level || 'info', text: text });
      }
    };

    function getOrCreateState(video) {
      let st = videoStates.get(video);
      if (!st) {
        st = createVideoState(video.currentSrc || video.getAttribute('src') || '');
        videoStates.set(video, st);
      }
      return st;
    }

    function canSelfAuthorizePlay() {
      if (window === window.top) return 'yes';
      try {
        const parentDoc = window.parent && window.parent.document;
        if (!parentDoc) return 'unknown';
        const frames = Array.from(parentDoc.querySelectorAll(VIDEO_IFRAME_SELECTOR));
        if (frames.length <= 1) return 'yes';
        const target =
          frames.find((frame) => {
            const container = frame.closest ? frame.closest('.ans-attach-ct') : null;
            return !container || !container.classList.contains('ans-job-finished');
          }) || frames[0];
        return target && target.contentWindow === window ? 'yes' : 'no';
      } catch (e) {
        return 'unknown';
      }
    }

    function computeState(video, st) {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const isAtEnd =
        video.ended ||
        (st.hasPlayed && hasVideoJsEnded(doc)) ||
        (st.hasPlayed && duration > 1 && video.paused && currentTime >= duration - 0.8);
      if (isAtEnd) return 'ended';
      if (video.paused) return video.readyState < 2 ? 'loading' : 'paused';
      return 'playing';
    }

    function reportStatus(video, forcedState) {
      if (!video) return;
      const st = getOrCreateState(video);
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const state = forcedState || computeState(video, st);
      postMsg(window.top, MSG.VIDEO_STATUS, {
        state: state,
        currentTime: currentTime,
        duration: duration,
        muted: Boolean(video.muted)
      });
    }

    function triggerEnded(video, reason) {
      const st = getOrCreateState(video);
      if (st.endedNotified) return;
      st.endedNotified = true;
      clearStateTimers(st);
      st.playInFlight = false;
      st.playInFlightSince = 0;
      debugLog('video ended', reason || 'unknown', {
        currentTime: video.currentTime,
        duration: video.duration
      });
      reportStatus(video, 'ended');
      postMsg(window.parent, MSG.VIDEO_ENDED, {
        duration: Number.isFinite(video.duration) ? video.duration : 0
      });
    }

    function notifyVideoReady(video, st) {
      if (!video || !st || st.userPaused || st.confirmedSteadyPlay || !video.paused || video.ended) {
        return;
      }
      if (framePlayRequested || !settings.enabled || !settings.autoPlayNext) return;
      if (st.readyNotifyCount >= 8) return;
      st.readyNotifyCount += 1;
      debugLog('sending VIDEO_READY', st.readyNotifyCount);
      postMsg(window.parent, MSG.VIDEO_READY, { src: st.lastSrc || '' });
    }

    function maybeAutoPlay(video, st) {
      if (
        !video ||
        !st ||
        st.userPaused ||
        st.confirmedSteadyPlay ||
        !settings.enabled ||
        !settings.autoPlayNext ||
        !video.paused ||
        video.ended
      ) {
        return;
      }

      const auth = canSelfAuthorizePlay();
      if (framePlayRequested || auth === 'yes') {
        framePlayRequested = true;
        attemptPlayOnVideo(video, doc, st, hooks);
        return;
      }
      if (auth === 'no') {
        return;
      }

      // Cross-origin parent: handshake via VIDEO_READY, fallback to pendingAutoPlayUntil after 2 retries
      notifyVideoReady(video, st);
      if (st.readyNotifyCount >= 2) {
        getPendingAutoPlayUntil().then((until) => {
          if (
            until > Date.now() &&
            !st.userPaused &&
            !st.confirmedSteadyPlay &&
            settings.enabled &&
            settings.autoPlayNext &&
            video.paused &&
            !video.ended
          ) {
            framePlayRequested = true;
            attemptPlayOnVideo(video, doc, st, hooks);
          }
        });
      }
    }

    function bindVideo(video) {
      if (!video) return;
      if (video.dataset.cxanBound === 'direct') return;

      const src = video.currentSrc || video.getAttribute('src') || '';
      if (boundVideo === video) {
        const st = getOrCreateState(video);
        if (src && src !== st.lastSrc) {
          debugLog('video src changed', src);
          resetPlayState(st, src);
          framePlayRequested = false;
          maybeAutoPlay(video, st);
        }
        return;
      }

      if (video.dataset.cxanBound === 'frame') return;
      video.dataset.cxanBound = 'frame';
      boundVideo = video;
      const st = getOrCreateState(video);
      st.lastSrc = src;
      debugLog('bound video in frame', location.href);

      video.addEventListener('ended', () => {
        triggerEnded(video, 'ended-event');
      });

      video.addEventListener('playing', () => {
        st.userPaused = false;
        st.hasPlayed = true;
        st.playInFlight = false;
        st.playInFlightSince = 0;
        if (!st.playingSince) {
          st.playingSince = Date.now();
          st.playStartTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        }
        clearStateTimers(st);
        if (video.duration && video.currentTime < Math.max(video.duration - 3, 0)) {
          st.endedNotified = false;
        }
        setPendingAutoPlay(0);
        reportStatus(video, 'playing');
      });

      video.addEventListener('timeupdate', () => {
        const ct = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        if (ct - st.lastObservedTime > 0.2) {
          st.hasPlayed = true;
        }
        st.lastObservedTime = ct;
        updateSteadyPlay(video, st);
      });

      video.addEventListener('seeking', () => {
        if (video.duration && video.currentTime < Math.max(video.duration - 3, 0)) {
          st.endedNotified = false;
        }
        st.lastObservedTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      });

      video.addEventListener('pause', () => {
        st.playingSince = 0;
        const duration = Number.isFinite(video.duration) ? video.duration : 0;
        const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        if (
          st.hasPlayed &&
          (video.ended ||
            hasVideoJsEnded(doc) ||
            (duration > 1 && currentTime >= duration - 0.8))
        ) {
          triggerEnded(video, 'pause-near-end');
          return;
        }

        reportStatus(video, 'paused');

        if (wasRecentTrustedUserInput(doc, 1500) || st.confirmedSteadyPlay) {
          st.userPaused = true;
          framePlayRequested = false;
          clearStateTimers(st);
          st.playInFlight = false;
          st.playInFlightSince = 0;
          debugLog('manual pause respected');
        } else if (
          (framePlayRequested || canSelfAuthorizePlay() === 'yes') &&
          settings.enabled &&
          settings.autoPlayNext
        ) {
          debugLog('startup pause detected, retrying play');
          setTimeout(() => {
            if (
              video.paused &&
              !video.ended &&
              !st.userPaused &&
              !st.confirmedSteadyPlay &&
              settings.enabled &&
              settings.autoPlayNext
            ) {
              attemptPlayOnVideo(video, doc, st, hooks);
            }
          }, 500);
        }
      });

      video.addEventListener('loadedmetadata', () => {
        reportStatus(video);
        maybeAutoPlay(video, st);
      });

      video.addEventListener('canplay', () => {
        maybeAutoPlay(video, st);
      });

      reportStatus(video);
      maybeAutoPlay(video, st);
    }

    function checkVideoLoop() {
      const video = getVideoElementInDoc(doc);
      if (!video) return;
      bindVideo(video);
      const st = getOrCreateState(video);
      updateSteadyPlay(video, st);

      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      if (
        !st.endedNotified &&
        (video.ended ||
          (st.hasPlayed && hasVideoJsEnded(doc)) ||
          (st.hasPlayed && duration > 1 && video.paused && currentTime >= duration - 0.8))
      ) {
        triggerEnded(video, 'heartbeat-end');
        return;
      }

      maybeAutoPlay(video, st);
      reportStatus(video);
    }

    window.addEventListener('message', (event) => {
      if (!isValidMsg(event)) return;
      if (event.data.type === MSG.CMD_PLAY) {
        if (!settings.enabled || !settings.autoPlayNext) return;
        const video = getVideoElementInDoc(doc);
        if (!video) {
          framePlayRequested = true;
          debugLog('CMD_PLAY received before <video> mounted; queued');
          return;
        }
        const st = getOrCreateState(video);
        if (st.userPaused && !event.data.force) {
          debugLog('ignored CMD_PLAY because userPaused is true');
          return;
        }
        framePlayRequested = true;
        clearStateTimers(st);
        st.endedNotified = false;
        st.userPaused = false;
        st.confirmedSteadyPlay = false;
        st.playingSince = 0;
        st.playInFlight = false;
        st.playInFlightSince = 0;
        st.playAttemptCount = 0;
        st.lastBigPlayClickAt = 0;
        attemptPlayOnVideo(video, doc, st, hooks);
      }
    });

    const observer = new MutationObserver(() => {
      const v = getVideoElementInDoc(doc);
      if (v) bindVideo(v);
    });
    if (doc.documentElement) {
      observer.observe(doc.documentElement, { childList: true, subtree: true });
    }

    checkVideoLoop();
    heartbeatTimer = setInterval(checkVideoLoop, 1000);
    window.addEventListener('beforeunload', () => {
      if (boundVideo) {
        const st = videoStates.get(boundVideo);
        if (st) {
          st.playInFlight = false;
          st.playInFlightSince = 0;
          clearStateTimers(st);
        }
      }
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      observer.disconnect();
    });
  }

  // ==================== Card Frame Controller ====================
  function initCardController() {
    if (window.__cxanCardInit) return;
    window.__cxanCardInit = true;

    let reportTimer = null;
    const lastCardPlaySentAt = new WeakMap();

    function getVideoIframes() {
      return Array.from(document.querySelectorAll(VIDEO_IFRAME_SELECTOR));
    }

    function pickFirstTargetIframe(videoIframes) {
      if (!videoIframes || videoIframes.length === 0) return null;
      const unfinished = videoIframes.find((frame) => {
        const container = frame.closest ? frame.closest('.ans-attach-ct') : null;
        return !container || !container.classList.contains('ans-job-finished');
      });
      return unfinished || videoIframes[0];
    }

    function reportCardInfo() {
      const iframes = getVideoIframes();
      postMsg(window.top, MSG.CARD_INFO, {
        videoCount: iframes.length
      });
    }

    function scheduleCardInfo() {
      if (reportTimer) clearTimeout(reportTimer);
      reportTimer = setTimeout(reportCardInfo, 250);
    }

    function findNextVideoIframeIndex(eventSource, videoIframes) {
      const exactIdx = videoIframes.findIndex((frame) => frame.contentWindow === eventSource);
      if (exactIdx !== -1) {
        return exactIdx + 1 < videoIframes.length ? exactIdx + 1 : -1;
      }

      const allIframes = Array.from(document.querySelectorAll('iframe'));
      const senderFrame = allIframes.find((frame) => frame.contentWindow === eventSource);
      if (!senderFrame) return -1;

      for (let i = 0; i < videoIframes.length; i++) {
        const pos = senderFrame.compareDocumentPosition(videoIframes[i]);
        if (pos & Node.DOCUMENT_POSITION_FOLLOWING) {
          return i;
        }
      }
      return -1;
    }

    window.addEventListener('message', (event) => {
      if (!isValidMsg(event)) return;

      if (event.data.type === MSG.VIDEO_READY) {
        if (!settings.enabled || !settings.autoPlayNext || !event.source) return;
        const videoIframes = getVideoIframes();
        let targetFrame = pickFirstTargetIframe(videoIframes);
        if (!targetFrame) {
          const allIframes = Array.from(document.querySelectorAll('iframe'));
          if (allIframes.length === 1 && allIframes[0].contentWindow === event.source) {
            targetFrame = allIframes[0];
          }
        }
        if (targetFrame && targetFrame.contentWindow === event.source) {
          const lastSent = lastCardPlaySentAt.get(event.source) || 0;
          if (Date.now() - lastSent >= 1500) {
            lastCardPlaySentAt.set(event.source, Date.now());
            debugLog('card replied CMD_PLAY on VIDEO_READY');
            postMsg(event.source, MSG.CMD_PLAY, {});
          }
        }
        return;
      }

      if (event.data.type === MSG.VIDEO_ENDED) {
        const videoIframes = getVideoIframes();
        const nextIdx = findNextVideoIframeIndex(event.source, videoIframes);
        debugLog('card received VIDEO_ENDED', { nextIdx, total: videoIframes.length });

        if (nextIdx !== -1) {
          postMsg(window.top, MSG.REQUEST_NEXT, {
            scope: 'same-page',
            nextIndex: nextIdx,
            total: videoIframes.length
          });
        } else {
          postMsg(window.top, MSG.REQUEST_NEXT, {
            scope: 'chapter',
            total: videoIframes.length
          });
        }
        return;
      }

      if (event.data.type === MSG.CONFIRM_SAME_PAGE_NEXT) {
        const videoIframes = getVideoIframes();
        const nextIndex = event.data.nextIndex;
        const nextFrame = typeof nextIndex === 'number' ? videoIframes[nextIndex] : null;
        if (!nextFrame) {
          postMsg(window.top, MSG.REQUEST_NEXT, {
            scope: 'chapter',
            total: videoIframes.length
          });
          return;
        }
        try {
          nextFrame.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (e) {
          // ignore
        }
        setPendingAutoPlay(20000);
        setTimeout(() => {
          postMsg(nextFrame.contentWindow, MSG.CMD_PLAY, { force: true });
        }, 300);
      }
    });

    const observer = new MutationObserver(() => {
      scheduleCardInfo();
    });
    if (document.documentElement) {
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }

    reportCardInfo();
    setTimeout(reportCardInfo, 1200);
    window.addEventListener('beforeunload', () => {
      if (reportTimer) clearTimeout(reportTimer);
      observer.disconnect();
    });
  }

  // ==================== Top Study Frame Controller & HUD ====================
  function initTopStudyController() {
    let hudEl = null;
    let els = {};
    let currentStatus = {
      state: 'idle',
      text: '等待视频加载…',
      currentTime: 0,
      duration: 0,
      muted: false
    };
    const MAX_CONSECUTIVE_NO_VIDEO = 10;
    let consecutiveNoVideoCount = 0;
    let noVideoHandledForSnap = '';
    let lastKnownNavSnap = '';
    let cardVideoCount = null;
    let lastVideoHeartbeat = 0;
    let noVideoCheckTimer = null;
    let countdownTimer = null;
    let countdownEndAt = 0;
    let countdownTotalMs = 0;
    let lastCountdownStartedAt = 0;
    let lastAdvanceAt = 0;
    let pendingTarget = null;
    let noticeTimer = null;
    let directVerifyTimer = null;
    let directFallbackTimer = null;
    let finishTipTimer = null;
    const directVideoStates = new WeakMap();
    let topPlaySentAt = new WeakMap();

    function buildHud() {
      if (document.getElementById('cxan-hud')) return;
      hudEl = document.createElement('div');
      hudEl.id = 'cxan-hud';

      hudEl.innerHTML = [
        '<div class="cxan-header" id="cxan-drag-handle">',
        '  <div class="cxan-title-wrap">',
        '    <span class="cxan-dot" id="cxan-dot"></span>',
        '    <span class="cxan-title" id="cxan-header-title">' + HUD_TITLE + '</span>',
        '  </div>',
        '  <div class="cxan-header-actions">',
        '    <label class="cxan-switch" title="开启或暂停自动连播">',
        '      <input type="checkbox" id="cxan-toggle-enabled">',
        '      <span class="cxan-slider"></span>',
        '    </label>',
        '    <button type="button" class="cxan-icon-btn" id="cxan-collapse-btn" title="折叠或展开">−</button>',
        '  </div>',
        '</div>',
        '<div class="cxan-body">',
        '  <div class="cxan-status-row">',
        '    <span class="cxan-status-text" id="cxan-status-text">等待视频加载…</span>',
        '    <span class="cxan-time" id="cxan-time">--:-- / --:--</span>',
        '  </div>',
        '  <div class="cxan-progress">',
        '    <div class="cxan-progress-bar" id="cxan-progress-bar"></div>',
        '  </div>',
        '  <div id="cxan-countdown">',
        '    <div class="cxan-countdown-label" id="cxan-countdown-label">即将切换…</div>',
        '    <div class="cxan-countdown-track">',
        '      <div class="cxan-countdown-bar" id="cxan-countdown-bar"></div>',
        '    </div>',
        '    <div class="cxan-countdown-actions">',
        '      <button type="button" class="cxan-btn cxan-btn-primary" id="cxan-go-now">立即切换</button>',
        '      <button type="button" class="cxan-btn cxan-btn-neutral" id="cxan-cancel-btn">取消</button>',
        '    </div>',
        '  </div>',
        '  <div id="cxan-notice"></div>',
        '  <div class="cxan-footer">',
        '    <span class="cxan-meta" id="cxan-meta"></span>',
        '    <button type="button" class="cxan-next-btn" id="cxan-manual-next">下一节 ⏭</button>',
        '  </div>',
        '</div>'
      ].join('\n');

      (document.body || document.documentElement).appendChild(hudEl);

      els = {
        dragHandle: hudEl.querySelector('#cxan-drag-handle'),
        dot: hudEl.querySelector('#cxan-dot'),
        headerTitle: hudEl.querySelector('#cxan-header-title'),
        toggleEnabled: hudEl.querySelector('#cxan-toggle-enabled'),
        collapseBtn: hudEl.querySelector('#cxan-collapse-btn'),
        statusText: hudEl.querySelector('#cxan-status-text'),
        time: hudEl.querySelector('#cxan-time'),
        progressBar: hudEl.querySelector('#cxan-progress-bar'),
        countdown: hudEl.querySelector('#cxan-countdown'),
        countdownLabel: hudEl.querySelector('#cxan-countdown-label'),
        countdownBar: hudEl.querySelector('#cxan-countdown-bar'),
        goNowBtn: hudEl.querySelector('#cxan-go-now'),
        cancelBtn: hudEl.querySelector('#cxan-cancel-btn'),
        notice: hudEl.querySelector('#cxan-notice'),
        meta: hudEl.querySelector('#cxan-meta'),
        manualNextBtn: hudEl.querySelector('#cxan-manual-next')
      };

      els.toggleEnabled.addEventListener('change', () => {
        const nextEnabled = Boolean(els.toggleEnabled.checked);
        saveSettings({ enabled: nextEnabled });
        if (!nextEnabled) {
          cancelCountdown();
        }
        renderHud();
      });

      els.collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        saveSettings({ hudCollapsed: !settings.hudCollapsed });
        renderHud();
      });

      els.goNowBtn.addEventListener('click', () => {
        const target = pendingTarget;
        cancelCountdown();
        advanceNext(target);
      });

      els.cancelBtn.addEventListener('click', () => {
        noVideoHandledForSnap = navSnapshot();
        cancelCountdown();
        currentStatus.text = '已取消本次自动切换';
        renderHud();
      });

      els.manualNextBtn.addEventListener('click', () => {
        cancelCountdown();
        consecutiveNoVideoCount = 0;
        noVideoHandledForSnap = '';
        lastAdvanceAt = 0;
        advanceNext({ scope: 'chapter' });
      });

      setupDragging();
      renderHud();
    }

    function setupDragging() {
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let startLeft = 0;
      let startTop = 0;

      els.dragHandle.addEventListener('mousedown', (e) => {
        if (e.target.closest('button, label, input')) return;
        dragging = true;
        const rect = hudEl.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        startLeft = rect.left;
        startTop = rect.top;
        hudEl.style.right = 'auto';
        hudEl.style.bottom = 'auto';
        hudEl.style.left = startLeft + 'px';
        hudEl.style.top = startTop + 'px';
        e.preventDefault();
      });

      window.addEventListener('mousemove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        const maxLeft = Math.max(8, window.innerWidth - hudEl.offsetWidth - 8);
        const maxTop = Math.max(8, window.innerHeight - hudEl.offsetHeight - 8);
        const nextLeft = Math.min(maxLeft, Math.max(8, startLeft + dx));
        const nextTop = Math.min(maxTop, Math.max(8, startTop + dy));
        hudEl.style.left = nextLeft + 'px';
        hudEl.style.top = nextTop + 'px';
      });

      window.addEventListener('mouseup', () => {
        dragging = false;
      });
    }

    function showNotice(text, level, autoHideMs) {
      if (!hudEl || !els.notice) return;
      if (noticeTimer) {
        clearTimeout(noticeTimer);
        noticeTimer = null;
      }
      if (!text) {
        els.notice.className = '';
        els.notice.textContent = '';
        return;
      }
      els.notice.textContent = text;
      els.notice.className = 'cxan-show' + (level === 'warn' ? ' cxan-warn' : '');
      if (autoHideMs > 0) {
        noticeTimer = setTimeout(() => {
          els.notice.className = '';
          els.notice.textContent = '';
        }, autoHideMs);
      }
    }

    function applyVideoStatus(state, currentTime, duration, muted) {
      lastVideoHeartbeat = Date.now();
      consecutiveNoVideoCount = 0;
      if (noVideoCheckTimer) {
        clearTimeout(noVideoCheckTimer);
        noVideoCheckTimer = null;
      }
      if (countdownTimer && pendingTarget && pendingTarget.reason === 'no-video') {
        cancelCountdown();
      }
      currentStatus.state = state || 'idle';
      currentStatus.currentTime = typeof currentTime === 'number' ? currentTime : 0;
      currentStatus.duration = typeof duration === 'number' ? duration : 0;
      currentStatus.muted = Boolean(muted);

      if (state === 'playing') {
        currentStatus.text = muted ? '正在播放（静音）' : '正在播放';
        if (!muted && els.notice && els.notice.classList.contains('cxan-warn')) {
          showNotice('');
        }
        if (
          countdownTimer &&
          currentStatus.duration > 0 &&
          currentStatus.currentTime < currentStatus.duration - 2
        ) {
          cancelCountdown();
        }
      } else if (state === 'paused') {
        currentStatus.text = '已暂停';
      } else if (state === 'loading') {
        currentStatus.text = '正在加载视频…';
      } else if (state === 'ended') {
        currentStatus.text = settings.enabled ? '视频已播放结束' : '视频已结束（自动连播已关闭）';
      }
      renderHud();
    }

    function renderHud() {
      if (!hudEl) return;
      hudEl.classList.toggle('cxan-hidden', !settings.showHud);
      hudEl.classList.toggle('cxan-collapsed', Boolean(settings.hudCollapsed));

      els.toggleEnabled.checked = Boolean(settings.enabled);
      els.collapseBtn.textContent = settings.hudCollapsed ? '+' : '−';
      els.collapseBtn.title = settings.hudCollapsed ? '展开浮窗' : '折叠浮窗';

      let dotClass = 'cxan-dot';
      if (countdownTimer) {
        dotClass += ' cxan-countdown';
      } else if (!settings.enabled) {
        dotClass += ' cxan-off';
      } else if (currentStatus.state === 'playing') {
        dotClass += ' cxan-playing';
      } else if (
        currentStatus.state === 'paused' ||
        currentStatus.state === 'ended' ||
        currentStatus.state === 'no-video'
      ) {
        dotClass += ' cxan-paused';
      }
      els.dot.className = dotClass;

      if (settings.hudCollapsed) {
        if (countdownTimer) {
          const remain = Math.max(0, Math.ceil((countdownEndAt - Date.now()) / 1000));
          els.headerTitle.textContent = '切换 ' + remain + 's';
        } else if (!settings.enabled) {
          els.headerTitle.textContent = '连播已关';
        } else if (currentStatus.state === 'playing') {
          els.headerTitle.textContent = '连播中';
        } else {
          els.headerTitle.textContent = '自动连播';
        }
      } else {
        els.headerTitle.textContent = HUD_TITLE;
      }

      els.statusText.textContent = currentStatus.text;
      els.time.textContent =
        formatTime(currentStatus.currentTime) + ' / ' + formatTime(currentStatus.duration);

      const pct =
        currentStatus.duration > 0
          ? Math.min(100, Math.max(0, (currentStatus.currentTime / currentStatus.duration) * 100))
          : 0;
      els.progressBar.style.width = pct.toFixed(1) + '%';

      const metaParts = [];
      if (!settings.enabled) {
        metaParts.push('已暂停');
      } else {
        metaParts.push('倒计时 ' + settings.delaySeconds + 's');
      }
      if (typeof cardVideoCount === 'number' && cardVideoCount > 1) {
        metaParts.push('本页 ' + cardVideoCount + ' 个视频');
      }
      els.meta.textContent = metaParts.join(' · ');
    }

    function cancelCountdown() {
      if (countdownTimer) {
        clearInterval(countdownTimer);
        countdownTimer = null;
      }
      pendingTarget = null;
      if (els.countdown) {
        els.countdown.classList.remove('cxan-show');
      }
      renderHud();
    }

    function scheduleNoVideoCheck(delayMs) {
      if (noVideoCheckTimer) clearTimeout(noVideoCheckTimer);
      const startedAt = Date.now();
      const waitMs =
        typeof delayMs === 'number'
          ? delayMs
          : cardVideoCount === 0
            ? 2500
            : typeof cardVideoCount === 'number' && cardVideoCount > 0
              ? 8000
              : 3500;
      noVideoCheckTimer = setTimeout(() => {
        noVideoCheckTimer = null;
        if (lastVideoHeartbeat >= startedAt) return;
        if (collectSameOriginVideos(document).length > 0) {
          runDirectFallbackScan();
          return;
        }

        currentStatus.state = 'no-video';
        currentStatus.currentTime = 0;
        currentStatus.duration = 0;
        const snap = navSnapshot();

        if (settings.enabled && settings.autoSkipNoVideo) {
          if (noVideoHandledForSnap && noVideoHandledForSnap === snap) {
            renderHud();
            return;
          }
          if (consecutiveNoVideoCount >= MAX_CONSECUTIVE_NO_VIDEO) {
            currentStatus.text = '连续无视频页过多，已暂停';
            showNotice(
              '已连续跳过 ' + MAX_CONSECUTIVE_NO_VIDEO + ' 个无视频页面，暂停等待手动操作',
              'warn'
            );
            renderHud();
            return;
          }
          noVideoHandledForSnap = snap;
          consecutiveNoVideoCount += 1;
          currentStatus.text = '当前页无视频，准备切换下一节';
          startCountdown({ scope: 'chapter', reason: 'no-video' });
        } else {
          currentStatus.text = '当前页无视频，已等待手动操作';
          renderHud();
        }
      }, waitMs);
    }

    function startCountdown(target) {
      if (!settings.enabled) {
        currentStatus.state = 'ended';
        currentStatus.text = '视频已结束（自动连播已关闭）';
        renderHud();
        return;
      }

      const now = Date.now();
      if (countdownTimer && now - lastCountdownStartedAt < 1500) {
        debugLog('ignored duplicate startCountdown (active)');
        return;
      }
      if (now - lastAdvanceAt < 2000) {
        debugLog('ignored duplicate startCountdown (recently advanced)');
        return;
      }

      cancelCountdown();
      lastCountdownStartedAt = now;
      pendingTarget = target || { scope: 'chapter' };

      const delaySec = Math.max(0, Math.min(15, parseInt(settings.delaySeconds, 10) || 0));
      if (delaySec === 0) {
        const t = pendingTarget;
        pendingTarget = null;
        advanceNext(t);
        return;
      }

      const targetLabel =
        pendingTarget.scope === 'same-page' || pendingTarget.scope === 'direct-same-page'
          ? '本页下一个视频'
          : '下一节 / 下一标签';
      countdownTotalMs = delaySec * 1000;
      countdownEndAt = Date.now() + countdownTotalMs;
      els.countdown.classList.add('cxan-show');

      const tick = () => {
        const remainMs = countdownEndAt - Date.now();
        if (remainMs <= 0) {
          const t = pendingTarget;
          cancelCountdown();
          advanceNext(t);
          return;
        }
        const remainSec = Math.ceil(remainMs / 1000);
        els.countdownLabel.textContent =
          pendingTarget && pendingTarget.reason === 'no-video'
            ? '本页无视频，' + remainSec + ' 秒后切换到' + targetLabel
            : remainSec + ' 秒后切换到' + targetLabel;
        const pct = Math.max(0, Math.min(100, (remainMs / countdownTotalMs) * 100));
        els.countdownBar.style.width = pct.toFixed(1) + '%';
        renderHud();
      };

      tick();
      countdownTimer = setInterval(tick, 200);
    }

    // ==================== Same-Origin Direct Fallback ====================
    function collectSameOriginVideos(rootDoc) {
      const results = [];
      const visited = new Set();

      function walk(doc, hostIframe) {
        if (!doc || visited.has(doc)) return;
        visited.add(doc);

        let videos = [];
        try {
          videos = Array.from(doc.querySelectorAll('video'));
        } catch (e) {
          return;
        }
        for (const video of videos) {
          if (isInsideHud(video)) continue;
          results.push({ video: video, doc: doc, iframe: hostIframe || null });
        }

        let frames = [];
        try {
          frames = Array.from(doc.querySelectorAll('iframe'));
        } catch (e) {
          return;
        }
        for (const frame of frames) {
          if (isInsideHud(frame)) continue;
          let childDoc = null;
          try {
            childDoc = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document);
          } catch (e) {
            // cross-origin iframe, safely skipped
          }
          if (childDoc) {
            walk(childDoc, frame);
          }
        }
      }

      walk(rootDoc, null);
      return results;
    }

    function getDirectState(video) {
      let st = directVideoStates.get(video);
      if (!st) {
        st = createVideoState(video.currentSrc || video.getAttribute('src') || '');
        directVideoStates.set(video, st);
      }
      return st;
    }

    function directHooks() {
      return {
        onStatus: function (video, forcedState) {
          const duration = Number.isFinite(video.duration) ? video.duration : 0;
          const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
          applyVideoStatus(
            forcedState || (video.paused ? 'paused' : 'playing'),
            currentTime,
            duration,
            video.muted
          );
        },
        onNotice: function (text, level) {
          showNotice(text, level || 'info', level === 'warn' ? 8000 : 5000);
        }
      };
    }

    function handleDirectVideoEnded(video) {
      const st = getDirectState(video);
      if (st.endedNotified) return;
      st.endedNotified = true;
      clearStateTimers(st);
      st.playInFlight = false;
      st.playInFlightSince = 0;
      debugLog('direct video ended');
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      applyVideoStatus('ended', currentTime, duration, video.muted);

      const list = collectSameOriginVideos(document);
      const idx = list.findIndex((item) => item.video === video);
      if (idx !== -1 && idx + 1 < list.length) {
        const nextItem = list[idx + 1];
        startCountdown({
          scope: 'direct-same-page',
          nextVideo: nextItem.video,
          nextDoc: nextItem.doc,
          nextIframe: nextItem.iframe
        });
      } else {
        startCountdown({ scope: 'chapter' });
      }
    }

    function bindDirectVideo(item) {
      const { video, doc } = item;
      if (!video || video.dataset.cxanBound) return;
      video.dataset.cxanBound = 'direct';
      attachTrustedInputTracker(doc);
      const st = getDirectState(video);
      debugLog('bound direct same-origin video');

      video.addEventListener('ended', () => {
        handleDirectVideoEnded(video);
      });

      video.addEventListener('playing', () => {
        st.userPaused = false;
        st.hasPlayed = true;
        st.playInFlight = false;
        st.playInFlightSince = 0;
        if (!st.playingSince) {
          st.playingSince = Date.now();
          st.playStartTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        }
        clearStateTimers(st);
        if (video.duration && video.currentTime < Math.max(video.duration - 3, 0)) {
          st.endedNotified = false;
        }
        setPendingAutoPlay(0);
        applyVideoStatus(
          'playing',
          Number.isFinite(video.currentTime) ? video.currentTime : 0,
          Number.isFinite(video.duration) ? video.duration : 0,
          video.muted
        );
      });

      video.addEventListener('timeupdate', () => {
        const ct = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        if (ct - st.lastObservedTime > 0.2) {
          st.hasPlayed = true;
        }
        st.lastObservedTime = ct;
        updateSteadyPlay(video, st);
      });

      video.addEventListener('seeking', () => {
        if (video.duration && video.currentTime < Math.max(video.duration - 3, 0)) {
          st.endedNotified = false;
        }
        st.lastObservedTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      });

      video.addEventListener('pause', () => {
        st.playingSince = 0;
        const duration = Number.isFinite(video.duration) ? video.duration : 0;
        const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        if (
          st.hasPlayed &&
          (video.ended ||
            hasVideoJsEnded(doc) ||
            (duration > 1 && currentTime >= duration - 0.8))
        ) {
          handleDirectVideoEnded(video);
          return;
        }

        applyVideoStatus('paused', currentTime, duration, video.muted);

        if (wasRecentTrustedUserInput(doc, 1500) || st.confirmedSteadyPlay) {
          st.userPaused = true;
          clearStateTimers(st);
          st.playInFlight = false;
          st.playInFlightSince = 0;
          debugLog('direct manual pause respected');
        } else if (settings.enabled && settings.autoPlayNext) {
          debugLog('direct startup pause detected, retrying play');
          setTimeout(() => {
            if (
              video.paused &&
              !video.ended &&
              !st.userPaused &&
              !st.confirmedSteadyPlay &&
              settings.enabled &&
              settings.autoPlayNext
            ) {
              attemptPlayOnVideo(video, doc, st, directHooks());
            }
          }, 500);
        }
      });
    }

    function runDirectFallbackScan() {
      const currentSnap = navSnapshot();
      if (lastKnownNavSnap && currentSnap !== lastKnownNavSnap) {
        lastKnownNavSnap = currentSnap;
        if (Date.now() - lastAdvanceAt > 2500) {
          noVideoHandledForSnap = '';
          cardVideoCount = null;
          scheduleNoVideoCheck(4000);
        }
      } else if (!lastKnownNavSnap) {
        lastKnownNavSnap = currentSnap;
      }

      if (Date.now() - lastVideoHeartbeat <= 2500) return;

      const list = collectSameOriginVideos(document);
      if (list.length === 0) return;

      if (cardVideoCount === null) {
        cardVideoCount = list.length;
      }

      for (const item of list) {
        const st = getDirectState(item.video);
        const src = item.video.currentSrc || item.video.getAttribute('src') || '';
        if (item.video.dataset.cxanBound === 'direct' && src && src !== st.lastSrc) {
          resetPlayState(st, src);
        }
        if (!item.video.dataset.cxanBound) {
          bindDirectVideo(item);
        }
      }

      const activeItem = list.find((item) => !item.video.paused) || list[0];
      const av = activeItem.video;
      const ast = getDirectState(av);
      updateSteadyPlay(av, ast);
      const duration = Number.isFinite(av.duration) ? av.duration : 0;
      const currentTime = Number.isFinite(av.currentTime) ? av.currentTime : 0;

      if (
        !ast.endedNotified &&
        (av.ended ||
          (ast.hasPlayed && hasVideoJsEnded(activeItem.doc)) ||
          (ast.hasPlayed && duration > 1 && av.paused && currentTime >= duration - 0.8))
      ) {
        handleDirectVideoEnded(av);
      } else {
        let state = 'paused';
        if (av.ended || (ast.hasPlayed && hasVideoJsEnded(activeItem.doc))) {
          state = 'ended';
        } else if (!av.paused) {
          state = 'playing';
        } else if (av.readyState < 2) {
          state = 'loading';
        }
        applyVideoStatus(state, currentTime, duration, av.muted);
      }

      if (settings.enabled && settings.autoPlayNext && list.length > 0) {
        const firstTarget = list[0];
        const fst = getDirectState(firstTarget.video);
        if (!firstTarget.video.ended && firstTarget.video.paused && !fst.userPaused && !fst.confirmedSteadyPlay) {
          attemptPlayOnVideo(firstTarget.video, firstTarget.doc, fst, directHooks());
        }
      }
    }

    // ==================== Navigation Helpers ====================
    function findFinishTipNextButton() {
      const selectors = [
        '.maskDiv.jobFinishTip .nextChapter',
        '.jobFinishTip .nextChapter',
        '.bluebtn02.prebutton.nextChapter'
      ];
      for (const sel of selectors) {
        const list = Array.from(document.querySelectorAll(sel));
        for (const el of list) {
          if (isInsideHud(el) || !isVisibleElement(el) || isQuizWarningModal(el)) continue;
          return el;
        }
      }
      return null;
    }

    function findNextTabElement() {
      // Modern UI: .prev_tab .prev_ul li
      const modernTabs = Array.from(document.querySelectorAll('.prev_tab .prev_ul li')).filter(
        (el) => !isInsideHud(el)
      );
      if (modernTabs.length > 1) {
        const activeIdx = modernTabs.findIndex(
          (li) => li.classList.contains('active') || Boolean(li.querySelector('.active'))
        );
        if (activeIdx !== -1) {
          for (let i = activeIdx + 1; i < modernTabs.length; i++) {
            if (isVisibleElement(modernTabs[i])) {
              const link = modernTabs[i].querySelector('a');
              if (link && (link.getAttribute('href') || link.getAttribute('onclick'))) {
                return link;
              }
              return modernTabs[i];
            }
          }
        }
      }

      // Classic UI: .tabtags span[id^="dct"]
      const classicTabs = Array.from(document.querySelectorAll('.tabtags span[id^="dct"]')).filter(
        (el) => !isInsideHud(el)
      );
      if (classicTabs.length > 1) {
        const activeIdx = classicTabs.findIndex((sp) => sp.classList.contains('currents'));
        if (activeIdx !== -1) {
          for (let i = activeIdx + 1; i < classicTabs.length; i++) {
            if (isVisibleElement(classicTabs[i])) {
              return classicTabs[i];
            }
          }
        }
      }

      return null;
    }

    function findNextButtonElement() {
      const prioritySelectors = [
        '#prevNextFocusNext',
        '.jb_btn.next_btn',
        '.prev_next.next',
        '.next_btn',
        '.nextChapter',
        '.orientationright'
      ];
      for (const sel of prioritySelectors) {
        const list = Array.from(document.querySelectorAll(sel));
        for (const el of list) {
          if (isInsideHud(el) || !isVisibleElement(el)) continue;
          if (sel === '.nextChapter' && isQuizWarningModal(el)) continue;
          return el;
        }
      }

      const jbBtns = Array.from(document.querySelectorAll('.jb_btn'));
      for (const btn of jbBtns) {
        if (isInsideHud(btn) || !isVisibleElement(btn) || isQuizWarningModal(btn)) continue;
        const text = (btn.innerText || btn.textContent || '').trim();
        if (text.includes('下一节') || text.includes('下一章')) {
          return btn;
        }
      }

      const candidates = Array.from(document.querySelectorAll('a, button, span, div'));
      for (const el of candidates) {
        if (isInsideHud(el) || !isVisibleElement(el) || isQuizWarningModal(el)) continue;
        if (el.children.length > 2) continue;
        const text = (el.innerText || el.textContent || '').trim();
        if (text === '下一节' || text === '下一个' || text === '下一章') {
          return el;
        }
      }

      return null;
    }

    function findNextCatalogElement() {
      // Modern UI sidebar catalog
      const modernItems = Array.from(
        document.querySelectorAll('.posCatalog_select:not(.firstLayer)')
      ).filter((el) => !isInsideHud(el));
      if (modernItems.length > 0) {
        const activeIdx = modernItems.findIndex(
          (el) => el.classList.contains('posCatalog_active') || Boolean(el.querySelector('.posCatalog_active'))
        );
        if (activeIdx !== -1 && activeIdx + 1 < modernItems.length) {
          const nextItem = modernItems[activeIdx + 1];
          return (
            nextItem.querySelector('.posCatalog_name') ||
            nextItem.querySelector('span[onclick]') ||
            nextItem.querySelector('a[onclick]') ||
            nextItem
          );
        }
      }

      // Fallback: getTeacherAjax links/spans
      const ajaxItems = Array.from(
        document.querySelectorAll('span[onclick*="getTeacherAjax"], a[onclick*="getTeacherAjax"]')
      ).filter((el) => !isInsideHud(el));
      if (ajaxItems.length > 0) {
        const activeIdx = ajaxItems.findIndex(
          (el) =>
            el.classList.contains('posCatalog_active') ||
            el.classList.contains('currents') ||
            Boolean(el.closest('.posCatalog_active, .currents'))
        );
        if (activeIdx !== -1 && activeIdx + 1 < ajaxItems.length) {
          return ajaxItems[activeIdx + 1];
        }
      }

      // Classic UI sidebar catalog
      const classicItems = Array.from(document.querySelectorAll('.cells .ncells')).filter(
        (el) => !isInsideHud(el)
      );
      if (classicItems.length > 0) {
        const activeIdx = classicItems.findIndex(
          (el) => el.classList.contains('currents') || Boolean(el.querySelector('.currents'))
        );
        if (activeIdx !== -1 && activeIdx + 1 < classicItems.length) {
          const nextItem = classicItems[activeIdx + 1];
          return nextItem.querySelector('a') || nextItem;
        }
      }

      return null;
    }

    function navSnapshot() {
      const activeCat = document.querySelector('.posCatalog_active, .ncells .currents');
      const activeTab = document.querySelector('.prev_tab .prev_ul li.active, .tabtags span.currents');
      const mainIframe = document.querySelector('#iframe');
      return [
        activeCat ? (activeCat.innerText || activeCat.textContent || '').trim() : '',
        activeTab ? (activeTab.innerText || activeTab.textContent || '').trim() : '',
        mainIframe ? mainIframe.getAttribute('src') || '' : ''
      ].join('||');
    }

    function clearNavTimers() {
      if (finishTipTimer) {
        clearTimeout(finishTipTimer);
        finishTipTimer = null;
      }
      if (directFallbackTimer) {
        clearTimeout(directFallbackTimer);
        directFallbackTimer = null;
      }
    }

    function advanceNext(target) {
      clearNavTimers();
      lastAdvanceAt = Date.now();
      if (settings.autoPlayNext) {
        setPendingAutoPlay(20000);
      }

      if (target && target.scope === 'direct-same-page' && target.nextVideo) {
        currentStatus.state = 'loading';
        currentStatus.text = '正在切换到本页下一个视频…';
        showNotice('');
        renderHud();
        try {
          (target.nextIframe || target.nextVideo).scrollIntoView({
            behavior: 'smooth',
            block: 'center'
          });
        } catch (e) {
          // ignore
        }
        const st = getDirectState(target.nextVideo);
        clearStateTimers(st);
        st.endedNotified = false;
        st.userPaused = false;
        st.confirmedSteadyPlay = false;
        st.playingSince = 0;
        st.playInFlight = false;
        st.playInFlightSince = 0;
        st.playAttemptCount = 0;
        st.lastBigPlayClickAt = 0;
        setTimeout(() => {
          attemptPlayOnVideo(target.nextVideo, target.nextDoc || document, st, directHooks());
        }, 300);
        return;
      }

      if (target && target.scope === 'same-page' && target.cardWindow) {
        currentStatus.state = 'loading';
        currentStatus.text = '正在切换到本页下一个视频…';
        showNotice('');
        renderHud();
        postMsg(target.cardWindow, MSG.CONFIRM_SAME_PAGE_NEXT, {
          nextIndex: target.nextIndex
        });
        return;
      }

      const beforeSnap = navSnapshot();
      let usedCatalog = false;
      let clicked = false;
      noVideoHandledForSnap = '';
      topPlaySentAt = new WeakMap();

      const finishTipBtn = findFinishTipNextButton();
      if (finishTipBtn) {
        debugLog('clicking finishTip nextChapter');
        currentStatus.state = 'loading';
        currentStatus.text = '正在确认切换到下一节…';
        showNotice('');
        renderHud();
        cardVideoCount = null;
        finishTipBtn.click();
        clicked = true;
      }

      if (!clicked) {
        const nextTab = findNextTabElement();
        if (nextTab) {
          debugLog('clicking next tab', nextTab);
          currentStatus.state = 'loading';
          currentStatus.text = '正在切换到下一个标签页…';
          showNotice('');
          renderHud();
          cardVideoCount = null;
          nextTab.click();
          clicked = true;
        }
      }

      if (!clicked) {
        const nextBtn = findNextButtonElement();
        if (nextBtn) {
          debugLog('clicking next button', nextBtn);
          currentStatus.state = 'loading';
          currentStatus.text = '正在切换到下一节…';
          showNotice('');
          renderHud();
          cardVideoCount = null;
          nextBtn.click();
          clicked = true;
        }
      }

      if (!clicked) {
        const nextCatalog = findNextCatalogElement();
        if (nextCatalog) {
          debugLog('clicking next catalog item', nextCatalog);
          currentStatus.state = 'loading';
          currentStatus.text = '正在从目录切换到下一节…';
          showNotice('');
          renderHud();
          cardVideoCount = null;
          nextCatalog.click();
          usedCatalog = true;
          clicked = true;
        }
      }

      if (!clicked) {
        if (noVideoCheckTimer) {
          clearTimeout(noVideoCheckTimer);
          noVideoCheckTimer = null;
        }
        noVideoHandledForSnap = navSnapshot();
        setPendingAutoPlay(0);
        currentStatus.state = 'paused';
        currentStatus.text = '未找到下一节入口';
        showNotice('未能自动切换，请手动点击下一节或目录', 'warn');
        renderHud();
        return;
      }

      scheduleNoVideoCheck();

      if (!usedCatalog) {
        finishTipTimer = setTimeout(() => {
          const tipBtn = findFinishTipNextButton();
          if (tipBtn) {
            debugLog('clicking delayed finishTip nextChapter');
            tipBtn.click();
          }
        }, 600);

        directFallbackTimer = setTimeout(() => {
          if (navSnapshot() === beforeSnap && lastVideoHeartbeat <= lastAdvanceAt) {
            const fallbackCat = findNextCatalogElement();
            if (fallbackCat) {
              debugLog('nav unchanged, falling back to catalog', fallbackCat);
              currentStatus.state = 'loading';
              currentStatus.text = '正在从目录切换到下一节…';
              renderHud();
              cardVideoCount = null;
              fallbackCat.click();
              scheduleNoVideoCheck();
            } else {
              if (noVideoCheckTimer) {
                clearTimeout(noVideoCheckTimer);
                noVideoCheckTimer = null;
              }
              noVideoHandledForSnap = navSnapshot();
              setPendingAutoPlay(0);
              currentStatus.state = 'paused';
              currentStatus.text = '未能自动切换';
              showNotice('未能自动切换，请手动点击下一节或目录', 'warn');
              renderHud();
            }
          }
        }, 2500);
      }
    }

    window.addEventListener('message', (event) => {
      if (!isValidMsg(event)) return;
      const data = event.data;

      if (data.type === MSG.VIDEO_STATUS) {
        applyVideoStatus(data.state, data.currentTime, data.duration, data.muted);
        return;
      }

      if (data.type === MSG.CARD_INFO) {
        cardVideoCount = typeof data.videoCount === 'number' ? data.videoCount : 0;
        if (
          cardVideoCount === 0 &&
          !noVideoCheckTimer &&
          !countdownTimer &&
          currentStatus.state !== 'no-video'
        ) {
          scheduleNoVideoCheck();
        }
        renderHud();
        return;
      }

      if (data.type === MSG.VIDEO_READY) {
        if (settings.enabled && settings.autoPlayNext && event.source) {
          const lastSent = topPlaySentAt.get(event.source) || 0;
          if (Date.now() - lastSent >= 1500) {
            topPlaySentAt.set(event.source, Date.now());
            debugLog('top replied CMD_PLAY on VIDEO_READY');
            postMsg(event.source, MSG.CMD_PLAY, {});
          }
        }
        return;
      }

      if (data.type === MSG.NOTICE) {
        showNotice(data.text, data.level || 'info', data.level === 'warn' ? 8000 : 5000);
        return;
      }

      if (data.type === MSG.REQUEST_NEXT) {
        if (data.scope === 'same-page') {
          startCountdown({
            scope: 'same-page',
            nextIndex: data.nextIndex,
            cardWindow: event.source
          });
        } else {
          startCountdown({ scope: 'chapter' });
        }
        return;
      }

      // Direct 2-layer fallback when video frame's parent is window.top
      if (data.type === MSG.VIDEO_ENDED) {
        startCountdown({ scope: 'chapter' });
      }
    });

    buildHud();
    lastKnownNavSnap = navSnapshot();
    scheduleNoVideoCheck();
    directVerifyTimer = setInterval(runDirectFallbackScan, 1500);
    setTimeout(runDirectFallbackScan, 1200);
    window.addEventListener('beforeunload', () => {
      clearNavTimers();
      if (directVerifyTimer) clearInterval(directVerifyTimer);
    });

    return {
      onSettingsChange: function () {
        if (!settings.enabled && countdownTimer) {
          cancelCountdown();
        }
        if (
          !settings.autoSkipNoVideo &&
          countdownTimer &&
          pendingTarget &&
          pendingTarget.reason === 'no-video'
        ) {
          cancelCountdown();
          currentStatus.text = '当前页无视频，已等待手动操作';
        }
        if (
          settings.enabled &&
          settings.autoSkipNoVideo &&
          currentStatus.state === 'no-video' &&
          !countdownTimer
        ) {
          noVideoHandledForSnap = '';
          scheduleNoVideoCheck(800);
        }
        renderHud();
      }
    };
  }

  // ==================== Bootstrap ====================
  let topHudHook = null;

  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes[STORAGE_KEY_SETTINGS]) return;
      const newVal = changes[STORAGE_KEY_SETTINGS].newValue;
      if (newVal && typeof newVal === 'object') {
        settings = Object.assign({}, DEFAULT_SETTINGS, newVal);
        if (topHudHook && typeof topHudHook.onSettingsChange === 'function') {
          topHudHook.onSettingsChange();
        }
      }
    });
  } catch (e) {
    // ignore
  }

  loadSettings().then(() => {
    const roles = detectRoles();
    debugLog('boot', location.href, roles);

    if (roles.isTopStudyFrame) {
      topHudHook = initTopStudyController();
    }
    if (roles.isCardFrame) {
      initCardController();
    }
    if (roles.isVideoFrame || (roles.isTopStudyFrame && roles.hasVideoDom)) {
      initVideoController();
    }

    // Lazy role activation for dynamically populated non-top frames (up to 15s)
    if (!roles.isTop && !roles.isCardFrame && !roles.isVideoFrame && document.documentElement) {
      const lazyObserver = new MutationObserver(() => {
        if (document.querySelector('video, .video-js, #video_html5_api')) {
          lazyObserver.disconnect();
          initVideoController();
        } else if (document.querySelector(VIDEO_IFRAME_SELECTOR)) {
          lazyObserver.disconnect();
          initCardController();
        }
      });
      lazyObserver.observe(document.documentElement, { childList: true, subtree: true });
      setTimeout(() => lazyObserver.disconnect(), 15000);
    }
  });
})();
