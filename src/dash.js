// Instrument cluster (SVG): rev counter, boost / energy dual gauge, speedometer with an LCD odometer,
// and warning lights. Built once; update() only moves needles and toggles lights.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 700, H = 232, PAD = 22;   // ~100 between the two dials   // dials end on the bottom edge   // same gap all round the dials
  const el = (tag, attrs, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  const rad = (deg) => (deg - 90) * Math.PI / 180;           // 0 deg = straight up, clockwise
  const pt = (cx, cy, r, deg) => [cx + Math.cos(rad(deg)) * r, cy + Math.sin(rad(deg)) * r];
  const arc = (cx, cy, r, a0, a1) => {
    const [x0, y0] = pt(cx, cy, r, a0), [x1, y1] = pt(cx, cy, r, a1);
    return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} ${a1 > a0 ? 1 : 0} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  };

  const root = document.createElement('div');
  root.id = 'dash';
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', height: '100%' });
  root.appendChild(svg);
  const defs = el('defs', {}, svg);
  const glow = el('filter', { id: 'dGlow', x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
  el('feGaussianBlur', { stdDeviation: '2.2', result: 'b' }, glow);
  const fm = el('feMerge', {}, glow); el('feMergeNode', { in: 'b' }, fm); el('feMergeNode', { in: 'SourceGraphic' }, fm);
  const soft = el('filter', { id: 'dSoft', x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
  el('feGaussianBlur', { stdDeviation: '5' }, soft);
  const face = el('radialGradient', { id: 'dFace', cx: '50%', cy: '50%', r: '50%' }, defs);
  el('stop', { offset: '0%', 'stop-color': '#0a0e16', 'stop-opacity': 0.55 }, face);
  el('stop', { offset: '80%', 'stop-color': '#05070c', 'stop-opacity': 0.45 }, face);
  el('stop', { offset: '100%', 'stop-color': '#05070c', 'stop-opacity': 0 }, face);
  const needleG = el('linearGradient', { id: 'dNeedle', x1: '0', y1: '0', x2: '1', y2: '0' }, defs);
  el('stop', { offset: '0%', 'stop-color': '#ff2a12' }, needleG);
  el('stop', { offset: '100%', 'stop-color': '#ff8a5a' }, needleG);

  // dark cluster housing behind the dials; everything is clipped to it
  const HOUSING = `M0 ${H} L0 160 A160 160 0 0 1 160 0 L${W - 160} 0 A160 160 0 0 1 ${W} 160 L${W} ${H} Z`;   // flat bottom, flush with the screen edge
  const clip = el('clipPath', { id: 'dClip' }, defs);
  el('path', { d: HOUSING }, clip);
  // (no housing: the dials float over the scene)

  // A round dial. vmin..vmax maps to a0..a1 (degrees, 0 = up, clockwise).
  function dial({ cx, cy, R, a0, a1, vmin, vmax, major, minor, label, fmt, red, unit, sub, size = 1 }) {
    const g = el('g', { 'clip-path': 'url(#dClip)' }, svg);
    const fc = el('clipPath', { id: 'dFc' + cx }, defs);
    el('rect', { x: cx - R - 10, y: cy - R - 10, width: 2 * R + 20, height: R + 10 + R * 0.6 }, fc);
    el('circle', { cx, cy, r: R + 6, fill: 'url(#dFace)', 'clip-path': `url(#dFc${cx})` }, g);
    // blue rim with a soft halo
    el('path', { d: arc(cx, cy, R, a0, a1), fill: 'none', stroke: '#4f95ff', 'stroke-width': 6, opacity: 0.18 }, g);
    el('path', { d: arc(cx, cy, R, a0, a1), fill: 'none', stroke: '#8cc2ff', 'stroke-width': 1.6 }, g);
    const map = (v) => a0 + (a1 - a0) * (v - vmin) / (vmax - vmin);
    if (red) el('path', { d: arc(cx, cy, R - 9, map(red[0]), map(red[1])), fill: 'none', stroke: '#ff2a12', 'stroke-width': 5, opacity: 0.85 }, g);
    for (let v = vmin; v <= vmax + 1e-6; v += minor) {
      const isMaj = Math.abs((v - vmin) / major - Math.round((v - vmin) / major)) < 1e-6;
      const a = map(v), inRed = red && v >= red[0];
      const [x0, y0] = pt(cx, cy, R - 3, a), [x1, y1] = pt(cx, cy, R - (isMaj ? 18 : 10) * size, a);
      el('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke: inRed ? '#ff3b2a' : '#f2f4f8', 'stroke-width': isMaj ? 2.2 * size : 1.1 * size, 'stroke-linecap': 'round' }, g);
      if (isMaj && label) {
        const [tx, ty] = pt(cx, cy, R - 34 * size, a);
        const t = el('text', { x: tx, y: ty + 7 * size, 'text-anchor': 'middle', fill: inRed ? '#ff5a46' : '#f6f7fb',
          'font-size': 19 * size, 'font-weight': 500, 'font-family': 'system-ui, sans-serif' }, g);
        t.textContent = fmt ? fmt(v) : v;
      }
    }
    if (unit) { const t = el('text', { x: cx, y: cy - R * 0.38, 'text-anchor': 'middle', fill: '#e8ecf4', 'font-size': 13 * size, 'font-family': 'system-ui', opacity: 0.9 }, g); t.textContent = unit; }
    if (sub) { const t = el('text', { x: cx, y: cy - R * 0.38 + 16, 'text-anchor': 'middle', fill: '#8fa3c8', 'font-size': 10, 'letter-spacing': 2, 'font-family': 'system-ui' }, g); t.textContent = sub; }
    const nd = needle(g, cx, cy, R - 8, 3.6 * size);
    return { set: (v) => nd.set(map(Math.min(vmax, Math.max(vmin, v)))) };
  }
  // red glowing needle pivoting at (cx, cy)
  function needle(g, cx, cy, len, w) {
    const n = el('g', { transform: `rotate(0 ${cx} ${cy})` }, g);
    el('path', { d: `M${cx - w * 0.5} ${cy + 14} L${cx - w * 0.22} ${cy - len} L${cx + w * 0.22} ${cy - len} L${cx + w * 0.5} ${cy + 14} Z`,
      fill: 'url(#dNeedle)' }, n);
    el('circle', { cx, cy, r: w * 1.1, fill: '#1a1d24', stroke: '#4a505c', 'stroke-width': 1 }, g);
    let cur = null;
    return { set: (deg) => { if (cur === null || Math.abs(deg - cur) > 0.05) { cur = deg; n.setAttribute('transform', `rotate(${deg.toFixed(2)} ${cx} ${cy})`); } } };
  }

  // Left: rev counter
  const tach = dial({ cx: PAD + 138, cy: PAD + 138, R: 132, a0: -122, a1: 122, vmin: 0, vmax: 7, major: 1, minor: 0.5, label: true, red: [6, 7], unit: 'x1000 rpm' });
  // Right: speedometer
  const speedo = dial({ cx: W - PAD - 138, cy: PAD + 138, R: 132, a0: -122, a1: 122, vmin: 0, vmax: 220, major: 20, minor: 10, label: true, unit: 'km/h', size: 0.8 });

  // Boost (inside the rev counter) and energy (inside the speedometer): slim arcs along the inner rim
  const level = (cx, cy, R, label) => {
    const r = R - 50, a0 = -110, a1 = 110;
    el('path', { d: arc(cx, cy, r, a0, a1), fill: 'none', stroke: 'rgba(140,170,220,0.16)', 'stroke-width': 5, 'stroke-linecap': 'round' }, svg);
    const fillP = el('path', { d: arc(cx, cy, r, a0, a0 + 0.1), fill: 'none', stroke: '#6fb8ff', 'stroke-width': 5, 'stroke-linecap': 'round' }, svg);
    const t = el('text', { x: cx, y: cy + 26, 'text-anchor': 'middle', fill: '#8fa3c8', 'font-size': 10, 'letter-spacing': 2, 'font-family': 'system-ui', 'font-weight': 600 }, svg);
    t.textContent = label;
    let cur = -1;
    return { set: (v, color) => { v = Math.min(1, Math.max(0, v));
      if (Math.abs(v - cur) > 0.002) { cur = v; fillP.setAttribute('d', arc(cx, cy, r, a0, a0 + Math.max(0.1, (a1 - a0) * v))); }
      fillP.setAttribute('stroke', color); } };
  };
  const boostBar = level(PAD + 138, PAD + 138, 132, 'BOOST');
  const energyBar = level(W - PAD - 138, PAD + 138, 132, 'ENERGY');

  // Odometer LCD under the speedometer
  el('rect', { x: W - PAD - 138 - 52, y: 196, width: 104, height: 30, rx: 4, fill: 'rgba(20,60,140,0.45)', stroke: 'rgba(120,175,255,0.5)', 'stroke-width': 0.8 }, svg);
  const odoL = el('text', { x: W - PAD - 138 - 44, y: 208, fill: '#8fc0ff', 'font-size': 8, 'font-family': 'system-ui', 'letter-spacing': 1 }, svg); odoL.textContent = 'ODO';
  const odo = el('text', { x: W - PAD - 138 + 44, y: 221, 'text-anchor': 'end', fill: '#bfe0ff', 'font-size': 17, 'font-family': 'ui-monospace, monospace' }, svg);
  // Gear indicator LCD under the rev counter
  el('rect', { x: PAD + 138 - 24, y: 196, width: 48, height: 30, rx: 4, fill: 'rgba(20,60,140,0.45)', stroke: 'rgba(120,175,255,0.5)', 'stroke-width': 0.8 }, svg);
  const gearT = el('text', { x: PAD + 138, y: 219, 'text-anchor': 'middle', fill: '#bfe0ff', 'font-size': 19, 'font-family': 'ui-monospace, monospace' }, svg);

  // Warning lights
  const lights = {};
  const lamp = (key, x, y, color, draw) => {
    const g = el('g', { opacity: 0.12 }, svg);
    draw(g, x, y, color);
    lights[key] = { g, on: false };
  };
  lamp('boost', W / 2, 214, '#4fb4ff', (g, x, y, c) => { el('path', { d: `M${x + 4} ${y - 14} l-8 12 h6 l-3 10 l10 -13 h-6 l3 -9 z`, fill: c }, g); });
  lamp('hand', W / 2 - 40, 170, '#ff3b2a', (g, x, y, c) => {
    el('circle', { cx: x, cy: y, r: 9, fill: 'none', stroke: c, 'stroke-width': 2 }, g);
    const t = el('text', { x, y: y + 4.5, 'text-anchor': 'middle', fill: c, 'font-size': 12, 'font-weight': 800, 'font-family': 'system-ui' }, g); t.textContent = '!';
  });
  lamp('battery', W / 2 + 40, 170, '#ff3b2a', (g, x, y, c) => {
    el('rect', { x: x - 10, y: y - 6, width: 20, height: 12, rx: 1.5, fill: 'none', stroke: c, 'stroke-width': 2 }, g);
    el('path', { d: `M${x - 6} ${y} h4 M${x - 4} ${y - 2} v4 M${x + 2} ${y} h4`, stroke: c, 'stroke-width': 1.6 }, g);
  });
  lamp('missile', W / 2 - 40, 210, '#ffb020', (g, x, y, c) => {
    el('path', { d: `M${x - 12} ${y + 3} l14 -8 l8 0 l-4 4 l4 4 l-8 0 z`, fill: c }, g);
  });
  lamp('air', W / 2 + 40, 210, '#3ee07a', (g, x, y, c) => {
    el('path', { d: `M${x - 10} ${y + 6} q10 -20 20 0`, fill: 'none', stroke: c, 'stroke-width': 2.4 }, g);
    el('circle', { cx: x, cy: y - 2, r: 2.5, fill: c }, g);
  });
  let blink = 0;
  const setLamp = (k, on) => { const l = lights[k]; if (l.on !== on) { l.on = on; l.g.setAttribute('opacity', on ? 1 : 0.12); } };

  // smoothed needle values
  const sm = { s: 0, r: 0.8, b: 1, e: 1 };
  let lastOdo = '', lastGear = '';
  // key hints strip along the bottom of the housing (filled in by the game)
  const keys = document.createElement('div');
  keys.className = 'dash-keys';
  document.getElementById('hud').appendChild(keys);
  window.Dash = {
    root, keys,
    update(dt, { kmh, rpm, boost, energy, gear, boosting, hand, missile, air, odoKm }) {
      const k = 1 - Math.exp(-dt * 12);
      sm.s += (kmh - sm.s) * k; sm.r += (rpm - sm.r) * (1 - Math.exp(-dt * 9));
      sm.b += (boost - sm.b) * k; sm.e += (energy - sm.e) * (1 - Math.exp(-dt * 6));
      speedo.set(sm.s); tach.set(sm.r);
      boostBar.set(sm.b, boosting ? '#a8dcff' : '#4f9dff');
      energyBar.set(sm.e, sm.e > 0.5 ? '#5fd35f' : sm.e > 0.25 ? '#ffb02e' : '#ff3b2e');
      const o = odoKm.toFixed(1).padStart(6, ' ');
      if (o !== lastOdo) { lastOdo = o; odo.textContent = o + ' km'; }
      if (gear !== lastGear) { lastGear = gear; gearT.textContent = gear; }
      blink += dt;
      setLamp('boost', boosting);
      setLamp('hand', hand);
      setLamp('battery', energy < 0.25 && (energy < 0.12 ? (blink % 0.5) < 0.25 : true));
      setLamp('missile', missile);
      setLamp('air', air);
    },
  };
})();
