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

    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const winMs = 4400;
    const t0 = ms - winMs * 0.45;
    ctx.font = '700 12px ui-monospace, monospace';

    for (let i = 0; i < WORDS.length; i++) {
      const w = WORDS[i];
      if (w.e < t0 || w.s > t0 + winMs) continue;
      const x1 = ((w.s - t0) / winMs) * W;
      const x2 = Math.max(x1 + 3, ((w.e - t0) / winMs) * W);
      const isAct = ms >= w.s && ms < w.e;
      ctx.fillStyle = isAct ? 'rgba(34, 211, 238, 0.34)' : 'rgba(148, 163, 184, 0.14)';
      ctx.fillRect(x1, 10, x2 - x1 - 1, H - 20);
      ctx.fillStyle = isAct ? '#22d3ee' : '#94a3b8';
      if (ctx.measureText(w.t).width + 8 <= x2 - x1) {
        ctx.fillText(w.t, x1 + 4, 24);
      }
    }

    const bars = 96;
    const barW = W / bars;
    for (let b = 0; b < bars; b++) {
      const bt = t0 + ((b + 0.5) / bars) * winMs;
      let amp = 0.06;
      if (bt >= SPEECH_START && bt < SPEECH_END) {
        amp = 0.18 + 0.68 * Math.abs(Math.sin(bt * 0.019) * Math.cos(bt * 0.0073 + 1.1));
      }
      const bh = Math.max(4, amp * (H - 34));
      const bx = b * barW + 1.5;
      const by = H * 0.56 - bh * 0.5;
      ctx.fillStyle = bt <= ms ? '#22d3ee' : '#334155';
      ctx.fillRect(bx, by, Math.max(2, barW - 3), bh);
    }

    const px = ((ms - t0) / winMs) * W;
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(px, 4);
    ctx.lineTo(px, H - 4);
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
  render(SPEECH_START);
  window.addEventListener('message', async ({ source, data }) => {
    if (source !== window.parent || !data) return;
    if (data.type === 'webvideo:step' && Number.isFinite(data.elapsedMs)) {
      render(data.elapsedMs);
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
