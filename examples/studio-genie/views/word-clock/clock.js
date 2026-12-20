(function () {
  const WORDS = [{"i":0,"t":"Next","s":112700,"e":113200},{"i":1,"t":"Whisper","s":113304,"e":114091},{"i":2,"t":"word","s":114091,"e":114331},{"i":3,"t":"alignment","s":114331,"e":114811},{"i":4,"t":"measures","s":114811,"e":115291},{"i":5,"t":"the","s":115291,"e":115491},{"i":6,"t":"start","s":115491,"e":116071},{"i":7,"t":"and","s":116071,"e":116231},{"i":8,"t":"end","s":116231,"e":116651},{"i":9,"t":"millisecond","s":116651,"e":117491},{"i":10,"t":"of","s":117491,"e":117651},{"i":11,"t":"every","s":117651,"e":118171},{"i":12,"t":"spoken","s":118171,"e":118671},{"i":13,"t":"word","s":118671,"e":119071},{"i":14,"t":"turning","s":119373,"e":119771},{"i":15,"t":"speech","s":120071,"e":120391},{"i":16,"t":"into","s":120391,"e":120891},{"i":17,"t":"our","s":120891,"e":121151},{"i":18,"t":"deterministic","s":121151,"e":122011},{"i":19,"t":"master","s":122011,"e":122751},{"i":20,"t":"clock","s":122751,"e":123031},{"i":21,"t":"Captions","s":123592,"e":124243},{"i":22,"t":"lock","s":124243,"e":124503},{"i":23,"t":"onto","s":124503,"e":124763},{"i":24,"t":"each","s":124763,"e":124943},{"i":25,"t":"phrase","s":124943,"e":125403},{"i":26,"t":"key","s":125701,"e":125923},{"i":27,"t":"words","s":125923,"e":126343},{"i":28,"t":"highlight","s":126343,"e":126843},{"i":29,"t":"on","s":127423,"e":127443},{"i":30,"t":"the","s":127443,"e":127563},{"i":31,"t":"syllable","s":127563,"e":127963},{"i":32,"t":"and","s":128333,"e":128684},{"i":33,"t":"background","s":128684,"e":129044},{"i":34,"t":"music","s":129044,"e":129544},{"i":35,"t":"ducks","s":129544,"e":130004},{"i":36,"t":"beneath","s":130004,"e":130524},{"i":37,"t":"my","s":130524,"e":130824},{"i":38,"t":"voice","s":130824,"e":131384},{"i":39,"t":"before","s":131384,"e":131804},{"i":40,"t":"swelling","s":131804,"e":132464},{"i":41,"t":"in","s":132464,"e":132784},{"i":42,"t":"the","s":132784,"e":132844},{"i":43,"t":"pauses","s":132844,"e":133384},{"i":44,"t":"Seek","s":134097,"e":134297},{"i":45,"t":"anywhere","s":134297,"e":134637},{"i":46,"t":"and","s":134637,"e":135237},{"i":47,"t":"the","s":135237,"e":135317},{"i":48,"t":"stage","s":135317,"e":135797},{"i":49,"t":"reconstructs","s":135797,"e":136697},{"i":50,"t":"that","s":136697,"e":136757},{"i":51,"t":"instant","s":136757,"e":137157}];
  const SPEECH_START = 112700;
  const SPEECH_END = 137400;
  const VIEW_START = 111500;
  const DUCK_GAIN = 0.32;

  const grid = document.getElementById('words-grid');
  const readout = document.getElementById('interval-readout');
  const voiceBar = document.getElementById('voice-bar');
  const voicePct = document.getElementById('voice-pct');
  const duckBar = document.getElementById('duck-bar');
  const duckPct = document.getElementById('duck-pct');
  const canvas = document.getElementById('wave');
  const ctx = canvas.getContext('2d');

  const spans = WORDS.map(w => {
    const el = document.createElement('span');
    el.className = 'w';
    el.textContent = w.t;
    if (w.t === 'highlight' || w.t === 'syllable' || w.t === 'ducks') {
      el.setAttribute('data-wv-id', 'word-' + w.t);
    }
    grid.appendChild(el);
    return el;
  });

  function evaluateDuckGain(globalMs) {
    const attackStart = SPEECH_START - 180;
    if (globalMs <= attackStart) return 1.0;
    if (globalMs < SPEECH_START) {
      const p = (globalMs - attackStart) / 180;
      return 1.0 - (1.0 - DUCK_GAIN) * p;
    }
    if (globalMs < SPEECH_END) return DUCK_GAIN;
    const relEnd = SPEECH_END + 480;
    if (globalMs < relEnd) {
      const p = (globalMs - SPEECH_END) / 480;
      return DUCK_GAIN + (1.0 - DUCK_GAIN) * p;
    }
    return 1.0;
  }

  function render(rawMs) {
    const ms = rawMs < VIEW_START ? VIEW_START + rawMs : rawMs;
    let activeWord = null;
    for (let i = 0; i < WORDS.length; i++) {
      const w = WORDS[i];
      const el = spans[i];
      if (ms >= w.s && ms < w.e) {
        el.className = 'w active';
        activeWord = w;
      } else if (ms >= w.e) {
        el.className = 'w past';
      } else {
        el.className = 'w';
      }
    }

    if (activeWord) {
      readout.textContent = '"' + activeWord.t + '" [' + activeWord.s + ', ' + activeWord.e + ') ms';
    } else if (ms >= SPEECH_END) {
      readout.textContent = 'BREATHER PAUSE · SCORE RECOVERED (' + Math.round(ms) + ' ms)';
    } else {
      readout.textContent = 'CLOCK READY · ' + Math.round(ms) + ' ms';
    }

    const speaking = ms >= SPEECH_START && ms < SPEECH_END;
    const vEnv = activeWord
      ? 0.68 + 0.30 * Math.abs(Math.sin((ms - activeWord.s) * 0.025 + activeWord.i))
      : speaking ? 0.22 : 0.02;
    const dGain = evaluateDuckGain(ms);

    voiceBar.style.transform = 'scaleX(' + vEnv.toFixed(3) + ')';
    voicePct.textContent = Math.round(vEnv * 100) + '%';
    duckBar.style.transform = 'scaleX(' + dGain.toFixed(3) + ')';
    duckPct.textContent = Math.round(dGain * 100) + '%';

    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 4));
    const cssW = canvas.clientWidth || 780;
    const cssH = canvas.clientHeight || 108;
    const targetW = Math.max(1, Math.round(cssW * dpr));
    const targetH = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const W = cssW;
    const H = cssH;
    ctx.clearRect(0, 0, W, H);
    const winMs = 4400;
    const t0 = ms - winMs * 0.45;
    const fontPx = Math.max(10, Math.round(H * 0.125));
    const padY = Math.max(6, Math.round(H * 0.09));
    ctx.font = '700 ' + fontPx + 'px ui-monospace, monospace';

    for (let i = 0; i < WORDS.length; i++) {
      const w = WORDS[i];
      if (w.e < t0 || w.s > t0 + winMs) continue;
      const x1 = ((w.s - t0) / winMs) * W;
      const x2 = Math.max(x1 + 3, ((w.e - t0) / winMs) * W);
      const isAct = ms >= w.s && ms < w.e;
      ctx.fillStyle = isAct ? 'rgba(34, 211, 238, 0.34)' : 'rgba(148, 163, 184, 0.14)';
      ctx.fillRect(x1, padY, x2 - x1 - 1, H - padY * 2);
      ctx.fillStyle = isAct ? '#22d3ee' : '#94a3b8';
      if (ctx.measureText(w.t).width + 8 <= x2 - x1) {
        ctx.fillText(w.t, x1 + 4, padY + fontPx + 2);
      }
    }

    // Anchor waveform bars to fixed world-time ticks (zero picket-fence Moire) while
    // driving live reactive bounce, playhead energy surges, and glowing peak caps from ms.
    const stepMs = 46;
    const slotW = (stepMs / winMs) * W;
    const barDrawW = Math.max(2, slotW * 0.62);
    const barRadius = barDrawW * 0.5;
    const centerY = H * 0.58;
    const firstTick = Math.floor(t0 / stepMs) - 1;
    const lastTick = Math.ceil((t0 + winMs) / stepMs) + 1;

    const px = ((ms - t0) / winMs) * W;
    // Soft playhead energy halo behind the bars
    const haloW = Math.max(24, W * 0.065);
    const halo = ctx.createLinearGradient(px - haloW, 0, px + haloW, 0);
    halo.addColorStop(0, 'rgba(34, 211, 238, 0)');
    halo.addColorStop(0.5, activeWord ? 'rgba(251, 191, 36, 0.16)' : 'rgba(34, 211, 238, 0.08)');
    halo.addColorStop(1, 'rgba(34, 211, 238, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(px - haloW, padY, haloW * 2, H - padY * 2);

    for (let k = firstTick; k <= lastTick; k++) {
      const bt = k * stepMs;
      const cx = ((bt - t0) / winMs) * W;
      if (cx + barDrawW < 0 || cx - barDrawW > W) continue;

      let inWord = null;
      if (bt >= SPEECH_START && bt < SPEECH_END) {
        for (let wi = 0; wi < WORDS.length; wi++) {
          const w = WORDS[wi];
          if (bt >= w.s && bt < w.e) {
            inWord = w;
            break;
          }
        }
      }

      const distMs = Math.abs(bt - ms);
      const nearPlayhead = Math.exp(-(distMs * distMs) / (2 * 185 * 185));
      const isActiveWordBar = Boolean(inWord && activeWord && inWord.i === activeWord.i);

      let amp = 0.06;
      if (inWord) {
        const u = (bt - inWord.s) / Math.max(1, inWord.e - inWord.s);
        const syllableArch = Math.sin(Math.PI * Math.min(1, Math.max(0, u)));
        const baseShape = 0.42 + 0.58 * Math.abs(Math.sin(k * 1.37 + inWord.i * 1.9) * Math.cos(k * 0.61 + 0.7));
        // Live multi-harmonic dancer: subtle across the timeline, wild & energetic in the active word + at the playhead
        const liveWave = 0.5 + 0.5 * Math.sin(ms * 0.014 + k * 0.95);
        const liveFlutter = 0.5 + 0.5 * Math.cos(ms * 0.023 - k * 1.45 + inWord.i);
        const energyBoost = (isActiveWordBar ? 0.42 * liveWave + 0.24 * liveFlutter : 0.12 * liveWave)
          + nearPlayhead * (0.34 + 0.26 * liveFlutter);
        amp = Math.min(1.0, (0.18 + 0.54 * (0.30 + 0.70 * syllableArch) * baseShape) * (0.78 + energyBoost));
      } else if (bt >= SPEECH_START && bt < SPEECH_END) {
        amp = 0.07 + 0.06 * (0.5 + 0.5 * Math.sin(ms * 0.011 + k * 0.8)) * (0.4 + 0.6 * nearPlayhead);
      } else {
        amp = 0.04 + 0.03 * (0.5 + 0.5 * Math.sin(ms * 0.008 + k * 0.6));
      }

      const bh = Math.max(H * 0.045, amp * (H * 0.74));
      const bx = cx - barDrawW * 0.5;
      const by = centerY - bh * 0.5;

      if (isActiveWordBar && nearPlayhead > 0.45) {
        ctx.fillStyle = '#fde68a';
      } else if (isActiveWordBar) {
        ctx.fillStyle = bt <= ms ? '#67e8f9' : '#38bdf8';
      } else if (bt <= ms) {
        ctx.fillStyle = nearPlayhead > 0.2 ? '#38bdf8' : '#22d3ee';
      } else {
        ctx.fillStyle = nearPlayhead > 0.35 ? '#64748b' : '#334155';
      }

      ctx.beginPath();
      ctx.roundRect(bx, by, barDrawW, bh, barRadius);
      ctx.fill();

      // Floating DAW peak-hold sparkle caps above energetic bars near the playhead
      if (inWord && (isActiveWordBar || nearPlayhead > 0.35) && amp > 0.42) {
        const capOffset = 2.5 + 3.5 * nearPlayhead;
        const capH = Math.max(1.5, barDrawW * 0.55);
        ctx.fillStyle = nearPlayhead > 0.4 ? '#fbbf24' : 'rgba(103, 232, 249, 0.85)';
        ctx.beginPath();
        ctx.roundRect(bx, Math.max(padY, by - capOffset - capH), barDrawW, capH, capH * 0.5);
        ctx.fill();
      }
    }

    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = Math.max(2, H * 0.023);
    ctx.beginPath();
    ctx.moveTo(px, padY * 0.4);
    ctx.lineTo(px, H - padY * 0.4);
    ctx.stroke();
  }

  function boxOf(el) {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, r.left / w)),
      y: Math.max(0, Math.min(1, r.top / h)),
      width: Math.max(0, Math.min(1, r.width / w)),
      height: Math.max(0, Math.min(1, r.height / h)),
    };
  }

  function measureTargets(targets) {
    const geom = {};
    for (const req of (Array.isArray(targets) ? targets : [])) {
      if (!req || !req.id || !req.target) continue;
      const sel = req.target.selector;
      if (sel) {
        const el = document.querySelector(sel);
        const b = el ? boxOf(el) : null;
        if (b) geom[req.id] = { box: b };
      }
    }
    return geom;
  }

  let applied = false;
  let lastMs = SPEECH_START;
  render(lastMs);
  window.addEventListener('resize', () => render(lastMs));
  window.addEventListener('message', async ({ source, data }) => {
    if (source !== window.parent || !data) return;
    if (data.type === 'webvideo:step' && Number.isFinite(data.elapsedMs)) {
      lastMs = data.elapsedMs;
      render(lastMs);
      if (!applied) {
        applied = true;
        await document.fonts.ready;
        parent.postMessage({ type: 'webvideo:applied', view: data.view, step: data.step }, '*');
      }
    } else if (data.type === 'webvideo:measure') {
      await document.fonts.ready;
      parent.postMessage({
        type: 'webvideo:geometry',
        requestId: data.requestId,
        geometry: measureTargets(data.targets),
      }, '*');
    }
  });
})();
