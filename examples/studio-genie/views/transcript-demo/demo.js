(function () {
  // Synchronized deterministically to global master clock (212000 .. 260000 ms):
  // ch5b starts at 232400 ms:
  // - Search typing ("speak or type"): 242900 .. 245100 ms
  // - Click word "speak" -> player seeks to 0:28: 246600 ms
  // - Ask agent to update narrative at 0:28: 253100 .. 255400 ms
  // - Transcript updates live in place: 255500 ms+
  const VIEW_START = 212000;
  const TYPE_START = 242900;
  const TYPE_END = 245100;
  const CLICK_AT = 246600;
  const PROMPT_START = 253100;
  const PROMPT_DONE = 255400;
  const REVISED_AT = 255600;

  const QUERY = 'speak or type';
  const AGENT_MSG = 'At 0:28, change narrative to: "Ask your agent to produce a WebVideo using webvideo.dev."';

  const timeLbl = document.getElementById('time-lbl');
  const scrubFill = document.getElementById('scrub-fill');
  const scrubThumb = document.getElementById('scrub-thumb');
  const promptCard = document.getElementById('prompt-card');
  const promptKicker = document.getElementById('prompt-kicker');
  const promptText = document.getElementById('prompt-text');
  const searchBox = document.getElementById('search-box');
  const searchTxt = document.getElementById('search-txt');
  const caret = document.getElementById('caret');
  const compBody = document.getElementById('comp-body');

  function fmt(sec) {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return m + ':' + String(s).padStart(2, '0') + ' / 5:16';
  }

  function render(rawMs) {
    const ms = rawMs < VIEW_START ? VIEW_START + rawMs : rawMs;

    // 1. Scrubber position mirrors the live nested WebVideo stage!
    let nestedSec = 24;
    if (ms < 233000) {
      nestedSec = 19 + ((ms - 212500) / 1000);
    } else if (ms < CLICK_AT) {
      nestedSec = 116 + ((ms - 233000) / 1000);
    } else {
      // Clicked "speak" -> immediately sought straight to 0:28!
      nestedSec = 28 + Math.min(9, (ms - CLICK_AT) / 1000);
    }
    const pct = Math.max(4, Math.min(96, (nestedSec / 308) * 100));
    timeLbl.textContent = fmt(Math.max(0, nestedSec));
    scrubFill.style.width = pct.toFixed(1) + '%';
    scrubThumb.style.left = pct.toFixed(1) + '%';

    // 2. Companion Search input
    if (ms < TYPE_START) {
      searchBox.className = 'search-box';
      searchTxt.style.color = '#64748b';
      searchTxt.textContent = 'Search transcript…';
      caret.hidden = true;
    } else {
      const p = Math.min(1, (ms - TYPE_START) / (TYPE_END - TYPE_START));
      const chars = Math.max(1, Math.round(p * QUERY.length));
      searchBox.className = 'search-box typing';
      searchTxt.style.color = '#f8fafc';
      searchTxt.textContent = QUERY.slice(0, chars);
      caret.hidden = ms > CLICK_AT;
    }

    // 3. Companion Transcript body
    const filtered = ms >= TYPE_START + 500;
    const clicked = ms >= CLICK_AT;
    const revised = ms >= REVISED_AT;

    if (!filtered) {
      compBody.innerHTML =
        '<div class="ch-card">' +
          '<div class="ch-head"><span>01 · Out of the Bottle</span><span class="ch-time">0:28</span></div>' +
          '<div class="para">Whether you speak or type at a keyboard, the starting point is identical…</div>' +
        '</div>' +
        '<div class="ch-card focus">' +
          '<div class="ch-head"><span>03 · Voice &amp; Master Clock</span><span class="ch-time">1:56</span></div>' +
          '<div class="para">Whisper word alignment measures the start and end millisecond of every word…</div>' +
        '</div>';
    } else if (!revised) {
      const spkCls = clicked ? 'wd clicked' : 'wd match';
      compBody.innerHTML =
        '<div class="ch-card focus">' +
          '<div class="ch-head"><span>01 · Out of the Bottle</span><span class="ch-time">0:28</span></div>' +
          '<div class="para">' +
            'Whether you <span class="' + spkCls + '">speak</span> <span class="wd match">or</span> <span class="wd match">type</span> at a keyboard, You need nothing pre-installed…' +
          '</div>' +
        '</div>';
    } else {
      compBody.innerHTML =
        '<div class="ch-card focus">' +
          '<div class="ch-head"><span>01 · Out of the Bottle</span><span class="ch-time">0:28</span></div>' +
          '<div class="updated-pill">✓ NARRATIVE UPDATED AT 0:28</div>' +
          '<div class="para revised">' +
            'Ask your agent to produce a WebVideo using webvideo.dev. You need nothing pre-installed…' +
          '</div>' +
        '</div>';
    }

    // 4. Bottom-left Agent Prompt Card inside laptop
    if (ms < CLICK_AT) {
      promptCard.className = 'prompt-card';
      promptKicker.textContent = '1 · SEARCH TRANSCRIPT IN COMPANION';
      promptText.textContent = ms >= TYPE_START
        ? 'Filtering word-timed transcript for "speak or type"…'
        : 'Every spoken word in Companion carries its exact timeline position.';
    } else if (ms < PROMPT_START) {
      promptCard.className = 'prompt-card active';
      promptKicker.textContent = '2 · CLICK WORD → SEEK TO 0:28';
      promptText.textContent = 'Clicked "speak" → player jumped straight to 0:28.000.';
    } else {
      const p = Math.min(1, (ms - PROMPT_START) / (PROMPT_DONE - PROMPT_START));
      const chars = Math.max(1, Math.round(p * AGENT_MSG.length));
      promptCard.className = 'prompt-card active';
      promptKicker.textContent = revised ? '3 · TIMELINE REVISION APPLIED ✓' : '3 · ASK AGENT TO UPDATE AT 0:28';
      promptText.textContent = '> ' + AGENT_MSG.slice(0, chars);
    }
  }

  let applied = false;
  render(VIEW_START);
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
      parent.postMessage({ type: 'webvideo:geometry', requestId: data.requestId, geometry: {} }, '*');
    }
  });
})();
