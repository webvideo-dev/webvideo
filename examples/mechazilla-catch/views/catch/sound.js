let context, bus, pan, noise;
const stems = [];

function source(rate, frequency) {
  const src = context.createBufferSource();
  const filter = context.createBiquadFilter();
  const gain = context.createGain();
  src.buffer = noise;
  src.loop = true;
  src.playbackRate.value = rate;
  filter.frequency.value = frequency;
  gain.gain.value = 0;
  src.connect(filter).connect(gain).connect(pan);
  src.start(0, rate);
  return { src, filter, gain: gain.gain };
}

export function unlock() {
  if (!context) {
    context = new AudioContext();
    bus = context.createGain();
    bus.gain.value = 0;
    pan = context.createStereoPanner();
    pan.connect(bus).connect(context.destination);
    noise = context.createBuffer(1, context.sampleRate * 3, context.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    for (const rate of [0.71, 0.86, 1.04]) stems.push(source(rate, 400));
  }
  if (context.state === 'suspended') context.resume().catch(() => {});
}

export function sound(f, live, muted) {
  if (!context) return;
  const now = context.currentTime;
  bus.gain.setTargetAtTime(live && !muted ? 1 : 0, now, 0.018);
  pan.pan.setTargetAtTime(f.x / 48 + f.gimbal / 40, now, 0.05);
  stems.forEach(({ filter, gain }, i) => {
    filter.frequency.setTargetAtTime(190 + f.throttle * 530, now, 0.04);
    gain.setTargetAtTime(f.engines[i] ? f.throttle * 0.58 : 0, now, 0.022);
  });
}

export function impact(clamp = false) {
  if (!context) return;
  const now = context.currentTime;
  const burst = source(1, clamp ? 3600 : 780);
  burst.gain.setValueAtTime(0.55, now);
  burst.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
  burst.src.stop(now + 0.33);
  for (const hz of clamp ? [115, 370, 633, 1207] : [98]) {
    const tone = context.createOscillator();
    const env = context.createGain();
    tone.frequency.value = hz;
    if (!clamp) tone.frequency.exponentialRampToValueAtTime(33, now + 0.13);
    tone.connect(env).connect(pan);
    env.gain.setValueAtTime(clamp ? 0.105 : 0.28, now);
    env.gain.exponentialRampToValueAtTime(0.0001, now + (clamp ? 1.2 : 0.25));
    tone.start();
    tone.stop(now + 1.25);
  }
}

export function boom() {
  if (!context) return;
  const now = context.currentTime;
  const blast = source(0.65, 4400);
  blast.filter.frequency.exponentialRampToValueAtTime(110, now + 0.65);
  blast.gain.setValueAtTime(1, now);
  blast.gain.exponentialRampToValueAtTime(0.001, now + 2.2);
  blast.src.stop(now + 2.3);
}
