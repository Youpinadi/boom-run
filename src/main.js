// Boom Run — WebGPU 3D explosion simulator.
// GPU particles (compute shader), HDR rendering, bloom, ACES tonemapping.
(async () => {
  'use strict';

  const errorEl = document.getElementById('error');
  function fail(msg) {
    errorEl.innerHTML = msg;
    errorEl.hidden = false;
  }

  if (!navigator.gpu) {
    fail('WebGPU is not available in this browser.<br>Use a recent Chrome, Edge, or Safari (26+), served from <code>localhost</code> or https.');
    return;
  }
  let game = null;   // set once the game's modules are loaded (at the very end)
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) { fail('No WebGPU adapter found (GPU blocked or unsupported).'); return; }
  const PROFILE = /[?&]profile/.test(location.search) && adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({ requiredFeatures: PROFILE ? ['timestamp-query'] : [] });
  device.lost.then((info) => fail('GPU device lost: ' + info.message));
  device.addEventListener('uncapturederror', (e) => {
    console.error(e.error.message);
    fail('WebGPU error:<br><pre>' + e.error.message.replace(/</g, '&lt;') + '</pre>');
  });

  const canvas = document.getElementById('scene');
  const context = canvas.getContext('webgpu');
  const canvasFormat = navigator.gpu.getPreferredCanvasFormat();
  // (the glass counter reads the finished picture back, to bend it)
  context.configure({ device, format: canvasFormat, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });

  const HDR_FORMAT = 'rgba16float';
  const DEPTH_FORMAT = 'depth24plus';
  const MAX_PARTICLES = 1 << 17; // 131,072
  const PARTICLE_FLOATS = 16;
  const PARTICLE_BYTES = PARTICLE_FLOATS * 4;
  const BLOOM_LEVELS = 6;

  // ---------------------------------------------------------------------------
  // Settings / presets
  // ---------------------------------------------------------------------------
  // Phones / tablets: lighter settings (touch UI is set up by the game)
  const MOBILE = matchMedia('(pointer: coarse)').matches || /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || /[?&]mobile/.test(location.search);
  const settings = {
    preset: 'fireball',
    power: 1,
    wind: 2,
    timeScale: 1,
    exposure: 0.85,
    bloom: 0.35,
    quality: MOBILE ? 'mobile' : 'medium',
    sound: true,
    turbulence: 7,
    boomParticles: true,
  };
  try { settings.boomParticles = localStorage.getItem('boomrun.boomParticles') === '1'; } catch (e) { settings.boomParticles = false; }   // off unless turned on
  settings.sound = false;   // muted by default; the choice is remembered
  try { settings.sound = localStorage.getItem('boomrun.muted') === '0'; } catch (e) { /* storage blocked */ }

  // grid: cells across the 72 m domain width; jacobi: pressure iterations; steps: max ray-march steps
  const QUALITY = {
    mobile: { count: 0.25, res: Math.min(devicePixelRatio, 1.3), grid: 64, jacobi: 12, steps: 110, stepScale: 1.1, volScale: 0.5 },
    low: { count: 0.35, res: 1, grid: 64, jacobi: 14, steps: 140, stepScale: 1.0, volScale: 0.5 },
    medium: { count: 0.5, res: Math.min(devicePixelRatio, 1.25), grid: 96, jacobi: 20, steps: 220, stepScale: 0.85, volScale: 0.5 },
    high: { count: 0.75, res: Math.min(devicePixelRatio, 2), grid: 128, jacobi: 28, steps: 320, stepScale: 0.8, volScale: 0.5 },
  };

  // Explosion quality (smoke/fire simulation and its rendering), separate from the overall quality
  const BOOMQ = {
    low: { label: 'Low', grid: 64, jacobi: 12, steps: 120, stepScale: 1.1, volScale: 0.4 },
    medium: { label: 'Medium', grid: 96, jacobi: 20, steps: 220, stepScale: 0.85, volScale: 0.5 },
    high: { label: 'High', grid: 128, jacobi: 28, steps: 320, stepScale: 0.8, volScale: 0.5 },
    ultra: { label: 'Ultra', grid: 144, jacobi: 34, steps: 420, stepScale: 0.7, volScale: 0.65 },
  };
  const BOOMQ_ORDER = ['low', 'medium', 'high', 'ultra'];
  try { const v = localStorage.getItem('boomrun.boomQ'); if (BOOMQ[v]) settings.boomQ = v; } catch (e) { /* storage blocked */ }
  if (!settings.boomQ) settings.boomQ = MOBILE ? 'low' : 'medium';
  const fluidQ = () => BOOMQ[settings.boomQ];

  // Explosion look: which techniques of the smoke/fire model are in use (see ALGO in fluid.js)
  const A = window.SHADERS.fluid.ALGO;
  const BOOM_LOOKS = {
    lobes: { label: 'Cracked fire lobes', mask: A.crust | A.colour | A.detail },
    sheets: { label: 'Flame sheets', mask: A.sheets | A.crust | A.colour | A.detail },
    full: { label: 'Everything', mask: 127 },
    sharp: { label: 'Sharp billows', mask: A.sharp },
    fire: { label: 'Real combustion', mask: A.fire },
    detail: { label: 'Carried detail', mask: A.detail },
    light: { label: 'Fire glow', mask: A.light },
    colour: { label: 'Real fire colours', mask: A.colour },
    classic: { label: 'Classic', mask: 0 },
  };
  settings.algo = BOOM_LOOKS.sheets.mask;   // the chosen default
  try { const v = localStorage.getItem('boomrun.look5'); if (v !== null && +v >= 0 && +v <= 127) settings.algo = +v | 0; } catch (e) { /* storage blocked */ }
  { const u = new URLSearchParams(location.search).get('boom'); if (BOOM_LOOKS[u]) settings.algo = BOOM_LOOKS[u].mask; }
  const using = (bit) => (settings.algo & bit) !== 0;

  // crater: [radius / fireball radius, depth (m)]; rim: [height (m), angle of its outer slope at the top (deg)]
  // Volumetric part: radius (m), fuel, soot, blast speed (m/s). Particle part: sparks, debris.
  const PRESETS = {
    fireball: { radius: 8, fuel: 1.6, soot: 1.0, blast: 22, crater: [0.55, 0.7], rim: [0.6, 14], sparks: 500, debris: 100, light: 1.0, scorch: 1.0 },
    highExplosive: { radius: 6, fuel: 0.7, soot: 0.8, blast: 40, crater: [1.0, 2.6], rim: [1.6, 24], sparks: 2200, debris: 550, light: 1.3, scorch: 1.2 },
    thermobaric: { radius: 10.5, fuel: 2.4, soot: 1.2, blast: 30, crater: [0.6, 1.6], rim: [1.1, 12], sparks: 900, debris: 220, light: 1.8, scorch: 1.5 },
    // Detonates high above the ground: fireball in the air, shockwave + dust skirt below, wide shallow crater
    airburst: { radius: 7, fuel: 1.2, soot: 0.7, blast: 34, crater: [0.7, 1.2], rim: [0.5, 14], sparks: 1600, debris: 0, light: 1.5, scorch: 0.4, air: 13 },
    // Small central pop, then two to four more blasts of all kinds around it
    cluster: { radius: 4, fuel: 0.6, soot: 0.6, blast: 30, crater: [0.8, 1.0], rim: [0.5, 20], sparks: 700, debris: 150, light: 0.9, scorch: 0.8 },
    // Burning fuel splashed in a line: low, rolling, very sooty, long scorch
    napalm: { radius: 6, fuel: 3.2, soot: 1.7, blast: 9, crater: [0.3, 0.2], rim: [0.25, 9], sparks: 250, debris: 20, light: 1.6, scorch: 1.8 },
    // Huge slow fireball that lifts into a mushroom cloud
    napalmBlob: { radius: 5, fuel: 3.0, soot: 1.8, blast: 7, crater: [0.6, 0.8], rim: [0.4, 12], sparks: 120, debris: 0, light: 0.8, scorch: 1.6 },
    // Gas jet: a narrow pillar of fire roaring upward
    fireColumn: { radius: 4.5, fuel: 3.0, soot: 0.7, blast: 14, crater: [0.4, 0.5], rim: [0.6, 27], sparks: 400, debris: 40, light: 1.7, scorch: 1.4,
      heat: 1.4, stretch: 3.8, ring: 0.4 },
    // Fuel depot: a fireball, then secondary tanks cooking off one after another
    fuelDepot: { radius: 7, fuel: 2.2, soot: 1.4, blast: 20, crater: [0.5, 0.6], rim: [0.7, 16], sparks: 600, debris: 160, light: 1.5, scorch: 1.6, secondaries: 4 },
    // Walking barrage: a row of shells landing one after another
    barrage: { radius: 3, fuel: 0.4, soot: 0.5, blast: 20, crater: [0.6, 0.6], rim: [0.45, 19], sparks: 300, debris: 100, light: 0.6, scorch: 0.6 },
    // Shockwave: a low flash and a huge rolling dust ring
    shockwave: { radius: 6, fuel: 0.3, soot: 0.3, blast: 55, crater: [0.7, 1.0], rim: [0.8, 10], sparks: 900, debris: 250, light: 1.2, scorch: 0.8,
      heat: 0.6, dirt: 0.6, ring: 3.5 },
    // Fireworks-like burst: bright embers raining down in long arcs
    emberBurst: { radius: 4, fuel: 0.7, soot: 0.5, blast: 18, crater: [0.8, 1.2], rim: [0.5, 14], sparks: 300, debris: 0, light: 1.4, scorch: 0.3, air: 16,
      embers: 420 },
    // Missile jump: the hit that digs the ramp (carved separately), and the fireball the car flies through
    jumpHit: { radius: 6.5, fuel: 1.3, soot: 0.7, blast: 30, crater: [0, 0], sparks: 1600, debris: 500, light: 1.3, scorch: 1.4, dirt: 0.5 },
    jumpFire: { radius: 8, fuel: 2.0, soot: 0.6, blast: 20, crater: [0, 0], sparks: 1500, debris: 0, light: 1.6, scorch: 0.5, ring: 0 },
    mushroom: { radius: 13, fuel: 2.8, soot: 1.5, blast: 26, crater: [0.7, 2.2], rim: [2.3, 17], sparks: 1200, debris: 300, light: 2.4, scorch: 1.8, lift: 1 },
  };

  // Simulation domain (meters): x,z in [-48, 48], y in [0, ~80]
  const DOMAIN = { min: [-48, 0, -48], width: 96, height: 80 };   // min.xz follows the player
  const domainCenter = () => [DOMAIN.min[0] + DOMAIN.width / 2, DOMAIN.min[2] + DOMAIN.width / 2];

  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // ---------------------------------------------------------------------------
  // Noise texture: tileable value-noise fBm, 4 channels (r, g fBm; b billow; a fBm)
  // ---------------------------------------------------------------------------
  function createNoiseTexture(size) {
    function hash(x, y, s) {
      let h = (x * 374761393 + y * 668265263 + s * 1442695041) | 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      h ^= h >>> 16;
      return (h >>> 0) / 4294967295;
    }
    function vnoise(x, y, period, s) {
      const xi = Math.floor(x), yi = Math.floor(y);
      const xf = x - xi, yf = y - yi;
      const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
      const x0 = ((xi % period) + period) % period, x1 = (x0 + 1) % period;
      const y0 = ((yi % period) + period) % period, y1 = (y0 + 1) % period;
      const a = hash(x0, y0, s), b = hash(x1, y0, s), c = hash(x0, y1, s), d = hash(x1, y1, s);
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    }

    const levels = [];
    let data = new Uint8Array(size * size * 4);
    const baseFreq = [4, 6, 4, 8];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        for (let ch = 0; ch < 4; ch++) {
          let sum = 0, amp = 0.5, norm = 0, freq = baseFreq[ch];
          for (let o = 0; o < 5; o++) {
            let n = vnoise((x / size) * freq, (y / size) * freq, freq, ch * 97 + o * 13);
            if (ch === 2) n = 1 - Math.abs(n * 2 - 1);
            sum += n * amp; norm += amp; amp *= 0.5; freq *= 2;
          }
          const v = clamp((sum / norm - 0.5) * 1.7 + 0.5, 0, 1);
          data[(y * size + x) * 4 + ch] = Math.round(v * 255);
        }
      }
    }
    levels.push({ data, size });
    // Box-filtered mip chain
    let s = size;
    while (s > 1) {
      const ns = s >> 1;
      const nd = new Uint8Array(ns * ns * 4);
      for (let y = 0; y < ns; y++) {
        for (let x = 0; x < ns; x++) {
          for (let ch = 0; ch < 4; ch++) {
            const i = (sx, sy) => data[((sy) * s + sx) * 4 + ch];
            nd[(y * ns + x) * 4 + ch] =
              (i(2 * x, 2 * y) + i(2 * x + 1, 2 * y) + i(2 * x, 2 * y + 1) + i(2 * x + 1, 2 * y + 1)) >> 2;
          }
        }
      }
      levels.push({ data: nd, size: ns });
      data = nd; s = ns;
    }

    const tex = device.createTexture({
      size: [size, size],
      format: 'rgba8unorm',
      mipLevelCount: levels.length,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    levels.forEach((l, mip) => {
      device.queue.writeTexture({ texture: tex, mipLevel: mip }, l.data, { bytesPerRow: l.size * 4 }, [l.size, l.size]);
    });
    return tex;
  }

  const noiseTex = createNoiseTexture(256);

  // Tileable 3D Worley "billow" noise for sub-grid pyroclastic detail
  function createNoise3D(N) {
    function h(x, y, z, s) {
      let v = (x * 73856093) ^ (y * 19349663) ^ (z * 83492791) ^ (s * 2654435761);
      v = Math.imul(v ^ (v >>> 15), 2246822519);
      v = Math.imul(v ^ (v >>> 13), 3266489917);
      return ((v ^ (v >>> 16)) >>> 0) / 4294967296;
    }
    function worley(cells, seed) {
      const pts = new Float32Array(cells * cells * cells * 3);
      for (let i = 0, z = 0; z < cells; z++) for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++, i += 3) {
        pts[i] = h(x, y, z, seed); pts[i + 1] = h(x, y, z, seed + 1); pts[i + 2] = h(x, y, z, seed + 2);
      }
      const out = new Float32Array(N * N * N);
      const sc = cells / N;
      let o = 0;
      for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const px = (x + 0.5) * sc, py = (y + 0.5) * sc, pz = (z + 0.5) * sc;
        const cx = Math.floor(px), cy = Math.floor(py), cz = Math.floor(pz);
        let best = 9;
        for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const ix = cx + dx, iy = cy + dy, iz = cz + dz;
          const wx = (ix + cells) % cells, wy = (iy + cells) % cells, wz = (iz + cells) % cells;
          const k = ((wz * cells + wy) * cells + wx) * 3;
          const ddx = ix + pts[k] - px, ddy = iy + pts[k + 1] - py, ddz = iz + pts[k + 2] - pz;
          const d = ddx * ddx + ddy * ddy + ddz * ddz;
          if (d < best) best = d;
        }
        out[o++] = Math.min(1, Math.sqrt(best));
      }
      return out;
    }
    const w1 = worley(4, 11), w2 = worley(8, 23), w3 = worley(16, 37), w4 = worley(32, 51);
    const data = new Uint8Array(N * N * N * 4);
    for (let i = 0; i < N * N * N; i++) {
      const a = 1 - (w1[i] * 0.6 + w2[i] * 0.27 + w3[i] * 0.13);
      const b = 1 - (w2[i] * 0.5 + w3[i] * 0.33 + w4[i] * 0.17);
      data[i * 4] = Math.round(clamp((a - 0.25) * 1.7, 0, 1) * 255);
      data[i * 4 + 1] = Math.round(clamp((b - 0.25) * 1.7, 0, 1) * 255);
      data[i * 4 + 2] = 0;
      data[i * 4 + 3] = 255;
    }
    const tex = device.createTexture({
      size: [N, N, N], dimension: '3d', format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: tex }, data, { bytesPerRow: N * 4, rowsPerImage: N }, [N, N, N]);
    return tex;
  }
  const noise3Tex = createNoise3D(64);
  const repeatSampler3 = device.createSampler({
    addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat',
    magFilter: 'linear', minFilter: 'linear',
  });
  const linearClamp3 = device.createSampler({
    addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge',
    magFilter: 'linear', minFilter: 'linear',
  });
  const repeatSampler = device.createSampler({
    addressModeU: 'repeat', addressModeV: 'repeat',
    magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: MOBILE ? 4 : 16,
  });
  // Photoscanned ground (assets/ground): one array layer per material. The game starts on neutral 1x1
  // placeholders and swaps the real textures in once they're loaded, so nothing waits for the download.
  const GROUND_MATS = ['soil', 'sand', 'turf', 'rock', 'clay', 'salt', 'gravel', 'asphalt', 'wood', 'moss', 'slab', 'ripple'];
  const GROUND_MEAN = [[154, 120, 84], [148, 113, 79], [118, 106, 79], [133, 107, 82], [208, 172, 132], [135, 126, 109], [150, 131, 110], [64, 60, 55], [98, 77, 60], [108, 107, 87], [195, 156, 118], [145, 134, 122]];
  const groundTex = (format, size, mips) => device.createTexture({
    size: [size, size, GROUND_MATS.length], format, mipLevelCount: mips,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const groundMats = { a: groundTex('rgba8unorm-srgb', 1, 1), n: groundTex('rgba8unorm', 1, 1) };
  GROUND_MATS.forEach((_, z) => {
    device.queue.writeTexture({ texture: groundMats.a, origin: [0, 0, z] }, new Uint8Array([...GROUND_MEAN[z], 255]), { bytesPerRow: 4 }, [1, 1, 1]);
    device.queue.writeTexture({ texture: groundMats.n, origin: [0, 0, z] }, new Uint8Array([128, 128, 128, 255]), { bytesPerRow: 4 }, [1, 1, 1]);
  });
  function buildMips(texs) {
    const module = device.createShaderModule({ label: 'mips', code: `
      @group(0) @binding(0) var src: texture_2d<f32>;
      @group(0) @binding(1) var samp: sampler;
      struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
      @vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
        let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
        return VO(vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), p);
      }
      @fragment fn fs(in: VO) -> @location(0) vec4f { return textureSampleLevel(src, samp, in.uv, 0.0); }` });
    const samp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    const enc = device.createCommandEncoder();
    for (const tex of texs) {
      const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [{ format: tex.format }] } });
      for (let z = 0; z < tex.depthOrArrayLayers; z++) for (let l = 1; l < tex.mipLevelCount; l++) {
        const view = (baseMipLevel) => tex.createView({ dimension: '2d', baseArrayLayer: z, arrayLayerCount: 1, baseMipLevel, mipLevelCount: 1 });
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: view(l), loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: view(l - 1) }, { binding: 1, resource: samp }] }));
        pass.draw(3);
        pass.end();
      }
    }
    device.queue.submit([enc.finish()]);
  }
  async function loadGroundMats() {
    const size = MOBILE ? 512 : 1024, mips = Math.log2(size) + 1;
    const bitmaps = await Promise.all(['a', 'n'].flatMap((k) => GROUND_MATS.map(async (name) => {
      let blob;
      for (let attempt = 0; !blob; attempt++) {   // a dropped connection must not cost the whole ground
        try {
          const r = await fetch(`assets/ground/${name}_${k}.jpg`);
          if (!r.ok) throw new Error(`${name}_${k}: ${r.status}`);
          blob = await r.blob();
        } catch (e) {
          if (attempt >= 4) throw e;
          await new Promise((done) => setTimeout(done, 300 * 2 ** attempt));
        }
      }
      return createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none', resizeWidth: size, resizeHeight: size, resizeQuality: 'high' });
    })));
    const a = groundTex('rgba8unorm-srgb', size, mips), n = groundTex('rgba8unorm', size, mips);
    bitmaps.forEach((source, i) => {
      device.queue.copyExternalImageToTexture({ source }, { texture: i < GROUND_MATS.length ? a : n, origin: [0, 0, i % GROUND_MATS.length] }, [size, size]);
      source.close();
    });
    buildMips([a, n]);
    groundMats.a = a; groundMats.n = n;
    if (sim) sim.bindGround();
  }
  const clampSampler = device.createSampler({
    addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
    magFilter: 'linear', minFilter: 'linear',
  });

  // ---------------------------------------------------------------------------
  // Buffers
  // ---------------------------------------------------------------------------
  const CLOUD_AT = 648, UNIFORM_FLOATS = CLOUD_AT + 16;
  const meshCenter = [0, 0];
  const uniforms = new Float32Array(UNIFORM_FLOATS);
  const uniformBuf = device.createBuffer({
    size: UNIFORM_FLOATS * 4,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const particleBuf = device.createBuffer({
    size: MAX_PARTICLES * PARTICLE_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });

  // ---------------------------------------------------------------------------
  // Pipelines
  // ---------------------------------------------------------------------------
  const mod = (code, label) => device.createShaderModule({ code, label });
  const S = window.SHADERS;
  if (MOBILE) {
    // Lighter terrain mesh and cloud march on phones
    S.ground = S.ground.replace('const TER_N = 512u;', 'const TER_N = 256u;');
    S.fluid.volume = S.fluid.volume.replace('let N = 56;', 'let N = 32;');
    for (const k of ['ground', 'print', 'shiftT']) S[k] = S[k].replace('const TRK_N = 2048u;', 'const TRK_N = 1024u;');
    for (const k of ['ground', 'waves', 'shiftW']) S[k] = S[k].replace('const WAVE_N = 256u;', 'const WAVE_N = 128u;');
    for (const k of ['grassBuild', 'grassDraw']) {
      S[k] = S[k].replace(/const GRASS_N = \d+u;/, 'const GRASS_N = 256u;').replace(/const GRASS_SP = [\d.]+;/, 'const GRASS_SP = 0.24;')
        .replace('const GRASS_MAX = 240000u;', 'const GRASS_MAX = 50000u;');
    }
  }

  const simPipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: mod(S.simulate, 'simulate'), entryPoint: 'main' },
  });
  // ---------------------------------------------------------------------------
  // Unbounded terrain. Everything is grids that follow the player:
  //   near: 512^2 baked base heights over 160 m + 512^2 crater displacements (same grid)
  //   far:  1024^2 baked base heights over 6.4 km
  // The 4-float header of baseBuf holds the near / far centers, read by every shader.
  // ---------------------------------------------------------------------------
  const HM_N = 512, HM_EXT = 160, TER_N = MOBILE ? 256 : 512;
  // Terrain index buffer, grouped in TCH x TCH-quad chunks (row-major) so chunks outside the view
  // can be skipped: the mesh surrounds the camera, so about half of it is behind
  const TCH = 32, TCHN = TER_N / TCH;
  // The mesh follows the car, so its level of detail is fixed: every vertex is used near the middle and far out (where
  // they are spread apart), every second one in the ring between 60 and 80 m, still dense there. Along the seam the fine side drops its odd
  // vertices onto the even ones, so both sides share the same edge and no crack can open.
  const TER_FINE = MOBILE ? 999 : 96;          // quads from the centre where that ring starts
  const chunkFirst = new Uint32Array(TCHN * TCHN + 1);
  const terrainIB = (() => {
    const W = TER_N + 1, H = TER_N / 2;
    const ib = new Uint32Array(TER_N * TER_N * 6);
    let k = 0;
    const ring = (cx, cz) => Math.max(Math.abs((cx + 0.5) * TCH - H), Math.abs((cz + 0.5) * TCH - H));
    const fine = (cx, cz) => cx >= 0 && cz >= 0 && cx < TCHN && cz < TCHN
      && !(ring(cx, cz) > TER_FINE && ring(cx, cz) < TER_FINE + TCH);
    for (let cz = 0; cz < TCHN; cz++) for (let cx = 0; cx < TCHN; cx++) {
      chunkFirst[cz * TCHN + cx] = k;
      const f = fine(cx, cz), st = f || MOBILE ? 1 : 2;
      const x0 = cx * TCH, z0 = cz * TCH, x1 = x0 + TCH, z1 = z0 + TCH;
      const seam = (on, x, z) => f && !MOBILE && on && !fine(x, z);
      const sl = seam(true, cx - 1, cz), sr = seam(true, cx + 1, cz), su = seam(true, cx, cz - 1), sd = seam(true, cx, cz + 1);
      const at = (x, z) => {
        if ((z & 1) && ((sl && x === x0) || (sr && x === x1))) z--;
        if ((x & 1) && ((su && z === z0) || (sd && z === z1))) x--;
        return z * W + x;
      };
      for (let z = z0; z < z1; z += st) for (let x = x0; x < x1; x += st) {
        const a = at(x, z), b = at(x + st, z), c = at(x + st, z + st), d = at(x, z + st);
        ib[k++] = a; ib[k++] = b; ib[k++] = c; ib[k++] = a; ib[k++] = c; ib[k++] = d;
      }
    }
    chunkFirst[TCHN * TCHN] = k;
    const buf = device.createBuffer({ size: k * 4, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, ib, 0, k);
    return buf;
  })();
  // CPU mirror of the shader's warp(): grid coordinate -1..1 -> meters from the mesh center
  const warpM = (u) => {
    const a = Math.abs(u), INNER = 0.55, IH = 90, OH = 2600;
    const m = a < INNER ? a / INNER * IH : IH + (Math.exp((a - INNER) / (1 - INNER) * 5) - 1) / (Math.exp(5) - 1) * (OH - IH);
    return Math.sign(u) * m;
  };
  const chunkSpan = [];
  for (let i = 0; i <= TCHN; i++) chunkSpan.push(warpM(i * TCH / TER_N * 2 - 1));
  // visible chunks -> merged [firstIndex, count] runs
  const terrainRuns = [];
  function cullTerrain(vp) {
    terrainRuns.length = 0;
    const Y0 = -120, Y1 = 520;                       // generous height range (hills, mountains)
    let runStart = -1;
    const out = (x, y, z) => {
      const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12], cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
      const cz = vp[2] * x + vp[6] * y + vp[10] * z + vp[14], cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      return (cx < -cw ? 1 : 0) | (cx > cw ? 2 : 0) | (cy < -cw ? 4 : 0) | (cy > cw ? 8 : 0) | (cz < 0 ? 16 : 0) | (cz > cw ? 32 : 0);
    };
    for (let cz = 0; cz < TCHN; cz++) for (let cx = 0; cx < TCHN; cx++) {
      const x0 = meshCenter[0] + chunkSpan[cx], x1 = meshCenter[0] + chunkSpan[cx + 1];
      const z0 = meshCenter[1] + chunkSpan[cz], z1 = meshCenter[1] + chunkSpan[cz + 1];
      let all = 63;
      for (const x of [x0, x1]) for (const y of [Y0, Y1]) for (const z of [z0, z1]) all &= out(x, y, z);
      const idx = cz * TCHN + cx;
      if (!all) { if (runStart < 0) runStart = idx; }
      else if (runStart >= 0) { terrainRuns.push([chunkFirst[runStart], chunkFirst[idx] - chunkFirst[runStart]]); runStart = -1; }
    }
    if (runStart >= 0) terrainRuns.push([chunkFirst[runStart], chunkFirst[TCHN * TCHN] - chunkFirst[runStart]]);
  }
  const FAR_N = 1024, FAR_EXT = 6400;
  const HDR = 8;
  const MID_N = 512, MID_EXT = 640;           // 1.25 m
  const NEAR_TEXEL = HM_EXT / HM_N;           // 0.3125 m
  const FAR_TEXEL = FAR_EXT / FAR_N;          // 6.25 m
  const terrain = { near: [0, 0], far: [0, 0], mid: [0, 0] };

  const heightBuf = device.createBuffer({
    size: HM_N * HM_N * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  const heightTmp = device.createBuffer({
    size: HM_N * HM_N * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const WOFF = HDR + HM_N * HM_N + FAR_N * FAR_N;   // water level layer (fine grid)
  const MOFF = WOFF + 2 * HM_N * HM_N;              // mid grid
  const baseBuf = device.createBuffer({
    size: (MOFF + MID_N * MID_N) * 4,                // twice: with and without what the tires did to it
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });

  const bakeModule = mod(S.bake, 'bake');
  const bakeNearPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: bakeModule, entryPoint: 'bakeNear' } });
  const bakeMidPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: bakeModule, entryPoint: 'bakeMid' } });
  const bakeFarPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: bakeModule, entryPoint: 'bakeFar' } });
  const bakeBG = (pl) => device.createBindGroup({ layout: pl.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: baseBuf } }] });
  const bakeNearBG = bakeBG(bakeNearPipeline), bakeFarBG = bakeBG(bakeFarPipeline), bakeMidBG = bakeBG(bakeMidPipeline);

  const shiftU = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const shiftHPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: mod(S.shiftH, 'shiftH'), entryPoint: 'main' } });
  const shiftHBG = device.createBindGroup({
    layout: shiftHPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: shiftU } },
      { binding: 1, resource: { buffer: heightBuf } },
      { binding: 2, resource: { buffer: heightTmp } },
    ],
  });

  // CPU copies (for car physics and camera), each tagged with the center it was read at
  const cpu = {
    base: new Float32Array(HM_N * HM_N), baseC: [0, 0],
    crater: new Float32Array(HM_N * HM_N), craterC: [0, 0],
    far: new Float32Array(FAR_N * FAR_N), farC: [0, 0],
    mid: new Float32Array(MID_N * MID_N), midC: [0, 0],
    water: new Float32Array(HM_N * HM_N).fill(-1e4),
  };
  function readback(buffer, offset, size, onData) {
    const staging = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(buffer, offset, staging, 0, size);
    device.queue.submit([enc.finish()]);
    return staging.mapAsync(GPUMapMode.READ).then(() => {
      onData(new Float32Array(staging.getMappedRange()));
      staging.unmap();
      staging.destroy();
    });
  }

  function sampleCpu(arr, n, ext, c, x, z) {
    const gx = clamp(((x - c[0]) / ext + 0.5) * n - 0.5, 0, n - 1.001);
    const gz = clamp(((z - c[1]) / ext + 0.5) * n - 0.5, 0, n - 1.001);
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz;
    const i0 = iz * n + ix, i1 = i0 + n;
    return (arr[i0] * (1 - fx) + arr[i0 + 1] * fx) * (1 - fz) + (arr[i1] * (1 - fx) + arr[i1 + 1] * fx) * fz;
  }
  function cpuHeightAt(x, z) {
    const lim = HM_EXT / 2 - 12;
    if (Math.abs(x - cpu.baseC[0]) < lim && Math.abs(z - cpu.baseC[1]) < lim) {
      return sampleCpu(cpu.base, HM_N, HM_EXT, cpu.baseC, x, z) + sampleCpu(cpu.crater, HM_N, HM_EXT, cpu.craterC, x, z);
    }
    if (Math.max(Math.abs(x - cpu.midC[0]), Math.abs(z - cpu.midC[1])) < MID_EXT / 2 - 20) return sampleCpu(cpu.mid, MID_N, MID_EXT, cpu.midC, x, z);
    return sampleCpu(cpu.far, FAR_N, FAR_EXT, cpu.farC, x, z);
  }

  // Water surface level at (x, z), or -1e4 where there's no water (fine grid only)
  // ---- Puddles reshaped by the car: tires part the water (leaving wet mud) and spill a thin film around.
  // Edits go into the CPU copy of the water layer and are uploaded row by row; they are re-applied after
  // the fine grid re-centers (which re-bakes the water from scratch).
  const waterStamps = [];
  function stampWaterCpu(st) {
    const c = cpu.baseC, tex = HM_EXT / HM_N;
    const gx0 = ((st.x - c[0]) / HM_EXT + 0.5) * HM_N - 0.5, gz0 = ((st.z - c[1]) / HM_EXT + 0.5) * HM_N - 0.5;
    const R = (st.r * 1.9) / tex;
    const x0 = Math.max(0, Math.floor(gx0 - R)), x1 = Math.min(HM_N - 1, Math.ceil(gx0 + R));
    const z0 = Math.max(0, Math.floor(gz0 - R)), z1 = Math.min(HM_N - 1, Math.ceil(gz0 + R));
    if (x0 > x1 || z0 > z1) return null;
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const d = Math.hypot((ix - gx0) * tex, (iz - gz0) * tex);
      const i = iz * HM_N + ix;
      const g = cpu.base[i] + cpu.crater[i], wl = cpu.water[i];
      if (d < st.r) {
        if (wl > -1e3) {   // parted: the tire pushes the water aside down to the mud
          const f = 1 - Math.max(0, (d / st.r - 0.7) / 0.3);
          cpu.water[i] = Math.min(wl, wl + (g - 0.035 - wl) * f, wl - st.dip * f);
        }
      } else if (d < st.r * 1.9 && g < st.level + 0.07) {
        const f = 1 - (d - st.r) / (st.r * 0.9);
        cpu.water[i] = Math.max(wl, Math.min(st.level + 0.01, g + 0.014 * f));         // spilled film
      }
    }
    return [x0, x1, z0, z1];
  }
  function stampWater(x, z, r, level, dip) {
    const st = { x, z, r, level, dip };
    waterStamps.push(st);
    if (waterStamps.length > 900) waterStamps.shift();
    const box = stampWaterCpu(st);
    if (!box) return;
    const [x0, x1, z0, z1] = box;
    for (let iz = z0; iz <= z1; iz++) {
      const i = iz * HM_N + x0;
      device.queue.writeBuffer(baseBuf, (WOFF + i) * 4, cpu.water, i, x1 - x0 + 1);
    }
  }
  function reapplyWaterStamps() {
    if (!waterStamps.length) return;
    for (const st of waterStamps) stampWaterCpu(st);
    device.queue.writeBuffer(baseBuf, WOFF * 4, cpu.water);
  }
  function cpuWaterAt(x, z) {
    const lim = HM_EXT / 2 - 3;
    if (Math.abs(x - cpu.baseC[0]) > lim || Math.abs(z - cpu.baseC[1]) > lim) return -1e4;
    return sampleCpu(cpu.water, HM_N, HM_EXT, cpu.baseC, x, z);
  }

  // Re-center the terrain grids on (fx, fz) when the player gets far from their centers.
  function recenterTerrain(fx, fz, force = false, slack = 28) {
    const nearSnap = NEAR_TEXEL * 32, farSnap = FAR_TEXEL * 64;
    const moveNear = force || Math.max(Math.abs(fx - terrain.near[0]), Math.abs(fz - terrain.near[1])) > slack;
    const moveFar = force || Math.max(Math.abs(fx - terrain.far[0]), Math.abs(fz - terrain.far[1])) > 700;
    const moveMid = force || Math.max(Math.abs(fx - terrain.mid[0]), Math.abs(fz - terrain.mid[1])) > 60;
    if (!moveNear && !moveFar && !moveMid) return;

    const enc = device.createCommandEncoder();
    if (moveNear) {
      const nc = [Math.round(fx / nearSnap) * nearSnap, Math.round(fz / nearSnap) * nearSnap];
      const off = [Math.round((nc[0] - terrain.near[0]) / NEAR_TEXEL), Math.round((nc[1] - terrain.near[1]) / NEAR_TEXEL)];
      device.queue.writeBuffer(shiftU, 0, new Float32Array([off[0], off[1], 0, 0]));
      const cp = enc.beginComputePass();
      cp.setPipeline(shiftHPipeline);
      cp.setBindGroup(0, shiftHBG);
      cp.dispatchWorkgroups(HM_N / 16, HM_N / 16);
      cp.end();
      enc.copyBufferToBuffer(heightTmp, 0, heightBuf, 0, HM_N * HM_N * 4);
      terrain.near = nc;
    }
    if (moveFar) terrain.far = [Math.round(fx / farSnap) * farSnap, Math.round(fz / farSnap) * farSnap];
    if (moveMid) terrain.mid = [Math.round(fx / 40) * 40, Math.round(fz / 40) * 40];     // (a whole number of its cells: the same spots are sampled again)
    device.queue.writeBuffer(baseBuf, 0, new Float32Array([...terrain.near, ...terrain.far, ...terrain.mid]));
    const cp = enc.beginComputePass();
    if (moveNear) { cp.setPipeline(bakeNearPipeline); cp.setBindGroup(0, bakeNearBG); cp.dispatchWorkgroups(HM_N / 16, HM_N / 16); }
    if (moveMid) { cp.setPipeline(bakeMidPipeline); cp.setBindGroup(0, bakeMidBG); cp.dispatchWorkgroups(MID_N / 16, MID_N / 16); }
    if (moveFar) { cp.setPipeline(bakeFarPipeline); cp.setBindGroup(0, bakeFarBG); cp.dispatchWorkgroups(FAR_N / 16, FAR_N / 16); }
    cp.end();
    device.queue.submit([enc.finish()]);

    const jobs = [];
    if (moveNear) {
      const c = terrain.near.slice();
      jobs.push(readback(baseBuf, HDR * 4, HM_N * HM_N * 4, (d) => { cpu.base.set(d); cpu.baseC = c; }));
      jobs.push(readback(baseBuf, WOFF * 4, HM_N * HM_N * 4, (d) => { cpu.water.set(d); reapplyWaterStamps(); }));
      jobs.push(readback(heightBuf, 0, HM_N * HM_N * 4, (d) => { cpu.crater.set(d); cpu.craterC = c; }));
    }
    if (moveMid) {
      const c = terrain.mid.slice();
      jobs.push(readback(baseBuf, MOFF * 4, MID_N * MID_N * 4, (d) => { cpu.mid.set(d); cpu.midC = c; }));
    }
    if (moveFar) {
      const c = terrain.far.slice();
      jobs.push(readback(baseBuf, (HDR + HM_N * HM_N) * 4, FAR_N * FAR_N * 4, (d) => { cpu.far.set(d); cpu.farC = c; }));
    }
    return Promise.all(jobs);
  }
  await recenterTerrain(0, 0, true);

  // Crater heightmap readback: refreshed whenever craters change
  let craterDirty = false, craterReadPending = false;
  const craterStaging = device.createBuffer({ size: HM_N * HM_N * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

  const craterU = new Float32Array(100);
  const craterBuf = device.createBuffer({ size: craterU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const craterPipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: mod(S.crater, 'crater'), entryPoint: 'main' },
  });
  const craterBG = device.createBindGroup({
    layout: craterPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: craterBuf } },
      { binding: 1, resource: { buffer: heightBuf } },
      { binding: 2, resource: { buffer: baseBuf } },
    ],
  });

  const simBG = device.createBindGroup({
    layout: simPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuf } },
      { binding: 1, resource: { buffer: particleBuf } },
      { binding: 2, resource: { buffer: heightBuf } },
      { binding: 3, resource: { buffer: baseBuf } },
    ],
  });

  const depthAlways = { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always' };

  const skyModule = mod(S.sky, 'sky');
  const skyPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: skyModule, entryPoint: 'vs' },
    fragment: { module: skyModule, entryPoint: 'fs', targets: [{ format: HDR_FORMAT }] },
    depthStencil: depthAlways,
  });
  const skyBG = device.createBindGroup({
    layout: skyPipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniformBuf } }],
  });

  const NIGHT_SHIFT = 30;   // seconds for day to turn into night, and back
  // ---- Sun shadows (see SUN in shaders.js): sun and sky reaching the terrain, and the cars seen from the sun
  const SHADE_N = MOBILE ? 256 : 512, OBJ_N = MOBILE ? 1024 : 2048, OBJ_EXT = 40, OBJ_RANGE = 260, SHADE_FAR = 1300;
  const shadeTexture = device.createTexture({ size: [SHADE_N, SHADE_N, 2], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
  const objDepth = device.createTexture({ size: [OBJ_N, OBJ_N], format: 'depth32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
  const objDepthView = objDepth.createView();
  const sunU = new Float32Array(28 + 128), sunMask = new Uint32Array(sunU.buffer, 28 * 4, 128);
  const sunBuf = device.createBuffer({ size: sunU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const objSampler = device.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
  const sunBG = (pipeline) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: [
    { binding: 0, resource: { buffer: sunBuf } }, { binding: 1, resource: shadeTexture.createView({ dimension: '2d-array' }) }, { binding: 2, resource: clampSampler },
    { binding: 3, resource: objDepthView }, { binding: 4, resource: objSampler }] });
  const shadePipeline = device.createComputePipeline({ layout: 'auto', compute: { module: mod(S.sunShade, 'sunShade'), entryPoint: 'main' } });
  const shade = [0, 1].map(() => {
    const buf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    return { buf, c: null, sun: [0, 0, 0], dirty: true, wait: 0, bg: device.createBindGroup({ layout: shadePipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: buf } }, { binding: 1, resource: { buffer: heightBuf } }, { binding: 2, resource: { buffer: baseBuf } },
      { binding: 3, resource: shadeTexture.createView({ dimension: '2d-array' }) }] }) };
  });
  // Only redone when the ground or the sun has changed, one layer per frame, and a few frames apart at most
  function stepShade(cp, sun, at) {
    const t = SHADE_FAR / SHADE_N * 8, moved = Math.max(Math.abs(at[0] - (shade[1].c || [1e9])[0]), Math.abs(at[2] - (shade[1].c || [0, 1e9])[1])) > 180;
    const want = [terrain.near, moved ? [Math.round(at[0] / t) * t, Math.round(at[2] / t) * t] : shade[1].c];
    if (craterU[0] > 0 || rutCount > 0) shade[0].dirty = true;
    for (const i of [0, 1]) {
      const s = shade[i];
      s.wait--;
      const recentred = !s.c || want[i][0] !== s.c[0] || want[i][1] !== s.c[1];
      const turned = s.sun[0] * sun[0] + s.sun[1] * sun[1] + s.sun[2] * sun[2] < 0.999995;
      if (!recentred && (s.wait > 0 || !(s.dirty || turned))) continue;
      s.c = want[i].slice(); s.sun = sun.slice(); s.dirty = false; s.wait = craterU[0] > 0 ? 4 : rutCount > 0 ? 12 : 6;
      device.queue.writeBuffer(s.buf, 0, new Float32Array([...s.c, i ? SHADE_FAR : HM_EXT, i, ...sun, 0]));
      cp.setPipeline(shadePipeline); cp.setBindGroup(0, s.bg); cp.dispatchWorkgroups(SHADE_N / 8, SHADE_N / 8);
      break;
    }
  }
  // Marks the cells of the sun's view that hold an object (its bounding box, plus the reach of the shadow blur),
  // see objEmpty in shaders.js. Must never miss one: when in doubt, the box is made larger
  function maskObjects(draws) {
    sunMask.fill(0);
    const N = 64, reach = (0.42 + 3 * OBJ_EXT / OBJ_N) / OBJ_EXT;
    const dent = dentReach * Math.hypot(dentU[196], dentU[197], dentU[198]);
    for (const d of draws) {
      const r = meshes.ranges[d.key];
      if (!r || d.glow) continue;
      const m = d.m, [bx, by, bz, hx, hy, hz] = r.box, more = reach + (Math.abs(d.emit[3]) > 0.4 ? dent / OBJ_EXT : 0);
      const lo = [0, 0], hi = [0, 0];
      for (let k = 0; k < 2; k++) {
        const a = sunU[k], b = sunU[4 + k], c = sunU[8 + k];
        const ex = a * m[0] + b * m[1] + c * m[2], ey = a * m[4] + b * m[5] + c * m[6], ez = a * m[8] + b * m[9] + c * m[10];
        const at = (ex * bx + ey * by + ez * bz + a * m[12] + b * m[13] + c * m[14] + sunU[12 + k]) * (k ? -0.5 : 0.5) + 0.5;
        const half = (Math.abs(ex) * hx + Math.abs(ey) * hy + Math.abs(ez) * hz) * 0.5 + more;
        lo[k] = Math.max(0, Math.floor((at - half) * N)); hi[k] = Math.min(N - 1, Math.floor((at + half) * N));
      }
      for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) sunMask[y * 2 + (x >> 5)] |= 1 << (x & 31);
    }
  }
  // The sun's view: a box around the car, looking along the light, moved by whole texels so edges don't crawl
  function sunView(sun, at, draws) {
    const z = sun, l = Math.hypot(z[0], z[2]) || 1, x = [z[2] / l, 0, -z[0] / l], y = [z[1] * x[2], z[2] * x[0] - z[0] * x[2], -z[1] * x[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], tx = OBJ_EXT / OBJ_N, s = 2 / OBJ_EXT, d = 1 / OBJ_RANGE;
    const cx = Math.round(dot(x, at) / tx) * tx, cy = Math.round(dot(y, at) / tx) * tx, cz = dot(z, at);
    sunU.set([x[0] * s, y[0] * s, -z[0] * d, 0, x[1] * s, y[1] * s, -z[1] * d, 0, x[2] * s, y[2] * s, -z[2] * d, 0, -cx * s, -cy * s, cz * d + 0.4, 1]);
    const a = shade[0].c || [0, 0], b = shade[1].c || [0, 0];
    sunU.set([a[0], a[1], HM_EXT, 0, b[0], b[1], SHADE_FAR, 0, OBJ_EXT, OBJ_RANGE, 1 / OBJ_N, 0], 16);
    maskObjects(draws);
    device.queue.writeBuffer(sunBuf, 0, sunU);
  }

  const groundModule = mod(MOBILE ? S.ground.replace('SEE_FAR = 1.0', 'SEE_FAR = 0.4') : S.ground, 'ground');
  // By far the slowest shader to compile (a second or more): done in the background, or the whole page would
  // freeze meanwhile. The menu shows up right away and the first frame is drawn once it is ready
  const groundReady = device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module: groundModule, entryPoint: 'vsTerrain' },
    fragment: { module: groundModule, entryPoint: 'fs', targets: [{ format: HDR_FORMAT }] },
    primitive: { cullMode: 'none' },
    depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
  });
  let terrainPipeline = null, terrainSunBG = null;
  let terrainBG = null; // created in createSim() (they need the smoke volume for shadows)

  // Instanced meshes: unit box, unit cylinder (axis along X), plus the car model's primitives
  // The model ships as JSON (converted from Kenney's CC0 GLB) so any static host can serve it
  const carGLB = await (await fetch('assets/suv.json')).json();
  const petsGLB = await (await fetch('assets/pets.json')).json();   // Kenney Cube Pets (CC0), flat colors per vertex
  function buildMeshes() {
    const v = [], idx = [];
    const face = (n, u, w) => {
      const base = v.length / 6;
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        v.push(0.5 * (n[0] + a * u[0] + b * w[0]), 0.5 * (n[1] + a * u[1] + b * w[1]), 0.5 * (n[2] + a * u[2] + b * w[2]), ...n);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    face([1, 0, 0], [0, 1, 0], [0, 0, 1]); face([-1, 0, 0], [0, 0, 1], [0, 1, 0]);
    face([0, 1, 0], [0, 0, 1], [1, 0, 0]); face([0, -1, 0], [1, 0, 0], [0, 0, 1]);
    face([0, 0, 1], [1, 0, 0], [0, 1, 0]); face([0, 0, -1], [0, 1, 0], [1, 0, 0]);
    const boxIndexCount = idx.length;
    // finely subdivided unit box: underbody plates that bend with the body dents
    const plateBase = v.length / 6, plateFirst = idx.length, PN = 12;
    const faceN = (n, u, w) => {
      const b0 = v.length / 6 - plateBase;
      for (let j = 0; j <= PN; j++) for (let i = 0; i <= PN; i++) {
        const a = i / PN * 2 - 1, b = j / PN * 2 - 1;
        v.push(0.5 * (n[0] + a * u[0] + b * w[0]), 0.5 * (n[1] + a * u[1] + b * w[1]), 0.5 * (n[2] + a * u[2] + b * w[2]), ...n);
      }
      for (let j = 0; j < PN; j++) for (let i = 0; i < PN; i++) {
        const q = b0 + j * (PN + 1) + i;
        idx.push(q, q + 1, q + PN + 2, q, q + PN + 2, q + PN + 1);
      }
    };
    faceN([1, 0, 0], [0, 1, 0], [0, 0, 1]); faceN([-1, 0, 0], [0, 0, 1], [0, 1, 0]);
    faceN([0, 1, 0], [0, 0, 1], [1, 0, 0]); faceN([0, -1, 0], [1, 0, 0], [0, 0, 1]);
    faceN([0, 0, 1], [1, 0, 0], [0, 1, 0]); faceN([0, 0, -1], [0, 1, 0], [1, 0, 0]);
    const plateCount = idx.length - plateFirst;
    const cylBaseVertex = v.length / 6;
    const cylFirstIndex = idx.length;
    const SEG = 20;
    const cv = [];
    for (let i = 0; i <= SEG; i++) {                       // side
      const a = (i / SEG) * Math.PI * 2, y = Math.cos(a) * 0.5, z = Math.sin(a) * 0.5;
      cv.push([-0.5, y, z, 0, y * 2, z * 2], [0.5, y, z, 0, y * 2, z * 2]);
    }
    const ci = [];
    for (let i = 0; i < SEG; i++) { const b = i * 2; ci.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); }
    for (const sx of [-0.5, 0.5]) {                          // caps
      const c = cv.length;
      cv.push([sx, 0, 0, Math.sign(sx), 0, 0]);
      for (let i = 0; i <= SEG; i++) {
        const a = (i / SEG) * Math.PI * 2;
        cv.push([sx, Math.cos(a) * 0.5, Math.sin(a) * 0.5, Math.sign(sx), 0, 0]);
      }
      for (let i = 0; i < SEG; i++) ci.push(c, c + 1 + i, c + 2 + i);
    }
    cv.forEach((p) => v.push(...p));
    idx.push(...ci);
    const ranges = {
      box: { first: 0, count: boxIndexCount, base: 0 },
      plate: { first: plateFirst, count: plateCount, base: plateBase },
      cyl: { first: cylFirstIndex, count: ci.length, base: cylBaseVertex },
    };
    // Procedural wheel (replaces the model's low-poly one): axis along X, spanning x 0.1..0.3 like the model.
    // Round tire with a small chamfer on each tread edge, flat sidewalls, slightly recessed rim face.
    const revolve = (segs, SEG) => {
      const base = v.length / 6, first = idx.length;
      let vb = 0;
      for (const [x0, r0, x1, r1] of segs) {
        const dx = x1 - x0, dr = r1 - r0, L = Math.hypot(dx, dr) || 1;
        let nx = dr / L, nr = -dx / L;                                  // perpendicular in the (x, r) plane
        if (nr * (r0 + r1) < 0 || (Math.abs(nr) < 1e-6 && nx * (x0 + x1 - 0.4) < 0)) { nx = -nx; nr = -nr; }   // point outward
        for (let i = 0; i <= SEG; i++) {
          const a = (i / SEG) * Math.PI * 2, cy = Math.cos(a), sz = Math.sin(a);
          v.push(x0, r0 * cy, r0 * sz, nx, nr * cy, nr * sz);
          v.push(x1, r1 * cy, r1 * sz, nx, nr * cy, nr * sz);
        }
        for (let i = 0; i < SEG; i++) { const b = vb + i * 2; idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); }
        vb += (SEG + 1) * 2;
      }
      return { first, count: idx.length - first, base };
    };
    const CH = 0.022;                                             // chamfer size
    const wheelTire = revolve([
      [0.1, 0.18, 0.1, 0.3 - CH],                                 // inner sidewall
      [0.1, 0.3 - CH, 0.1 + CH, 0.3],                             // inner chamfer
      [0.1 + CH, 0.3, 0.3 - CH, 0.3],                             // tread
      [0.3 - CH, 0.3, 0.3, 0.3 - CH],                             // outer chamfer
      [0.3, 0.3 - CH, 0.3, 0.18],                                 // outer sidewall
    ], 64);
    const wheelRim = revolve([
      [0.3, 0.18, 0.292, 0.18],                                   // rim lip (inside the bead)
      [0.292, 0.18, 0.292, 0.0],                                  // rim face
      [0.1, 0.18, 0.1, 0.0],                                      // back of the wheel
    ], 48);
    // Turned parts (axis along X): the profile runs so that its left side is the outside, so a tube has a real bore
    const lathe = (pts, SEG) => {
      const base = v.length / 6, first = idx.length;
      let vb = 0;
      for (let k = 0; k + 1 < pts.length; k++) {
        const [x0, r0] = pts[k], [x1, r1] = pts[k + 1], L = Math.hypot(x1 - x0, r1 - r0), nx = (r0 - r1) / L, nr = (x1 - x0) / L;
        for (let i = 0; i <= SEG; i++) {
          const a = (i / SEG) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
          v.push(x0, r0 * c, r0 * s, nx, nr * c, nr * s, x1, r1 * c, r1 * s, nx, nr * c, nr * s);
        }
        for (let i = 0; i < SEG; i++) { const b = vb + i * 2; idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); }
        vb += (SEG + 1) * 2;
      }
      return { first, count: idx.length - first, base };
    };
    ranges.ltube = lathe([[-0.26, 0.044], [-0.26, 0.05], [-0.25, 0.055], [0.25, 0.055], [0.253, 0.059], [0.285, 0.059], [0.3, 0.053], [0.3, 0.049], [0.285, 0.045], [-0.26, 0.044]], 28);
    ranges.rbody = lathe([[-0.27, 0], [-0.24, 0.016], [-0.265, 0.026], [-0.245, 0.03], [-0.23, 0.037], [0.12, 0.037]], 24);
    const ogive = [];
    for (let i = 0; i <= 9; i++) { const t = i / 9; ogive.push([0.12 + 0.15 * t, 0.037 * Math.sqrt(Math.max(0, 1 - t * t * (0.55 + 0.45 * t)))]); }
    ranges.rnose = lathe(ogive, 24);
    ranges.rflame = lathe([[-1, 0], [-0.62, 0.22], [-0.25, 0.46], [-0.06, 0.5], [0, 0.36]], 16);
    ranges.wtire = wheelTire;
    ranges.wrim = wheelRim;
    // Car primitives: key "car:<mesh>:<primitive>". The body (mesh 0) is subdivided so it can dent.
    carGLB.meshes.forEach((prims, mi) => prims.forEach((p, pi) => {
      const base = v.length / 6;
      const first = idx.length;
      let P = Array.from(p.positions), Nn = Array.from(p.normals);
      let ind = p.indices ? Array.from(p.indices) : Array.from({ length: P.length / 3 }, (_, k) => k);
      if (mi === 0) {
        // Split every triangle edge longer than ~0.12 model units (midpoints shared per edge: no cracks)
        for (let pass = 0; pass < 4; pass++) {
          const mid = new Map();
          const out = [];
          let split = false;
          const edgeLen = (a, b) => Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
          const midpoint = (a, b) => {
            const key = a < b ? a + ',' + b : b + ',' + a;
            let m = mid.get(key);
            if (m === undefined) {
              m = P.length / 3;
              for (let c = 0; c < 3; c++) { P.push((P[a * 3 + c] + P[b * 3 + c]) / 2); Nn.push((Nn[a * 3 + c] + Nn[b * 3 + c]) / 2); }
              mid.set(key, m);
            }
            return m;
          };
          for (let t = 0; t < ind.length; t += 3) {
            const a = ind[t], b = ind[t + 1], c = ind[t + 2];
            if (Math.max(edgeLen(a, b), edgeLen(b, c), edgeLen(c, a)) > 0.12) {
              const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
              out.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
              split = true;
            } else out.push(a, b, c);
          }
          ind = out;
          if (!split || ind.length > 150000) break;
        }
      }
      for (let k = 0; k < P.length / 3; k++) v.push(P[k * 3], P[k * 3 + 1], P[k * 3 + 2], Nn[k * 3], Nn[k * 3 + 1], Nn[k * 3 + 2]);
      for (const k of ind) idx.push(k);
      ranges[`car:${mi}:${pi}`] = { first, count: ind.length, base };
    }));
    // Animals: one triangle soup per part, colored per vertex
    const tint = [];   // [first vertex, colors]
    petsGLB.animals.forEach((a, ai) => a.meshes.forEach((m, mi) => {
      const base = v.length / 6, first = idx.length, nv = m.positions.length / 3;
      for (let k = 0; k < nv; k++) v.push(m.positions[k * 3], m.positions[k * 3 + 1], m.positions[k * 3 + 2], m.normals[k * 3], m.normals[k * 3 + 1], m.normals[k * 3 + 2]);
      for (let k = 0; k < nv; k++) idx.push(k);
      tint.push([base, m.colors]);
      ranges[`pet:${ai}:${mi}`] = { first, count: nv, base };
    }));
    // interleave: position, normal, color (white unless tinted)
    const nv = v.length / 6, col = new Float32Array(nv * 3).fill(1);
    for (const [b, c] of tint) col.set(c, b * 3);
    const out = new Float32Array(nv * 9);
    for (let k = 0; k < nv; k++) { for (let c = 0; c < 6; c++) out[k * 9 + c] = v[k * 6 + c]; out[k * 9 + 6] = col[k * 3]; out[k * 9 + 7] = col[k * 3 + 1]; out[k * 9 + 8] = col[k * 3 + 2]; }
    // bounding box of each mesh: centre, half size
    for (const k in ranges) {
      const r = ranges[k], lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
      for (let i = r.first; i < r.first + r.count; i++) for (let c = 0; c < 3; c++) { const q = v[(idx[i] + r.base) * 6 + c]; if (q < lo[c]) lo[c] = q; if (q > hi[c]) hi[c] = q; }
      r.box = [...lo.map((q, c) => (q + hi[c]) / 2), ...lo.map((q, c) => (hi[c] - q) / 2)];
    }
    return { vertices: out, indices: new Uint32Array(idx), ranges };
  }
  const meshes = buildMeshes();
  const meshVB = device.createBuffer({ size: meshes.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(meshVB, 0, meshes.vertices);
  const meshIB = device.createBuffer({ size: meshes.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(meshIB, 0, meshes.indices);
  const MAX_INST = 2048;
  const rocks = window.createRockRenderer({ device, hdrFormat: HDR_FORMAT, depthFormat: DEPTH_FORMAT, uniformBuf, sampler: repeatSampler, buildMips,
    mobile: MOBILE, base: () => sim.groundEntries(), sunBG });
  const instBuf = device.createBuffer({ size: MAX_INST * 96, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const instData = new Float32Array(MAX_INST * 24);
  const meshModule = mod(S.mesh, 'mesh');
  const meshPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module: meshModule, entryPoint: 'vs',
      buffers: [{ arrayStride: 36, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x3' },
      ] }],
    },
    fragment: { module: meshModule, entryPoint: 'fs', targets: [{ format: HDR_FORMAT }] },
    primitive: { cullMode: 'none' },
    depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
  });
  const meshSunBG = sunBG(meshPipeline);
  const casterPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: mod(S.meshShadow, 'meshShadow'), entryPoint: 'vs', buffers: [{ arrayStride: 36, attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }, { shaderLocation: 2, offset: 24, format: 'float32x3' }] }] },
    primitive: { cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 1.5 },
  });
  const glowPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module: meshModule, entryPoint: 'vs',
      buffers: [{ arrayStride: 36, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x3' },
      ] }],
    },
    fragment: { module: meshModule, entryPoint: 'fsGlow', targets: [{ format: HDR_FORMAT,
      blend: { color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } } }] },
    primitive: { cullMode: 'none' },
    depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less' },
  });
  const dentU = new Float32Array(4 + 24 * 8 + 32);   // + body matrix and its inverse (underbody plates)
  const dentBuf = device.createBuffer({ size: dentU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(dentBuf, 0, dentU);
  let dentReach = 0;   // the furthest the dents can move a point of the body (mesh space): those that overlap add up
  function setDents(list, damage = 0) {   // [{ c: [x,y,z], r, k: [x,y,z] }] in body-mesh space; damage 0..1
    dentU.fill(0);
    dentU[1] = damage;
    const n = Math.min(24, list.length);
    dentU[0] = n;
    for (let i = 0; i < n; i++) {
      dentU.set([...list[i].c, list[i].r], 4 + i * 4);
      dentU.set([...list[i].k, 0], 4 + 96 + i * 4);
    }
    dentReach = 0;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let j = 0; j < n; j++) if (Math.hypot(...list[i].c.map((q, c) => q - list[j].c[c])) < list[i].r + list[j].r) sum += Math.hypot(...list[j].k);
      dentReach = Math.max(dentReach, sum);
    }
    device.queue.writeBuffer(dentBuf, 0, dentU, 0, 4 + 24 * 8);
  }
  function setDentFrame(bodyM) {   // body mesh -> world, every frame
    dentU.set(bodyM, 196);
    dentU.set(M.invert(bodyM), 212);
    device.queue.writeBuffer(dentBuf, 196 * 4, dentU, 196, 32);
  }
  const casterBG = [device.createBindGroup({ layout: casterPipeline.getBindGroupLayout(0), entries: [{ binding: 1, resource: { buffer: instBuf } }, { binding: 2, resource: { buffer: dentBuf } }] }),
    device.createBindGroup({ layout: casterPipeline.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: sunBuf } }] })];
  const meshBG = device.createBindGroup({
    layout: meshPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuf } },
      { binding: 1, resource: { buffer: instBuf } },
      { binding: 2, resource: { buffer: dentBuf } },
    ],
  });

  const glowBG = device.createBindGroup({
    layout: glowPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuf } },
      { binding: 1, resource: { buffer: instBuf } },
      { binding: 2, resource: { buffer: dentBuf } },
    ],
  });

  // ---- Tire-print displacement map (fine heightfield following the car, rendered with POM)
  const TRK_N = MOBILE ? 1024 : 2048, TRK_EXT = 56, TRK_TEXEL = TRK_EXT / TRK_N;
  const trkBytes = (4 + TRK_N * TRK_N) * 4;
  const trkBuf = device.createBuffer({ size: trkBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  const trkTmp = device.createBuffer({ size: trkBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const trkCenter = [0, 0];
  device.queue.writeBuffer(trkBuf, 0, new Float32Array([0, 0, 0, 0]));
  const printPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: mod(S.print, 'print'), entryPoint: 'main' } });
  const MAX_PRINTS = 16;
  const printU = new Float32Array(4 + MAX_PRINTS * 12);
  const printBuf = device.createBuffer({ size: printU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const printBG = device.createBindGroup({
    layout: printPipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: printBuf } }, { binding: 1, resource: { buffer: trkBuf } }],
  });
  const trkShiftU = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const shiftTPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: mod(S.shiftT, 'shiftT'), entryPoint: 'main' } });
  const shiftTBG = device.createBindGroup({
    layout: shiftTPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: trkShiftU } },
      { binding: 1, resource: { buffer: trkBuf } },
      { binding: 2, resource: { buffer: trkTmp } },
    ],
  });
  let printCount = 0;
  const printBox = [Infinity, Infinity, -Infinity, -Infinity];
  // One tire-print segment: endpoints (xz), odometer at each end (tread phase), half width, depths, smear
  function addPrint(x0, z0, x1, z1, s0, s1, halfWidth, baseDepth, lugDepth) {
    if (printCount >= MAX_PRINTS) return;
    const i = printCount++;
    printU.set([x0, z0, x1, z1], 4 + i * 4);
    printU.set([s0, s1, halfWidth, baseDepth], 4 + MAX_PRINTS * 4 + i * 4);
    printU.set([lugDepth, 0, 0, 0], 4 + MAX_PRINTS * 8 + i * 4);
    const m = halfWidth * 2;
    printBox[0] = Math.min(printBox[0], x0 - m, x1 - m); printBox[1] = Math.min(printBox[1], z0 - m, z1 - m);
    printBox[2] = Math.max(printBox[2], x0 + m, x1 + m); printBox[3] = Math.max(printBox[3], z0 + m, z1 + m);
  }
  function stampPrints(cp) {
    if (!printCount) return;
    const toTex = (w, c) => Math.floor(((w - c) / TRK_EXT + 0.5) * TRK_N);
    const x0 = Math.max(0, toTex(printBox[0], trkCenter[0]) - 1), z0 = Math.max(0, toTex(printBox[1], trkCenter[1]) - 1);
    const x1 = Math.min(TRK_N - 1, toTex(printBox[2], trkCenter[0]) + 1), z1 = Math.min(TRK_N - 1, toTex(printBox[3], trkCenter[1]) + 1);
    if (x1 >= x0 && z1 >= z0) {
      printU[0] = printCount; printU[1] = x0; printU[2] = z0;
      device.queue.writeBuffer(printBuf, 0, printU);
      cp.setPipeline(printPipeline);
      cp.setBindGroup(0, printBG);
      cp.dispatchWorkgroups(Math.ceil((x1 - x0 + 1) / 16), Math.ceil((z1 - z0 + 1) / 16));
    }
    printCount = 0;
    printBox[0] = printBox[1] = Infinity; printBox[2] = printBox[3] = -Infinity;
  }
  function recenterTracks(fx, fz) {
    if (Math.max(Math.abs(fx - trkCenter[0]), Math.abs(fz - trkCenter[1])) < 9) return;
    const snap = TRK_TEXEL * 16;
    const nc = [Math.round(fx / snap) * snap, Math.round(fz / snap) * snap];
    const off = [Math.round((nc[0] - trkCenter[0]) / TRK_TEXEL), Math.round((nc[1] - trkCenter[1]) / TRK_TEXEL)];
    device.queue.writeBuffer(trkShiftU, 0, new Float32Array([off[0], off[1], 0, 0]));
    const enc = device.createCommandEncoder();
    const cp = enc.beginComputePass();
    cp.setPipeline(shiftTPipeline);
    cp.setBindGroup(0, shiftTBG);
    cp.dispatchWorkgroups(TRK_N / 16, TRK_N / 16);
    cp.end();
    enc.copyBufferToBuffer(trkTmp, 16, trkBuf, 16, trkBytes - 16);
    device.queue.submit([enc.finish()]);
    trkCenter[0] = nc[0]; trkCenter[1] = nc[1];
    device.queue.writeBuffer(trkBuf, 0, new Float32Array([nc[0], nc[1], 0, 0]));
  }

  // ---- Water ripples: wave equation on a grid that follows the car (2 steps per frame)
  const WAVE_N = MOBILE ? 128 : 256, WAVE_EXT = 64, WAVE_TEXEL = WAVE_EXT / WAVE_N;
  const waveBytes = (4 + 2 * WAVE_N * WAVE_N) * 4;
  const waveBuf = device.createBuffer({ size: waveBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  const waveTmp = device.createBuffer({ size: waveBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const waveCenter = [0, 0];
  device.queue.writeBuffer(waveBuf, 0, new Float32Array([0, 0, 0, 0]));
  const wavePipeline = device.createComputePipeline({ layout: 'auto', compute: { module: mod(S.waves, 'waves'), entryPoint: 'main' } });
  const MAX_DROPS = 16;
  const waveU = [new Float32Array(8 + MAX_DROPS * 4), new Float32Array(8 + MAX_DROPS * 4)];
  const waveUBuf = waveU.map((a) => device.createBuffer({ size: a.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  const waveBG = waveUBuf.map((ub) => device.createBindGroup({
    layout: wavePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: ub } },
      { binding: 1, resource: { buffer: waveBuf } },
      { binding: 2, resource: { buffer: baseBuf } },
      { binding: 3, resource: { buffer: heightBuf } },
    ],
  }));
  const waveShiftU = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const shiftWPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: mod(S.shiftW, 'shiftW'), entryPoint: 'main' } });
  const shiftWBG = device.createBindGroup({
    layout: shiftWPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: waveShiftU } },
      { binding: 1, resource: { buffer: waveBuf } },
      { binding: 2, resource: { buffer: waveTmp } },
    ],
  });
  let dropCount = 0;
  // A disturbance in the water: (x, z), radius (m), strength (m of displacement, negative pushes down)
  function addWaveDrop(x, z, radius, strength) {
    if (dropCount >= MAX_DROPS) return;
    waveU[0].set([x, z, radius, strength], 8 + dropCount * 4);
    dropCount++;
  }
  function stepWaves(cp, dt) {
    const c = 2.4, steps = 2, h = Math.min(dt, 1 / 30) / steps;
    const c2 = Math.min(0.45, (c * h / WAVE_TEXEL) ** 2), damp = Math.exp(-1.6 * h);
    waveU[0][0] = dropCount; waveU[0][1] = 1; waveU[0][2] = c2; waveU[0][3] = damp;
    waveU[1][0] = 0; waveU[1][1] = 0; waveU[1][2] = c2; waveU[1][3] = damp;
    device.queue.writeBuffer(waveUBuf[0], 0, waveU[0]);
    device.queue.writeBuffer(waveUBuf[1], 0, waveU[1]);
    dropCount = 0;
    cp.setPipeline(wavePipeline);
    for (let i = 0; i < steps; i++) {
      cp.setBindGroup(0, waveBG[i]);
      cp.dispatchWorkgroups(WAVE_N / 16, WAVE_N / 16);
    }
  }
  function recenterWaves(fx, fz) {
    if (Math.max(Math.abs(fx - waveCenter[0]), Math.abs(fz - waveCenter[1])) < 10) return;
    const snap = WAVE_TEXEL * 8;
    const nc = [Math.round(fx / snap) * snap, Math.round(fz / snap) * snap];
    const off = [Math.round((nc[0] - waveCenter[0]) / WAVE_TEXEL), Math.round((nc[1] - waveCenter[1]) / WAVE_TEXEL)];
    device.queue.writeBuffer(waveShiftU, 0, new Float32Array([off[0], off[1], 0, 0]));
    const enc = device.createCommandEncoder();
    const cp = enc.beginComputePass();
    cp.setPipeline(shiftWPipeline);
    cp.setBindGroup(0, shiftWBG);
    cp.dispatchWorkgroups(WAVE_N / 16, WAVE_N / 16);
    cp.end();
    enc.copyBufferToBuffer(waveTmp, 16, waveBuf, 16, waveBytes - 16);
    device.queue.submit([enc.finish()]);
    waveCenter[0] = nc[0]; waveCenter[1] = nc[1];
    device.queue.writeBuffer(waveBuf, 0, new Float32Array([nc[0], nc[1], 0, 0]));
  }

  // ---- 3D grass: compute-scattered blades, drawn indirectly
  const GRASS_N = MOBILE ? 256 : 1536, GRASS_MAX = MOBILE ? 50000 : 240000;
  const bladeBuf = device.createBuffer({ size: GRASS_MAX * 64, usage: GPUBufferUsage.STORAGE });
  const flowerBuf = device.createBuffer({ size: 16384 * 4, usage: GPUBufferUsage.STORAGE });
  const grassArgs = device.createBuffer({ size: 48, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST });
  const LAID_MAX = 48, PATH_MAX = 192, PATH_AT = 4 + LAID_MAX * 4, laidU = new Float32Array(PATH_AT + 8 + PATH_MAX * 4);    // blasts that laid the grass down
  const laidBuf = device.createBuffer({ size: laidU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const petalBuf = device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const petals = { pending: false, total: 0 };       // petals the car has flown through, counted on the GPU
  const flowerArgsInit = new Uint32Array([10 * 16 + 18, 0, 0, 0]);   // ten petals at most, and the heart
  const grassArgsInit = new Uint32Array([27, 0, 0, 0]);   // three blades of 7 vertices, joined
  // Slow to compile too (see groundReady): only the version in use is, in the background. The grass appears once it is ready
  const loadGrass = (g) => g.ready || (g.ready = device.createComputePipelineAsync({ layout: 'auto', compute: { module: mod(g.code, 'grassBuild'), entryPoint: 'main' } })
    .then((pipe) => { g.pipe = pipe; if (sim) sim.bindGrass(); }));
  const grassFull = { n: GRASS_N, code: S.grassBuild };
  // Low / Medium: fewer cells to scatter and about half the blades, each a bit wider so the field stays full
  const grassLight = MOBILE ? grassFull : { n: 1024, code: S.grassBuild
    .replace('const GRASS_N = 1536u;', 'const GRASS_N = 1024u;').replace('const GRASS_SP = 0.092;', 'const GRASS_SP = 0.128;')
    .replace('let width = 0.042 /', 'let width = 0.054 /') };
  loadGrass(settings.quality === 'high' ? grassFull : grassLight);
  let grassQ = grassFull;
  const grassDrawModule = mod(S.grassDraw, 'grassDraw');
  const grassDrawPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: grassDrawModule, entryPoint: 'vs' },
    fragment: { module: grassDrawModule, entryPoint: 'fs', targets: [{ format: HDR_FORMAT }] },
    primitive: { topology: 'triangle-strip', cullMode: 'none' },
    depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
  });
  const grassDrawBG = device.createBindGroup({
    layout: grassDrawPipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniformBuf } }, { binding: 11, resource: { buffer: bladeBuf } }],
  });
  const grassSunBG = sunBG(grassDrawPipeline);
  const flowerPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: grassDrawModule, entryPoint: 'vsHead' },
    fragment: { module: grassDrawModule, entryPoint: 'fsHead', targets: [{ format: HDR_FORMAT }] },
    primitive: { topology: 'triangle-strip', cullMode: 'none' },
    depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
  });
  const flowerBG = device.createBindGroup({
    layout: flowerPipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniformBuf } }, { binding: 11, resource: { buffer: bladeBuf } }, { binding: 14, resource: { buffer: flowerBuf } }],
  });
  const flowerSunBG = sunBG(flowerPipeline);
  let grassBuildBG = null;   // created in createSim (needs the smoke volume for shadows)

  // ---- Tire ruts (compute into the crater heightmap) and skid marks (darkening strips)
  const MAX_RUTS = 16;
  const rutU = new Float32Array(4 + MAX_RUTS * 8);
  const rutBuf = device.createBuffer({ size: rutU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const rutPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: mod(S.rut, 'rut'), entryPoint: 'main' } });
  const rutBG = device.createBindGroup({
    layout: rutPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: rutBuf } },
      { binding: 1, resource: { buffer: heightBuf } },
      { binding: 2, resource: { buffer: baseBuf } },
    ],
  });
  let rutCount = 0;
  function addRut(x0, z0, x1, z1, halfWidth, depth) {
    if (rutCount >= MAX_RUTS) return;
    rutU.set([x0, z0, x1, z1], 4 + rutCount * 4);
    rutU.set([halfWidth, depth, 0, 0], 4 + MAX_RUTS * 4 + rutCount * 4);
    rutCount++;
  }

  const SKID_MAX = 8000;                    // quads (ring buffer)
  const SKID_FLOATS = 5;                    // x y z alpha side
  const skidVB = device.createBuffer({ size: SKID_MAX * 6 * SKID_FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const skidQuad = new Float32Array(6 * SKID_FLOATS);
  let skidHead = 0, skidCount = 0;
  const skidModule = mod(S.skid, 'skid');
  const skidPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module: skidModule, entryPoint: 'vs',
      buffers: [{ arrayStride: SKID_FLOATS * 4, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32' },
        { shaderLocation: 2, offset: 16, format: 'float32' },
      ] }],
    },
    fragment: {
      module: skidModule, entryPoint: 'fs',
      targets: [{
        format: HDR_FORMAT,
        blend: {
          color: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      }],
    },
    primitive: { cullMode: 'none' },
    depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal' },
  });
  const skidBG = device.createBindGroup({
    layout: skidPipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniformBuf } }],
  });
  // One quad: a0/a1 = left/right corners at the start, b0/b1 at the end (world positions)
  function addSkid(a0, a1, b0, b1, alphaA, alphaB) {
    const v = (i, p, a, side) => skidQuad.set([p[0], p[1], p[2], a, side], i * SKID_FLOATS);
    v(0, a0, alphaA, -1); v(1, a1, alphaA, 1); v(2, b1, alphaB, 1);
    v(3, a0, alphaA, -1); v(4, b1, alphaB, 1); v(5, b0, alphaB, -1);
    device.queue.writeBuffer(skidVB, skidHead * 6 * SKID_FLOATS * 4, skidQuad);
    skidHead = (skidHead + 1) % SKID_MAX;
    skidCount = Math.min(SKID_MAX, skidCount + 1);
  }
  // Damaged / burning car. Light damage: a thin gray wisp. Burning: short orange tongues of flame that
  // cool into thick black oily soot rolling up in a column (carried a little by the car's motion).
  function spawnSmoke(x, y, z, sev, fire, vx = 0, vz = 0) {
    if (!fire) {
      add(x + rand(-0.15, 0.15), y, z + rand(-0.15, 0.15), vx * 0.3 + rand(-0.2, 0.2), rand(0.7, 1.2), vz * 0.3 + rand(-0.2, 0.2),
        rand(1.4, 2.4), 0, KIND.smoke, 0.15 + 0.2 * sev, 0, 0, 0.5, 1.4, 0.6);
      return;
    }
    for (let i = 0; i < 2; i++) {
      add(x + rand(-0.3, 0.3), y + rand(-0.05, 0.15), z + rand(-0.3, 0.3), vx * 0.5 + rand(-0.3, 0.3), rand(1.0, 2.0), vz * 0.5 + rand(-0.3, 0.3),
        rand(0.3, 0.6), 0, KIND.fire, rand(0.16, 0.3), rand(0.5, 0.66), rand(1.3, 1.9), 3.0, 2.0, 0.5);
    }
    if (Math.random() < 0.5) add(x + rand(-0.25, 0.25), y + 0.25, z + rand(-0.25, 0.25), vx * 0.4 + rand(-0.2, 0.2), rand(1.2, 2.0), vz * 0.4 + rand(-0.2, 0.2),
      rand(2.0, 3.2), 0, KIND.fire, rand(0.22, 0.36), 0.2, 0.7, 1.3, 0.8, 0.8);
  }
  // Missile plume (S.plume): nodes laid along the flight path, which then widen, thin out, drift with the wind
  // and curl in the same eddies as their neighbours. Every pair of nodes is one ray-marched segment of smoke.
  const PLUME_GAP = 0.9, PLUME_LIFE = 2.7, PLUME_MAX = 1024, PLUME_FLOATS = 24;
  const plumes = [];
  const plumeData = new Float32Array(PLUME_MAX * PLUME_FLOATS);
  let plumeCount = 0;
  // Tire smoke is laid the same way, kind 1 (rubber, on asphalt) or 2 (dust): softer, thinner, shorter-lived
  const TIRE_LIFE = 1.7;
  function startPlume(kind = 0) { const p = { kind, w: 0, v: null, nodes: [], head: null, along: Math.random() * 50, left: 0 }; plumes.push(p); return p; }
  function plumeNode(pl, x, y, z, dir, age) {
    const a = pl.along;     // slow swelling along the trail, so it isn't a perfect tube
    const k = 1 + 0.2 * Math.sin(a * 0.55) + 0.14 * Math.sin(a * 0.23 + 1.3);
    if (pl.jet) return { r: 0.3, x, y, z, x0: x, y0: y, z0: z, vx: dir[0] * 5, vy: dir[1] * 5, vz: dir[2] * 5, age, k, w: pl.w, lift: -0.8 };
    if (pl.kind) return { r: 0.14, x, y, z, x0: x, y0: y, z0: z, vx: pl.v[0], vy: pl.v[1], vz: pl.v[2], age, k, w: pl.w, big: pl.big || 0, lift: (pl.kind === 1 ? 1.5 : 0.7) * (1 + (pl.big || 0)) };
    return { r: 0.16, x, y, z, x0: x, y0: y, z0: z, vx: -dir[0] * 7, vy: -dir[1] * 7, vz: -dir[2] * 7, age, k, lift: 2.2 + 1.8 * Math.sin(a * 0.9) * Math.sin(a * 0.41) };   // hotter lumps rise more
  }
  function feedPlume(pl, a, b, dir, dt) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], flown = Math.hypot(dx, dy, dz);
    const GAP = pl.gap || PLUME_GAP;
    let d = GAP - pl.left;
    for (; d <= flown; d += GAP) {
      const f = d / flown;
      pl.along += GAP;
      pl.nodes.push(plumeNode(pl, a[0] + dx * f, a[1] + dy * f, a[2] + dz * f, dir, (1 - f) * dt));
    }
    pl.left = flown - (d - GAP);
    pl.head = plumeNode(pl, b[0], b[1], b[2], dir, 0);     // the open end follows the nozzle
    pl.fed = true;
    if (pl.kind && !plumes.includes(pl)) plumes.push(pl);     // the scene was cleared meanwhile
  }
  // Fingers of smoke and earth shot out of a blast in every direction: ballistic, fast at first, each drawing a trail.
  // kind 3 = earth, 4 = pale smoke, 5 = dark smoke
  const JET_T = 0.55, JET_LIFE = 2.3, jets = [];
  // smoky 0..1: from one or two thin fingers to a thick crown of them; the spread, sizes and colours change too
  function throwJets(x, y, z, R, air, smoky) {
    const max = MOBILE ? 7 : plumeCount > 500 ? 6 : 18;
    const n = Math.min(max, Math.round(smoky * 18 + rand(-1, 1.5))), a0 = Math.random() * 6.28;
    const fan = Math.random() < 0.35 ? rand(1.2, 2.8) : 6.28;           // sometimes all to one side
    const flat = rand(0.6, 2.2), long = rand(0.7, 1.15), thick = rand(0.7, 1.25), shade = Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const up = air ? rand(-0.8, 0.95) : 0.06 + 0.9 * Math.pow(Math.random(), flat), c = Math.sqrt(1 - up * up);
      const az = a0 + (fan > 6 ? (i + rand(-0.45, 0.45)) * 2.39996 : rand(-0.5, 0.5) * fan);
      const pl = startPlume(3 + (Math.random() < 0.5 ? shade : Math.floor(Math.random() * 3)));
      pl.jet = true; pl.gap = Math.max(1, R * 0.2); pl.w = R * rand(0.045, 0.125) * thick; pl.v = [0, 0, 0];
      jets.push({ pl, o: [x, y, z], d: [Math.cos(az) * c, up, Math.sin(az) * c], from: R * 0.5, reach: R * rand(1.1, 3.3) * long, W: pl.w, t: 0, p: null });
    }
  }
  function stepJets(dt) {
    if (dt <= 0) return;
    for (let i = jets.length - 1; i >= 0; i--) {
      const j = jets[i];
      j.t += dt;
      const e = 1 - Math.exp(-5.5 * j.t), l = j.from + j.reach * e, p = [j.o[0] + j.d[0] * l, j.o[1] + j.d[1] * l - 7 * j.t * j.t, j.o[2] + j.d[2] * l];
      p[1] = Math.max(p[1], cpuHeightAt(p[0], p[2]) + 0.4);
      j.pl.w = j.W * (0.6 + 0.8 * e) * (1 - 0.75 * Math.max(0, j.t / JET_T - 0.7) / 0.3);     // swells on its way out, ends in a point
      if (!j.p) j.p = [j.o[0] + j.d[0] * j.from, j.o[1] + j.d[1] * j.from, j.o[2] + j.d[2] * j.from];
      feedPlume(j.pl, j.p, p, j.d, dt);
      j.p = p;
      if (j.t > JET_T) jets.splice(i, 1);
    }
  }
  // A missile leaving its tube lights up the car and the ground around. The flame and the smoke are the plume's own
  function launchBlast(a) { addLight({ x: a[0], y: a[1] + 0.3, z: a[2], i0: 12, cool: 0.09, rise: 0, maxRise: 0 }); }
  // Smooth landing: a burst of volumetric dust squeezed out from under the car, then a weaker one as it
  // rolls on. Each keeps part of the car's speed, slows down and settles.
  const PUFF_LIFE = 1.2, puffs = [];
  function landDust(car) {
    [[0, 1], [0.08, 0.6]].forEach(([d, k]) => schedule(d, () => {
      puffs.push({ x: car.pos[0], z: car.pos[2], vx: car.vel[0] * 0.85, vz: car.vel[2] * 0.85, t: 0, k });
      if (puffs.length > 6) puffs.shift();
    }));
  }
  function stepPuffs(dt) {
    const drag = Math.exp(-2.2 * dt);
    for (const p of puffs) { p.t += dt; p.x += p.vx * dt; p.z += p.vz * dt; p.vx *= drag; p.vz *= drag; }
    while (puffs.length && puffs[0].t > PUFF_LIFE) puffs.shift();
    for (let i = 0; i < 6; i++) { const p = puffs[i]; uniforms.set(p ? [p.x, p.z, p.t, p.k * Math.min(1, (PUFF_LIFE - p.t) * 2)] : [0, 0, 0, 0], 364 + i * 4); }
  }
  // A car driving through a plume: the body parts the smoke, drags some of it along, and the wake behind
  // sucks it in and rolls it up in two opposite vortices, one on each side
  function carThroughSmoke(n, c, dt) {
    const sp = Math.hypot(c.vel[0], c.vel[1], c.vel[2]);
    if (sp < 2) return;
    const X = n.x - c.pos[0], Y = n.y - c.pos[1], Z = n.z - c.pos[2], wake = 3 + sp * 0.2;
    if (X * X + Y * Y + Z * Z > (wake + 6) ** 2) return;
    const dx = c.vel[0] / sp, dy = c.vel[1] / sp, dz = c.vel[2] / sp;
    const along = X * dx + Y * dy + Z * dz;                   // + ahead of the car, - behind it
    if (along > 3.2 || along < -2.2 - wake) return;
    let px = X - dx * along, py = Y - dy * along, pz = Z - dz * along;
    const pd = Math.hypot(px, py, pz) || 1e-3, reach = 1.7 + n.r * 0.8;
    if (pd > reach * 1.5) return;
    px /= pd; py /= pd; pz /= pd;
    // fresh smoke from its own launcher is left alone for a moment, or every shot would be blown apart
    const k = Math.min(1, sp / 14) * Math.min(1, Math.max(0, (n.age - 0.08) / 0.15)) * (1 - Math.max(0, pd / reach - 0.5));
    if (k <= 0) return;
    const body = along > -2.2, f = body ? 1 : 1 + (along + 2.2) / wake, g = 1 - Math.exp(-(body ? 14 : 7) * k * f * dt);
    const carry = (body ? 0.4 : 0.55) * sp, out = body ? 0.3 * sp * Math.max(0, 1 - pd / reach) : -0.06 * sp;
    // roll: up in the middle, down on the outside
    const side = px * dz - pz * dx, roll = body ? 0 : 0.16 * sp * (side < 0 ? 1 : -1) * f;
    const rx = (dy * pz - dz * py) * roll, ry = (dz * px - dx * pz) * roll, rz = (dx * py - dy * px) * roll;
    n.vx += (dx * carry + px * out + rx - n.vx) * g;
    n.vy += (dy * carry + py * out + ry + (body ? 0.08 * sp : 0.16 * sp * f * Math.max(0, 1 - pd / 1.3)) - n.vy) * g;
    n.vz += (dz * carry + pz * out + rz - n.vz) * g;
    n.tear = Math.min(1, (n.tear || 0) + k * f * sp * 0.16 * dt);
  }
  function stepPlumes(dt) {
    const wx = settings.wind, wz = settings.wind * 0.3, T = simTime * 0.5;
    const list = [], cars = dt > 0 && plumes.length && game && game.plumeCars ? game.plumeCars() : [];
    for (let i = plumes.length - 1; i >= 0; i--) {
      const pl = plumes[i], N = pl.nodes, LIFE = pl.jet ? JET_LIFE : pl.kind ? TIRE_LIFE : PLUME_LIFE;
      if (dt > 0) {
        if (!pl.fed && pl.head) { N.push(pl.head); pl.head = null; }   // the missile is gone: the end drifts off too
        pl.fed = false;
        const drag = Math.exp(-3 * dt);
        for (const n of N) {
          n.age += dt;
          const e = (pl.kind ? 1.1 : 2.2) * Math.min(1, n.age * 2.5) * dt;
          for (let o = 0, f = 0.3, amp = 1; o < 2; o++, f *= 2.1, amp *= 0.5) {
            const X = n.x * f + o * 1.7, Y = n.y * f + o * 9.2, Z = n.z * f + o * 3.1;
            n.vx += e * amp * (Math.sin(Y * 1.3 + T) + Math.cos(Z * 1.7 - T));
            n.vy += e * amp * (Math.sin(Z * 1.5 + T) + Math.cos(X * 1.1 + T));
            n.vz += e * amp * (Math.sin(X * 1.6 - T) + Math.cos(Y * 1.9 + T));
          }
          for (const s of shocks) {     // a blast wave passing by shoves it outward
            if (s.R === undefined || s.t > SHOCK_LIFE) continue;
            const ex = n.x - s.x, ez = n.z - s.z, r = Math.hypot(ex, ez) || 1, q = (r - s.R) / 4;
            if (q * q > 6) continue;
            const push = Math.exp(-q * q) * 90 * s.k * s.size * 20 / (20 + s.R) * dt;
            n.vx += ex / r * push; n.vz += ez / r * push;
          }
          if (!pl.kind || n.age > 0.7) for (const c of cars) carThroughSmoke(n, c, dt);
          n.vx = wx + (n.vx - wx) * drag; n.vz = wz + (n.vz - wz) * drag; n.vy = n.vy * drag + n.lift * Math.exp(-n.age) * dt;
          n.x += n.vx * dt; n.y += n.vy * dt; n.z += n.vz * dt;
        }
        while (N.length && N[0].age > LIFE) N.shift();
        if (!N.length && !pl.head) { plumes.splice(i, 1); continue; }
      }
      const P = pl.head ? [...N, pl.head] : N;
      for (let k = 0; k < P.length; k++) {
        const n = P[k], a = P[Math.max(0, k - 1)], b = P[Math.min(P.length - 1, k + 1)];
        const tx = b.x - a.x, ty = b.y - a.y, tz = b.z - a.z, l = Math.hypot(tx, ty, tz) || 1;
        n.tx = tx / l; n.ty = ty / l; n.tz = tz / l;
        // bursts open behind the nozzle, then widens slowly; the same smoke in a wider tube is thinner
        n.r = 0.16 + n.k * (0.85 * (1 - Math.exp(-5 * n.age)) + 0.24 * n.age);
        n.d = 26 * Math.pow(0.16 / n.r, 0.75) * Math.pow(Math.max(0, 1 - n.age / PLUME_LIFE), 1.2);
        if (pl.jet) {
          n.r = n.w * n.k * (0.75 + 0.75 * (1 - Math.exp(-4 * n.age)) + 0.3 * n.age);
          n.d = 3.4 * Math.pow(1 / Math.max(n.r, 0.4), 0.6) * Math.pow(Math.max(0, 1 - n.age / LIFE), 1.3);
        } else if (pl.kind) {
          n.r = 0.14 + n.k * (0.42 * (1 - Math.exp(-5 * n.age)) + 0.42 * n.age) * (1 + 1.1 * n.big);
          n.d = (pl.kind === 1 ? 1.5 : 1.7) * (1 + 0.5 * n.big) * n.w * Math.min(1, n.age * 12 + 0.25) * Math.pow(0.5 / n.r, 0.8) * Math.pow(Math.max(0, 1 - n.age / LIFE), 1.4);
        }
        if (n.tear) { n.r += 0.9 * n.tear; n.d *= 1 - 0.8 * n.tear; }      // torn open by a car: wider and much thinner
        if (k > 0) list.push([P[k - 1], n, pl.kind * 100, (n.x - camPos[0]) ** 2 + (n.y - camPos[1]) ** 2 + (n.z - camPos[2]) ** 2]);
      }
    }
    list.sort((p, q) => q[3] - p[3]);       // far to near, they are blended in that order
    const from = Math.max(0, list.length - PLUME_MAX);
    plumeCount = list.length - from;
    for (let i = 0; i < plumeCount; i++) {
      const [a, b, kind] = list[from + i];          // (the kind travels with the age)
      plumeData.set([a.x, a.y, a.z, a.r, b.x, b.y, b.z, b.r, a.tx, a.ty, a.tz, a.age + kind, b.tx, b.ty, b.tz, b.age + kind,
        a.x - a.x0, a.y - a.y0, a.z - a.z0, a.d, b.x - b.x0, b.y - b.y0, b.z - b.z0, b.d], i * PLUME_FLOATS);
    }
    if (plumeCount) device.queue.writeBuffer(plumeBuf, 0, plumeData, 0, plumeCount * PLUME_FLOATS);
  }
  // Water splash from a tire: fine droplets in a side bow-wave and a rooster tail off the tread,
  // plus a faint veil of spray. Droplets are tiny motion-blurred streaks that catch the sky and sun.
  function spawnSplash(x, y, z, vx, vz, amount) {
    const sp = Math.hypot(vx, vz);
    const fx = sp > 0.1 ? vx / sp : 1, fz = sp > 0.1 ? vz / sp : 0;
    const n = Math.max(5, Math.round(amount * 2.8));
    for (let i = 0; i < n; i++) {
      let dx, dy, dz;
      if (Math.random() < 0.55) {
        // bow wave: pushed out sideways (and a bit ahead) by the tire
        const side = Math.random() < 0.5 ? -1 : 1, out = rand(0.5, 1.0) * (1.4 + sp * 0.22), ahead = rand(0.15, 0.7) * sp;
        dx = -fz * side * out + fx * ahead; dz = fx * side * out + fz * ahead; dy = rand(0.8, 2.0) + sp * 0.07;
      } else {
        // rooster tail: flung up off the tread, trailing behind the car
        const k = rand(0.15, 0.55) * sp, lat = rand(-0.5, 0.5) * (0.5 + sp * 0.05);
        dx = fx * k - fz * lat; dz = fz * k + fx * lat; dy = rand(1.6, 3.2) + sp * 0.12;
      }
      add(x + rand(-0.12, 0.12), y + 0.03, z + rand(-0.12, 0.12), dx, dy, dz,
        rand(0.45, 0.9), 0, KIND.water, Math.random() < 0.85 ? rand(0.008, 0.018) : rand(0.025, 0.045), 0, 0, 0, 0.5, 0);
    }
    // torn sheets thrown off the tire, breaking up as they fly
    if (sp > 2 && Math.random() < 0.6) {
      const side = Math.random() < 0.5 ? -1 : 1;
      add(x - fz * side * 0.25, y + 0.12, z + fx * side * 0.25, vx * 0.5 - fz * side * rand(1, 2.5), rand(1.0, 2.2), vz * 0.5 + fx * side * rand(1, 2.5),
        rand(0.25, 0.45), 0, KIND.mist, rand(0.12, 0.25), 0, 0, -2.0, 1.5, 0.9);
    }
  }
  function spawnDust(x, y, z, vx, vy, vz, size) {
    add(x, y, z, vx, vy, vz, 1.6 + Math.random() * 1.2, 0, KIND.dust, size, 0, 0, 0.15, 1.8, 1.6);
  }

  const premultiplied = {
    color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  };
  const particleModule = mod(S.particles, 'particles');
  const plumeModule = mod(S.plume, 'plume');
  const plumePipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: plumeModule, entryPoint: 'vs' },
    fragment: { module: plumeModule, entryPoint: 'fs', targets: [{ format: HDR_FORMAT, blend: premultiplied }] },
    primitive: { topology: 'triangle-list', cullMode: 'front' },
  });
  const plumeBuf = device.createBuffer({ size: plumeData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const plumeBG = device.createBindGroup({
    layout: plumePipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniformBuf } }, { binding: 1, resource: { buffer: plumeBuf } },
      { binding: 2, resource: noise3Tex.createView() }, { binding: 3, resource: repeatSampler3 }],
  });
  const particlePipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: particleModule, entryPoint: 'vs' },
    fragment: { module: particleModule, entryPoint: 'fs', targets: [{ format: HDR_FORMAT, blend: premultiplied }] },
    primitive: { cullMode: 'none' },
    depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less' },
  });
  const particleBG = device.createBindGroup({
    layout: particlePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuf } },
      { binding: 1, resource: { buffer: particleBuf } },
      { binding: 2, resource: noiseTex.createView() },
      { binding: 3, resource: repeatSampler },
    ],
  });

  // Post-processing
  const postBGL = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ],
  });
  const postLayout = device.createPipelineLayout({ bindGroupLayouts: [postBGL] });
  const bloomModule = mod(S.bloom, 'bloom');
  const makeBloomPipeline = (entryPoint, blend) =>
    device.createRenderPipeline({
      layout: postLayout,
      vertex: { module: bloomModule, entryPoint: 'vs' },
      fragment: { module: bloomModule, entryPoint, targets: [{ format: HDR_FORMAT, blend }] },
    });
  const downFirstPipeline = makeBloomPipeline('downFirst');
  const downPipeline = makeBloomPipeline('down');
  const upPipeline = makeBloomPipeline('up', {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  });

  const compositeModule = mod(S.composite, 'composite');
  const compositePipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: compositeModule, entryPoint: 'vs' },
    fragment: { module: compositeModule, entryPoint: 'fs', targets: [{ format: canvasFormat }] },
  });

  // ---------------------------------------------------------------------------
  // Fluid simulation (3D grid, compute shaders)
  // ---------------------------------------------------------------------------
  const F = window.SHADERS.fluid;
  const SIM_FLOATS = 84 + 4 + 128 + 32 + 12 + 64;   // ... + car obstacle + animals
  const MAX_TRAIL_SEGS = 16;
  let trailCount = 0;
  const trailSegs = new Float32Array(MAX_TRAIL_SEGS * 8);
  // Volumetric missile smoke: a segment of exhaust deposited into the fluid grid this frame
  function addTrailSeg(x0, y0, z0, x1, y1, z1, radius, amount) {
    if (trailCount >= MAX_TRAIL_SEGS) return;
    trailSegs.set([x0, y0, z0, radius, x1, y1, z1, amount], trailCount * 8);
    trailCount++;
  }
  const simU = new Float32Array(SIM_FLOATS);
  const simBuf = device.createBuffer({ size: SIM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  function makeLayout(types) {
    return device.createBindGroupLayout({
      entries: types.map((t, i) => {
        const e = { binding: i, visibility: GPUShaderStage.COMPUTE };
        if (t === 'u') e.buffer = { type: 'uniform' };
        else if (t === 'tu') e.texture = { sampleType: 'unfilterable-float', viewDimension: '3d' };
        else if (t === 'tf') e.texture = { sampleType: 'float', viewDimension: '3d' };
        else if (t === 's') e.sampler = { type: 'filtering' };
        else e.storageTexture = { access: 'write-only', format: t.slice(2), viewDimension: '3d' };
        return e;
      }),
    });
  }
  function computePass(code, types, label) {
    const layout = makeLayout(types);
    const pipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module: mod(code, label), entryPoint: 'main' },
    });
    return { pipeline, layout };
  }
  const W16 = 'w:rgba16float', W32 = 'w:r32float';
  const P_ = {
    curl: computePass(F.curl, ['u', 'tu', W16], 'curl'),
    forces: computePass(F.forces, ['u', 'tu', 'tu', 'tu', W16], 'forces'),
    advect: computePass(F.advectVel, ['u', 'tu', 'tf', 's', W16], 'advect'),
    correctVel: computePass(F.correctVel, ['u', 'tu', 'tf', 's', W16], 'correctVel'),
    carry: computePass(F.carry, ['u', 'tf', 'tf', 'tf', 's', W16, W16], 'carry'),
    radiance: computePass(F.radiance, ['u', 'tu', 'tu', W16], 'radiance'),
    div: computePass(F.divergence, ['u', 'tu', W32, 'tu'], 'divergence'),
    jacobi: computePass(F.jacobi, ['u', 'tu', 'tu', W32], 'jacobi'),
    project: computePass(F.project, ['u', 'tu', 'tu', W16], 'project'),
    scalars: computePass(F.scalars, ['u', 'tu', 'tf', 's', W16, 'tf'], 'scalars'),
    lowres: computePass(F.lowres, ['u', 'tu', W16], 'lowres'),
    clear4: computePass(F.clear4, [W16], 'clear4'),
    clear1: computePass(F.clear1, [W32], 'clear1'),
    shift3D: computePass(S.shift3D, ['u', 'tu', W16], 'shift3D'),
  };
  function bind(pass, resources) {
    return device.createBindGroup({
      layout: pass.layout,
      entries: resources.map((r, i) => ({
        binding: i,
        resource: r instanceof GPUTexture ? r.createView() : r instanceof GPUBuffer ? { buffer: r } : r,
      })),
    });
  }

  let sim = null;

  function createSim() {
    const q = fluidQ();
    const nx = q.grid, nz = q.grid;
    const cs = DOMAIN.width / nx;
    const ny = Math.ceil(DOMAIN.height / cs);
    if (sim) sim.textures.forEach((t) => t.destroy());
    const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST;
    const tex = (format, size = [nx, ny, nz]) => device.createTexture({ size, dimension: '3d', format, usage });
    const V = tex('rgba16float'), T1 = tex('rgba16float'), T2 = tex('rgba16float'), CURL = tex('rgba16float');
    const Sc = tex('rgba16float'), S2 = tex('rgba16float');
    const DIV = tex('r32float'), P0 = tex('r32float'), P1 = tex('r32float');
    const half = [Math.ceil(nx / 2), Math.ceil(ny / 2), Math.ceil(nz / 2)];
    const LOW = tex('rgba16float', half);
    // carried noise coordinates (A, B) and diffused fire light: each with a second copy to write into
    const [CA, CA2, CB, CB2, RAD, RAD2] = Array.from({ length: 6 }, () => tex('rgba16float', half));
    sim = {
      nx, ny, nz, cs,
      lowDims: [Math.ceil(nx / 2), Math.ceil(ny / 2), Math.ceil(nz / 2)],
      textures: [V, T1, T2, CURL, Sc, S2, DIV, P0, P1, LOW, CA, CA2, CB, CB2, RAD, RAD2],
      CA, CA2, CB, CB2, RAD, RAD2,
      S: Sc, S2, LOW,
      bg: {
        curl: bind(P_.curl, [simBuf, V, CURL]),
        forces: bind(P_.forces, [simBuf, V, CURL, Sc, T1]),
        advect: bind(P_.advect, [simBuf, T1, T1, linearClamp3, T2]),
        // the advected velocity is in T2, or in CURL once MacCormack has corrected it (the curl is no longer needed by then)
        div: bind(P_.div, [simBuf, T2, DIV, Sc]),
        divSharp: bind(P_.div, [simBuf, CURL, DIV, Sc]),
        correctVel: bind(P_.correctVel, [simBuf, T1, T2, linearClamp3, CURL]),
        hatS: bind(P_.advect, [simBuf, V, Sc, linearClamp3, T2]),
        carry: bind(P_.carry, [simBuf, V, CA, CB, linearClamp3, CA2, CB2]),
        radA: bind(P_.radiance, [simBuf, LOW, RAD, RAD2]),
        radB: bind(P_.radiance, [simBuf, LOW, RAD2, RAD]),
        shiftHalf: [[CA, CA2], [CB, CB2], [RAD, RAD2]].map(([a, b]) => [bind(P_.shift3D, [shiftHalfU, a, b]), a, b]),
        jacA: bind(P_.jacobi, [simBuf, P0, DIV, P1]),
        jacB: bind(P_.jacobi, [simBuf, P1, DIV, P0]),
        project: bind(P_.project, [simBuf, T2, P0, V]),
        projectSharp: bind(P_.project, [simBuf, CURL, P0, V]),
        scalars: bind(P_.scalars, [simBuf, V, Sc, linearClamp3, S2, T2]),
        lowres: bind(P_.lowres, [simBuf, Sc, LOW]),
        shiftV: bind(P_.shift3D, [shiftU, V, T1]),
        shiftS: bind(P_.shift3D, [shiftU, Sc, S2]),
        V, T1, Sc, S2,
        clears: [
          ...[V, Sc, S2].map((t) => [P_.clear4, bind(P_.clear4, [t])]),
          ...[P0, P1].map((t) => [P_.clear1, bind(P_.clear1, [t])]),
          ...[CA, CB, RAD].map((t) => [P_.clear4, bind(P_.clear4, [t])]),
        ],
      },
    };
    const groundEntries = () => [
        { binding: 0, resource: { buffer: uniformBuf } },
        { binding: 3, resource: LOW.createView() },
        { binding: 4, resource: linearClamp3 },
        { binding: 5, resource: { buffer: heightBuf } },
        { binding: 6, resource: { buffer: baseBuf } },
        { binding: 7, resource: noise3Tex.createView() },
        { binding: 8, resource: repeatSampler3 },
        { binding: 9, resource: { buffer: trkBuf } },
        { binding: 10, resource: { buffer: waveBuf } },
        { binding: 11, resource: groundMats.a.createView({ dimension: '2d-array' }) },
        { binding: 12, resource: groundMats.n.createView({ dimension: '2d-array' }) },
        { binding: 13, resource: repeatSampler },
    ];
    const groundBG = (pipeline) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: groundEntries() });
    sim.groundEntries = groundEntries;
    if (rocks.bind) rocks.bind();
    sim.bindGround = () => { if (terrainPipeline) terrainBG = groundBG(terrainPipeline); };
    sim.bindGround();
    sim.bindGrass = () => {
      const g = settings.quality === 'high' ? grassFull : grassLight;
      loadGrass(g);
      if (g.pipe) grassQ = g;                  // until then, keep the other version if there is one
      if (!grassQ.pipe) return;
      grassBuildBG = device.createBindGroup({
        layout: grassQ.pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuf } },
          { binding: 3, resource: LOW.createView() },
          { binding: 4, resource: linearClamp3 },
          { binding: 5, resource: { buffer: heightBuf } },
          { binding: 6, resource: { buffer: baseBuf } },
          { binding: 7, resource: noise3Tex.createView() },
          { binding: 8, resource: repeatSampler3 },
          { binding: 9, resource: { buffer: trkBuf } },
          { binding: 11, resource: { buffer: bladeBuf } },
          { binding: 12, resource: { buffer: grassArgs } },
          { binding: 13, resource: { buffer: laidBuf } },
          { binding: 14, resource: { buffer: flowerBuf } },
        ],
      });
    };
    sim.bindGrass();
    sim.volumeBG = device.createBindGroup({
      layout: volumePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuf } },
        { binding: 1, resource: Sc.createView() },
        { binding: 2, resource: LOW.createView() },
        { binding: 3, resource: noise3Tex.createView() },
        { binding: 4, resource: linearClamp3 },
        { binding: 5, resource: repeatSampler3 },
        { binding: 6, resource: CA.createView() },
        { binding: 7, resource: CB.createView() },
        { binding: 8, resource: RAD.createView() },
        { binding: 9, resource: { buffer: heightBuf } },
        { binding: 10, resource: { buffer: baseBuf } },
      ],
    });
    clearSim();
  }

  const shiftHalfU = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  function shiftHalfGrids(enc, ox, oy, oz) {
    device.queue.writeBuffer(shiftHalfU, 0, new Float32Array([ox / 2, oy / 2, oz / 2, 0]));
    const cp = enc.beginComputePass();
    cp.setPipeline(P_.shift3D.pipeline);
    for (const [bg] of sim.bg.shiftHalf) {
      cp.setBindGroup(0, bg);
      cp.dispatchWorkgroups(...sim.lowDims.map((n) => Math.ceil(n / 4)));
    }
    cp.end();
    for (const [, a, b] of sim.bg.shiftHalf) enc.copyTextureToTexture({ texture: b }, { texture: a }, sim.lowDims);
  }

  // Blasts still burning: fire only exists inside the smoke volume, so it has to contain them (a missile can hit well
  // ahead of the car). The newest one comes first.
  const burningAway = (x, z) => burning.some((b) => b.until > simTime && Math.hypot(b.x - x, b.z - z) > 40);
  const burning = [];   // { x, z, y: ground, m: room it needs to the walls (m), until: sim time }
  // Slide the smoke volume by whole cells so it stays centered on the player
  function followFluid(fx, fz) {
    const c = domainCenter();
    let wantY = cpuHeightAt(fx, fz) - 10, must = false;
    if (Math.max(Math.abs(fx - c[0]), Math.abs(fz - c[1])) < 14) { fx = c[0]; fz = c[1]; }
    for (let i = burning.length - 1; i >= 0; i--) if (burning[i].until < simTime) burning.splice(i, 1);
    for (const b of burning) {
      const lim = DOMAIN.width / 2 - b.m;
      fx = clamp(fx, b.x - lim, b.x + lim); fz = clamp(fz, b.z - lim, b.z + lim);
      if (b.y - 4 < wantY) wantY = b.y - 4;
      if (b.y - 2 < DOMAIN.min[1]) must = true;
    }
    if (Math.max(Math.abs(fx - c[0]), Math.abs(fz - c[1])) > sim.cs) must = true;
    const dy = wantY - DOMAIN.min[1];
    if (!must && Math.abs(dy) < 5) return;
    // even counts, so the half-resolution grids move by whole cells too
    const even = (d) => 2 * Math.round(d / sim.cs / 2);
    const ox = even(fx - c[0]), oz = even(fz - c[1]), oy = even(dy);
    DOMAIN.min[0] += ox * sim.cs;
    DOMAIN.min[1] += oy * sim.cs;
    DOMAIN.min[2] += oz * sim.cs;
    device.queue.writeBuffer(shiftU, 0, new Float32Array([ox, oy, oz, 0]));
    const enc = device.createCommandEncoder();
    const cp = enc.beginComputePass();
    cp.setPipeline(P_.shift3D.pipeline);
    for (const bg of [sim.bg.shiftV, sim.bg.shiftS]) {
      cp.setBindGroup(0, bg);
      cp.dispatchWorkgroups(Math.ceil(sim.nx / 4), Math.ceil(sim.ny / 4), Math.ceil(sim.nz / 4));
    }
    cp.end();
    const size = [sim.nx, sim.ny, sim.nz];
    enc.copyTextureToTexture({ texture: sim.bg.T1 }, { texture: sim.bg.V }, size);
    shiftHalfGrids(enc, ox, oy, oz);
    enc.copyTextureToTexture({ texture: sim.bg.S2 }, { texture: sim.bg.Sc }, size);
    const cp2 = enc.beginComputePass();
    for (const [pass, bg] of sim.bg.clears.slice(3, 5)) {   // pressure: restart the warm start
      cp2.setPipeline(pass.pipeline);
      cp2.setBindGroup(0, bg);
      cp2.dispatchWorkgroups(Math.ceil(sim.nx / 4), Math.ceil(sim.ny / 4), Math.ceil(sim.nz / 4));
    }
    cp2.end();
    device.queue.submit([enc.finish()]);
  }

  function clearSim() {
    if (typeof fluidSched !== 'undefined') { fluidSched.used = false; fluidSched.calm = 1e9; }
    const enc = device.createCommandEncoder();
    const cp = enc.beginComputePass();
    for (const [pass, bg] of sim.bg.clears) {
      cp.setPipeline(pass.pipeline);
      cp.setBindGroup(0, bg);
      cp.dispatchWorkgroups(Math.ceil(sim.nx / 4), Math.ceil(sim.ny / 4), Math.ceil(sim.nz / 4));
    }
    cp.end();
    device.queue.submit([enc.finish()]);
  }

  const volumeModule = mod(F.volume, 'volume');
  const volumePipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: volumeModule, entryPoint: 'vs' },
    fragment: { module: volumeModule, entryPoint: 'fs', targets: [{ format: HDR_FORMAT }, { format: 'r16float' }] },
  });
  const volumeCompositePipeline = device.createRenderPipeline({
    layout: postLayout,
    vertex: { module: bloomModule, entryPoint: 'vs' },
    fragment: { module: bloomModule, entryPoint: 'copy', targets: [{ format: HDR_FORMAT, blend: premultiplied }] },
  depthStencil: depthAlways,
  });

  // Depth-aware upsample of the reduced-resolution smoke volume: each full-res pixel blends only the
  // low-res samples that were marched against a similar depth, so smoke doesn't bleed over or get
  // cut along the edges of the car, ramps, grass and hills.
  const volUpModule = mod(window.SHADERS.lib.FULLSCREEN_VS + /* wgsl */ `
@group(0) @binding(0) var vol: texture_2d<f32>;
@group(0) @binding(1) var dep: texture_depth_2d;
fn lin(d: f32) -> f32 { return 1.0 / max(1.0 - d, 1e-6); }
@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let dDims = vec2f(textureDimensions(dep));
  let lDims = vec2f(textureDimensions(vol));
  let p0 = vec2i(clamp(in.pos.xy, vec2f(0.0), dDims - 1.0));
  let L0 = lin(textureLoad(dep, p0, 0));
  let lp = in.uv * lDims - 0.5;
  let b = floor(lp);
  let f = lp - b;
  var acc = vec4f(0.0);
  var wsum = 0.0;
  for (var j = 0; j < 2; j++) {
    for (var i = 0; i < 2; i++) {
      let c = clamp(b + vec2f(f32(i), f32(j)), vec2f(0.0), lDims - 1.0);
      let uv = (c + 0.5) / lDims;
      let pd = vec2i(clamp(uv * dDims, vec2f(0.0), dDims - 1.0));   // the pixel this sample was marched against
      let Li = lin(textureLoad(dep, pd, 0));
      let rel = abs(Li - L0) / min(Li, L0);
      let bil = mix(1.0 - f.x, f.x, f32(i)) * mix(1.0 - f.y, f.y, f32(j));
      let w = (max(bil, 0.03) * exp(-rel * 25.0)) + 1e-6 * bil;
      acc += textureLoad(vol, vec2i(c), 0) * w;
      wsum += w;
    }
  }
  return acc / max(wsum, 1e-8);
}
`, 'volUp');
  const volUpPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: volUpModule, entryPoint: 'vs' },
    fragment: { module: volUpModule, entryPoint: 'fs', targets: [{ format: HDR_FORMAT, blend: premultiplied }] },
  });

  // ---------------------------------------------------------------------------
  // Size-dependent render targets
  // ---------------------------------------------------------------------------
  let targets = null;

  // Dynamic resolution: fraction of the quality preset's pixel density, driven by measured GPU frame time
  const dyn = { scale: 1, gpuMs: 0, ema: 0, lastChange: 0, goodFor: 0, pending: false };
  const targetCache = new Map();
  function createTargets() {
    const res = QUALITY[settings.quality].res * dyn.scale;
    const w = Math.max(1, Math.floor(window.innerWidth * res));
    const h = Math.max(1, Math.floor(window.innerHeight * res));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    // Render targets are kept per size, so the dynamic resolution can step back and forth without
    // allocating textures mid-game (that allocation was a visible hitch)
    const vsK = fluidQ().volScale;
    const key = w + 'x' + h + 'x' + vsK;
    const hit = targetCache.get(key);
    if (hit) { targetCache.delete(key); targetCache.set(key, hit); targets = hit; return; }
    while (targetCache.size >= 5) {
      const [k0, old] = targetCache.entries().next().value;
      targetCache.delete(k0);
      old.hdr.destroy(); old.depth.destroy(); old.bloom.forEach((t) => t.destroy()); old.vol.destroy(); old.volFront.destroy();
    }
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const hdr = device.createTexture({ size: [w, h], format: HDR_FORMAT, usage });
    const depth = device.createTexture({ size: [w, h], format: DEPTH_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const bloom = [];
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      bloom.push(device.createTexture({
        size: [Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1))],
        format: HDR_FORMAT, usage,
      }));
    }
    const vs = fluidQ().volScale;
    const vol = device.createTexture({ size: [Math.max(1, Math.floor(w * vs)), Math.max(1, Math.floor(h * vs))], format: HDR_FORMAT, usage });
    const volFront = device.createTexture({ size: [vol.width, vol.height], format: 'r16float', usage });
    const postBG = (tex) => device.createBindGroup({
      layout: postBGL,
      entries: [{ binding: 0, resource: tex.createView() }, { binding: 1, resource: clampSampler }],
    });
    targets = {
      w, h, hdr, depth, bloom, vol, volFront,
      volFrontView: volFront.createView(),
      plumeBG: device.createBindGroup({
        layout: plumePipeline.getBindGroupLayout(1),
        entries: [{ binding: 0, resource: depth.createView() }, { binding: 1, resource: vol.createView() }, { binding: 2, resource: volFront.createView() }],
      }),
      particleVolBG: device.createBindGroup({
        layout: particlePipeline.getBindGroupLayout(1),
        entries: [{ binding: 0, resource: vol.createView() }, { binding: 1, resource: volFront.createView() }],
      }),
      volView: vol.createView(),
      hdrView: hdr.createView(),
      depthView: depth.createView(),
      bloomViews: bloom.map((t) => t.createView()),
      hdrBG: postBG(hdr),
      bloomBGs: bloom.map(postBG),
      volBG: postBG(vol),
      volUpBG: device.createBindGroup({
        layout: volUpPipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: vol.createView() }, { binding: 1, resource: depth.createView() }],
      }),
      volDepthBG: device.createBindGroup({
        layout: volumePipeline.getBindGroupLayout(1),
        entries: [{ binding: 0, resource: depth.createView() }],
      }),
      compositeBG: device.createBindGroup({
        layout: compositePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: hdr.createView() },
          { binding: 1, resource: bloom[0].createView() },
          { binding: 2, resource: clampSampler },
          { binding: 3, resource: { buffer: uniformBuf } },
          { binding: 4, resource: depth.createView() },
        ],
      }),
    };
    targetCache.set(key, targets);
  }

  // ---------------------------------------------------------------------------
  // Camera (orbit)
  // ---------------------------------------------------------------------------
  const cam = { yaw: 0.7, pitch: 0.1, dist: 72, target: [0, 15, 0], fov: (50 * Math.PI) / 180 };
  let viewProj, invViewProj, camPos, camRight, camUp;

  function updateCamera(shakeAmp, realDt = 0) {
    let eye, t;
    const gc = game ? game.camera(realDt) : null;
    if (gc) {
      eye = gc.eye;
      t = gc.target;
    } else {
      if (game) {
        cam.yaw += realDt * 0.05; // slow orbit around the parked car on the menu
        const f = game.focus();
        cam.target[0] = f[0]; cam.target[2] = f[1];
        cam.target[1] = cpuHeightAt(f[0], f[1]) + 8;
      }
      const cp = Math.cos(cam.pitch);
      eye = [
        cam.target[0] + Math.sin(cam.yaw) * cp * cam.dist,
        cam.target[1] + Math.sin(cam.pitch) * cam.dist,
        cam.target[2] + Math.cos(cam.yaw) * cp * cam.dist,
      ];
      t = cam.target.slice();
    }
    if (shakeAmp > 0) {
      for (let i = 0; i < 3; i++) {
        const o = rand(-1, 1) * shakeAmp;
        eye[i] += o;
        t[i] += o * 0.6;
      }
    }
    eye[1] = Math.max(eye[1], cpuHeightAt(eye[0], eye[2]) + 0.8);
    const view = M.lookAt(eye, t, [0, 1, 0]);
    const proj = M.perspective(cam.fov * (1 + 0.16 * (game && game.speedFx ? game.speedFx() : 0)), targets.w / targets.h, 0.1, 3000);   // FOV kick on boost
    viewProj = M.multiply(proj, view);
    invViewProj = M.invert(viewProj);
    camPos = eye;
    camRight = [view[0], view[4], view[8]];
    camUp = [view[1], view[5], view[9]];
  }

  // Ray from screen point onto the ground plane (y = 0)
  function pickGround(clientX, clientY) {
    if (!invViewProj) return null;       // nothing drawn yet
    const x = (clientX / window.innerWidth) * 2 - 1;
    const y = 1 - (clientY / window.innerHeight) * 2;
    const n = M.transform(invViewProj, x, y, 0, 1);
    const f = M.transform(invViewProj, x, y, 1, 1);
    const a = [n[0] / n[3], n[1] / n[3], n[2] / n[3]];
    const b = [f[0] / f[3], f[1] / f[3], f[2] / f[3]];
    const dy = b[1] - a[1];
    if (dy >= 0) return null;
    const t = -a[1] / dy;
    return [a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t];
  }

  // ---------------------------------------------------------------------------
  // Particle spawning (CPU writes into a GPU ring buffer)
  // ---------------------------------------------------------------------------
  const SCRATCH_MAX = 65536;
  const scratch = new Float32Array(SCRATCH_MAX * PARTICLE_FLOATS);
  let scratchCount = 0;
  let ring = 0;

  const KIND = { fire: 0, smoke: 1, spark: 2, debris: 3, dust: 4, flash: 5, water: 6, mist: 7 };

  // explosion particles (sparks, debris, embers, flashes, far-blast fire/smoke) can be switched off for testing;
  // the volumetric fireball/smoke, dust, water, tire and missile effects are unaffected
  function addB(...a) { if (settings.boomParticles) add(...a); }
  function add(px, py, pz, vx, vy, vz, life, delay, kind, size, temp, cool, buoy, drag, grow) {
    if (scratchCount >= SCRATCH_MAX) return;
    const o = scratchCount++ * PARTICLE_FLOATS;
    scratch[o] = px; scratch[o + 1] = py; scratch[o + 2] = pz; scratch[o + 3] = life + delay;
    scratch[o + 4] = vx; scratch[o + 5] = vy; scratch[o + 6] = vz; scratch[o + 7] = life;
    scratch[o + 8] = kind; scratch[o + 9] = size; scratch[o + 10] = temp; scratch[o + 11] = Math.random();
    scratch[o + 12] = cool; scratch[o + 13] = buoy; scratch[o + 14] = drag; scratch[o + 15] = grow;
  }

  // When the last particle of each group of 256 dies, on the simulation's clock: groups where nothing
  // can be alive any more are neither moved nor drawn
  const partEnd = new Float64Array(MAX_PARTICLES / 256);
  let partClock = 0;
  function liveParticles() {   // [first, end[ in groups
    let a = 0, b = partEnd.length;
    while (b > 0 && partEnd[b - 1] < partClock) b--;
    while (a < b && partEnd[a] < partClock) a++;
    return [a, b];
  }

  function flushSpawns() {
    for (let i = 0; i < scratchCount; i++) {
      const g = ((ring + i) % MAX_PARTICLES) >> 8, end = partClock + scratch[i * PARTICLE_FLOATS + 3] + 0.5;
      if (end > partEnd[g]) partEnd[g] = end;
    }
    let start = 0;
    while (start < scratchCount) {
      const n = Math.min(scratchCount - start, MAX_PARTICLES - ring);
      device.queue.writeBuffer(particleBuf, ring * PARTICLE_BYTES, scratch.buffer, start * PARTICLE_BYTES, n * PARTICLE_BYTES);
      ring = (ring + n) % MAX_PARTICLES;
      start += n;
    }
    scratchCount = 0;
  }

  function randomDir() {
    const u = rand(-1, 1), th = rand(0, Math.PI * 2), r = Math.sqrt(1 - u * u);
    return [r * Math.cos(th), u, r * Math.sin(th)];
  }

  // ---------------------------------------------------------------------------
  // Scene state: lights, scorches, scheduled events
  // ---------------------------------------------------------------------------
  let simTime = 0;
  const lights = [];
  // Lit from the very first frame: explosions often start after updateScene() has run, and a light without
  // an intensity yet is NaN on the GPU, which turned the whole screen black for one frame
  const addLight = (l) => lights.push({ ...l, t: 0, py: l.y, intensity: l.i0 * 4 });
  const scorches = [];
  const events = []; // { t, fn }
  const emitters = [];
  // Rough shape of the fireballs, for the game (the real ones only exist on the GPU): each swells, rises and burns out
  const fires = [];
  function stepFires(dt) {
    for (const e of emitters) if (!e.fire && e.age >= 0 && e.fuel > 0.25) { e.fire = true; fires.push({ x: e.x, y: e.y, z: e.z, r: e.radius, t: 0, life: 1 + 0.35 * Math.min(e.fuel, 3) }); }
    for (let i = fires.length - 1; i >= 0; i--) if ((fires[i].t += dt) > fires[i].life) fires.splice(i, 1);
  }
  const inFire = (p) => fires.some((f) => Math.hypot(p[0] - f.x, p[1] - f.y - 4 * f.t, p[2] - f.z) < f.r * (0.7 + 0.5 * Math.min(1, f.t / 0.35)) + 1);
  const craters = [];   // waiting to be carved: { x, z, radius, height, bowl, slope }
  // Round crater with a raised rim: crest radius, bowl depth, rim height (m), takeoff angle of the rim (deg)
  // edge: { twist, curl, dir } shapes the side of the rim that faces dir (see the crater shader), in metres
  function addCrater(x, z, radius, depth, height, angle, edge = {}) {
    const slope = 1.7 * height / Math.tan(angle * Math.PI / 180);   // the outer slope is a power curve of exponent 1.7
    craters.push({ x, z, radius, height, bowl: depth / height, slope,
      twist: (edge.twist || 0) / height, curl: (edge.curl || 0) / height, dir: edge.dir || [0, 1], now: !!edge.now,
      soft: game && game.inDunes(x, z) ? (edge.now ? 0.3 : 1.2) : 0 });       // (a jump crater keeps most of its lip)
  }
  // Only the detailed ground around the car (HM_EXT wide) can be dug. A crater that isn't entirely on it waits: it is
  // carved once the car gets closer. The detailed ground is moved a little towards it to reach it as early as possible.
  const fits = (c, center) => Math.max(Math.abs(c.x - center[0]), Math.abs(c.z - center[1])) + c.radius + c.slope < HM_EXT / 2;
  const diggable = (c) => c.now || c.age > 0 || fits(c, terrain.near);
  function reachCraters(fx, fz) {
    for (let k = craters.length - 1; k >= 0; k--) if (Math.hypot(craters[k].x - fx, craters[k].z - fz) > 500) craters.splice(k, 1);
    if (craters.some((c) => c.age > 0)) return;
    const snap = NEAR_TEXEL * 32, near = (v, f) => Math.round((f + clamp(v - f, -22, 22)) / snap) * snap;   // stays within the 28 m slack
    const c = craters.find((c) => !diggable(c) && fits(c, [near(c.x, fx), near(c.z, fz)]));
    if (c) recenterTerrain(near(c.x, fx), near(c.z, fz), false, 1);
  }
  // Even a small blast leaves a proper hole (m); the few extra percent keep the smallest ones from looking identical
  const CRATER_MIN = { radius: 4.5, depth: 1.8, rim: 0.7 };
  const atLeast = (min, v) => Math.max(v, min * rand(1, 1.25));
  let shakeAmp = 0;

  // What changes from one explosion to the next of the same kind, on top of the small variations all of them get.
  // P: this blast's own copy of its preset, s: its size. Returns the other blasts it sets off, if any:
  // { t: delay (s), x, z: offset (m), power: share of this one's, type, over: preset values to replace }
  const chance = (p) => Math.random() < p;
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const some = (a, b) => Math.floor(rand(a, b + 1));       // whole number from a to b
  const VARY = {
    // low and wide, or tall; now and then a second ball bursts out of the first
    fireball(P, s) {
      if (chance(0.5)) { P.stretch *= rand(0.6, 0.85); P.radius *= rand(1, 1.25); } else { P.stretch *= rand(1.2, 1.9); P.radius *= rand(0.75, 1); }
      P.fuel *= rand(0.7, 1.5);
      if (chance(0.3)) return [{ t: rand(0.25, 0.7), x: rand(-6, 6) * s, z: rand(-6, 6) * s, power: rand(0.3, 0.7), type: 'fireball' }];
    },
    // from a clean flash to a wall of earth; sometimes a double hit
    highExplosive(P, s) {
      const earth = Math.random();
      P.dirt += 1.8 * earth * earth; P.stretch *= rand(0.8, 1.7); P.heat *= rand(0.7, 1.2); P.ring = rand(0.6, 2);
      P.crater = [P.crater[0] * rand(0.8, 1.2), P.crater[1] * rand(0.7, 1.4)];
      if (chance(0.3)) { const a = rand(0, 6.28), d = rand(6, 11) * s; return [{ t: rand(0.12, 0.45), x: Math.cos(a) * d, z: Math.sin(a) * d, power: rand(0.4, 0.9), type: 'highExplosive' }]; }
    },
    // flat rolling sheet of fire, or a dome; often lit in two stages
    thermobaric(P, s) {
      P.stretch *= rand(0.55, 1.3); P.ring = rand(0.8, 2.6); P.heat *= rand(0.85, 1.25); P.radius *= rand(0.8, 1.15);
      if (chance(0.4)) return [{ t: rand(0.3, 0.6), x: rand(-5, 5) * s, z: rand(-5, 5) * s, power: rand(0.25, 0.5), type: 'fireball', over: { air: rand(2, 7) } }];
    },
    // one to three bursts at different heights
    airburst(P, s) {
      P.air = rand(8, 19); P.radius *= rand(0.75, 1.2);
      return Array.from({ length: pick([0, 0, 1, 2]) }, (_, i) => ({ t: (i + 1) * rand(0.25, 0.5), x: rand(-13, 13) * s, z: rand(-13, 13) * s, power: rand(0.3, 0.7), type: 'airburst', over: { air: rand(7, 22) } }));
    },
    // three to five blasts of different kinds: in a ring, in a row or scattered
    cluster(P, s) {
      const n = some(2, 4), shape = some(0, 2), a0 = rand(0, 6.28), gap = rand(0.18, 0.5);
      const kinds = ['highExplosive', 'fireball', 'airburst', 'shockwave', 'fireColumn', 'thermobaric', 'napalmBlob'].sort(() => Math.random() - 0.5);
      return Array.from({ length: n }, (_, i) => {
        const a = shape === 0 ? a0 + i / n * 6.28 + rand(-0.4, 0.4) : shape === 1 ? a0 + (i % 2) * Math.PI : rand(0, 6.28);
        const d = (shape === 1 ? (1 + (i >> 1)) * rand(9, 11) : rand(10, 17)) * s, type = kinds[i];
        return { t: (i + rand(0.6, 1.2)) * gap, x: Math.cos(a) * d, z: Math.sin(a) * d, power: rand(0.25, 0.6) * (type === 'thermobaric' ? 0.5 : 1), type };
      });
    },
    // a splash of two to five burning patches, straight or curving, running fast or slowly
    napalm(P, s) {
      const n = some(1, 4), step = rand(7, 30 / Math.max(3, n)) * s, speed = rand(0.15, 0.5), bend = rand(-0.5, 0.5), out = [];
      let a = rand(0, 6.28), x = 0, z = 0;
      for (let i = 1; i <= n; i++) { x += Math.cos(a) * step; z += Math.sin(a) * step; a += bend; out.push({ t: i * speed, x, z, power: rand(0.35, 0.9), type: 'napalmBlob' }); }
      return out;
    },
    napalmBlob(P) { P.stretch *= rand(0.6, 1.5); P.radius *= rand(0.8, 1.25); },
    // thin or stocky stem, more or less earth in it, cap that follows sooner or later
    mushroom(P) { P.stretch *= rand(0.8, 1.7); P.radius *= rand(0.75, 1.05); P.dirt += rand(0, 0.8); P.liftT = rand(0.2, 0.7); P.cap = rand(0.55, 1.05); P.ring = rand(0.8, 2.4); },
    // one to three jets, from a stocky flame to a thin needle
    fireColumn(P, s) {
      P.stretch *= rand(0.6, 1.3); P.radius *= rand(0.7, 1.3);
      const a = rand(0, 6.28), gap = rand(7, 11) * s, t = rand(0.1, 0.6);
      return Array.from({ length: pick([0, 0, 0, 1, 2]) }, (_, i) => ({ t: (i + 1) * t, x: Math.cos(a) * gap * (i ? -1 : 1), z: Math.sin(a) * gap * (i ? -1 : 1), power: rand(0.3, 0.8), type: 'fireColumn' }));
    },
    // two to six tanks cooking off, close together or far apart
    fuelDepot(P) { P.secondaries = some(2, 6); P.spread = rand(0.6, 1.5); P.tankT = rand(0.15, 0.45); P.stretch *= rand(0.7, 1.4); },
    // three to five shells of mixed kinds walking away from the viewer, in a line or zigzagging
    barrage(P, s, away) {
      const n = some(2, 4), a = away + rand(-1, 1), step = rand(8, 32 / n) * s, pace = rand(0.25, 0.6), zig = chance(0.5) ? rand(3, 6) * s : 0;
      return Array.from({ length: n }, (_, i) => { const k = (i + 1) * step, w = i % 2 ? zig : -zig;
        return { t: (i + 1) * pace + rand(-0.06, 0.06), x: Math.cos(a) * k - Math.sin(a) * w, z: Math.sin(a) * k + Math.cos(a) * w, power: rand(0.35, 1.1), type: pick(['highExplosive', 'highExplosive', 'fireball', 'shockwave']) }; });
    },
    // thin fast ring or thick dusty one; sometimes a second wave chases the first
    shockwave(P) {
      P.ring = rand(2, 5); P.dirt = rand(0.1, 1.8); P.blast *= rand(0.8, 1.3); P.heat *= rand(0.7, 1.7); P.fuel *= rand(0.5, 2.5);
      if (chance(0.35)) return [{ t: rand(0.35, 0.7), x: 0, z: 0, power: rand(0.4, 0.8), type: 'shockwave' }];
    },
    // a string of small pops going off all over the sky, like fireworks
    emberBurst(P, s) {
      P.air = rand(10, 22); P.radius *= rand(0.7, 1.1); P.heat *= rand(1, 1.3);
      const gap = rand(0.1, 0.3);
      return Array.from({ length: some(2, 4) }, (_, i) => ({ t: (i + 1) * gap, x: rand(-14, 14) * s, z: rand(-14, 14) * s, power: rand(0.3, 0.9), type: 'emberBurst', over: { air: rand(8, 26), crater: [0, 0] } }));
    },
  };
  function schedule(delay, fn) { events.push({ t: simTime + delay, fn }); }

  function detonate(x, z, power = settings.power, presetName = settings.preset, exact = false, over = null) {   // over: set off by another blast, with these values
    const base = PRESETS[presetName];
    // every shot is a little different: size, fuel, soot, punch
    const smoky = Math.pow(Math.random(), 1.3);      // 0 clean .. 1 very smoky: every blast is different
    const P = Object.assign({}, base, {
      radius: base.radius * rand(0.85, 1.2), fuel: base.fuel * rand(0.75, 1.3), soot: base.soot * (0.45 + 1.35 * smoky),
      blast: base.blast * rand(0.8, 1.2), stretch: (base.stretch || 1) * rand(0.85, 1.25),
      heat: (base.heat ?? 1) * rand(0.85, 1.15), dirt: (base.dirt || 0) + (Math.random() < 0.3 ? rand(0, 0.5) : 0),
    });
    const q = QUALITY[settings.quality].count;
    const s = Math.cbrt(power);          // linear scale ~ cube root of energy
    const more = (VARY[presetName] && VARY[presetName](P, s, Math.atan2(z - camPos[2], x - camPos[0]))) || [];
    if (over) Object.assign(P, over);
    else for (const m of more) schedule(m.t, () => detonate(x + m.x, z + m.z, power * m.power, m.type, exact, m.over || {}));
    const radius = P.radius * s;
    const lim = DOMAIN.width / 2 - radius * 1.8 - 2;
    if (!exact) {
      const dc = domainCenter();
      x = clamp(x, dc[0] - lim, dc[0] + lim);
      z = clamp(z, dc[1] - lim, dc[1] + lim);
    }
    const gy = cpuHeightAt(x, z);
    const cx = x, cy = gy + 0.6 * radius + (P.air || 0) * s, cz = z;
    if (!window.__noHold) burning.push({ x, z, y: gy, m: Math.min(radius * 1.8 + 4, 30), until: simTime + 3 + clamp((Math.hypot(x - camPos[0], z - camPos[2]) - 40) / 30, 0, 4) });     // far ones: until the car gets there

    // Volumetric fireball: an emitter injected into the fluid grid
    emitters.push({ x: cx, y: cy, z: cz, radius, age: 0, fuel: P.fuel, soot: P.soot, blast: P.blast * Math.sqrt(s),
      heat: P.heat, dirt: P.dirt, stretch: P.stretch, ring: P.ring ?? 1 });
    if (P.secondaries) {
      for (let i = 0; i < P.secondaries; i++) {
        const a = rand(0, Math.PI * 2), r = rand(3, 9) * s * (P.spread || 1);
        schedule(rand(0.4, 2) + i * (P.tankT || 0.35), () => {
          const sx = x + Math.cos(a) * r, sz = z + Math.sin(a) * r, sg = cpuHeightAt(sx, sz), sr = radius * rand(0.45, 0.75);
          emitters.push({ x: sx, y: sg + sr * rand(0.6, 2.2), z: sz, radius: sr, age: 0, fuel: P.fuel * 1.1, soot: P.soot * 1.3, blast: 8, heat: 1.1, stretch: rand(1, 1.8) });
          while (emitters.length > 8) emitters.shift();
          addB(sx, sg + sr, sz, 0, 0, 0, 0.12, 0, KIND.flash, 3 * s, 1, 0, 0, 0, 0);
          addLight({ x: sx, y: sg + sr, z: sz, i0: 300 * power, cool: 0.4, rise: 4, maxRise: 10 });
          boom(0.02, power * 0.4, Math.hypot(camPos[0] - sx, camPos[2] - sz), sx, sz);
        });
      }
    }
    if (P.embers) {
      const n = Math.round(P.embers * q * s * s);
      for (let i = 0; i < n; i++) {
        const d = randomDir();
        const sp = rand(10, 26) * Math.sqrt(s);
        addB(cx, cy, cz, d[0] * sp, d[1] * sp + 4, d[2] * sp, rand(2.2, 4.2), 0, KIND.spark, rand(0.05, 0.09), rand(0.85, 1.0), 0.15, 0, 0.6, 0);
      }
    }
    if (P.air) {
      // the shockwave reaches the ground: dust skirt + pressure ring, no fire
      emitters.push({ x: cx, y: gy + 0.6 * radius * 1.4, z: cz, radius: radius * 1.4, age: -0.08, fuel: 0, soot: 0.15, blast: P.blast * 0.5 * Math.sqrt(s) });
    }
    if (P.lift) {
      // a second, delayed hot core feeding the stem and cap of a mushroom cloud
      schedule(P.liftT || 0.35, () => {
        emitters.push({ x: cx, y: cy + radius * 0.9, z: cz, radius: radius * (P.cap || 0.8), age: 0, fuel: P.fuel * 0.8, soot: P.soot, blast: P.blast * 0.3 });
        while (emitters.length > 8) emitters.shift();
      });
    }
    while (emitters.length > 8) emitters.shift();

    // In (or right next to) a puddle: water column and a strong ripple ring
    const wl = cpuWaterAt(cx, cz);
    if (wl > gy - 0.3) {
      addWaveDrop(cx, cz, Math.min(3, radius * 0.4), -0.18);
      for (let i = 0; i < 6; i++) spawnSplash(cx + rand(-1, 1), wl, cz + rand(-1, 1), rand(-6, 6), rand(-6, 6), 25);
    } else {
      // shockwave ripples on nearby puddles
      for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const px = cx + ox * radius * 1.6, pz = cz + oz * radius * 1.6;
        if (cpuWaterAt(px, pz) > cpuHeightAt(px, pz)) addWaveDrop(px, pz, 1.2, -0.05);
      }
    }

    addShock(cx, cy, cz, power, P.blast);

    // Crater: carved into the heightmap over the first few frames
    if (P.crater[1] > 0) addCrater(cx, cz, atLeast(CRATER_MIN.radius, radius * P.crater[0] * rand(0.8, 1.25)), atLeast(CRATER_MIN.depth, P.crater[1] * s * rand(0.7, 1.3)), atLeast(CRATER_MIN.rim, P.rim[0] * s * rand(0.7, 1.4)), Math.max(8, P.rim[1] + rand(-6, 7)),
      (() => { const a = rand(0, Math.PI * 2); return { twist: P.rim[0] > 0.9 ? rand(-0.35, 0.35) : 0, dir: [Math.sin(a), Math.cos(a)] }; })());   // no rim is quite even
    const area = s * s;

    // Flash
    addB(cx, cy + 0.5, cz, 0, 0, 0, 0.16, 0, KIND.flash, 5 * s, 1, 0, 0, 0, 0);

    // Sparks
    const nSparks = Math.round(P.sparks * q * area);
    for (let i = 0; i < nSparks; i++) {
      const d = randomDir();
      d[1] = Math.abs(d[1]) * 0.9 + 0.1;
      const sp = rand(15, 55) * Math.sqrt(s);
      addB(cx, cy, cz, d[0] * sp, d[1] * sp, d[2] * sp,
        rand(0.8, 2.6), 0, KIND.spark, rand(0.03, 0.07), rand(0.7, 1.0), 0.35, 0, 0.35, 0);
    }

    // Debris (airbursts throw none: nothing on the ground got hit directly)
    const nDebris = Math.round(P.debris * q * area);
    for (let i = 0; i < nDebris; i++) {
      const d = randomDir();
      d[1] = Math.abs(d[1]) * 0.8 + 0.2;
      const sp = rand(8, 30) * Math.sqrt(s);
      addB(cx, (P.air ? cy : gy + 0.3 * radius), cz, d[0] * sp, d[1] * sp, d[2] * sp,
        rand(5, 9), 0, KIND.debris, rand(0.08, 0.3) * Math.sqrt(s), rand(0.2, 0.8), 0.12, 0, 0.05, 0);
    }

    if (P.fuel > 0.25) throwJets(cx, cy, cz, radius, !!P.air, smoky);

    // Scene light that follows the rising, cooling fireball
    addLight({ x: cx, y: cy + 1, z: cz, i0: 600 * P.light * power, cool: 0.35, rise: 4, maxRise: 20 * s });
    scorches.push([cx, cz, radius * 0.9 * P.scorch, 1]);
    if (scorches.length > 16) scorches.shift();

    // Shockwave arrival: shake and sound are delayed by distance (speed of sound ~343 m/s)
    const dist = Math.hypot(camPos[0] - cx, camPos[1] - cy, camPos[2] - cz);
    const arrival = dist / 343;
    schedule(arrival, () => { shakeAmp = Math.min(3, shakeAmp + (1.2 * power * 40) / (dist + 20)); });
    boom(arrival / settings.timeScale, power, dist, cx, cz);
  }

  // Distant blast (hundreds of meters away, outside the smoke volume): particle fireball + smoke column,
  // ground dust ring, flying debris, a scene light and a boom that arrives at the speed of sound.
  function detonateFar(x, z, power = 1) {
    const gy = cpuHeightAt(x, z);
    const s = Math.cbrt(power) * 1.6;
    const R = 12 * s;
    const cy = gy + R * 0.55;
    addB(x, cy, z, 0, 0, 0, 0.28, 0, KIND.flash, 26 * s, 1, 0, 0, 0, 0);
    for (let i = 0; i < 55; i++) {
      const d = randomDir();
      d[1] = Math.abs(d[1]) * 0.8 + 0.2;
      const sp = rand(4, 20) * s;
      addB(x + d[0] * R * 0.3, cy + d[1] * R * 0.2, z + d[2] * R * 0.3, d[0] * sp, d[1] * sp, d[2] * sp,
        rand(1.6, 3.0), 0, KIND.fire, rand(6.5, 11) * s, rand(1.0, 1.6), 0.45, 7, 2.2, 2.5 * s);
    }
    for (let i = 0; i < 70; i++) {
      const d = randomDir();
      d[1] = Math.abs(d[1]);
      const sp = rand(2, 10) * s;
      addB(x + d[0] * R * 0.4, cy + d[1] * R * 0.3, z + d[2] * R * 0.4, d[0] * sp, d[1] * sp + rand(2, 8), d[2] * sp,
        rand(14, 24), rand(0.15, 0.7), KIND.smoke, rand(8, 14) * s, 0.35, 0.08, 4, 1.0, 3 * s);
    }
    for (let i = 0; i < 24; i++) {
      const a = rand(0, Math.PI * 2), sp = rand(14, 34) * s;
      addB(x + Math.cos(a) * R * 0.5, gy + 2, z + Math.sin(a) * R * 0.5, Math.cos(a) * sp, rand(0.5, 3), Math.sin(a) * sp,
        rand(6, 10), rand(0.05, 0.3), KIND.dust, rand(4, 7) * s, 0, 0, 0.3, 1.2, 4 * s);
    }
    for (let i = 0; i < 30; i++) {
      const d = randomDir();
      d[1] = Math.abs(d[1]) * 0.8 + 0.2;
      const sp = rand(15, 45) * Math.sqrt(s);
      addB(x, cy, z, d[0] * sp, d[1] * sp, d[2] * sp, rand(4, 8), 0, KIND.debris, rand(0.4, 1.1) * s, rand(0.4, 0.9), 0.12, 0, 0.05, 0);
    }
    const dist = Math.hypot(camPos[0] - x, camPos[1] - cy, camPos[2] - z);
    const arrival = dist / 343;
    schedule(arrival, () => { shakeAmp = Math.min(3, shakeAmp + (power * 30) / (dist + 20)); });
    boom(arrival / settings.timeScale, power * 1.8, dist, x, z);
  }

  function randomDetonation() {
    const a = rand(0, Math.PI * 2), r = rand(0, 18);
    detonate(Math.cos(a) * r, Math.sin(a) * r, settings.power * rand(0.6, 1.4));
  }

  function chainReaction() {
    const a = rand(0, Math.PI * 2);
    const n = 7;
    const spacing = 5 * Math.cbrt(settings.power);
    for (let i = 0; i < n; i++) {
      const d = (i - (n - 1) / 2) * spacing;
      schedule(i * 0.14, () => detonate(Math.cos(a) * d, Math.sin(a) * d, settings.power * rand(0.5, 0.9)));
    }
  }

  function clearScene() {
    const enc = device.createCommandEncoder();
    enc.clearBuffer(particleBuf);
    enc.clearBuffer(heightBuf);
    enc.clearBuffer(trkBuf, 16);
    cpu.crater.fill(0);
    skidCount = 0; skidHead = 0;
    device.queue.submit([enc.finish()]);
    lights.length = 0;
    scorches.length = 0; laid.length = 0; carPath.length = 0;
    if (game) game.resetRocks();
    emitters.length = 0; fires.length = 0; burning.length = 0;
    craters.length = 0;
    plumes.length = 0; puffs.length = 0; jets.length = 0;
    clearSim();
    events.length = 0;
    scratchCount = 0;
  }

  // ---------------------------------------------------------------------------
  // Sound: filtered noise rumble + sub thump, synthesized with Web Audio
  // ---------------------------------------------------------------------------
  let audio = null;
  let noiseBuffer = null;

  function ensureAudio() {
    if (!settings.sound) return;
    if (!audio) {
      audio = new AudioContext();
      const len = audio.sampleRate * 4;
      noiseBuffer = audio.createBuffer(1, len, audio.sampleRate);
      const d = noiseBuffer.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) {
        last = last * 0.96 + (Math.random() * 2 - 1) * 0.3; // brownish noise
        d[i] = last;
      }
    }
    if (!audio.gameOut) {   // everything but the explosions goes through here, so a close blast can push it down
      audio.gameOut = audio.createGain();
      audio.gameOut.connect(audio.destination);
    }
    if (audio.state === 'suspended') audio.resume();
    loadRecordings();
  }

  // Real CC0 recordings (assets/sfx/rec): crashes, explosions, tire screech
  const REC = {};
  // Explosion recordings: [start of the blast in the file (s), gain that brings them all to the same loudness]
  const MIX = {
    blast1: [0.002, 0.74], blast2: [0.082, 0.88], blast3: [0.212, 0.35], blast4: [0.002, 0.51], blast5: [0.032, 1.05],
    huge1: [0.261, 0.53], huge2: [0.052, 0.71], tnt: [0.182, 0.94], crack1: [0.167, 0.96], crack2: [0.002, 4.3],
    far1: [0.162, 1.54], far2: [0.197, 1.16], boom3: [0, 0.65], boom4: [0.057, 0.62], boom5: [0.002, 1.14],
  };
  const lastPick = {};
  let recLoading = false;
  function loadRecordings() {
    if (recLoading || !audio) return;
    recLoading = true;
    const files = ['crash1', 'crash2', 'crash3', 'crash4', ...Object.keys(MIX), 'skid1', 'skid2',
      'pet_boing1', 'pet_boing2', 'pet_bonk', 'pet_dizzy', 'pet_fall', 'pet_pop', 'pet_squeak'];
    const queue = files.slice();
    const next = () => {
      const name = queue.shift();
      if (!name) return;
      fetch(`assets/sfx/rec/${name}.mp3`).then((r) => r.arrayBuffer()).then((ab) => audio.decodeAudioData(ab))
        .then((buf) => { REC[name] = buf; }).catch(() => {}).finally(next);
    };
    for (let k = 0; k < 3; k++) next();
  }

  // Explosions go through their own bus: soft compressor (no clipping when several overlap)
  // plus a short outdoor reverb so the rumble rolls away instead of stopping dead.
  let boomBus = null;
  let lastBooms = [];
  function getBoomBus() {
    if (boomBus) return boomBus;
    const comp = audio.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 12; comp.ratio.value = 3;
    comp.attack.value = 0.012; comp.release.value = 0.45;
    const master = audio.createGain();
    master.gain.value = 1.5;
    const limit = audio.createDynamicsCompressor();   // loud, but never clipping
    limit.threshold.value = -5; limit.knee.value = 3; limit.ratio.value = 20;
    limit.attack.value = 0.002; limit.release.value = 0.15;
    const trim = audio.createGain();
    trim.gain.value = 0.8;
    comp.connect(master).connect(limit).connect(trim).connect(audio.destination);
    // reverb: 3 s of decaying, darkening noise
    const len = Math.round(audio.sampleRate * 3);
    const ir = audio.createBuffer(2, len, audio.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      let lp = 0;
      for (let k = 0; k < len; k++) {
        const t = k / audio.sampleRate;
        lp += (Math.random() * 2 - 1 - lp) * (0.25 * Math.exp(-t * 1.2) + 0.02);
        d[k] = lp * Math.exp(-t * 1.9) * (t < 0.06 ? t / 0.06 : 1);
      }
    }
    const verb = audio.createConvolver();
    verb.buffer = ir;
    const wet = audio.createGain();
    wet.gain.value = 0.55;
    verb.connect(wet).connect(comp);
    boomBus = { dry: comp, verb };
    return boomBus;
  }

  function boom(delay, power, dist, x, z) {
    if (!settings.sound || !audio || audio.state !== 'running') return;
    const bus = getBoomBus();
    const t0 = audio.currentTime + delay;
    // overlapping booms: each extra one in a burst is quieter, so barrages don't pile up
    lastBooms = lastBooms.filter((t) => Math.abs(t - t0) < 0.25);
    const crowd = 1 / (1 + lastBooms.length * 0.6);
    lastBooms.push(t0);
    const vol = Math.min(0.75, (power * 24) / (dist + 25)) * crowd * 0.5;
    const slow = 1 / Math.max(settings.timeScale, 0.25);
    const pitch = (0.85 + Math.random() * 0.3) / slow;      // every boom a little different
    const near = Math.max(0, 1 - dist / 140);                  // close blasts keep some bite
    // heard from its side of the screen (less so up close, where it surrounds you)
    const pan = audio.createStereoPanner();
    const side = ((x - camPos[0]) * camRight[0] + (z - camPos[2]) * camRight[2]) / Math.max(dist, 1);
    pan.pan.value = Math.max(-0.75, Math.min(0.75, side * 0.75 * Math.min(1, dist / 40))) || 0;
    pan.connect(bus.dry);
    const out = (node, g, send) => {
      node.connect(g); g.connect(pan);
      const s2 = audio.createGain(); s2.gain.value = send; g.connect(s2).connect(bus.verb);
    };
    const env = (g, peak, att, dec) => {
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + att);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dec);
    };
    const noise = (rate) => {
      const src = audio.createBufferSource();
      src.buffer = noiseBuffer;
      src.playbackRate.value = rate;
      return src;
    };
    const off = Math.random() * 2;

    // 1. Deep round thump (the part you feel)
    const sub = audio.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(58 * pitch, t0);
    sub.frequency.exponentialRampToValueAtTime(30 * pitch, t0 + 0.7 * slow);
    const sg = audio.createGain(); env(sg, vol * (REC.blast1 ? 0.6 : 1), 0.025, 1.1 * slow);
    out(sub, sg, 0.1);
    sub.start(t0); sub.stop(t0 + 1.2 * slow);

    // RECORDED BLAST, in layers as in big games: crack + body + low roll + debris, each picked at random;
    // far away they give way to a dull boom that rolls across the land
    const pick = (group, names) => {
      let ok = names.filter((n) => REC[n]);
      if (ok.length > 1) ok = ok.filter((n) => n !== lastPick[group]);   // never the same take twice running
      return ok.length ? (lastPick[group] = ok[Math.floor(Math.random() * ok.length)]) : null;
    };
    const rate = pitch * (1 - Math.min(0.12, dist / 1500));
    const air = Math.max(500, 18000 * Math.exp(-dist / 110));        // the air swallows the highs
    const layer = (name, gain, { hp = 0, lp = air, send = 0.2, at = 0, from = 0, len = 0, r = rate } = {}) => {
      if (!name || gain < 0.004) return;
      const [on, norm] = MIX[name], src = audio.createBufferSource();
      src.buffer = REC[name]; src.playbackRate.value = r;
      const f = audio.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; f.Q.value = 0.5;
      let node = src;
      if (hp) { const h = audio.createBiquadFilter(); h.type = 'highpass'; h.frequency.value = hp; h.Q.value = 0.5; src.connect(h); node = h; }
      node.connect(f);
      const g = audio.createGain(), t1 = t0 + at * slow, v = gain * norm;
      if (from) { g.gain.setValueAtTime(0.0001, t1); g.gain.linearRampToValueAtTime(v, t1 + 0.25 * slow); } else g.gain.value = v;
      if (len) { g.gain.setValueAtTime(v, t1 + len * 0.4 * slow); g.gain.linearRampToValueAtTime(0.0001, t1 + len * slow); }
      out(f, g, send);
      src.start(t1, on + from);
      if (len) src.stop(t1 + len * slow);
    };
    const big = power > 0.9, small = power < 0.5, busy = lastBooms.length > 3;
    const farK = Math.min(1, Math.max(0, (dist - 90) / 160)), nearK = 1 - farK;
    const body = pick('body', small ? ['boom3', 'boom4', 'boom5'] : ['blast1', 'blast2', 'blast3', 'blast4', 'blast5', 'boom3']);
    if (body) {
      layer(body, vol * 1.7 * (1 - 0.6 * farK), { send: 0.2 + farK * 0.4 });
      if (!busy) {
        layer(pick('crack', ['crack1', 'crack2', 'tnt']), vol * 0.9 * near * near, { hp: 700, send: 0.12, len: 0.5, r: rate * 1.05 });
        if (!small) layer('tnt', vol * 1.1 * near, { hp: 350, at: 0.35, from: 0.5, len: 6, send: 0.3 });     // stones raining down
        if (big) layer(pick('huge', ['huge1', 'huge2']), vol * 1.1 * nearK, { lp: Math.min(air, 900), at: 0.04, send: 0.35 });
        layer(pick('far', ['far1', 'far2']), vol * 1.5 * farK, { lp: Math.min(air, 1200), send: 0.6 });
      }
      // a close blast drowns out the engine and the tires for a moment
      if (audio.gameOut && near > 0.4 && !small) {
        const q = audio.gameOut.gain, low = 1 - 0.8 * near * Math.min(1, power);
        q.cancelScheduledValues(t0); q.setTargetAtTime(low, t0, 0.02); q.setTargetAtTime(1, t0 + 0.35 * slow, 0.5 * slow);
      }
      return;
    }

    // (fallback while recordings load) 2. Punch: a short body tone an octave up
    const pu = audio.createOscillator();
    pu.type = 'triangle';
    pu.frequency.setValueAtTime(120 * pitch, t0);
    pu.frequency.exponentialRampToValueAtTime(45 * pitch, t0 + 0.25 * slow);
    const pg = audio.createGain(); env(pg, vol * 0.35, 0.008, 0.35 * slow);
    out(pu, pg, 0.15);
    pu.start(t0); pu.stop(t0 + 0.4 * slow);

    // 3. Warm body: low-passed noise, darker with distance
    const thud = noise(pitch);
    const bl = audio.createBiquadFilter();
    bl.type = 'lowpass'; bl.Q.value = 0.6;
    bl.frequency.setValueAtTime(Math.max(220, 1100 - dist * 4) * pitch, t0);
    bl.frequency.exponentialRampToValueAtTime(70, t0 + 1.8 * slow);
    const bg = audio.createGain(); env(bg, vol * 0.9, 0.03, 2.4 * slow);
    thud.connect(bl); out(bl, bg, 0.45);
    thud.start(t0, off); thud.stop(t0 + 2.6 * slow);

    // 4. A soft crack up close only (short, band-limited, never harsh)
    if (near > 0.05) {
      const cr = noise(1);
      const bp = audio.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 1400 * pitch; bp.Q.value = 0.8;
      const cg = audio.createGain(); env(cg, vol * 0.22 * near, 0.004, 0.09 * slow);
      cr.connect(bp); out(bp, cg, 0.3);
      cr.start(t0, off + 1); cr.stop(t0 + 0.12 * slow);
    }

    // 5. Rolling tail: low rumble that swells and rolls away like distant thunder
    const tail = noise(0.6 * pitch);
    const tl = audio.createBiquadFilter();
    tl.type = 'lowpass'; tl.frequency.value = 150; tl.Q.value = 0.5;
    const tg = audio.createGain();
    const tp = vol * 0.55, ts = t0 + 0.12 * slow;
    tg.gain.setValueAtTime(0.0001, t0);
    tg.gain.linearRampToValueAtTime(tp, ts + 0.35 * slow);
    tg.gain.exponentialRampToValueAtTime(0.0001, ts + (3.2 + power) * slow);
    const lfo = audio.createOscillator(); lfo.frequency.value = 2.2 + Math.random() * 2;
    const lg = audio.createGain(); lg.gain.value = tp * 0.35;
    lfo.connect(lg).connect(tg.gain);
    tail.connect(tl); out(tl, tg, 0.6);
    tail.start(t0, off + 0.5); tail.stop(ts + (3.4 + power) * slow);
    lfo.start(t0); lfo.stop(ts + (3.4 + power) * slow);
  }

  // ---------------------------------------------------------------------------
  // Per-frame CPU update + uniforms
  // ---------------------------------------------------------------------------
  function updateScene(dt) {
    simTime += dt;

    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i].t <= simTime) {
        const e = events[i];
        events.splice(i, 1);
        e.fn();
      }
    }

    for (let i = lights.length - 1; i >= 0; i--) {
      const l = lights[i];
      l.t += dt;
      l.intensity = l.i0 * (3 * Math.exp(-l.t * 14) + Math.exp(-l.t * l.cool * 1.3));
      l.py = l.y + Math.min(l.t * l.rise, l.maxRise);
      if (l.intensity < l.i0 * 0.01) lights.splice(i, 1);
    }

    for (const s of scorches) s[3] = Math.max(0.35, s[3] - dt * 0.004);

    // Craters burst open: most of the way in the first frames, then they settle. Timed in real seconds, so slow
    // motion doesn't drag it out (at most 8 at once, the rest wait their turn)
    const FORM = 0.16, nowC = performance.now();
    const stepC = Math.min(1 / 30, (nowC - (craters.last || nowC)) / 1000 || 1 / 60);
    craters.last = nowC;
    craterU.fill(0);
    let nc = 0;
    if (dt > 0) {
      for (const c of craters.filter(diggable).slice(0, 8)) {
        c.age = Math.min(1, (c.age || 0) + stepC / FORM);
        craterU.set([c.x, c.z, c.radius, c.height * (1 - Math.pow(1 - c.age, 2.5))], 4 + nc * 4);
        craterU.set([c.bowl, c.slope, c.twist, c.curl], 36 + nc * 4);
        craterU.set([c.dir[0], c.dir[1], c.soft], 68 + nc * 4);
        nc++;
      }
      for (let k = craters.length - 1; k >= 0; k--) if (craters[k].age >= 1) craters.splice(k, 1);
    }
    craterU[0] = nc;
    if (nc > 0) craterDirty = true;
    device.queue.writeBuffer(craterBuf, 0, craterU);

    for (const e of emitters) e.age += dt;
    stepFires(dt);
    while (emitters.length && emitters[0].age > 0.6) emitters.shift();
  }

  const CARRY_PERIOD = 1.6, carryPhase = { p: 0.25, w: 0.5 };
  // Blast waves: very fast at first (Sedov-Taylor, R ~ t^2/5), then steady, fading as they spread. Real ones
  // travel at 343 m/s and are gone in a few frames: these are slowed down to be seen.
  const SHOCK_SPEED = 95, SHOCK_LIFE = 0.85;   // m/s, seconds the ring is visible
  const SWAY_LIFE = 3.2;   // seconds until the grass it flattened has settled again
  const shocks = [];
  function addShock(x, y, z, power, blast) {
    if (game && game.blastRocks) game.blastRocks(x, y, z, Math.cbrt(power) * (0.6 + 0.8 * Math.min(1.7, blast / 30)));
    if (power < 0.5) return;   // bomblets and fuel splashes: too small
    shocks.push({ x, y, z, size: Math.cbrt(power), k: Math.min(1.7, blast / 30), t: 0 });
    if (shocks.length > 4) shocks.shift();
    layGrass(x, y, z, shocks[shocks.length - 1]);
  }
  const frontRadius = (size, t) => 7 * size * Math.pow(Math.min(t / 0.05, 1), 0.4) + SHOCK_SPEED * Math.max(0, t - 0.05);
  // The grass a blast lays down stays down. When the list is full, the blast farthest from the view is forgotten
  const laid = [];
  function layGrass(x, y, z, s) {
    const up = Math.max(0, y - cpuHeightAt(x, z) - 3);
    const g = Math.min(2.2, s.size * (0.6 + 0.8 * s.k)) / (1 + up / 12);     // a blast high up presses less
    if (g < 0.25) return;
    laid.push({ x, z, g, size: s.size, t: 0 });
    if (laid.length <= LAID_MAX) return;
    let far = 0, fd = -1;
    laid.forEach((l, i) => { const d = Math.hypot(l.x - camPos[0], l.z - camPos[2]); if (d > fd) { fd = d; far = i; } });
    laid.splice(far, 1);
  }
  const carPath = [], lastPath = new Map();
  function stepLaid(dt) {
    let n = 0;
    for (const l of laid) {
      l.t += dt;
      if (Math.hypot(l.x - camPos[0], l.z - camPos[2]) > 75 + 86) continue;    // no blade drawn there
      laidU.set([l.x, l.z, frontRadius(l.size, l.t), l.g], 4 + 4 * n++);
    }
    laidU[0] = n;
    // where the cars drive through the grass: the flowers there lose their petals
    for (const p of carPath) p.t += dt;
    const cars = game && game.plumeCars ? game.plumeCars() : [];
    for (const c of cars) {
      const sp = Math.hypot(c.vel[0], c.vel[2]), q = lastPath.get(c);
      if (sp < 0.8 || c.pos[1] - cpuHeightAt(c.pos[0], c.pos[2]) > 1.2 || (q && Math.hypot(c.pos[0] - q[0], c.pos[2] - q[1]) < 1.1)) continue;
      lastPath.set(c, [c.pos[0], c.pos[2]]);
      // (at the front bumper, so the petals go before the wheels crush the flower)
      carPath.push({ x: c.pos[0] + c.vel[0] / sp * 1.4, z: c.pos[2] + c.vel[2] / sp * 1.4, t: 0, w: Math.atan2(c.vel[2], c.vel[0]) + 8 * Math.max(2, Math.min(9, Math.round(sp / 2.5))) });
      if (carPath.length > PATH_MAX) carPath.shift();
    }
    laidU[1] = carPath.length;
    carPath.forEach((p, i) => laidU.set([p.x, p.z, p.t, p.w], PATH_AT + 8 + i * 4));
    if (cars[0]) {
      const c = cars[0].pos;
      laidU.copyWithin(PATH_AT + 4, PATH_AT, PATH_AT + 3);
      laidU.set([c[0], c[1], c[2], game.countPetals() && dt > 0 ? 1 : 0], PATH_AT);
      laidU[PATH_AT + 7] = dt;
    }
    device.queue.writeBuffer(laidBuf, 0, laidU, 0, PATH_AT + 8 + carPath.length * 4);
  }
  function stepShocks(dt) {
    stepLaid(dt);
    for (const s of shocks) s.t += dt;
    while (shocks.length && shocks[0].t > SWAY_LIFE) shocks.shift();
    for (let i = 0; i < 4; i++) {
      const s = shocks[i], o = 256 + i * 4;
      if (!s) { uniforms.fill(0, o, o + 4); uniforms[272 + i] = 0; uniforms[280 + i] = 0; continue; }
      const R = frontRadius(s.size, s.t);
      s.R = R;
      uniforms[o] = s.x; uniforms[o + 1] = s.y; uniforms[o + 2] = s.z; uniforms[o + 3] = R;
      uniforms[272 + i] = 2.0 * s.size * s.k * 20 / (20 + R) * Math.max(0, 1 - s.t / SHOCK_LIFE);
      uniforms[280 + i] = s.size * (0.6 + 0.8 * s.k) * Math.min(1, (SWAY_LIFE - s.t) * 2);
    }
  }

  function writeUniforms(dt) {
    const u = uniforms;
    stepShocks(dt);
    stepJets(dt);
    stepPlumes(dt);
    stepPuffs(dt);
    u.set(viewProj, 0);
    u.set(invViewProj, 16);
    u.set(camPos, 32); u[35] = simTime;
    u.set(camRight, 36); u[39] = dt;
    u.set(camUp, 40); u[43] = 9.81;
    u[44] = settings.wind; u[45] = 0; u[46] = settings.wind * 0.3;

    const active = lights.slice().sort((a, b) => b.intensity - a.intensity).slice(0, 8);
    u[47] = active.length;
    // Eye adaptation: right next to a fireball the scene is lit many times brighter than by the sun;
    // stop down quickly (and recover over ~1 s) so it doesn't turn into a white screen
    let E = 0;
    for (const l of active) { const dx = l.x - camPos[0], dy = l.py - camPos[1], dz = l.z - camPos[2]; E += l.intensity / (dx * dx + dy * dy + dz * dz + 9); }
    const adaptT = 1 / (1 + Math.max(0, E - 3) / 6);   // only a really close fireball changes anything
    const ad = adaptT < (writeUniforms.adapt ?? 1) ? 1 - Math.exp(-dt * 8) : 1 - Math.exp(-dt * 1.4);
    writeUniforms.adapt = (writeUniforms.adapt ?? 1) + (adaptT - (writeUniforms.adapt ?? 1)) * (dt > 0 ? ad : 1);
    if (!isFinite(writeUniforms.adapt)) writeUniforms.adapt = 1;
    window.__adaptDbg = writeUniforms.adapt;
    // day <-> night: a sunset or sunrise of NIGHT_SHIFT seconds of real time, slow motion included
    const skyDt = dt > 0 ? Math.min((performance.now() - (window.SKY.last || performance.now())) / 1000, 0.1) : 0;
    { const S = window.SKY, step = skyDt / NIGHT_SHIFT; S.last = performance.now(); S.nightK += Math.max(-step, Math.min(step, S.nightTarget - S.nightK)); }
    // the clouds take after the region around the car, and morph when it changes
    if (game && (writeUniforms.sky = (writeUniforms.sky || 0) + 1) % 30 === 1) window.SKY.morph.want = game.skyRegion();
    u.set(window.SKY.stepClouds(skyDt), CLOUD_AT);
    const lit = window.SKY.lit();
    u.set([...lit.sun, lit.k], 236); u.set([...lit.sunCol, lit.cover], 240); u.set([...lit.ambient, 0], 244); u.set([...lit.horizon, 0], 248); u.set([...lit.zenith, 0], 252);
    u[48] = settings.exposure * writeUniforms.adapt * (1 + 1.1 * lit.k); u[49] = settings.bloom; u[50] = 0; u[51] = scorches.length;
    active.forEach((l, i) => {
      const o = 52 + i * 4;
      u[o] = l.x; u[o + 1] = l.py; u[o + 2] = l.z; u[o + 3] = l.intensity;
    });
    scorches.forEach((s, i) => u.set(s, 84 + i * 4));
    const q = fluidQ();
    u[148] = DOMAIN.min[0]; u[149] = DOMAIN.min[1]; u[150] = DOMAIN.min[2]; u[151] = sim.cs;
    u[152] = sim.nx * sim.cs; u[153] = sim.ny * sim.cs; u[154] = sim.nz * sim.cs; u[155] = fluidSched.used ? q.steps : 0;
    u[156] = sim.nx; u[157] = sim.ny; u[158] = sim.nz; u[159] = q.stepScale;
    if (game) game.fillUniforms(u); else u.fill(0, 160, 204);
    u[198] = meshCenter[0]; u[199] = meshCenter[1];
    device.queue.writeBuffer(uniformBuf, 0, u);

    // Fluid scheduling: full rate while something feeds it, then every 2nd / 3rd frame as the smoke calms
    const feeding = emitters.length > 0 || trailCount > 0;
    if (feeding) { fluidSched.used = true; fluidSched.calm = 0; } else fluidSched.calm += dt;
    fluidSched.acc += Math.min(dt, 1 / 30);
    const every = fluidSched.calm < 2.5 ? 1 : fluidSched.calm < 20 ? 2 : 3;
    fluidSched.run = fluidSched.used && (++fluidSched.frame % every === 0 || feeding);
    // even count: the Jacobi ping-pong must end in P0, which the projection reads
    fluidSched.iters = 2 * Math.ceil(fluidQ().jacobi * (fluidSched.calm < 6 ? 0.7 : 0.4) / 2);
    const su = simU;
    su[0] = sim.nx; su[1] = sim.ny; su[2] = sim.nz; su[3] = Math.min(fluidSched.acc, 1 / 12);
    if (fluidSched.run) fluidSched.acc = 0;
    // carried noise: each set restarts when its weight is zero (A at phase 0, B at phase 0.5)
    su[85] = su[86] = 0;
    if (fluidSched.run) {
      const p0 = carryPhase.p, p1 = p0 + su[3] / CARRY_PERIOD;
      if (p0 < 0.5 && p1 >= 0.5) su[86] = 1;
      if (p1 >= 1) su[85] = 1;
      carryPhase.p = p1 % 1;
      carryPhase.w = 1 - Math.abs(2 * carryPhase.p - 1);
    }
    u[276] = carryPhase.w; u[277] = settings.algo; su[87] = settings.algo;
    device.queue.writeBuffer(uniformBuf, 276 * 4, u, 276, 2);
    su[4] = sim.cs; su[5] = simTime; su[6] = 5.0; su[7] = 0.7;
    su[8] = settings.turbulence; su[9] = 0.3; su[10] = 0.01; su[11] = 0.06;
    su[12] = settings.wind; su[13] = 0; su[14] = settings.wind * 0.3; su[15] = emitters.length;
    su[16] = DOMAIN.min[0]; su[17] = DOMAIN.min[1]; su[18] = DOMAIN.min[2]; su[19] = 3.5;
    su.fill(0, 20);
    emitters.forEach((e, i) => {
      if (i >= 8) return;   // the solver reads 8
      const o = 20 + i * 8;
      su[o] = e.x; su[o + 1] = e.y; su[o + 2] = e.z; su[o + 3] = e.radius;
      su[o + 4] = e.age; su[o + 5] = e.fuel; su[o + 6] = e.soot; su[o + 7] = e.blast;
      const x = 216 + i * 4;
      su[x] = e.heat ?? 1; su[x + 1] = e.dirt ?? 0; su[x + 2] = e.stretch ?? 1; su[x + 3] = e.ring ?? 1;
    });
    // car as a moving obstacle in the smoke
    const cf = game && game.carFluid ? game.carFluid() : null;
    if (cf) {
      su[248] = cf.pos[0]; su[249] = cf.pos[1]; su[250] = cf.pos[2]; su[251] = 1;
      su[252] = cf.vel[0]; su[253] = cf.vel[1]; su[254] = cf.vel[2];
      su[256] = cf.fwd[0]; su[257] = cf.fwd[1];
    }
    // animals as small obstacles
    const pf = game && game.petsFluid ? game.petsFluid() : null;
    if (pf) pf.slice(0, 8).forEach((a, i) => {
      const o = 260 + i * 8;
      su[o] = a.pos[0]; su[o + 1] = a.pos[1]; su[o + 2] = a.pos[2]; su[o + 3] = a.r;
      su[o + 4] = a.vel[0]; su[o + 5] = a.vel[1]; su[o + 6] = a.vel[2]; su[o + 7] = 1;
    });
    su[84] = trailCount;
    su.set(trailSegs.subarray(0, trailCount * 8), 88);
    trailCount = 0;
    device.queue.writeBuffer(simBuf, 0, su);
  }

  // ---------------------------------------------------------------------------
  // Frame
  // ---------------------------------------------------------------------------
  // ---- Optional GPU profiler (?profile): per-pass timestamps, averaged into window.__gpuProf (ms)
  const prof = { labels: [], n: 0, pending: false, avg: {} };
  if (PROFILE) {
    prof.qs = device.createQuerySet({ type: 'timestamp', count: 64 });
    prof.resolve = device.createBuffer({ size: 64 * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    prof.read = device.createBuffer({ size: 64 * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    window.__gpuProf = prof.avg;
  }
  function tw(label) {
    if (!PROFILE || prof.pending || prof.n >= 32) return undefined;
    const i = prof.n++;
    prof.labels[i] = label;
    return { querySet: prof.qs, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 };
  }

  // Benchmark hook (debug): GPU throughput with selected passes skipped
  const SKIP = {};
  // A/B: median of interleaved runs, base vs each variant (ms per frame)
  window.__ab = async (variants, frames = 90, reps = 5) => {
    const r = { base: [] }; for (const k in variants) r[k] = [];
    for (let i = 0; i < reps; i++) {
      r.base.push(await window.__bench(frames));
      for (const k in variants) r[k].push(await window.__bench(frames, variants[k]));
    }
    const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
    const o = {}; for (const k in r) o[k] = med(r[k]); return o;
  };
  window.__bench = async (frames = 60, skip = {}, scale = 1) => {
    Object.assign(SKIP, skip);
    await device.queue.onSubmittedWorkDone();
    const t0 = performance.now();
    for (let i = 0; i < frames; i++) renderFrame(1 / 60);
    await device.queue.onSubmittedWorkDone();
    const ms = (performance.now() - t0) / frames;
    for (const k in skip) delete SKIP[k];
    return +ms.toFixed(2);
  };

  const fluidSched = { used: false, calm: 1e9, acc: 0, frame: 0, run: false, iters: 20 };
  // Smoke-gone check: every ~0.8 s once nothing feeds the smoke, read back the low-res field; when it's
  // all but empty, the fluid sim and the volume ray-march stop entirely until the next explosion.
  const emptyCheck = { buf: null, pending: false, next: 0, quiet: 0 };
  window.__fluidSched = fluidSched;
  const half2f = (h) => { const e = (h >> 10) & 31, m = h & 1023, sg = h >> 15 ? -1 : 1;
    return e === 0 ? sg * m * 5.96e-8 : e === 31 ? 0 : sg * (1 + m / 1024) * 2 ** (e - 15); };
  function scheduleEmptyCheck(enc, now) {
    if (!fluidSched.used || emptyCheck.pending || fluidSched.calm < 3 || now < emptyCheck.next) return false;
    const [lx, ly, lz] = sim.lowDims, row = Math.ceil(lx * 8 / 256) * 256;
    const size = row * ly * lz;
    if (!emptyCheck.buf || emptyCheck.buf.size !== size) {
      if (emptyCheck.buf) emptyCheck.buf.destroy();
      emptyCheck.buf = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
    enc.copyTextureToBuffer({ texture: sim.LOW }, { buffer: emptyCheck.buf, bytesPerRow: row, rowsPerImage: ly }, [lx, ly, lz]);
    emptyCheck.pending = true; emptyCheck.next = now + 800; emptyCheck.row = row;
    return true;
  }
  function readEmptyCheck() {
    const b = emptyCheck.buf, simRef = sim;
    b.mapAsync(GPUMapMode.READ).then(() => {
      const u16 = new Uint16Array(b.getMappedRange());
      const [lx, ly, lz] = simRef.lowDims, rowH = emptyCheck.row / 2;
      let mx = 0;
      for (let z = 0; z < lz; z++) for (let y = 0; y < ly; y++) {
        const o = (z * ly + y) * rowH;
        for (let x = 0; x < lx; x++) { const d = half2f(u16[o + x * 4]), t = half2f(u16[o + x * 4 + 1]); if (d > mx) mx = d; if (t * 0.1 > mx) mx = t * 0.1; }
      }
      b.unmap();
      emptyCheck.pending = false;
      if (simRef !== sim) return;
      emptyCheck.quiet = mx < 0.0015 ? emptyCheck.quiet + 1 : 0;
      if (emptyCheck.quiet >= 2 && fluidSched.calm > 3 && !emitters.length) { fluidSched.used = false; emptyCheck.quiet = 0; }
    }).catch(() => { emptyCheck.pending = false; });
  }
  // Keep GPU time under ~14 ms (60 fps with margin); climb back to full sharpness when there's headroom
  function adaptResolution(now) {
    if (window.__noDynRes || !dyn.ema || now - dyn.lastChange < 350) return;
    // Budget follows the display: ~7 ms on a 120 Hz ProMotion screen, ~14 ms at 60 Hz
    const vsync = dyn.vsync || 16.7;
    const budget = vsync * 0.85;
    let next = dyn.scale;
    // Lower resolution before frames get dropped: as soon as the GPU runs over budget
    // Step down early (GPU near the budget, before any frame is missed) and in small steps, so the
    // change is barely visible; step up slowly once there's been clear headroom for a while
    if (dyn.ema > budget && dyn.scale > 0.55) {
      next = Math.max(0.55, dyn.scale * Math.max(0.85, Math.sqrt(budget * 0.88 / dyn.ema)));
      dyn.goodFor = 0;
    } else if (dyn.ema < budget * 0.6 && dyn.scale < 1.2) {
      // plenty of headroom for a while: sharpen (up to 1.2x the preset, e.g. 1.5x on Retina)
      dyn.goodFor += now - (dyn.lastCheck || now);
      if (dyn.goodFor > 2500) next = Math.min(1.2, dyn.scale + 0.05);
    } else dyn.goodFor = 0;
    dyn.lastCheck = now;
    next = Math.round(next * 20) / 20;
    if (next !== dyn.scale) {
      dyn.scale = next;
      dyn.lastChange = now;
      dyn.goodFor = 0;
      dyn.ema = 0;
      createTargets();
    }
  }

  function renderFrame(dt) {
    flushSpawns();
    writeUniforms(dt);
    const [partA, partB] = liveParticles();
    partClock += dt;

    const sunNow = window.SKY.lit().sun, carNow = game && game.carFluid(), sunAt = carNow ? carNow.pos : camPos;
    const draws = game ? game.instances().slice(0, MAX_INST) : [];
    draws.forEach((d, i) => {
      instData.set(d.m, i * 24);
      instData.set(d.color, i * 24 + 16);
      instData.set(d.emit, i * 24 + 20);
    });
    if (draws.length) device.queue.writeBuffer(instBuf, 0, instData, 0, draws.length * 24);
    // consecutive draws of the same mesh go out as one instanced call
    const drawMeshes = (pass) => {
      pass.setVertexBuffer(0, meshVB);
      pass.setIndexBuffer(meshIB, 'uint32');
      for (let i = 0; i < draws.length;) {
        const d = draws[i], r = meshes.ranges[d.key];
        let j = i + 1;
        while (j < draws.length && draws[j].key === d.key && !draws[j].glow && !d.glow) j++;
        if (r && !d.glow) pass.drawIndexed(r.count, j - i, r.first, r.base, i);
        i = j;
      }
    };

    const enc = device.createCommandEncoder();

    if (PROFILE && !prof.pending) prof.n = 0;
    let cp = enc.beginComputePass({ timestampWrites: tw('terrain+particles sim') });
    if (craterU[0] > 0) {
      cp.setPipeline(craterPipeline);
      cp.setBindGroup(0, craterBG);
      cp.dispatchWorkgroups(HM_N / 16, HM_N / 16);
    }
    stepShade(cp, sunNow, sunAt);
    sunView(sunNow, sunAt, draws);
    stampPrints(cp);
    stepWaves(cp, dt);
    if (!SKIP.grass && grassBuildBG) {
      device.queue.writeBuffer(grassArgs, 0, grassArgsInit);
      device.queue.writeBuffer(grassArgs, 32, flowerArgsInit);
      cp.setPipeline(grassQ.pipe);
      cp.setBindGroup(0, grassBuildBG);
      cp.dispatchWorkgroups(grassQ.n / 16, grassQ.n / 16);
    }
    if (rutCount > 0) {
      rutU[0] = rutCount;
      device.queue.writeBuffer(rutBuf, 0, rutU);
      cp.setPipeline(rutPipeline);
      cp.setBindGroup(0, rutBG);
      cp.dispatchWorkgroups(HM_N / 16, HM_N / 16);
      rutCount = 0;
    }
    if (!SKIP.particles && partB) {
      cp.setPipeline(simPipeline);
      cp.setBindGroup(0, simBG);
      cp.dispatchWorkgroups(partB);
    }

    cp.end();
    cp = enc.beginComputePass({ timestampWrites: tw('fluid sim') });
    // Fluid step
    const gx = Math.ceil(sim.nx / 4), gy = Math.ceil(sim.ny / 4), gz = Math.ceil(sim.nz / 4);
    const run = (pass, bg) => { cp.setPipeline(pass.pipeline); cp.setBindGroup(0, bg); cp.dispatchWorkgroups(gx, gy, gz); };
    if (!SKIP.fluid && fluidSched.run) {
    run(P_.curl, sim.bg.curl);
    run(P_.forces, sim.bg.forces);
    run(P_.advect, sim.bg.advect);
    const sharp = using(A.sharp);
    if (sharp) run(P_.correctVel, sim.bg.correctVel);
    run(P_.div, sharp ? sim.bg.divSharp : sim.bg.div);
    const iters = fluidSched.iters;
    for (let i = 0; i < iters; i++) run(P_.jacobi, i % 2 === 0 ? sim.bg.jacA : sim.bg.jacB);
    run(P_.project, sharp ? sim.bg.projectSharp : sim.bg.project);
    if (sharp) run(P_.advect, sim.bg.hatS);
    run(P_.scalars, sim.bg.scalars);
    }
    cp.end();
    if (fluidSched.run && !SKIP.fluid) {
    enc.copyTextureToTexture({ texture: sim.S2 }, { texture: sim.S }, [sim.nx, sim.ny, sim.nz]);
    const cp2 = enc.beginComputePass({ timestampWrites: tw('fluid lowres') });
    cp2.setPipeline(P_.lowres.pipeline);
    cp2.setBindGroup(0, sim.bg.lowres);
    const lowGroups = sim.lowDims.map((n) => Math.ceil(n / 4));
    cp2.dispatchWorkgroups(...lowGroups);
    if (using(A.detail)) {
      cp2.setPipeline(P_.carry.pipeline);
      cp2.setBindGroup(0, sim.bg.carry);
      cp2.dispatchWorkgroups(...lowGroups);
    }
    if (using(A.light)) {
      cp2.setPipeline(P_.radiance.pipeline);
      for (let i = 0; i < 6; i++) {   // even count: ends in RAD, which the volume reads and the next frame continues from
        cp2.setBindGroup(0, i % 2 ? sim.bg.radB : sim.bg.radA);
        cp2.dispatchWorkgroups(...lowGroups);
      }
    }
    cp2.end();
    if (using(A.detail)) {
      enc.copyTextureToTexture({ texture: sim.CA2 }, { texture: sim.CA }, sim.lowDims);
      enc.copyTextureToTexture({ texture: sim.CB2 }, { texture: sim.CB }, sim.lowDims);
    }
    }

    const sp = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: objDepthView, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
      timestampWrites: tw('sun shadows') });
    if (draws.length) { sp.setPipeline(casterPipeline); casterBG.forEach((b, i) => sp.setBindGroup(i, b)); drawMeshes(sp); }
    sp.end();

    const main = enc.beginRenderPass({
      colorAttachments: [{ view: targets.hdrView, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
      depthStencilAttachment: { view: targets.depthView, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
      timestampWrites: tw('sky+terrain+meshes'),
    });
    main.setPipeline(skyPipeline);
    main.setBindGroup(0, skyBG);
    main.draw(3);
    if (!SKIP.terrain) {
      main.setPipeline(terrainPipeline);
      main.setBindGroup(0, terrainBG);
      main.setBindGroup(1, terrainSunBG);
      main.setIndexBuffer(terrainIB, 'uint32');
      if (window.__noCull) { terrainRuns.length = 0; terrainRuns.push([0, chunkFirst[TCHN * TCHN]]); } else cullTerrain(viewProj);
      for (const [first, count] of terrainRuns) main.drawIndexed(count, 1, first);
      window.__terrainTris = terrainRuns.reduce((a, r) => a + r[1], 0) / 3;
    }
    if (!SKIP.rocks) { rocks.prepare(game ? game.rocks(camPos) : []); rocks.drawShadows(main); }
    if (!SKIP.grass && grassBuildBG) {
      main.setPipeline(grassDrawPipeline);
      main.setBindGroup(0, grassDrawBG);
      main.setBindGroup(1, grassSunBG);
      main.drawIndirect(grassArgs, 0);
      main.setPipeline(flowerPipeline);
      main.setBindGroup(0, flowerBG);
      main.setBindGroup(1, flowerSunBG);
      main.drawIndirect(grassArgs, 32);
    }
    if (skidCount) {
      main.setPipeline(skidPipeline);
      main.setBindGroup(0, skidBG);
      main.setVertexBuffer(0, skidVB);
      main.draw(skidCount * 6);
    }
    if (!SKIP.rocks) rocks.draw(main);
    {
      if (draws.length) {
        main.setPipeline(meshPipeline);
        main.setBindGroup(0, meshBG);
        main.setBindGroup(1, meshSunBG);
        drawMeshes(main);
        if (draws.some((d) => d.glow)) {
          main.setPipeline(glowPipeline);
          main.setBindGroup(0, glowBG);
          draws.forEach((d, i) => {
            const r = meshes.ranges[d.key];
            if (r && d.glow) main.drawIndexed(r.count, 1, r.first, r.base, i);
          });
        }
      }
    }
    main.end();

    // Volumetric ray-march at reduced resolution, then composite over the scene
    const vp = enc.beginRenderPass({
      colorAttachments: [{ view: targets.volView, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
        { view: targets.volFrontView, loadOp: 'clear', storeOp: 'store', clearValue: [60000, 0, 0, 1] }],
      timestampWrites: tw('volume+clouds march'),
    });
    if (!SKIP.volume) {
      vp.setPipeline(volumePipeline);
      vp.setBindGroup(0, sim.volumeBG);
      vp.setBindGroup(1, targets.volDepthBG);
      vp.draw(3);
    }
    vp.end();
    if (!SKIP.volume) {
      const up = enc.beginRenderPass({ colorAttachments: [{ view: targets.hdrView, loadOp: 'load', storeOp: 'store' }] });
      up.setPipeline(volUpPipeline);
      up.setBindGroup(0, targets.volUpBG);
      up.draw(3);
      up.end();
    }

    if (plumeCount && !SKIP.plume) {
      const pl = enc.beginRenderPass({ colorAttachments: [{ view: targets.hdrView, loadOp: 'load', storeOp: 'store' }], timestampWrites: tw('missile plumes') });
      pl.setPipeline(plumePipeline);
      pl.setBindGroup(0, plumeBG);
      pl.setBindGroup(1, targets.plumeBG);
      pl.draw(36, plumeCount);
      pl.end();
    }

    const pp = enc.beginRenderPass({
      colorAttachments: [{ view: targets.hdrView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: targets.depthView, depthLoadOp: 'load', depthStoreOp: 'store' },
      timestampWrites: tw('composite vol + particles'),
    });
    if (!SKIP.particleDraw && partB > partA) {
      pp.setPipeline(particlePipeline);
      pp.setBindGroup(0, particleBG);
      pp.setBindGroup(1, targets.particleVolBG);
      pp.draw(6, (partB - partA) * 256, 0, partA * 256);
    }
    pp.end();

    // Bloom down chain
    for (let i = 0; i < (SKIP.bloom ? 0 : BLOOM_LEVELS); i++) {
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: targets.bloomViews[i], loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
        timestampWrites: tw('bloom down ' + i),
      });
      pass.setPipeline(i === 0 ? downFirstPipeline : downPipeline);
      pass.setBindGroup(0, i === 0 ? targets.hdrBG : targets.bloomBGs[i - 1]);
      pass.draw(3);
      pass.end();
    }
    // Bloom up chain (additive)
    for (let i = SKIP.bloom ? 0 : BLOOM_LEVELS - 1; i > 0; i--) {
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: targets.bloomViews[i - 1], loadOp: 'load', storeOp: 'store' }],
      });
      pass.setPipeline(upPipeline);
      pass.setBindGroup(0, targets.bloomBGs[i]);
      pass.draw(3);
      pass.end();
    }

    const out = enc.beginRenderPass({
      colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
      timestampWrites: tw('final composite'),
    });
    out.setPipeline(compositePipeline);
    out.setBindGroup(0, targets.compositeBG);
    out.draw(3);
    out.end();
    if (game && game.drawGlass) {
      game.drawGlass({ enc, scene: context.getCurrentTexture(), glow: targets.bloomViews[3], exposure: uniforms[48] * 1.5,
        right: camRight, up: camUp, sun: sunNow, sunK: 1 - 0.8 * window.SKY.lit().k });
    }

    const doEmpty = scheduleEmptyCheck(enc, performance.now());
    let readback = false;
    if (craterDirty && !craterReadPending) {
      enc.copyBufferToBuffer(heightBuf, 0, craterStaging, 0, HM_N * HM_N * 4);
      craterDirty = false;
      craterReadPending = true;
      readback = true;
    }
    const petalRead = !petals.pending && game && grassBuildBG && game.countPetals();
    if (petalRead) enc.copyBufferToBuffer(grassArgs, 16, petalBuf, 0, 4);
    let profRead = false;
    if (PROFILE && !prof.pending && prof.n) {
      enc.resolveQuerySet(prof.qs, 0, prof.n * 2, prof.resolve, 0);
      enc.copyBufferToBuffer(prof.resolve, 0, prof.read, 0, prof.n * 16);
      prof.pending = true;
      profRead = true;
    }
    device.queue.submit([enc.finish()]);
    if (doEmpty) readEmptyCheck();
    if (petalRead) {
      petals.pending = true;
      petalBuf.mapAsync(GPUMapMode.READ).then(() => {
        const n = new Uint32Array(petalBuf.getMappedRange())[0];
        petalBuf.unmap();
        if (n > petals.total) game.addPetals(n - petals.total);
        petals.total = n; petals.pending = false;
      }).catch(() => { /* device lost */ });
    }
    if (!dyn.pending) {
      // Time from submit to completion ~ GPU cost of this frame (plus any backlog, which also means "too slow")
      dyn.pending = true;
      const t0 = performance.now();
      device.queue.onSubmittedWorkDone().then(() => {
        const ms = performance.now() - t0;
        dyn.ema = dyn.ema ? dyn.ema * 0.85 + ms * 0.15 : ms;
        dyn.pending = false;
      });
    }
    if (profRead) {
      prof.read.mapAsync(GPUMapMode.READ).then(() => {
        const t = new BigInt64Array(prof.read.getMappedRange().slice(0));
        prof.read.unmap();
        const frame = { TOTAL: 0 };
        for (let i = 0; i < prof.n; i++) {
          const key = prof.labels[i].replace(/ \d+$/, '');
          const ms = Number(t[i * 2 + 1] - t[i * 2]) / 1e6;
          if (!(ms >= 0 && ms < 1000)) continue;
          frame[key] = (frame[key] || 0) + ms;
          frame.TOTAL += ms;
        }
        for (const k in frame) prof.avg[k] = prof.avg[k] === undefined ? frame[k] : prof.avg[k] * 0.9 + frame[k] * 0.1;
        prof.pending = false;
      });
    }
    if (readback) {
      const c = terrain.near.slice();
      craterStaging.mapAsync(GPUMapMode.READ).then(() => {
        cpu.crater.set(new Float32Array(craterStaging.getMappedRange()));
        cpu.craterC = c;
        craterStaging.unmap();
        craterReadPending = false;
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------------
  const drag = { active: false, moved: 0, x: 0, y: 0 };

  canvas.addEventListener('pointerdown', (e) => {
    ensureAudio();
    if (game && game.active) return;
    drag.active = true; drag.moved = 0; drag.x = e.clientX; drag.y = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag.active) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    cam.yaw -= dx * 0.005;
    cam.pitch = clamp(cam.pitch + dy * 0.004, 0.0, 1.45);
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!drag.active || (game && game.active)) { drag.active = false; return; }
    drag.active = false;
    if (drag.moved < 6) {
      const hit = pickGround(e.clientX, e.clientY);
      if (hit && Math.hypot(hit[0], hit[1]) < 400) detonate(hit[0], hit[1]);
    }
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (game && game.active) { game.zoom(e.deltaY); return; }
    cam.dist = clamp(cam.dist * Math.exp(e.deltaY * 0.001), 12, 300);
  }, { passive: false });

  const panel = document.getElementById('panel');
  const presetSel = document.getElementById('preset');
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (e.ctrlKey || e.metaKey) return;   // Ctrl+letter = menu shortcuts (handled below)
    ensureAudio();
    const k = e.key.toLowerCase();
    if (k === 'h') { panel.classList.toggle('hidden'); return; }
    if (k === 'p') {   // toggle explosion particles (works while driving)
      const bp = document.getElementById('boomParticles');
      bp.checked = !bp.checked; bp.dispatchEvent(new Event('change'));
      return;
    }
    if (game && game.active) return; // keys drive the car while playing
    if (k === ' ') { e.preventDefault(); randomDetonation(); }
    else if (k === 'c') chainReaction();
    else if (k === 'x') clearScene();
    else if (k === 'm') setSound(!settings.sound);
    else if (k === 'h') panel.classList.toggle('hidden');
    else if (k >= '0' && k <= '9' && k.length === 1) {
      settings.preset = ['emberBurst', 'fireball', 'highExplosive', 'thermobaric', 'airburst', 'cluster', 'napalm', 'mushroom', 'fuelDepot', 'fireColumn'][+k];
      presetSel.value = settings.preset;
    }
  });

  // Panel bindings
  function bindRange(id, key, fmt) {
    const input = document.getElementById(id);
    const out = document.getElementById(id + 'Val');
    const apply = () => { settings[key] = parseFloat(input.value); out.textContent = fmt(settings[key]); };
    input.addEventListener('input', apply);
    apply();
  }
  bindRange('power', 'power', (v) => v.toFixed(2) + '×');
  bindRange('wind', 'wind', (v) => v + ' m/s');
  bindRange('timeScale', 'timeScale', (v) => v.toFixed(2) + '×');
  bindRange('exposure', 'exposure', (v) => v.toFixed(2));
  bindRange('bloom', 'bloom', (v) => v.toFixed(2));
  bindRange('turbulence', 'turbulence', (v) => v.toFixed(1));

  presetSel.addEventListener('change', () => { settings.preset = presetSel.value; });
  const qualitySel = document.getElementById('quality');
  qualitySel.addEventListener('change', () => { settings.quality = qualitySel.value; createSim(); createTargets(); });
  // Menu icons (inline SVG, drawn with the current text color)
  const ICONS = {
    full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    unfull: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
    car: '<path d="M3 16v-4l2-5h14l2 5v4z"/><path d="M4 12h16"/><path d="M6 16v2M18 16v2"/>',
    cog: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    sound: '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>',
    muted: '<path d="M11 5 6 9H2v6h4l5 4V5z"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/>',
    map: '<path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15"/><path d="M15 6v15"/>',
    sparkles: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/><path d="M5 2l.6 1.4L7 4l-1.4.6L5 6l-.6-1.4L3 4l1.4-.6z"/>',
    shake: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M3 8v8"/><path d="M21 8v8"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    burst: '<path d="M12 2l2 5.5 5-3-2.2 5.3L22 12l-5.2 2.2 2.2 5.3-5-3L12 22l-2-5.5-5 3 2.2-5.3L2 12l5.2-2.2L5 4.5l5 3z"/><circle cx="12" cy="12" r="2.5"/>',
  };
  const setIcon = (el, name) => { el.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + '</svg>'; };
  document.querySelectorAll('[data-icon]').forEach((el) => setIcon(el, el.dataset.icon));

  // Screen shake from explosions: on/off, remembered
  try { settings.shake = localStorage.getItem('boomrun.shake') !== '0'; } catch (e) { settings.shake = true; }
  const shakeBtn = document.getElementById('shakeBtn');
  function setShake(on) {
    settings.shake = on;
    shakeBtn.querySelector('.cap').textContent = on ? 'Shake' : 'No shake';
    shakeBtn.classList.toggle('off', !on);
    shakeBtn.title = 'Screen shake on explosions (Ctrl+K)';
    try { localStorage.setItem('boomrun.shake', on ? '1' : '0'); } catch (e) { /* storage blocked */ }
  }
  setShake(settings.shake);
  shakeBtn.addEventListener('click', (e) => { e.stopPropagation(); setShake(!settings.shake); });
  window.addEventListener('keydown', (e) => { if (e.key.toLowerCase() === 'k' && !e.ctrlKey && !e.metaKey && !e.repeat && !(e.target instanceof HTMLInputElement)) setShake(!settings.shake); });
  // Rival car: on/off, remembered
  try { settings.rival = localStorage.getItem('boomrun.rival') !== '0'; } catch (e) { settings.rival = true; }
  const rivalBtn = document.getElementById('rivalBtn');
  const rivalChk = document.getElementById('rival');
  function setRival(on) {
    settings.rival = on;
    rivalChk.checked = on;
    rivalBtn.querySelector('.cap').textContent = on ? 'Rival car' : 'No rival';
    rivalBtn.classList.toggle('off', !on);
    try { localStorage.setItem('boomrun.rival', on ? '1' : '0'); } catch (e) { /* storage blocked */ }
  }
  setRival(settings.rival);
  rivalChk.addEventListener('change', () => setRival(rivalChk.checked));
  rivalBtn.addEventListener('click', (e) => { e.stopPropagation(); setRival(!settings.rival); });
  // Full screen (Esc leaves it). Not remembered: browsers only allow it on a click or a key press.
  const fullBtn = document.getElementById('fullBtn');
  const rootEl = document.documentElement;
  const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  function toggleFull() {
    const p = isFull() ? (document.exitFullscreen || document.webkitExitFullscreen).call(document)
      : (rootEl.requestFullscreen || rootEl.webkitRequestFullscreen).call(rootEl, { navigationUI: 'hide' });
    if (p && p.catch) p.catch((e) => console.warn('Full screen refused:', e.message));
  }
  const showFull = () => {
    setIcon(fullBtn.querySelector('.ic'), isFull() ? 'unfull' : 'full');
    fullBtn.querySelector('.cap').textContent = isFull() ? 'Exit full screen' : 'Full screen';
  };
  if (!rootEl.requestFullscreen && !rootEl.webkitRequestFullscreen) fullBtn.hidden = true;   // e.g. Safari on iPhone
  else {
    showFull();
    fullBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleFull(); fullBtn.blur(); });
    for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(ev, showFull);
    window.addEventListener('keydown', (e) => { if (e.key.toLowerCase() === 'v' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && !(e.target instanceof HTMLInputElement)) toggleFull(); });
  }
  // Explosion look: a ready-made choice (B goes through them), or any mix with the boxes
  const lookSel = document.getElementById('boomLook');
  const lookBoxes = [...document.querySelectorAll('[data-algo]')];
  for (const k in BOOM_LOOKS) lookSel.add(new Option(BOOM_LOOKS[k].label, k));
  lookSel.add(new Option('Custom mix', 'custom'));
  function setLook(mask, save = true) {      // only a choice made by hand is remembered, or an old default would stick
    settings.algo = mask;
    const k = Object.keys(BOOM_LOOKS).find((n) => BOOM_LOOKS[n].mask === mask) || 'custom';
    lookSel.value = k;
    lookSel.options[lookSel.options.length - 1].disabled = k !== 'custom';
    for (const b of lookBoxes) b.checked = using(A[b.dataset.algo]);
    if (save) try { localStorage.setItem('boomrun.look5', mask); } catch (e) { /* storage blocked */ }
  }
  setLook(settings.algo, false);
  window.__setLook = (k) => setLook(BOOM_LOOKS[k].mask);
  lookSel.addEventListener('change', () => { if (BOOM_LOOKS[lookSel.value]) setLook(BOOM_LOOKS[lookSel.value].mask); });
  for (const b of lookBoxes) b.addEventListener('change', () => setLook(b.checked ? settings.algo | A[b.dataset.algo] : settings.algo & ~A[b.dataset.algo]));
  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'b' || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.target instanceof HTMLInputElement) return;
    const ks = Object.keys(BOOM_LOOKS), i = ks.indexOf(lookSel.value);
    setLook(BOOM_LOOKS[ks[(i + 1) % ks.length]].mask);
  });
  const bqBtn = document.getElementById('boomQBtn');
  function setBoomQuality(q) {
    settings.boomQ = q;
    bqBtn.querySelector('.cap').textContent = BOOMQ[q].label;
    bqBtn.title = 'Explosion quality (Ctrl+G)';
    try { localStorage.setItem('boomrun.boomQ', q); } catch (e) { /* storage blocked */ }
  }
  setBoomQuality(settings.boomQ);
  const cycleBoomQ = () => {
    setBoomQuality(BOOMQ_ORDER[(BOOMQ_ORDER.indexOf(settings.boomQ) + 1) % BOOMQ_ORDER.length]);
    createSim(); createTargets();
  };
  bqBtn.addEventListener('click', (e) => { e.stopPropagation(); cycleBoomQ(); });
  window.addEventListener('keydown', (e) => { if (e.key.toLowerCase() === 'g' && !e.ctrlKey && !e.metaKey && !e.repeat && !(e.target instanceof HTMLInputElement)) cycleBoomQ(); });
  const bpChk = document.getElementById('boomParticles');
  const bpBtn = document.getElementById('particlesBtn');
  function setBoomParticles(on) {
    settings.boomParticles = on;
    bpChk.checked = on;
    bpBtn.classList.toggle('off', !on);
    bpBtn.title = on ? 'Explosion particles: on (Ctrl+P)' : 'Explosion particles: off (Ctrl+P)';
    bpBtn.querySelector('.cap').textContent = on ? 'Particles' : 'No particles';
    try { localStorage.setItem('boomrun.boomParticles', on ? '1' : '0'); } catch (e) { /* storage blocked */ }
  }
  window.setBoomParticles = setBoomParticles;
  setBoomParticles(settings.boomParticles);
  bpChk.addEventListener('change', () => setBoomParticles(bpChk.checked));
  bpBtn.addEventListener('click', (e) => { e.stopPropagation(); setBoomParticles(!settings.boomParticles); });
  const soundChk = document.getElementById('sound');
  const muteBtn = document.getElementById('muteBtn');
  // Sound on/off: remembered across visits; muting suspends all audio (engine, blasts, missiles)
  function setSound(on) {
    settings.sound = on;
    soundChk.checked = on;
    setIcon(muteBtn.querySelector('.ic'), on ? 'sound' : 'muted');
    muteBtn.querySelector('.cap').textContent = on ? 'Sound' : 'Muted';
    muteBtn.classList.toggle('off', !on);
    try { localStorage.setItem('boomrun.muted', on ? '0' : '1'); } catch (e) { /* storage blocked */ }
    if (on) { ensureAudio(); if (audio && audio.state === 'suspended') audio.resume(); }
    else if (audio && audio.state === 'running') audio.suspend();
  }
  setSound(settings.sound);
  soundChk.addEventListener('change', () => setSound(soundChk.checked));
  muteBtn.addEventListener('click', (e) => { e.stopPropagation(); setSound(!settings.sound); });
  // New terrain: reload with a fresh seed (the seed is in the URL, so a world can be shared or revisited)
  const newWorld = () => { const u = new URL(location.href); u.searchParams.set('seed', String(1 + Math.floor(Math.random() * 999999))); location.href = u.toString(); };
  document.getElementById('newWorldBtn').addEventListener('click', (e) => { e.stopPropagation(); newWorld(); });
  window.addEventListener('keydown', (e) => { if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey && !e.repeat && !(e.target instanceof HTMLInputElement)) newWorld(); });
  const nightBtn = document.getElementById('nightBtn');
  const showNight = () => { setIcon(nightBtn.querySelector('.ic'), window.SKY.night ? 'moon' : 'sun'); nightBtn.querySelector('.cap').textContent = window.SKY.night ? 'Night' : 'Day'; };
  showNight();
  // Night mode: the lighting blends live from one to the other (sunset / sunrise, see NIGHT_SHIFT)
  const toggleNight = () => {
    const S = window.SKY;
    S.night = !S.night;
    S.nightTarget = S.night ? 1 : 0;
    try { localStorage.setItem('boomrun.night', S.night ? '1' : '0'); } catch (e) { /* storage blocked */ }
    showNight();
  };
  nightBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleNight(); });
  window.addEventListener('keydown', (e) => { if ((e.key === 'l' || e.key === 'L') && !e.ctrlKey && !e.metaKey && !e.repeat && !(e.target instanceof HTMLInputElement)) toggleNight(); });
  // Ctrl + letter: every option in the settings menu
  const ctrlKeys = {
    m: () => setSound(!settings.sound),
    n: () => newWorld(),
    p: () => setBoomParticles(!settings.boomParticles),
    k: () => setShake(!settings.shake),
    i: () => setRival(!settings.rival),
    g: () => cycleBoomQ(),
    l: () => toggleNight(),
  };
  window.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const f = ctrlKeys[e.key.toLowerCase()];
    if (!f) return;
    e.preventDefault(); e.stopPropagation();
    f();
  }, true);
  // Cog: fans the settings out / folds them away
  const fan = document.getElementById('fan'), cog = document.getElementById('cogBtn');
  const setFan = (open) => { fan.classList.toggle('open', open); cog.setAttribute('aria-expanded', String(open)); };
  cog.addEventListener('click', (e) => { e.stopPropagation(); setFan(!fan.classList.contains('open')); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') setFan(false); });
  fan.querySelectorAll('button').forEach((b) => b.addEventListener('pointerdown', (e) => e.stopPropagation()));

  document.getElementById('detonateBtn').addEventListener('click', () => { ensureAudio(); randomDetonation(); });
  document.getElementById('chainBtn').addEventListener('click', () => { ensureAudio(); chainReaction(); });
  document.getElementById('clearBtn').addEventListener('click', clearScene);

  window.addEventListener('resize', createTargets);
  window.addEventListener('orientationchange', () => setTimeout(createTargets, 300));

  // ---------------------------------------------------------------------------
  // Main loop
  // ---------------------------------------------------------------------------
  const statsEl = document.getElementById('stats');
  let last = performance.now();
  let fpsAcc = 0, fpsFrames = 0;

  let fadeFrames = 0;
  function frame(now) {
    // after a day/night switch: fade the new scene in once a few frames have rendered
    if (fadeFrames >= 0 && ++fadeFrames > 15) {
      fadeFrames = -1;
      const ov = document.getElementById('fadeOverlay');
      try { sessionStorage.removeItem('boomrun.fadeIn'); } catch (e) { /* storage blocked */ }
      if (ov && ov.classList.contains('on')) { ov.classList.remove('instant'); ov.classList.add('slow'); requestAnimationFrame(() => ov.classList.remove('on')); }
    }
    const realDt = Math.min((now - last) / 1000, 1 / 20);
    last = now;
    const dt = realDt * settings.timeScale * (game.timeScale ? game.timeScale() : 1);   // jump-cam slow motion

    fpsAcc += realDt; fpsFrames++;
    if (fpsAcc >= 0.5) {
      statsEl.textContent = `${Math.round(fpsFrames / fpsAcc)} fps · ${targets.w}×${targets.h} (${Math.round(dyn.scale * 100)}%) · GPU ${dyn.ema.toFixed(1)} ms`;
      fpsAcc = 0; fpsFrames = 0;
    }

    shakeAmp *= Math.exp(-realDt * 5);
    const c0 = performance.now();
    updateScene(dt);
    game.update(dt);
    const c1 = performance.now();

    // Resizing the canvas wipes it, so this has to come before the frame is drawn: done after, the
    // browser showed one empty frame at every resolution step (a flash, mostly at speed)
    adaptResolution(now);

    // Unbounded world: terrain grids, smoke volume and terrain mesh follow the player
    const f = game.focus();
    recenterTerrain(f[0], f[1]);
    reachCraters(f[0], f[1]);
    recenterTracks(f[0], f[1]);
    recenterWaves(f[0], f[1]);
    const ff = game.fluidFocus ? game.fluidFocus() : f;
    followFluid(ff[0], ff[1]);
    const ms = 5.0;
    meshCenter[0] = Math.round(f[0] / ms) * ms;
    meshCenter[1] = Math.round(f[1] / ms) * ms;
    updateCamera(settings.shake ? shakeAmp : 0, realDt);
    const c2 = performance.now();
    renderFrame(dt);
    const c3 = performance.now();
    // CPU timings (ms, smoothed) for profiling: game update, recentering, render encode
    const cp = window.__cpu || (window.__cpu = { game: 0, recenter: 0, render: 0, max: 0 });
    cp.game = cp.game * 0.95 + (c1 - c0) * 0.05; cp.recenter = cp.recenter * 0.95 + (c2 - c1) * 0.05;
    cp.render = cp.render * 0.95 + (c3 - c2) * 0.05; cp.max = Math.max(cp.max * 0.995, c3 - c0);
    dyn.frameMs = dyn.frameMs ? dyn.frameMs * 0.9 + realDt * 1000 * 0.1 : realDt * 1000;
    // detect the display refresh (median frame interval over the first second)
    if (!dyn.vsync) {
      (dyn.iv || (dyn.iv = [])).push(realDt * 1000);
      if (dyn.iv.length >= 60) { const v = dyn.iv.slice().sort((a, b) => a - b)[30]; dyn.vsync = v < 11 ? 1000 / 120 : v < 14 ? 1000 / 90 : 1000 / 60; }
    }
    requestAnimationFrame(frame);
  }

  createSim();
  loadGroundMats().catch((e) => console.warn('Ground textures unavailable, keeping the plain ground:', e));
  createTargets();
  rocks.load().catch((e) => console.warn('Rocks unavailable:', e));

  // The game's modules use `api` as soon as they load, so it is filled in first
  const { api } = await import('./game/api.js');
  Object.assign(api, {
    device, canvasFormat,
    detonate: (x, z, power, preset, exact) => detonate(x, z, power, preset, exact),
    waitingCraters: () => craters.length,   // for tests
    // (cx, cz): a point between the car and the crater. The editable ground is moved there first if
    // needed, so that a distant crater can't fall partly outside it.
    addJumpCrater: (x, z, radius, depth, height, angle, cx, cz, edge) => {
      recenterTerrain(cx, cz, false, 8);
      addCrater(x, z, radius, depth, height, angle, { ...edge, now: true });
    },
    clearScene,
    heightAt: cpuHeightAt,
    presets: PRESETS,
    domainHalf: DOMAIN.width / 2,
    mobile: MOBILE,
    shocks: () => shocks, laid: () => laid,
    setPads: (a) => uniforms.set(a, 284),
    inFire, fireballs: () => fires,
    // is this point in the picture, not too close to its edges?
    onScreen: (p) => { if (!viewProj) return false; const q = M.transform(viewProj, p[0], p[1], p[2], 1); return q[3] > 0.5 && Math.abs(q[0]) < q[3] * 0.95 && Math.abs(q[1]) < q[3] * 0.95; },
    addRut, addSkid, spawnDust, detonateFar, addPrint, startPlume, feedPlume, launchBlast, landDust, setDents, setDentFrame, addTrailSeg,
    rockShapes: () => rocks.shapes,
    waterAt: cpuWaterAt, addWaveDrop, spawnSplash, spawnSmoke, stampWater,
    // glass shard: tiny glinting fleck, ballistic, settles on the ground
    spawnGlass: (x, y, z, vx, vy, vz) => add(x, y, z, vx, vy, vz, 1.4 + Math.random() * 1.2, 0, 9, 0.012 + Math.random() * 0.01, 0, 0, 0, 0.3, 0),
    // glowing streak point (boost light trails): fire-colored by temp, nearly weightless, short-lived
    spawnStreak: (x, y, z, vx, vy, vz, life, size, temp) => add(x, y, z, vx, vy, vz, life, 0, KIND.spark, size, temp, 0, 1, 5, 0),
    domainCenter, burningAway,
    carModel: carGLB.nodes,
    petModels: petsGLB.animals.map((a) => ({ name: a.name, nodes: a.nodes })),
    carPrimitives: (mi) => carGLB.meshes[mi].map((p, pi) => ({ key: `car:${mi}:${pi}`, name: p.material.name, color: p.material.color })),
    ensureAudio,
    audio: () => audio,
    rec: (name) => REC[name] || null,
    soundOn: () => settings.sound,
    rival: () => settings.rival,
  });
  const { createGame } = await import('./game/index.js');
  game = createGame();

  cam.dist = 85; cam.pitch = 0.22; cam.target = [0, 8, 0];
  updateCamera(0);
  terrainPipeline = await groundReady;
  terrainSunBG = sunBG(terrainPipeline);
  sim.bindGround();
  last = performance.now();
  requestAnimationFrame(frame);
})();
