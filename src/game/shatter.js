// Breaks a piece of the HUD like a pane of glass: cracks run out from a point of impact, then the pieces fall.
import { clamp, rand } from './math.js';
import { glassSmash } from './crash-sound.js';

const CRACK_MS = 130;   // how long the cracked pane holds before it lets go

// The pane cut into pieces: jittered rays and rings around the impact, some cells split in two (corners in px)
function fracture(w, h, cx, cy) {
  const rays = 13, reach = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy)) * 1.25, rings = [0.13, 0.34, 0.62, 1];
  const turn = rand(0, 6.28);
  const pts = rings.map((r, i) => Array.from({ length: rays }, (_, k) => {
    const a = turn + (k + rand(-0.28, 0.28)) * 6.2832 / rays, d = reach * (i === 3 ? 1.1 : r * rand(0.75, 1.25));
    return [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
  }));
  const out = [];
  for (let k = 0; k < rays; k++) {
    const n = (k + 1) % rays;
    out.push([[cx, cy], pts[0][k], pts[0][n]]);
    for (let i = 1; i < rings.length; i++) {
      const q = [pts[i - 1][k], pts[i][k], pts[i][n], pts[i - 1][n]];
      if (Math.random() < 0.35) out.push(q);
      else if (Math.random() < 0.5) out.push([q[0], q[1], q[2]], [q[0], q[2], q[3]]);
      else out.push([q[0], q[1], q[3]], [q[1], q[2], q[3]]);
    }
  }
  // (cells entirely off the pane are dropped)
  return out.filter((p) => [0, 1].every((c) => Math.max(...p.map((v) => v[c])) > 0 && Math.min(...p.map((v) => v[c])) < [w, h][c]));
}

export function shatter(el) {
  const pad = 14, box = el.getBoundingClientRect(), w = box.width + pad * 2, h = box.height + pad * 2;
  if (!box.width) return;
  const root = document.createElement('div');
  root.className = 'glass';
  root.style.cssText = `left:${box.left - pad}px;top:${box.top - pad}px;width:${w}px;height:${h}px`;
  const cx = w * rand(0.3, 0.7), cy = h * rand(0.3, 0.7), still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  for (const p of fracture(w, h, cx, cy)) {
    const list = p.map((v) => v.map((n) => n.toFixed(1)).join(' '));
    const mx = p.reduce((s, v) => s + v[0], 0) / p.length, my = p.reduce((s, v) => s + v[1], 0) / p.length;
    const s = document.createElement('div'), copy = el.cloneNode(true), shine = rand(0.03, 0.26);
    s.style.clipPath = `polygon(${list.map((v) => v.replace(/(\S+) (\S+)/, '$1px $2px')).join(',')})`;
    s.style.transformOrigin = `${clamp(mx, 0, w)}px ${clamp(my, 0, h)}px`;
    copy.style.cssText = `position:absolute;left:${pad}px;top:${pad}px;width:${box.width}px;box-sizing:border-box;transform:none;opacity:1;transition:none;visibility:visible`;
    s.append(copy);
    s.insertAdjacentHTML('beforeend', `<svg width="${w}" height="${h}"><polygon points="${list.join(',')}" fill="rgba(205,228,255,${shine.toFixed(2)})" stroke="rgba(240,248,255,.75)" stroke-width="1.6"/></svg>`);
    root.append(s);
    if (still) continue;
    // thrown away from the impact, spinning, then gravity takes over
    const dx = mx - cx, dy = my - cy, d = Math.hypot(dx, dy) || 1, push = rand(90, 330) * (1.25 - 0.6 * Math.min(1, d / (w * 0.6)));
    const vx = dx / d * push + rand(-40, 40), vy = dy / d * push * 0.8 - rand(40, 190), vz = rand(-120, 320), spin = rand(200, 800) * (Math.random() < 0.5 ? -1 : 1);
    const axis = [rand(-1, 1), rand(-1, 1), rand(-0.5, 0.5)].map((v) => v.toFixed(2)).join(','), life = rand(0.9, 1.5), frames = [];
    for (let i = 0; i <= 14; i++) {
      const t = life * i / 14;
      frames.push({ transform: `translate3d(${(vx * t).toFixed(1)}px,${(vy * t + 620 * t * t).toFixed(1)}px,${(vz * t).toFixed(1)}px) rotate3d(${axis},${(spin * t).toFixed(1)}deg)`, opacity: clamp((1 - i / 14) * 3, 0, 1) });
    }
    s.animate(frames, { duration: life * 1000, delay: CRACK_MS + d * 0.12, fill: 'both' });
  }
  if (!still) root.animate([{ transform: 'none' }, { transform: 'translate(-5px,3px)' }, { transform: 'translate(4px,-3px)' }, { transform: 'none' }], CRACK_MS);
  document.body.appendChild(root);
  setTimeout(glassSmash, still ? 0 : CRACK_MS - 30);
  setTimeout(() => root.remove(), still ? 700 : 1900);
}
