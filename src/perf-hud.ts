export interface StagePerfSnapshot {
  logicalWidth: number;
  logicalHeight: number;
  renderedWidth: number;
  renderedHeight: number;
  activeViews: {
    html: number;
    svg: number;
    image: number;
    video: number;
    webvideo: number;
  };
  activeEffects: number;
  effectRepaints: number;
  activeAudioClips: number;
  videoFramesTotal: number;
  videoFramesDropped: number;
  hasActiveVideo: boolean;
  htmlStepMessages?: number;
}

export interface PerfHudContext {
  playing: boolean;
  waitingForAudio: boolean;
  audioState: string;
  audioSampleRate?: number;
  dpr: number;
  stage?: StagePerfSnapshot;
}

export interface PerfHudFormatted {
  frame: string;
  stage: string;
  views: string;
  audio: string;
  video?: string;
}

export interface PerfHud {
  isEnabled(): boolean;
  setEnabled(on: boolean, ctx?: PerfHudContext): void;
  recordFrame(rafTs: number, workMs: number, ctx: PerfHudContext): void;
  refresh(ctx: PerfHudContext, force?: boolean): void;
  reset(): void;
  destroy(): void;
}

const WINDOW_MS = 1000;
const FLUSH_INTERVAL_MS = 250;
const JANK_THRESHOLD_MS = 33.4;

export interface PerfMetricsState {
  fps: number | undefined;
  avgWorkMs: number | undefined;
  maxWorkMs: number | undefined;
  avgFrameMs?: number | undefined;
  maxFrameMs?: number | undefined;
  jankCount: number;
  effectRepaintRate: number;
}

export function formatPerfHud(ctx: PerfHudContext, metrics: PerfMetricsState): PerfHudFormatted {
  let frame: string;
  if (ctx.waitingForAudio) {
    frame = 'buffering';
  } else if (!ctx.playing) {
    if (metrics.fps === undefined) {
      frame = 'paused';
    } else {
      const fpsStr = `${Math.round(metrics.fps)} fps`;
      const avgStr = metrics.avgFrameMs !== undefined ? `${metrics.avgFrameMs.toFixed(1)} ms` : '0.0 ms';
      const maxStr = metrics.maxFrameMs !== undefined ? `${metrics.maxFrameMs.toFixed(1)}` : '0.0';
      frame = `paused · ${fpsStr} · ${avgStr} (${maxStr} max) · ${metrics.jankCount} jank`;
    }
  } else if (metrics.fps === undefined) {
    frame = 'measuring…';
  } else {
    const fpsStr = `${Math.round(metrics.fps)} fps`;
    const avgStr = metrics.avgWorkMs !== undefined ? `${metrics.avgWorkMs.toFixed(1)} ms` : '0.0 ms';
    const maxStr = metrics.maxWorkMs !== undefined ? `${metrics.maxWorkMs.toFixed(1)}` : '0.0';
    frame = `${fpsStr} · ${avgStr} (${maxStr} max) · ${metrics.jankCount} jank`;
  }

  const st = ctx.stage;
  const dprStr = Number.isInteger(ctx.dpr) ? String(ctx.dpr) : ctx.dpr.toFixed(2).replace(/\.?0+$/, '');
  const stage = st
    ? `${st.logicalWidth}×${st.logicalHeight} → ${Math.round(st.renderedWidth)}×${Math.round(st.renderedHeight)} @${dprStr}x`
    : '—';

  let views = '—';
  if (st) {
    const parts: string[] = [];
    if (st.activeViews.html > 0) parts.push(`${st.activeViews.html} html`);
    if (st.activeViews.svg > 0) parts.push(`${st.activeViews.svg} svg`);
    if (st.activeViews.image > 0) parts.push(`${st.activeViews.image} img`);
    if (st.activeViews.video > 0) parts.push(`${st.activeViews.video} vid`);
    if (st.activeViews.webvideo > 0) parts.push(`${st.activeViews.webvideo} sub`);
    const viewPart = parts.length > 0 ? parts.join(' · ') : 'none';
    const fxPart = st.activeEffects > 0
      ? `${st.activeEffects} fx (${Math.round(metrics.effectRepaintRate)}/s)`
      : '0 fx';
    views = `${viewPart} · ${fxPart}`;
  }

  const srPart = ctx.audioSampleRate ? ` ${(ctx.audioSampleRate / 1000).toFixed(1).replace(/\.0$/, '')}kHz` : '';
  const clipCount = st?.activeAudioClips ?? 0;
  const clipLabel = clipCount === 1 ? '1 clip' : `${clipCount} clips`;
  const audio = `${ctx.audioState}${srPart} · ${clipLabel}`;

  let video: string | undefined;
  if (st?.hasActiveVideo) {
    if (st.videoFramesTotal > 0) {
      const pct = st.videoFramesDropped > 0
        ? ` (${((st.videoFramesDropped / st.videoFramesTotal) * 100).toFixed(1)}%)`
        : '';
      video = `${st.videoFramesDropped}/${st.videoFramesTotal} dropped${pct}`;
    } else {
      video = 'active';
    }
  }

  return { frame, stage, views, audio, video };
}

export function createPerfHud(hostEl: HTMLElement, getContext?: () => PerfHudContext): PerfHud {
  let enabled = false;
  let rootEl: HTMLElement | undefined;
  let frameValEl: HTMLSpanElement | undefined;
  let stageValEl: HTMLSpanElement | undefined;
  let viewsValEl: HTMLSpanElement | undefined;
  let audioValEl: HTMLSpanElement | undefined;
  let videoRowEl: HTMLDivElement | undefined;
  let videoValEl: HTMLSpanElement | undefined;

  let lastRafTs = 0;
  let lastFlushTs = 0;
  let jankCount = 0;
  let lastRepaintCount: number | undefined;
  let lastRepaintTs = 0;
  let effectRepaintRate = 0;
  let wasPlaying = false;
  let idleRafId = 0;

  const samples: Array<{ ts: number; dt: number; workMs: number }> = [];
  const lastText = { frame: '', stage: '', views: '', audio: '', video: '' };

  function stopIdleLoop(): void {
    if (idleRafId) {
      cancelAnimationFrame(idleRafId);
      idleRafId = 0;
    }
  }

  function recordSample(rafTs: number, workMs: number): void {
    if (lastRafTs > 0 && rafTs > lastRafTs) {
      const dt = rafTs - lastRafTs;
      if (dt > JANK_THRESHOLD_MS) jankCount += 1;
      samples.push({ ts: rafTs, dt, workMs: Math.max(0, workMs) });
      const cutoff = rafTs - WINDOW_MS;
      while (samples.length > 0 && samples[0].ts < cutoff) {
        samples.shift();
      }
    }
    lastRafTs = rafTs;
  }

  function startIdleLoop(): void {
    if (idleRafId || !enabled || !getContext) return;
    const step = (rafTs: number): void => {
      idleRafId = 0;
      if (!enabled) return;
      const ctx = getContext();
      if (ctx.playing) {
        wasPlaying = true;
        return;
      }
      if (wasPlaying) {
        clearSamples();
        jankCount = 0;
        wasPlaying = false;
      }
      recordSample(rafTs, 0);
      if (lastFlushTs === 0 || rafTs - lastFlushTs >= FLUSH_INTERVAL_MS) {
        paint(rafTs, ctx);
      }
      if (enabled && !ctx.playing) {
        idleRafId = requestAnimationFrame(step);
      }
    };
    idleRafId = requestAnimationFrame(step);
  }

  function ensureDom(): void {
    if (rootEl) return;
    const aside = document.createElement('aside');
    aside.id = 'wv-perf-hud';
    aside.setAttribute('aria-label', 'Performance HUD');
    aside.hidden = true;

    const makeRow = (label: string): { row: HTMLDivElement; val: HTMLSpanElement } => {
      const row = document.createElement('div');
      row.className = 'wv-perf-row';
      const key = document.createElement('span');
      key.className = 'wv-perf-key';
      key.textContent = label;
      const val = document.createElement('span');
      val.className = 'wv-perf-val';
      row.append(key, val);
      aside.appendChild(row);
      return { row, val };
    };

    frameValEl = makeRow('Frame').val;
    stageValEl = makeRow('Stage').val;
    viewsValEl = makeRow('Views').val;
    audioValEl = makeRow('Audio').val;
    const videoRow = makeRow('Video');
    videoRowEl = videoRow.row;
    videoValEl = videoRow.val;
    videoRowEl.hidden = true;

    hostEl.appendChild(aside);
    rootEl = aside;
  }

  function clearSamples(): void {
    samples.length = 0;
    lastRafTs = 0;
    lastRepaintCount = undefined;
    lastRepaintTs = 0;
    effectRepaintRate = 0;
  }

  function reset(): void {
    clearSamples();
    jankCount = 0;
    lastFlushTs = 0;
  }

  function computeMetrics(nowTs: number, ctx: PerfHudContext): PerfMetricsState {
    if (ctx.stage) {
      if (lastRepaintCount !== undefined && lastRepaintTs > 0 && nowTs > lastRepaintTs) {
        const deltaRepaints = Math.max(0, ctx.stage.effectRepaints - lastRepaintCount);
        const dtSec = (nowTs - lastRepaintTs) / 1000;
        effectRepaintRate = dtSec > 0 ? deltaRepaints / dtSec : 0;
      }
      lastRepaintCount = ctx.stage.effectRepaints;
      lastRepaintTs = nowTs;
    } else {
      effectRepaintRate = 0;
    }

    if (samples.length === 0) {
      return {
        fps: undefined,
        avgWorkMs: undefined,
        maxWorkMs: undefined,
        avgFrameMs: undefined,
        maxFrameMs: undefined,
        jankCount,
        effectRepaintRate,
      };
    }

    let sumDt = 0;
    let maxDt = 0;
    let sumWork = 0;
    let maxWork = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      sumDt += s.dt;
      if (s.dt > maxDt) maxDt = s.dt;
      sumWork += s.workMs;
      if (s.workMs > maxWork) maxWork = s.workMs;
    }
    const avgDt = sumDt / samples.length;
    return {
      fps: avgDt > 0 ? 1000 / avgDt : undefined,
      avgWorkMs: sumWork / samples.length,
      maxWorkMs: maxWork,
      avgFrameMs: avgDt,
      maxFrameMs: maxDt,
      jankCount,
      effectRepaintRate,
    };
  }

  function paint(nowTs: number, ctx: PerfHudContext): void {
    if (!enabled || !rootEl || !frameValEl || !stageValEl || !viewsValEl || !audioValEl || !videoRowEl || !videoValEl) {
      return;
    }
    const formatted = formatPerfHud(ctx, computeMetrics(nowTs, ctx));
    if (lastText.frame !== formatted.frame) {
      lastText.frame = formatted.frame;
      frameValEl.textContent = formatted.frame;
    }
    if (lastText.stage !== formatted.stage) {
      lastText.stage = formatted.stage;
      stageValEl.textContent = formatted.stage;
    }
    if (lastText.views !== formatted.views) {
      lastText.views = formatted.views;
      viewsValEl.textContent = formatted.views;
    }
    if (lastText.audio !== formatted.audio) {
      lastText.audio = formatted.audio;
      audioValEl.textContent = formatted.audio;
    }
    if (formatted.video !== undefined) {
      if (videoRowEl.hidden) videoRowEl.hidden = false;
      if (lastText.video !== formatted.video) {
        lastText.video = formatted.video;
        videoValEl.textContent = formatted.video;
      }
    } else if (!videoRowEl.hidden) {
      videoRowEl.hidden = true;
      lastText.video = '';
    }
    lastFlushTs = nowTs;
  }

  return {
    isEnabled(): boolean {
      return enabled;
    },
    setEnabled(on: boolean, ctx?: PerfHudContext): void {
      if (enabled === on) return;
      enabled = on;
      stopIdleLoop();
      reset();
      if (on) {
        ensureDom();
        if (rootEl) rootEl.hidden = false;
        wasPlaying = Boolean(ctx?.playing);
        if (ctx) paint(performance.now(), ctx);
        if (!wasPlaying) startIdleLoop();
      } else if (rootEl) {
        rootEl.hidden = true;
      }
    },
    recordFrame(rafTs: number, workMs: number, ctx: PerfHudContext): void {
      if (!enabled) return;
      stopIdleLoop();
      if (!wasPlaying && ctx.playing) {
        clearSamples();
        jankCount = 0;
      }
      wasPlaying = ctx.playing;

      recordSample(rafTs, workMs);

      if (lastFlushTs === 0 || rafTs - lastFlushTs >= FLUSH_INTERVAL_MS) {
        paint(rafTs, ctx);
      }
    },
    refresh(ctx: PerfHudContext, force = false): void {
      if (!enabled) return;
      if (wasPlaying !== ctx.playing) {
        clearSamples();
        jankCount = 0;
      }
      wasPlaying = ctx.playing;
      if (ctx.playing) {
        stopIdleLoop();
      } else {
        startIdleLoop();
      }
      const nowTs = performance.now();
      if (force || lastFlushTs === 0 || nowTs - lastFlushTs >= FLUSH_INTERVAL_MS) {
        paint(nowTs, ctx);
      }
    },
    reset,
    destroy(): void {
      enabled = false;
      stopIdleLoop();
      reset();
      rootEl?.remove();
      rootEl = undefined;
    },
  };
}
