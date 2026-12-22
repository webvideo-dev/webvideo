(() => {
  const scenes = new Map();
  for (const el of document.querySelectorAll('.scene[data-view]')) {
    scenes.set(el.dataset.view, el);
  }
  const introPills = Array.from(document.querySelectorAll('#intro-pills .effect-pill'));
  const deployCard = document.getElementById('deploy-card');
  const deployBtn = document.getElementById('deploy-btn');
  const deployKicker = document.getElementById('deploy-kicker');
  const deployHeading = document.getElementById('deploy-heading');
  const deployDesc = document.getElementById('deploy-desc');
  const calloutLocaleBadge = document.getElementById('callout-locale-badge');
  const cloudScroll = document.getElementById('cloud-scroll');
  const tourCard = document.getElementById('tour-card');
  const primaryCta = document.getElementById('primary-cta');
  const topSlot = document.querySelector('.tour-cta-slot-top');
  const bottomSlot = document.getElementById('tour-bottom-slot');
  const cursorLayoutTag = document.getElementById('cursor-layout-tag');
  const ssoStatus = document.getElementById('sso-status');
  const idePalette = document.getElementById('ide-palette');
  const ideDefLine = document.getElementById('ide-def-line');
  const ideTerminal = document.getElementById('ide-terminal');
  const specRow = document.getElementById('spec-row');
  const gapToken = document.getElementById('gap-token');
  const slaCueStatus = document.getElementById('sla-cue-status');

  const FX_NAME_START = {
    spotlight: 5050,
    outline: 8850,
    highlight: 12450,
    underline: 15950,
    callout: 19450,
    redact: 23550,
    cursor: 27450,
    keys: 31750,
    arrow: 35450,
    dimension: 39550,
    laser: 47750,
    stamp: 51450,
  };
  const fxNameEls = new Map();
  for (const el of document.querySelectorAll('[data-fx-name]')) {
    fxNameEls.set(el.dataset.fxName, el);
  }

  let currentView = 'intro';
  let currentStep = 0;
  let lastElapsedMs = 0;

  function updateFxName(view, elapsedMs) {
    const startMs = FX_NAME_START[view];
    const el = fxNameEls.get(view);
    if (!el || startMs === undefined) return;
    const dt = elapsedMs - startMs;
    if (dt < 0) {
      el.style.opacity = '0';
      return;
    }
    const t = Math.min(1, dt / 180);
    const ease = 1 - Math.pow(1 - t, 3);
    const scale = 0.84 + 0.16 * ease;
    const dy = (1 - ease) * 14;
    el.style.opacity = String(Math.min(1, t * 1.4));
    if (view === 'stamp') {
      el.style.transform = `translateX(-50%) rotate(-4deg) scale(${scale}) translateY(${dy}px)`;
    } else if (view === 'highlight') {
      el.style.transform = `rotate(-2deg) scale(${scale}) translateY(${dy}px)`;
    } else {
      el.style.transform = `scale(${scale}) translateY(${dy}px)`;
    }
  }

  function setStepState(view, step, elapsedMs) {
    updateFxName(view, elapsedMs);
    if (view === 'intro') {
      const litCount = Math.min(introPills.length, Math.floor(Math.max(0, elapsedMs) / 340) + 1);
      for (let i = 0; i < introPills.length; i++) {
        introPills[i].classList.toggle('lit', i < litCount);
      }
    } else if (view === 'highlight') {
      if (elapsedMs >= 14900) {
        slaCueStatus.textContent = 'Beat 3 · Cumulative word wipe (#sla-credits)';
      } else if (elapsedMs >= 14000) {
        slaCueStatus.textContent = 'Beat 2 · Active word-cue hop (#sla-response)';
      } else if (elapsedMs >= 13100) {
        slaCueStatus.textContent = 'Beat 1 · Cumulative word wipe (#sla-uptime)';
      } else {
        slaCueStatus.textContent = 'Synced to master clock';
      }
    } else if (view === 'callout') {
      const compact = step >= 1;
      const de = step >= 2;
      deployCard.classList.toggle('compact', compact);
      if (de) {
        calloutLocaleBadge.textContent = 'DE · Kompakt-Ansicht';
        deployKicker.textContent = 'Produktions-Release';
        deployHeading.textContent = 'Build #4821 bereitstellen';
        deployDesc.textContent = 'Alle Prüfungen an 14 Edge-Standorten erfolgreich. Sofortiges Rollback ist aktiv.';
        deployBtn.textContent = 'Jetzt bereitstellen';
      } else if (compact) {
        calloutLocaleBadge.textContent = 'EN · Compact Viewport';
        deployKicker.textContent = 'Production Release';
        deployHeading.textContent = 'Ready to promote build #4821';
        deployDesc.textContent = 'All integration checks passed across 14 edge PoPs. Instant atomic rollback remains armed for 24 hours.';
        deployBtn.textContent = 'Deploy to Production';
      } else {
        calloutLocaleBadge.textContent = 'EN · Desktop Viewport';
        deployKicker.textContent = 'Production Release';
        deployHeading.textContent = 'Ready to promote build #4821';
        deployDesc.textContent = 'All integration checks passed across 14 edge PoPs. Instant atomic rollback remains armed for 24 hours.';
        deployBtn.textContent = 'Deploy to Production';
      }
    } else if (view === 'redact') {
      cloudScroll.classList.toggle('scrolled', step >= 1);
    } else if (view === 'cursor') {
      const shifted = step >= 1;
      const confirmed = step >= 2;
      tourCard.classList.toggle('shifted', shifted);
      tourCard.classList.toggle('confirmed', confirmed);
      if (shifted && primaryCta.parentElement !== bottomSlot) {
        bottomSlot.appendChild(primaryCta);
      } else if (!shifted && primaryCta.parentElement !== topSlot) {
        topSlot.appendChild(primaryCta);
      }
      if (confirmed) {
        cursorLayoutTag.textContent = 'Layout B · Reflowed & Verified';
        primaryCta.textContent = 'SSO Active ✓';
        ssoStatus.textContent = 'Status: Enforced across 184 seats';
        ssoStatus.style.color = '#34d399';
      } else if (shifted) {
        cursorLayoutTag.textContent = 'Layout B · Responsive Reflow';
        primaryCta.textContent = 'SSO aktivieren';
        ssoStatus.textContent = 'Status: Button moved — cursor re-targeting';
        ssoStatus.style.color = '#38bdf8';
      } else {
        cursorLayoutTag.textContent = 'Layout A · Wide Desktop';
        primaryCta.textContent = 'Enable SSO';
        ssoStatus.textContent = 'Status: Ready to activate';
        ssoStatus.style.color = '#94a3b8';
      }
    } else if (view === 'keys') {
      idePalette.classList.toggle('open', step === 1);
      ideDefLine.classList.toggle('active', step >= 2);
      ideTerminal.classList.toggle('open', step >= 3);
    } else if (view === 'dimension') {
      const wide = step >= 1;
      specRow.classList.toggle('wide', wide);
      gapToken.textContent = wide ? 'Token: space-6 (24 px)' : 'Token: space-4 (16 px)';
    }
  }

  function applyState(view, step, elapsedMs) {
    const nextView = typeof view === 'string' && scenes.has(view) ? view : currentView;
    const nextStep = typeof step === 'number' ? step : 0;
    const changed = nextView !== currentView || nextStep !== currentStep;
    currentView = nextView;
    currentStep = nextStep;
    lastElapsedMs = Number.isFinite(elapsedMs) ? elapsedMs : lastElapsedMs;

    for (const [k, el] of scenes.entries()) {
      el.classList.toggle('active', k === currentView);
    }
    setStepState(currentView, currentStep, lastElapsedMs);

    if (changed) {
      // Force layout flush before notifying parent so measurements see the updated DOM
      void document.body.offsetHeight;
      window.parent.postMessage({ type: 'webvideo:applied', view: currentView, step: currentStep }, '*');
    }
  }

  function normBox(rect) {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    return {
      x: rect.left / w,
      y: rect.top / h,
      width: rect.width / w,
      height: rect.height / h,
    };
  }

  function measureWords(el) {
    const words = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const text = node.nodeValue || '';
      const re = /\S+/g;
      let m;
      while ((m = re.exec(text))) {
        const range = document.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const r = range.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) words.push(normBox(r));
      }
    }
    return words;
  }

  function measureTargets(targets) {
    const geometry = {};
    if (!Array.isArray(targets)) return geometry;
    for (const item of targets) {
      const sel = item?.target?.selector;
      if (typeof sel !== 'string' || !sel) continue;
      const el = document.querySelector(sel);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const box = normBox(r);
      const words = measureWords(el);
      geometry[item.id] = { box, boxes: [box], ...(words.length ? { words } : {}) };
    }
    return geometry;
  }

  // Interactive-on-pause controls
  for (const btn of document.querySelectorAll('#scene-spotlight .pill-btn')) {
    btn.addEventListener('click', () => {
      for (const b of document.querySelectorAll('#scene-spotlight .pill-btn')) b.classList.remove('active');
      btn.classList.add('active');
    });
  }
  function applyPausedStep(view, nextStep) {
    currentStep = nextStep;
    setStepState(view, currentStep, lastElapsedMs);
    void document.body.offsetHeight;
    window.parent.postMessage({ type: 'webvideo:applied', view: currentView, step: currentStep }, '*');
  }

  deployBtn.addEventListener('click', () => {
    applyPausedStep('callout', (currentStep + 1) % 3);
  });
  primaryCta.addEventListener('click', () => {
    applyPausedStep('cursor', 2);
  });
  document.getElementById('spec-btn').addEventListener('click', () => {
    applyPausedStep('dimension', currentStep === 0 ? 1 : 0);
  });

  window.addEventListener('message', event => {
    if (event.source !== window.parent) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'webvideo:step') {
      applyState(msg.view, msg.step, msg.elapsedMs);
    } else if (msg.type === 'webvideo:measure') {
      const reply = () => window.parent.postMessage({
        type: 'webvideo:geometry',
        requestId: msg.requestId,
        geometry: measureTargets(msg.targets),
      }, '*');
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(reply);
      } else {
        reply();
      }
    }
  });

  window.addEventListener('keydown', e => {
    if ([' ', 'ArrowLeft', 'ArrowRight', '[', ']', 't', 'T', 'f', 'F', '/', 'm', 'M', 'c', 'C'].includes(e.key)) {
      window.parent.postMessage({ type: 'webvideo:key', key: e.key, code: e.code }, '*');
    }
  });

  document.addEventListener('click', e => {
    if (e.target && e.target.closest && e.target.closest('a, button, input, select, textarea')) return;
    if (window.getSelection && window.getSelection().toString().length > 0) return;
    window.parent.postMessage({ type: 'webvideo:key', key: ' ', code: 'Space' }, '*');
  });

  applyState('intro', 0, 0);
  const notifyReady = () => window.parent.postMessage({ type: 'webvideo:applied', view: currentView, step: currentStep }, '*');
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(notifyReady);
  } else {
    notifyReady();
  }
})();
