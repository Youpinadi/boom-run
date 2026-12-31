// Instrument cluster (SVG): rev counter, boost / energy dual gauge, speedometer with an LCD odometer,
// and warning lights. Built once; update() only moves needles and toggles lights.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 320, H = 232, PAD = 22;   // one centred dial; the rim ends sit on the bottom edge   // ~100 between the two dials   // dials end on the bottom edge   // same gap all round the dials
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
    // dark rim with a soft halo
    el('path', { d: arc(cx, cy, R, a0, a1), fill: 'none', stroke: '#05070c', 'stroke-width': 6, opacity: 0.25 }, g);
    el('path', { d: arc(cx, cy, R, a0, a1), fill: 'none', stroke: '#14171e', 'stroke-width': 1.6 }, g);
    const map = (v) => a0 + (a1 - a0) * (v - vmin) / (vmax - vmin);
    if (red) el('path', { d: arc(cx, cy, R - 9, map(red[0]), map(red[1])), fill: 'none', stroke: '#ff2a12', 'stroke-width': 5, opacity: 0.85 }, g);
    for (let v = vmin; v <= vmax + 1e-6; v += minor) {
      const isMaj = Math.abs((v - vmin) / major - Math.round((v - vmin) / major)) < 1e-6;
      const a = map(v), inRed = red && v >= red[0];
      const [x0, y0] = pt(cx, cy, R - 3, a), [x1, y1] = pt(cx, cy, R - (isMaj ? 18 : 10) * size, a);
      el('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke: inRed ? '#ff3b2a' : '#ffffff', 'stroke-width': isMaj ? 2.2 * size : 1.1 * size, 'stroke-linecap': 'round' }, g);
      if (isMaj && label) {
        const [tx, ty] = pt(cx, cy, R - 34 * size, a);
        const t = el('text', { x: tx, y: ty + 6.8 * size, 'text-anchor': 'middle', fill: inRed ? '#ff5a46' : '#ffffff',
          'font-size': 13.6 * size, 'font-family': 'LCD, ui-monospace, monospace' }, g);
        t.textContent = fmt ? fmt(v) : v;
      }
    }
    if (unit) { const t = el('text', { x: cx, y: cy - R * 0.38, 'text-anchor': 'middle', fill: '#ffffff', 'font-size': 9.5 * size, 'font-family': 'LCD, ui-monospace, monospace', opacity: 0.9 }, g); t.textContent = unit; }
    if (sub) { const t = el('text', { x: cx, y: cy - R * 0.38 + 16, 'text-anchor': 'middle', fill: '#cfc6bf', 'font-size': 7, 'letter-spacing': 2, 'font-family': 'LCD, ui-monospace, monospace' }, g); t.textContent = sub; }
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

  // One centred speedometer; boost (left) and energy (right) as slim arcs inside it
  const CX = W / 2, CY = PAD + 138;
  const speedo = dial({ cx: CX, cy: CY, R: 132, a0: -122, a1: 122, vmin: 0, vmax: 220, major: 20, minor: 10, label: true, unit: 'km/h', size: 0.8 });
  const level = (a0, a1, label, lx) => {
    const r = 132 - 50;
    el('path', { d: arc(CX, CY, r, a0, a1), fill: 'none', stroke: 'rgba(230,215,205,0.16)', 'stroke-width': 5, 'stroke-linecap': 'round' }, svg);
    const fillP = el('path', { d: arc(CX, CY, r, a0, a0 + Math.sign(a1 - a0) * 0.1), fill: 'none', stroke: '#6fb8ff', 'stroke-width': 5, 'stroke-linecap': 'round' }, svg);
    const t = el('text', { x: lx, y: CY + 12, 'text-anchor': 'middle', fill: '#cfc6bf', 'font-size': 6.5, 'letter-spacing': 1.4, 'font-family': 'LCD, ui-monospace, monospace' }, svg);
    t.textContent = label;
    let cur = -1;
    return { set: (v, color) => { v = Math.min(1, Math.max(0, v));
      if (Math.abs(v - cur) > 0.002) { cur = v; const sw = (a1 - a0) * v; fillP.setAttribute('d', arc(CX, CY, r, a0, a0 + (Math.abs(sw) < 0.1 ? Math.sign(a1 - a0) * 0.1 : sw))); }
      fillP.setAttribute('stroke', color); } };
  };
  const boostBar = level(-112, -8, 'BOOST', CX - 50);    // fills upward from the lower left
  const energyBar = level(112, 8, 'ENERGY', CX + 50);    // fills upward from the lower right

  // Gear and odometer LCDs side by side under the needle pivot
  const lcdY = CY + 42;
  el('rect', { x: CX - 78, y: lcdY, width: 40, height: 28, rx: 4, fill: 'rgba(8,10,15,0.5)', stroke: '#14171e', 'stroke-width': 0.8 }, svg);
  // liquid crystal digits, with the unlit segments faintly visible behind ('~' = every segment, '!' = a blank digit)
  const lcdText = (x, y, anchor, size, font, off) => {
    const at = { x, y, 'text-anchor': anchor, fill: '#ff9a48', 'font-size': size, 'font-family': font + ', ui-monospace, monospace' };
    el('text', { ...at, opacity: 0.12 }, svg).textContent = off;
    return el('text', at, svg);
  };
  const gearT = lcdText(CX - 58, lcdY + 22, 'middle', 17, 'LCD', '~');
  el('rect', { x: CX - 32, y: lcdY, width: 104, height: 28, rx: 4, fill: 'rgba(8,10,15,0.5)', stroke: '#14171e', 'stroke-width': 0.8 }, svg);
  const odoL = el('text', { x: CX - 25, y: lcdY + 11, fill: '#cfc6bf', 'font-size': 5.8, 'font-family': 'LCD, ui-monospace, monospace', 'letter-spacing': 1 }, svg); odoL.textContent = 'ODO';
  const odo = lcdText(CX + 50, lcdY + 22, 'end', 13, 'LCD', '888.8');
  el('text', { x: CX + 68, y: lcdY + 22, 'text-anchor': 'end', fill: '#cfc6bf', 'font-size': 7.5, 'font-family': 'LCD, ui-monospace, monospace' }, svg).textContent = 'km';

  // Warning lights: a row between the needle pivot and the LCDs
  const lights = {};
  const lamp = (key, x, y, color, draw) => {
    const g = el('g', { opacity: 0.12 }, svg);
    draw(g, x, y, color);
    lights[key] = { g, on: false };
  };
  const LY = CY + 27;
  lamp('hand', CX - 56, LY, '#ff3b2a', (g, x, y, c) => {
    el('circle', { cx: x, cy: y, r: 8, fill: 'none', stroke: c, 'stroke-width': 2 }, g);
    el('path', { d: `M${x} ${y - 4} v4.6 M${x} ${y + 3.6} v0.2`, stroke: c, 'stroke-width': 2, 'stroke-linecap': 'round' }, g);
  });
  lamp('missile', CX - 28, LY, '#ffb020', (g, x, y, c) => {
    el('path', { d: `M${x - 11} ${y + 3} l13 -7 l7 0 l-4 4 l4 4 l-7 0 z`, fill: c }, g);
  });
  lamp('boost', CX, LY + 2, '#4fb4ff', (g, x, y, c) => { el('path', { d: `M${x + 4} ${y - 12} l-7 10 h5 l-3 9 l9 -12 h-5 l3 -8 z`, fill: c }, g); });
  lamp('air', CX + 28, LY, '#3ee07a', (g, x, y, c) => {
    el('path', { d: `M${x - 9} ${y + 5} q9 -18 18 0`, fill: 'none', stroke: c, 'stroke-width': 2.2 }, g);
    el('circle', { cx: x, cy: y - 2, r: 2.3, fill: c }, g);
  });
  lamp('battery', CX + 56, LY, '#ff3b2a', (g, x, y, c) => {
    el('rect', { x: x - 9, y: y - 5.5, width: 18, height: 11, rx: 1.5, fill: 'none', stroke: c, 'stroke-width': 2 }, g);
    el('path', { d: `M${x - 5} ${y} h4 M${x - 3} ${y - 2} v4 M${x + 2} ${y} h4`, stroke: c, 'stroke-width': 1.5 }, g);
  });
  // The three missiles, nose up, and the seconds until the next one is back
  const shells = [-1, 0, 1].map((i) => el('path', { d: `M${CX + i * 13} ${CY - 45} q3.2 4 3.2 8 v7 l2.6 4 h-11.6 l2.6 -4 v-7 q0 -4 3.2 -8 z`, fill: '#ff9a48' }, svg));
  const reloadT = lcdText(CX, CY - 14, 'middle', 9, 'LCD', '');
  let lastAmmo = -1, lastReload = '';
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
    update(dt, { kmh, rpm, boost, energy, gear, boosting, hand, missile, ammo, reload, air, odoKm }) {
      const k = 1 - Math.exp(-dt * 12);
      sm.s += (kmh - sm.s) * k; sm.r += (rpm - sm.r) * (1 - Math.exp(-dt * 9));
      sm.b += (boost - sm.b) * k; sm.e += (energy - sm.e) * (1 - Math.exp(-dt * 6));
      speedo.set(sm.s);
      boostBar.set(sm.b, boosting ? '#a8dcff' : '#4f9dff');
      energyBar.set(sm.e, sm.e > 0.5 ? '#5fd35f' : sm.e > 0.25 ? '#ffb02e' : '#ff3b2e');
      const o = odoKm.toFixed(1).padStart(5, '!');
      if (o !== lastOdo) { lastOdo = o; odo.textContent = o; }
      if (gear !== lastGear) { lastGear = gear; gearT.textContent = gear; }
      blink += dt;
      setLamp('boost', boosting);
      setLamp('hand', hand);
      setLamp('battery', energy < 0.25 && (energy < 0.12 ? (blink % 0.5) < 0.25 : true));
      setLamp('missile', missile);
      setLamp('air', air);
      if (ammo !== lastAmmo) { lastAmmo = ammo; shells.forEach((e, i) => e.setAttribute('opacity', i < ammo ? 1 : 0.16)); }
      const left = reload > 0 ? String(Math.ceil(reload)) : '';
      if (left !== lastReload) { lastReload = left; reloadT.textContent = left; }
    },
  };
})();
