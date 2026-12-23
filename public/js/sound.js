/**
 * eFootball Superliga — Lightweight Zero-Latency Web Audio UI Sound Engine
 * - Pure Web Audio API (no external MP3 files, 0ms latency)
 * - Soft refined gain (0.04 - 0.065), only 3 subtle sounds: tab(), tap(), success()
 * - Persists user preference in localStorage ('ef_ui_sound' !== 'off')
 * - All operations wrapped in try/catch; never blocks UI
 */
(function () {
  const STORAGE_KEY = 'ef_ui_sound';

  const UISound = {
    _ctx: null,
    _unlockBound: false,
    _lastPlayTs: 0,

    isEnabled() {
      try {
        return localStorage.getItem(STORAGE_KEY) !== 'off';
      } catch (e) {
        return true;
      }
    },

    setEnabled(enabled) {
      try {
        localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
      } catch (e) {}
      if (enabled) {
        this._ensureContext();
        this.tap();
      }
      return this.isEnabled();
    },

    toggle() {
      return this.setEnabled(!this.isEnabled());
    },

    _ensureContext() {
      try {
        if (!this._ctx) {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          if (!AudioCtx) return null;
          this._ctx = new AudioCtx();
        }
        if (this._ctx.state === 'suspended') {
          this._ctx.resume().catch(() => {});
        }
        return this._ctx;
      } catch (e) {
        return null;
      }
    },

    _bindAutoUnlock() {
      if (this._unlockBound) return;
      this._unlockBound = true;
      const unlock = () => {
        try {
          if (this.isEnabled()) {
            this._ensureContext();
          }
        } catch (e) {}
      };
      document.addEventListener('pointerdown', unlock, { passive: true, once: true });
      document.addEventListener('touchstart', unlock, { passive: true, once: true });
    },

    _playTone({ type = 'sine', startFreq = 440, endFreq = 320, durationMs = 30, peakGain = 0.045, delaySec = 0 }) {
      try {
        if (!this.isEnabled()) return;
        const ctx = this._ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime + delaySec;
        const dur = Math.max(0.015, durationMs / 1000);
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = type;
        osc.frequency.setValueAtTime(startFreq, now);
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(peakGain, now + 0.005);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now);
        osc.stop(now + dur + 0.008);
      } catch (e) {}
    },

    /**
     * Soft glass tick when switching tabs / views (35ms, 580Hz -> 420Hz)
     */
    tab() {
      const now = Date.now();
      if (now - this._lastPlayTs < 40) return;
      this._lastPlayTs = now;
      this._playTone({
        type: 'triangle',
        startFreq: 580,
        endFreq: 420,
        durationMs: 35,
        peakGain: 0.045
      });
    },

    /**
     * Subtle soft pop on primary actions & modal open (28ms, 420Hz -> 300Hz)
     */
    tap() {
      const now = Date.now();
      if (now - this._lastPlayTs < 40) return;
      this._lastPlayTs = now;
      this._playTone({
        type: 'sine',
        startFreq: 420,
        endFreq: 300,
        durationMs: 28,
        peakGain: 0.04
      });
    },

    /**
     * Refined 2-note chime on match confirmation / save success (523Hz -> 659Hz, 120ms)
     */
    success() {
      const now = Date.now();
      if (now - this._lastPlayTs < 60) return;
      this._lastPlayTs = now;
      this._playTone({
        type: 'sine',
        startFreq: 523.25,
        endFreq: 523.25,
        durationMs: 65,
        peakGain: 0.055,
        delaySec: 0
      });
      this._playTone({
        type: 'sine',
        startFreq: 659.25,
        endFreq: 659.25,
        durationMs: 115,
        peakGain: 0.06,
        delaySec: 0.055
      });
    }
  };

  window.UISound = UISound;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => UISound._bindAutoUnlock());
  } else {
    UISound._bindAutoUnlock();
  }
})();
