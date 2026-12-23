# Mach 2 Turbofan

Flagship 59-second (`2560x1440 @ 60 fps` BT.709, Lanczos-downscaled from a `3840x2160` 4K Cycles path-traced master) supersonic propulsion WebVideo combining ray-traced visuals, spatialized multi-stem Web Audio, three frame-accurate interactive stage pauses, and the signature 2,400-drone WebGL swarm finale:

1. **Test Bay 04 Awakening & Wind-Tunnel Spool-Up (`0:00–0:21.2`, `pause: "end"`)** — Awaken the dark supersonic test bunker across three staccato floodlight breaker banks into a match-cut pneumatic spool-up, watch bold 3D camera-projected intake, annular bypass, core, and exhaust airflow vectors track the moving nacelle with zero drift, and inject live aerodynamic tracer smoke into a `160x90` `float16` velocity/pressure grid (`assets/data/flow_grid.bin`) over a phase-locked `2560x1440 @ 60 fps` spinning-rotor loop (`assets/video/ch1_idle_loop.mp4`) while modulating stereo wind-shear pan, bandpass resonance, and pitch from local Mach speed.
2. **Supersonic X-Ray Profile (`0:21.2–0:38.7`, `pause: "start"`)** — Sweep a spring-damped X-Ray / Thermal IR flashlight into a live 60 fps running engine via a WebGL2 shader sampling a single zero-drift `2x2` `2560x1440` quadrant atlas (`assets/video/ch2_xray_atlas.mp4`: `1280x720` `beauty` top-left, `xray_cutaway` top-right, `thermal_ir` bottom-left) paired with a `2560x1440` `beauty.webp` poster, `Raw` `part_id.png` `O(1)` 3D stage picking, acoustic nacelle low-pass filtering, per-stage audio stem crossfading, and Companion spec card reveal on click.
3. **Axial Teardown, Afterburner & 2,400-Drone Finale (`0:38.8–0:59.2`, `pause: "start"` @ `0:42.4`)** — Drag horizontally along the main shaft across a 40-frame `1920x1080` path-traced teardown (`explode_00..39.webp`) with damped spring inertia and velocity-sensitive titanium detent Foley before clamping into full Mach 2 shock-diamond augmentation and finishing with the 2,400-drone WebVideo `< >` logo and `webvideo.dev` swarm.

## Preview Locally

```sh
node packages/play/play.js ./examples/turbofan --host 0.0.0.0 --port 8080
```
