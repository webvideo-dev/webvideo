export function manifest(overrides = {}) {
  const duration_ms = overrides.duration_ms ?? 6000;
  return {
    version: 1,
    viewport: { width: 1280, height: 720 },
    duration_ms,
    visuals: [{ id: 'slide', kind: 'svg', src: 'slide.svg', start_ms: 0, end_ms: duration_ms }],
    ...overrides,
  };
}

export function chapter(id, start_ms, end_ms, extra = {}) {
  return { id, title: id, start_ms, end_ms, transcript: [], snippets: [], links: [], ...extra };
}

export function cut(...ranges) {
  return {
    id: 'cut', label: 'Highlights',
    segments: ranges.map(range => typeof range === 'string'
      ? { chapter: range }
      : { start_ms: range[0], end_ms: range[1] }),
  };
}

export function music(options = {}) {
  return { id: 'score', kind: 'music', src: 'bed.wav', duration_ms: 6000, continue_on_pause: true, ...options };
}

export function button(id, start_ms, end_ms, actions = [{ kind: 'resume' }], pause) {
  return { id, kind: 'cta', start_ms, end_ms, actions: Array.isArray(actions) ? actions : [actions], ...(pause && { pause }) };
}

export function makeSilentWav(durationSec = 1, sampleRate = 8000) {
  const numSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

// 6-second 64x36 royalty-free VP8 WebM clip (decodes in unbranded Chromium without proprietary codecs).
const VP8_WEBM_6S_BASE64 = [
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAATKEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZU',
  'rmtTrIHYTbuMU6uEElTDZ1OsggE0TbuMU6uEHFO7a1OsggS07AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1M',
  'YXZmNjMuMTYuMTAwV0GNTGF2ZjYzLjE2LjEwMESJiEC3cAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYiq5H/PjBJASpyBACK1nIN1',
  'bmSIgQCGhVZfVlA4g4EBI+ODhAvrwgDgkLCBQLqBJJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn/HNzoGPAgGfImkWjh0VO',
  'Q09ERVJEh41MYXZmNjMuMTYuMTAwc3PWY8CLY8WIquR/z4wSQEpnyKFFo4dFTkNPREVSRIeUTGF2YzYzLjI0LjEwMCBsaWJ2cHhn',
  'yKFFo4hEVVJBVElPTkSHkzAwOjAwOjA2LjAwMDAwMDAwMAAfQ7Z1QpHngQCjtoEAAIAQAwCdASpAACQAAEcIhYWIhYSIAgICdaoC',
  'BuY1Z5mPN9IA/v75jX/cGZ9XY4fN9j2Y4KOWgQDIANEBAAEQEAAYABhYL/QACIwAAKOWgQGQANEBAAEQEAAYABhYL/QACIwAAKOW',
  'gQJYANEBAAEQEAAYABhYL/QACIwAAKOWgQMgANEBAAEQEAAYABhYL/QACIwAAKOWgQPoANEBAAEQEAAYABhYL/QACIwAAKOWgQSw',
  'ANEBAAEQEAAYABhYL/QACIwAAKOVgQV4ALEBAAEQEBRgAGFgv9AAIjAAo5aBBkAA0QEAARAQABgAGFgv9AAIjAAAo5aBBwgA0QEA',
  'ARAQABgAGFgv9AAIjAAAo5aBB9AA0QEAARAQABgAGFgv9AAIjAAAo5aBCJgA0QEAARAQABgAGFgv9AAIjAAAo5aBCWAA0QEAARAQ',
  'ABgAGFgv9AAIjAAAo5aBCigA0QEAARAQABgAGFgv9AAIjAAAo5aBCvAA0QEAARAQABgAGFgv9AAIjAAAo5aBC7gA0QEAARAQABgA',
  'GFgv9AAIjAAAo5aBDIAA0QEAARAQABgAGFgv9AAIjAAAo5aBDUgA0QEAARAQABgAGFgv9AAIjAAAo5WBDhAAsQEAARAQFGAAYWC/',
  '0AAiMACjloEO2ADRAQABEBAAGAAYWC/0AAiMAACjloEPoADRAQABEBAAGAAYWC/0AAiMAACjloEQaADRAQABEBAAGAAYWC/0AAiM',
  'AACjloERMADRAQABEBAAGAAYWC/0AAiMAACjloER+ADRAQABEBAAGAAYWC/0AAiMAACjloESwADRAQABEBAAGAAYWC/0AAiMAACj',
  'loETiADRAQABEBAAGAAYWC/0AAiMAAAfQ7Z14+eCFFCjloEAAADRAQABEBAAGAAYWC/0AAiMAACjloEAyADRAQABEBAAGAAYWC/0',
  'AAiMAACjloEBkADRAQABEBAAGAAYWC/0AAiMAACjlYECWACxAQABEBAUYABhYL/QACIwABxTu2uRu4+zgQC3iveBAfGCAbXwgQM=',
].join('');

export function makeTestWebm() {
  return Buffer.from(VP8_WEBM_6S_BASE64, 'base64');
}
