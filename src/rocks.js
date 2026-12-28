// Photoscanned rocks: loads the meshes and textures (assets/rocks) and draws the ones the game asks for,
// instanced, at three levels of detail, each with a soft shadow on the ground.
window.createRockRenderer = function ({ device, hdrFormat, depthFormat, uniformBuf, sampler, buildMips, mobile, base, sunBG }) {
  const LAYERS = 6, MAX = 1024, FLOATS = 24;
  const instBuf = device.createBuffer({ size: MAX * FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const data = new Float32Array(MAX * FLOATS);
  const R = { shapes: null, prepare() {}, drawShadows() {}, draw() {}, count: 0 };

  async function get(url, kind) {
    for (let attempt = 0; ; attempt++) {     // a dropped connection must not cost all the rocks
      try {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`${url}: ${r.status}`);
        return await r[kind]();
      } catch (e) {
        if (attempt >= 4) throw e;
        await new Promise((done) => setTimeout(done, 300 * 2 ** attempt));
      }
    }
  }

  R.load = async function () {
    const size = mobile ? 512 : 1024, mips = Math.log2(size) + 1;
    const names = ['a', 'n'].flatMap((k) => Array.from({ length: LAYERS }, (_, i) => `assets/rocks/${i}_${k}.jpg`));
    const [info, bin, ...bitmaps] = await Promise.all([get('assets/rocks/rocks.json', 'json'), get('assets/rocks/rocks.bin', 'arrayBuffer'),
      ...names.map(async (n) => createImageBitmap(await get(n, 'blob'), { colorSpaceConversion: 'none', premultiplyAlpha: 'none', resizeWidth: size, resizeHeight: size, resizeQuality: 'high' }))]);
    const tex = (format) => device.createTexture({ size: [size, size, LAYERS], format, mipLevelCount: mips,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
    const texA = tex('rgba8unorm-srgb'), texN = tex('rgba8unorm');
    bitmaps.forEach((source, i) => {
      device.queue.copyExternalImageToTexture({ source }, { texture: i < LAYERS ? texA : texN, origin: [0, 0, i % LAYERS] }, [size, size]);
      source.close();
    });
    buildMips([texA, texN]);
    const vBytes = info.vertices * 16;
    const vb = device.createBuffer({ size: vBytes, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    const ib = device.createBuffer({ size: bin.byteLength - vBytes, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vb, 0, bin, 0, vBytes);
    device.queue.writeBuffer(ib, 0, bin, vBytes);

    const module = device.createShaderModule({ code: window.SHADERS.rocks, label: 'rocks' });
    const depth = (write) => ({ format: depthFormat, depthWriteEnabled: write, depthCompare: write ? 'less' : 'less-equal' });
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: 16, attributes: [
        { shaderLocation: 0, offset: 0, format: 'snorm16x4' }, { shaderLocation: 1, offset: 8, format: 'snorm8x4' }, { shaderLocation: 2, offset: 12, format: 'unorm16x2' }] }] },
      fragment: { module, entryPoint: 'fs', targets: [{ format: hdrFormat }] },
      primitive: { cullMode: 'none' }, depthStencil: depth(true),
    });
    const shadowPipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'vsShadow' },
      fragment: { module, entryPoint: 'fsShadow', targets: [{ format: hdrFormat, blend: {
        color: { srcFactor: 'zero', dstFactor: 'src', operation: 'add' }, alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } } }] },
      primitive: { cullMode: 'none' }, depthStencil: depth(false),
    });
    const common = [{ binding: 0, resource: { buffer: uniformBuf } }, { binding: 1, resource: { buffer: instBuf } }];
    const lightBG = sunBG(pipeline);
    let bg = null, shadowBG = null;
    R.bind = () => {          // the smoke volume and the ground buffers can be recreated
      const b = base(), pick = (...n) => b.filter((e) => n.includes(e.binding));
      bg = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [...common, ...pick(3, 4, 5, 6, 7, 8),
        { binding: 11, resource: texA.createView({ dimension: '2d-array' }) }, { binding: 12, resource: texN.createView({ dimension: '2d-array' }) }, { binding: 13, resource: sampler }] });
      shadowBG = device.createBindGroup({ layout: shadowPipeline.getBindGroupLayout(0), entries: [...common, ...pick(5, 6)] });
    };
    R.bind();

    let batches = [], shadows = 0;
    // list: [{ m: mat4, r, shape, tint, rad, h, gy, d: distance to the camera }]
    R.prepare = (list) => {
      const all = [];
      for (const k of list) {
        const px = k.r / Math.max(k.d, 0.1);
        if (px < 0.0013) continue;
        all.push([k, px > 0.03 ? 0 : px > 0.0085 ? 1 : 2]);
      }
      if (all.length > MAX) { all.sort((a, b) => b[0].r / b[0].d - a[0].r / a[0].d); all.length = MAX; }
      // the rocks that need a shadow first (their instances are then one run), then grouped by mesh
      const sh = (e) => e[1] < 2;
      all.sort((a, b) => sh(b) - sh(a) || a[0].shape * 3 + a[1] - b[0].shape * 3 - b[1]);
      batches = []; shadows = 0;
      all.forEach(([k, lod], i) => {
        const o = i * FLOATS;
        data.set(k.m, o);
        data[o + 16] = k.tint[0]; data[o + 17] = k.tint[1]; data[o + 18] = k.tint[2]; data[o + 19] = info.shapes[k.shape].layer;
        data[o + 20] = k.rad; data[o + 21] = k.h; data[o + 22] = k.gy; data[o + 23] = k.r;
        if (lod < 2) shadows = i + 1;
        const id = k.shape * 3 + lod, last = batches[batches.length - 1];
        if (last && last.id === id) last.n++; else batches.push({ id, n: 1, first: i, l: info.shapes[k.shape].lods[lod] });
      });
      R.count = all.length;
      if (all.length) device.queue.writeBuffer(instBuf, 0, data, 0, all.length * FLOATS);
    };
    R.drawShadows = (pass) => {
      if (!shadows) return;
      pass.setPipeline(shadowPipeline); pass.setBindGroup(0, shadowBG);
      pass.draw(8 * 5 * 6, shadows);
    };
    R.draw = (pass) => {
      if (!batches.length) return;
      pass.setPipeline(pipeline); pass.setBindGroup(0, bg); pass.setBindGroup(1, lightBG);
      pass.setVertexBuffer(0, vb); pass.setIndexBuffer(ib, 'uint16');
      for (const b of batches) pass.drawIndexed(b.l.count, b.n, b.l.first, b.l.base, b.first);
    };
    R.shapes = info.shapes;
  };
  return R;
};
