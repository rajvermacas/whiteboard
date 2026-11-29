/* Whiteboard Teacher — more kinds of drawing, beyond the components in shapes.js:
 *   sketch  an icon of the teacher's own, drawn from a shape list (the icons.js format), for anything not in the library
 *   venn    two or three overlapping sets, with the members of each region written in it
 *   cycle   stages that repeat (water cycle, a feedback loop), round a circle with arrows between them
 *   parts   a big picture (an icon or a sketch) with labelled callouts pointing at its parts (anatomy, a machine)
 *   pie     shares of a whole
 *   axes    a coordinate plane with points, vectors, lines and a curve
 * MORE_SHAPES holds their normalisers (called from normalizeShape in board.js); they never trust generated input, and
 * a command that cannot be drawn as asked is rejected with the reason in normalizeWhy (whiteboard_draw reports it). */
'use strict';
let normalizeWhy = null;        // why the last command was rejected, for the draw result
const bad = why => { normalizeWhy = why; return false; };
const SET_COLORS = ['#1d6fb8', '#c48a00', '#2a8a3e'];
const PIE_COLORS = ['#1d6fb8', '#c48a00', '#2a8a3e', '#d1382c', '#7a48c2', '#e07800', '#7d848c', '#1f2328'];
const finite = v => typeof v === 'number' ? Number.isFinite(v) : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v));

// a shape list in the icons.js format ('r', 'c', 'e', 'l', 'p', 'q', each optionally ending in 'fill', plus 'a' for an
// arrow x1,y1 → x2,y2 drawn as part of the picture), checked entry by
// entry: returns { shapes } or { why } naming the first entry that is wrong
function cleanShapes(list) {
  if (!Array.isArray(list) || !list.length) return { why: 'shapes must be a non-empty list like [["c",50,50,30],["l",20,80,80,80]]' };
  if (list.length > 40) return { why: `shapes has ${list.length} entries; at most 40` };
  const N = v => Number(v), inBox = v => Number(v) >= -10 && Number(v) <= 110, out = [];   // a little over the edge is fine (a stroke's end)
  for (let i = 0; i < list.length; i++) {
    const sh = list[i], at = `shapes[${i}]`;
    if (!Array.isArray(sh) || !sh.length) return { why: `${at} is not a list` };
    const fill = sh.length > 1 && sh[sh.length - 1] === 'fill', a = fill ? sh.slice(1, -1) : sh.slice(1), t = String(sh[0]);
    let s;
    if ('rcela'.includes(t) && t.length === 1) {
      const want = { r: [4, 5], c: [3, 3], e: [4, 4], l: [4, 4], a: [4, 4] }[t];
      if (a.length < want[0] || a.length > want[1] || !a.every(finite)) return { why: `${at} "${t}" needs ${want[0] === want[1] ? want[0] : want.join(' or ')} numbers` };
      if (!a.every(inBox)) return { why: `${at} has a number outside the 0..100 box` };
      s = [t, ...a.map(N)]; if (t === 'r' && a.length === 4) s.push(0);
    } else if (t === 'p') {
      const pts = a[0];
      if (!Array.isArray(pts) || pts.length < 4 || pts.length > 120 || pts.length % 2 || !pts.every(finite)) return { why: `${at} "p" needs a flat list of 2-60 x,y pairs` };
      if (!pts.every(inBox)) return { why: `${at} has a point outside the 0..100 box` };
      s = ['p', pts.map(N), a[1] === true];
    } else if (t === 'q') {
      const d = String(a[0] ?? '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim(), nums = d.match(/-?\d*\.?\d+/g) || [];
      if (d.length > 800 || !/^M[\sMLQCZ\d.\-]*$/.test(d) || nums.length < 2 || nums.length % 2) return { why: `${at} "q" must be an absolute path using only M, L, Q, C and Z (x y pairs in 0..100)` };
      if (!nums.every(inBox)) return { why: `${at} has a point outside the 0..100 box` };
      s = ['q', d.replace(/-?\d*\.?\d+/g, m => String(N(m)))];
    } else return { why: `${at} has unknown type "${t}" (use r, c, e, l, a, p or q)` };
    if (fill) s.push('fill');
    out.push(s);
  }
  return { shapes: out };
}
const iconKey = name => window.WB_ICONS && WB_ICONS.resolve(name);
const pair = v => Array.isArray(v) && v.length >= 2 && finite(v[0]) && finite(v[1]) ? [Number(v[0]), Number(v[1])] : v && typeof v === 'object' && finite(v.x) && finite(v.y) ? [Number(v.x), Number(v.y)] : null;
// An update's fields merged over the drawing's command. A field that replaces another way of saying the same thing
// drops the old one, so it wins: a new icon for a parts picture drops its shapes (and the other way round), new
// cycle "steps" drop the old items, and an axes plane's x / y given as ranges are its new ranges (not a position).
const UPDATE_REPLACES = { parts: [['icon', 'name', 'shapes']], cycle: [['items', 'steps']] };
function mergeUpdate(base, fields) {
  const f = { ...fields }, out = { ...base };
  // a solid that changes shape starts from that shape's own measures (a cube's "a" means nothing to a cone)
  if (base.cmd === 'solid' && f.shape && String(f.shape).toLowerCase() !== base.shape) for (const k of ['dims', 'labels', 'shade']) if (!(k in f)) delete out[k];
  if (base.cmd === 'axes') { for (const k of ['x', 'y']) if (Array.isArray(f[k])) { f[k + 'Range'] = f[k]; delete f[k]; } if (f.xRange) delete out.xr; if (f.yRange) delete out.yr; }
  for (const group of UPDATE_REPLACES[base.cmd] || []) if (group.some(k => k in f)) for (const k of group) if (!(k in f)) delete out[k];
  Object.assign(out, f);
  // an arrow switched between "dir" and two ends: "dir" with a new end drops the other end; two ends drop "dir"
  if (base.cmd === 'arrow') {
    if ('dir' in f && f.dir) for (const k of ['from', 'to']) if (!(k in f)) delete out[k];
    if (!('dir' in f) && ('from' in f || 'to' in f) && out.from && out.to) delete out.dir;
  }
  return out;
}
const range = v => Array.isArray(v) && v.length === 2 && finite(v[0]) && finite(v[1]) && Number(v[1]) > Number(v[0]) ? [num(v[0], 0), num(v[1], 1)] : null;

const MORE_SHAPES = {
  sketch(c, raw, label) {
    const r = cleanShapes(raw.shapes); if (r.why) return bad('sketch: ' + r.why);
    c.shapes = r.shapes; c.size = num(raw.size, 90, 32, 400); c.label = label; c.sub = clip(raw.sub, 26) || null; c.color = col(raw.color, '#1f2328');
  },
  venn(c, raw, label) {
    const sets = Array.isArray(raw.sets) ? raw.sets : [];
    if (sets.length < 2 || sets.length > 3) return bad('venn needs "sets" with 2 or 3 names');
    c.sets = sets.map(s => s && typeof s === 'object' ? { label: clip(s.label ?? s.name, 18), color: s.color ? col(s.color) : null } : { label: clip(s, 18), color: null });
    const keys = c.sets.length === 2 ? ['A', 'B', 'AB'] : ['A', 'B', 'C', 'AB', 'AC', 'BC', 'ABC'];
    const rg = raw.regions && typeof raw.regions === 'object' && !Array.isArray(raw.regions) ? raw.regions : {};
    c.regions = {};
    for (const [k, v] of Object.entries(rg)) {
      const key = String(k).toUpperCase().replace(/[^ABC]/g, '').split('').sort().join('');
      if (!keys.includes(key)) return bad(`venn region "${k}" is not one of ${keys.join(', ')} (A = the first set, AB = in both A and B)`);
      c.regions[key] = (Array.isArray(v) ? v : [v]).slice(0, 4).map(x => clip(x, 14)).filter(Boolean);
    }
    c.label = label;
  },
  cycle(c, raw, label) {
    const items = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.steps) ? raw.steps : [];
    if (items.length < 3 || items.length > 8) return bad('cycle needs 3-8 "items" (the stages, in order)');
    c.items = [];
    for (const it of items) {
      const o = it && typeof it === 'object' ? { label: clip(it.label ?? it.name, 18), icon: it.icon ? str(it.icon, 30).toLowerCase() : null } : { label: clip(it, 18), icon: null };
      if (o.icon && !iconKey(o.icon)) return bad(`cycle: there is no icon "${o.icon}"`);
      c.items.push(o);
    }
    c.highlight = (Array.isArray(raw.highlight) ? raw.highlight : raw.highlight != null ? [raw.highlight] : []).slice(0, 8).map(v => Math.round(num(v, -1, -1, 8)));
    c.center = clip(raw.center, 20) || null; c.label = label;
  },
  parts(c, raw, label) {
    const name = raw.icon ?? raw.name;
    if (raw.shapes != null) { const r = cleanShapes(raw.shapes); if (r.why) return bad('parts: ' + r.why); c.shapes = r.shapes; c.icon = null; }
    else if (name) { if (!iconKey(name)) return bad(`parts: there is no icon "${name}"; draw the picture with "shapes" instead`); c.icon = str(name, 30).toLowerCase(); c.shapes = null; }
    else return bad('parts needs the picture: "icon" (a library icon) or "shapes" (your own drawing)');
    const list = Array.isArray(raw.parts) ? raw.parts : [];
    if (!list.length || list.length > 10) return bad('parts needs 1-10 "parts" like {"at":[50,30],"label":"nucleus"} (at = a point in the 0..100 picture)');
    c.parts = [];
    for (const p of list) {
      const at = p && pair(p.at ?? p); if (!at || !p.label) return bad('each part needs "at":[x,y] (0..100 in the picture) and a "label"');
      c.parts.push({ at: [clamp(at[0], 0, 100), clamp(at[1], 0, 100)], label: clip(p.label, 24), color: p.color ? col(p.color) : null });
    }
    c.size = num(raw.size, 220, 100, 500); c.label = label; c.color = col(raw.color, '#1f2328');
  },
  pie(c, raw, label) {
    const vals = Array.isArray(raw.values) ? raw.values : [];
    if (vals.length < 2 || vals.length > 8 || !vals.every(v => finite(v) && Number(v) > 0)) return bad('pie needs 2-8 positive "values"');
    c.values = vals.map(v => num(v, 1, 1e-9, 1e12)); c.labels = Array.isArray(raw.labels) ? raw.labels.slice(0, 8).map(v => clip(v, 16)) : null;
    c.colors = Array.isArray(raw.colors) ? raw.colors.slice(0, 8).map(v => v ? col(v) : null) : null;
    c.highlight = (Array.isArray(raw.highlight) ? raw.highlight : raw.highlight != null ? [raw.highlight] : []).slice(0, 8).map(v => Math.round(num(v, -1, -1, 8)));
    c.donut = !!raw.donut; c.r = num(raw.r, 90, 40, 300); c.label = label;
  },
  axes(c, raw, label) {
    // the ranges are xRange / yRange; x and y are the drawing's position as for every other kind, but a 2-number
    // list there is clearly meant as a range: read it as one, and place the drawing as if no position was given
    // (xr / yr are the names a drawn plane keeps them under, read back when it is redrawn or updated)
    const xr = raw.xRange ?? (Array.isArray(raw.x) ? raw.x : raw.xr), yr = raw.yRange ?? (Array.isArray(raw.y) ? raw.y : raw.yr);
    if (Array.isArray(raw.x) || Array.isArray(raw.y)) { c.x = null; c.y = null; }
    c.xr = range(xr); c.yr = range(yr);
    if (!c.xr || !c.yr) return bad('axes needs "xRange" and "yRange", each a range like [-5, 5] (low, high)');
    // one unit is as long across as it is up, so slopes and angles are drawn true (unless w and h are both given)
    const unit = raw.w != null ? num(raw.w, 300, 120, 1200) / (c.xr[1] - c.xr[0]) : Math.min(300 / (c.xr[1] - c.xr[0]), 420 / (c.yr[1] - c.yr[0]));
    c.w = raw.w != null ? num(raw.w, 300, 120, 1200) : (c.xr[1] - c.xr[0]) * unit; c.h = raw.h != null ? num(raw.h, 300, 60, 1200) : (c.yr[1] - c.yr[0]) * unit;
    if (c.w < 60 || c.h < 60) return bad('axes: the ranges are too lopsided to draw (one side under 60 units): give "w" and "h"');
    const lim = { points: 16, vectors: 8, lines: 6 };
    for (const k in lim) if (Array.isArray(raw[k]) && raw[k].length > lim[k]) return bad(`axes: at most ${lim[k]} ${k}`);
    const P = (list, n, f) => (Array.isArray(list) ? list : []).map(f);
    c.points = P(raw.points, 16, p => { const at = p && pair(p.at ?? p); return at && { at, label: clip(p.label, 16) || null, color: p.color ? col(p.color) : null }; });
    c.vectors = P(raw.vectors, 8, v => { const to = v && pair(v.to ?? v); return to && { from: pair(v.from) || [0, 0], to, label: clip(v.label, 16) || null, color: v.color ? col(v.color) : null }; });
    c.lines = P(raw.lines, 6, l => { const pts = l && Array.isArray(l.points) ? l.points.slice(0, 40).map(pair) : []; return pts.length >= 2 && pts.every(Boolean) && { points: pts, label: clip(l.label, 16) || null, color: l.color ? col(l.color) : null, dash: !!l.dash }; });
    if ([c.points, c.vectors, c.lines].some(a => a.some(v => !v))) return bad('axes: each point needs "at":[x,y], each vector "to":[x,y], each line 2+ "points"');
    const off = [...c.points.map(p => p.at), ...c.vectors.flatMap(v => [v.from, v.to]), ...c.lines.flatMap(l => l.points)].find(([x, y]) => x < c.xr[0] || x > c.xr[1] || y < c.yr[0] || y > c.yr[1]);
    if (off) return bad(`axes: (${off.join(', ')}) is outside xRange / yRange: widen the ranges`);
    c.fn = raw.fn ? str(raw.fn, 20).toLowerCase() : null;
    if (c.fn && !PLOT_FN[c.fn]) return bad(`axes "fn" must be one of ${Object.keys(PLOT_FN).join(', ')}`);
    c.fnLabel = clip(raw.fnLabel, 16) || null; c.xLabel = clip(raw.xLabel, 12) || null; c.yLabel = clip(raw.yLabel, 12) || null; c.label = label;
  },
};

function arrowHead(g, parts, tip, ang, color, L = 14, width = 2.6) {
  addStroke(g, parts, `M${f1(tip[0] - L * Math.cos(ang - 0.45))} ${f1(tip[1] - L * Math.sin(ang - 0.45))} L${f1(tip[0])} ${f1(tip[1])} L${f1(tip[0] - L * Math.cos(ang + 0.45))} ${f1(tip[1] - L * Math.sin(ang + 0.45))}`, color, { width });
}

Object.assign(builders, {
  sketch(c, g, parts, r) {
    const S = c.size;
    drawIconShapes(g, parts, c.shapes, c.x, c.y, S, c.color, r);
    if (c.label) addText(g, parts, c.x + S / 2, c.y + S + 24, c.label, { size: 20, color: '#1f2328', anchor: 'middle', weight: 700 });
    if (c.sub) addText(g, parts, c.x + S / 2, c.y + S + (c.label ? 46 : 24), c.sub, { size: 16, color: '#7d848c', anchor: 'middle' });
  },
  venn(c, g, parts, r) {
    const R = 120, top = c.label ? 40 : 0, three = c.sets.length === 3;
    const cs = [[c.x + R, c.y + top + 30 + R], [c.x + R + 150, c.y + top + 30 + R]];
    if (three) cs.push([c.x + R + 75, c.y + top + 30 + R + 130]);
    if (c.label) addText(g, parts, c.x + R + 75, c.y + 24, c.label, { size: 24, color: '#1f2328', anchor: 'middle', weight: 700 });
    c.sets.forEach((s, i) => {
      const color = s.color || SET_COLORS[i], [x, y] = cs[i];
      parts.push({ el: el('circle', { cx: f1(x), cy: f1(y), r: R, fill: color, 'fill-opacity': 0.1 }, g), kind: 'fade' });
      addStroke(g, parts, roughEllipse(x, y, R, R, r), color, { width: 2.6 });
      addText(g, parts, x + (i === 2 ? 0 : i === 0 ? -30 : 30), i === 2 ? y + R + 28 : y - R - 12, s.label, { size: 21, color, anchor: 'middle', weight: 700 });
    });
    const letters = 'ABC'.slice(0, c.sets.length);
    for (const [key, items] of Object.entries(c.regions)) {
      if (!items.length) continue;
      const inn = [...key].map(k => cs[letters.indexOf(k)]), out = [...letters].filter(k => !key.includes(k)).map(k => cs[letters.indexOf(k)]);
      const mean = pts => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
      let [px, py] = mean(inn);
      if (out.length) {   // push the region's centre away from the sets it is not in
        const [ox, oy] = mean(out), d = Math.hypot(px - ox, py - oy) || 1, k = key.length === 1 ? (three ? 48 : 42) : 26;
        px += (px - ox) / d * k; py += (py - oy) / d * k;
      }
      items.forEach((t, i) => addText(g, parts, px, py + 6 + (i - (items.length - 1) / 2) * 21, t, { size: 17, color: '#1f2328', anchor: 'middle' }));
    }
  },
  cycle(c, g, parts, r) {
    const n = c.items.length, S = 56, size = 19;
    const nodes = c.items.map(it => { const tw = measureW(g, it.label, size); return it.icon ? { w: Math.max(S, tw + 8), h: S + 28 } : { w: Math.max(80, tw + 28), h: 44 }; });
    const dim = Math.max(...nodes.map(nd => Math.max(nd.w, nd.h)));
    const R = Math.max(120, (dim + 50) * n / (2 * Math.PI) * 1.25), top = c.label ? 40 : 0;
    const cx = c.x + R + dim / 2, cy = c.y + top + R + dim / 2;
    if (c.label) addText(g, parts, cx, c.y + 24, c.label, { size: 24, color: '#1f2328', anchor: 'middle', weight: 700 });
    const ang = i => -Math.PI / 2 + i * 2 * Math.PI / n, half = nd => (Math.max(nd.w, nd.h) / 2 + 14) / R;
    // the arrows first, along the circle from each stage to the next
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a0 = ang(i) + half(nodes[i]), a1 = ang(i) + 2 * Math.PI / n - half(nodes[j]);
      if (a1 <= a0) continue;
      const pts = []; for (let k = 0; k <= 16; k++) { const a = a0 + (a1 - a0) * k / 16; pts.push([cx + R * Math.cos(a), cy + R * Math.sin(a)]); }
      addStroke(g, parts, smoothPath(pts), '#5b636b', { width: 2.4 });
      arrowHead(g, parts, pts[16], a1 + Math.PI / 2, '#5b636b', 13, 2.4);
    }
    c.items.forEach((it, i) => {
      const nd = nodes[i], nx = cx + R * Math.cos(ang(i)), ny = cy + R * Math.sin(ang(i)), hl = c.highlight.includes(i), color = hl ? '#e07800' : c.color;
      if (it.icon) {
        drawIconShapes(g, parts, WB_ICONS.shapes[iconKey(it.icon)], nx - S / 2, ny - nd.h / 2, S, color, r);
        addText(g, parts, nx, ny + nd.h / 2 - 2, it.label, { size, color: '#1f2328', anchor: 'middle', weight: 700 });
      } else {
        addFill(g, parts, rrPath(nx - nd.w / 2, ny - nd.h / 2, nd.w, nd.h, 10), color, hl ? 0.32 : 0.12);
        addStroke(g, parts, roughRect(nx - nd.w / 2, ny - nd.h / 2, nd.w, nd.h, r), color, { width: hl ? 3.2 : 2.2 });
        addText(g, parts, nx, ny + 7, it.label, { size, color, anchor: 'middle', weight: 700 });
      }
    });
    if (c.center) addText(g, parts, cx, cy + 8, c.center, { size: 22, color: '#7d848c', anchor: 'middle', weight: 700 });
  },
  parts(c, g, parts, r) {
    const S = c.size, k = S / 100, size = 19, top = c.label ? 40 : 0;
    const left = c.parts.filter(p => p.at[0] < 50).sort((a, b) => a.at[1] - b.at[1]), right = c.parts.filter(p => p.at[0] >= 50).sort((a, b) => a.at[1] - b.at[1]);
    const lw = left.length ? Math.max(...left.map(p => measureW(g, p.label, size))) : 0;
    const x0 = c.x + (left.length ? lw + 60 : 0), y0 = c.y + top + 10;
    if (c.label) addText(g, parts, x0 + S / 2, c.y + 24, c.label, { size: 24, color: '#1f2328', anchor: 'middle', weight: 700 });
    drawIconShapes(g, parts, c.shapes || WB_ICONS.shapes[iconKey(c.icon)], x0, y0, S, c.color, r);
    for (const [side, list] of [['left', left], ['right', right]]) {
      let prev = -Infinity;
      for (const p of list) {
        const px = x0 + p.at[0] * k, py = y0 + p.at[1] * k, ly = Math.max(py + 6, prev + 28); prev = ly;
        const lx = side === 'left' ? x0 - 40 : x0 + S + 40, color = p.color || '#1d6fb8';
        addStroke(g, parts, roughSeg(px, py, side === 'left' ? lx + 6 : lx - 6, ly - 6, r, 0.5), '#7d848c', { width: 1.6 });
        parts.push({ el: el('circle', { cx: f1(px), cy: f1(py), r: 4, fill: color }, g), kind: 'fade' });
        addText(g, parts, lx, ly, p.label, { size, color, anchor: side === 'left' ? 'end' : 'start', weight: 700 });
      }
    }
  },
  pie(c, g, parts, r) {
    const R = c.r, top = c.label ? 40 : 0, cx = c.x + R, cy = c.y + top + R + 10, sum = c.values.reduce((a, b) => a + b, 0);
    if (c.label) addText(g, parts, cx, c.y + 24, c.label, { size: 24, color: '#1f2328', anchor: 'middle', weight: 700 });
    let a0 = -Math.PI / 2;
    c.values.forEach((v, i) => {
      const a1 = a0 + v / sum * 2 * Math.PI, color = (c.colors && c.colors[i]) || PIE_COLORS[i], hl = c.highlight.includes(i);
      const p0 = [cx + R * Math.cos(a0), cy + R * Math.sin(a0)], p1 = [cx + R * Math.cos(a1), cy + R * Math.sin(a1)];
      addFill(g, parts, `M${f1(cx)} ${f1(cy)} L${f1(p0[0])} ${f1(p0[1])} A${R} ${R} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${f1(p1[0])} ${f1(p1[1])} Z`, color, hl ? 0.55 : 0.28);
      addStroke(g, parts, roughSeg(cx, cy, p0[0], p0[1], r, 0.4), '#1f2328', { width: 2 });
      const am = (a0 + a1) / 2, lx = cx + (R + 16) * Math.cos(am), ly = cy + (R + 16) * Math.sin(am) + 6 + (Math.sin(am) > 0.3 ? 10 : 0);
      const pct = Math.round(v / sum * 100), name = c.labels && c.labels[i] ? `${c.labels[i]} ${pct}%` : `${pct}%`;
      addText(g, parts, lx, ly, name, { size: 18, color: hl ? '#e07800' : '#1f2328', anchor: Math.cos(am) > 0.25 ? 'start' : Math.cos(am) < -0.25 ? 'end' : 'middle', weight: hl ? 700 : null });
      a0 = a1;
    });
    addStroke(g, parts, roughEllipse(cx, cy, R, R, r), '#1f2328', { width: 2.4 });
    if (c.donut) {
      parts.push({ el: el('circle', { cx: f1(cx), cy: f1(cy), r: f1(R * 0.5), fill: '#ffffff' }, g), kind: 'fade' });
      addStroke(g, parts, roughEllipse(cx, cy, R * 0.5, R * 0.5, r), '#1f2328', { width: 2 });
    }
  },
  axes(c, g, parts, r) {
    const [xa, xb] = c.xr, [ya, yb] = c.yr, w = c.w, h = c.h, top = c.label ? 40 : 0, x0 = c.x + 30, y0 = c.y + top + 10;
    const X = v => x0 + (v - xa) / (xb - xa) * w, Y = v => y0 + h - (v - ya) / (yb - ya) * h;
    if (c.label) addText(g, parts, x0 + w / 2, c.y + 24, c.label, { size: 24, color: '#1f2328', anchor: 'middle', weight: 700 });
    const sx = niceStep((xb - xa) / 8), sy = niceStep((yb - ya) / 8), ticks = (a, b, s) => { const t = []; for (let v = Math.ceil(a / s) * s, k = 0; v <= b + 1e-9 && k < 40; v += s, k++) t.push(+v.toFixed(6)); return t; };
    const tx = ticks(xa, xb, sx), ty = ticks(ya, yb, sy);
    let gd = ''; for (const v of tx) gd += `M${f1(X(v))} ${f1(y0)} V${f1(y0 + h)} `; for (const v of ty) gd += `M${f1(x0)} ${f1(Y(v))} H${f1(x0 + w)} `;
    parts.push({ el: el('path', { d: gd, fill: 'none', stroke: '#e3e6ea', 'stroke-width': 1.1 }, g), kind: 'fade' });
    const axY = ya <= 0 && yb >= 0 ? Y(0) : y0 + h, axX = xa <= 0 && xb >= 0 ? X(0) : x0;
    addStroke(g, parts, roughSeg(x0 - 6, axY, x0 + w + 12, axY, r, 0.5) + ' ' + roughSeg(axX, y0 + h + 6, axX, y0 - 12, r, 0.5), '#1f2328', { width: 2.2 });
    arrowHead(g, parts, [x0 + w + 12, axY], 0, '#1f2328', 10, 2.2); arrowHead(g, parts, [axX, y0 - 12], -Math.PI / 2, '#1f2328', 10, 2.2);
    // every piece of writing placed so far, so labels added later can keep off it
    const taken = [], mark = (x, y, t, size, anchor) => { const w = measureW(g, t, size); taken.push({ x: anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x, y: y - size, width: w, height: size * 1.25 }); };
    const free = b => !taken.some(t => overlaps(b, t, 2));
    for (const v of tx) if (v !== 0) { addText(g, parts, X(v), axY + 20, String(v), { size: 14, color: '#7d848c', anchor: 'middle' }); mark(X(v), axY + 20, String(v), 14, 'middle'); }
    for (const v of ty) if (v !== 0) { addText(g, parts, axX - 8, Y(v) + 5, String(v), { size: 14, color: '#7d848c', anchor: 'end' }); mark(axX - 8, Y(v) + 5, String(v), 14, 'end'); }
    if (c.xLabel) addText(g, parts, x0 + w + 18, axY + 6, c.xLabel, { size: 18, color: '#5b636b', weight: 700 });
    if (c.yLabel) addText(g, parts, axX, y0 - 22, c.yLabel, { size: 18, color: '#5b636b', anchor: 'middle', weight: 700 });
    if (c.fn) {   // the curve, cut where it leaves the plane
      const f = PLOT_FN[c.fn], segs = [[]];
      for (let i = 0; i <= 120; i++) { const x = xa + (xb - xa) * i / 120, y = f(x); if (Number.isFinite(y) && y >= ya && y <= yb) segs[segs.length - 1].push([X(x), Y(y)]); else if (segs[segs.length - 1].length) segs.push([]); }
      const d = segs.filter(s => s.length >= 2).map(smoothPath).join(' ');
      if (d) addStroke(g, parts, d, c.color, { width: 3 });
      const last = segs.filter(s => s.length >= 2).pop();
      if (c.fnLabel && last) addText(g, parts, last[last.length - 1][0] + 6, last[last.length - 1][1] - 8, c.fnLabel, { size: 18, color: c.color, weight: 700 });
    }
    for (const l of c.lines) {
      const color = l.color || '#7a48c2', pts = l.points.map(([x, y]) => [X(x), Y(y)]);
      addStroke(g, parts, pts.slice(1).map((p, i) => roughSeg(pts[i][0], pts[i][1], p[0], p[1], r, 0.5)).join(' '), color, { width: 2.6, dash: l.dash });
      if (l.label) addText(g, parts, pts[pts.length - 1][0] + 6, pts[pts.length - 1][1] - 6, l.label, { size: 17, color });
    }
    for (const v of c.vectors) {
      const color = v.color || '#d1382c', p0 = [X(v.from[0]), Y(v.from[1])], p1 = [X(v.to[0]), Y(v.to[1])];
      addStroke(g, parts, roughSeg(p0[0], p0[1], p1[0], p1[1], r, 0.4), color, { width: 3 });
      arrowHead(g, parts, p1, Math.atan2(p1[1] - p0[1], p1[0] - p0[0]), color, 13, 3);
      if (v.label) addText(g, parts, (p0[0] + p1[0]) / 2 + 8, (p0[1] + p1[1]) / 2 - 8, v.label, { size: 18, color, weight: 700 });
    }
    for (const p of c.points) {
      const color = p.color || c.color, px = X(p.at[0]), py = Y(p.at[1]);
      parts.push({ el: el('circle', { cx: f1(px), cy: f1(py), r: 5.5, fill: color }, g), kind: 'fade' });
      // the label goes in the first corner round the point that is clear of the ticks and the other labels
      const t = p.label || `(${p.at[0]}, ${p.at[1]})`, w = measureW(g, t, 17);
      const spots = [[px + 9, py - 9, 'start'], [px - 9, py - 9, 'end'], [px + 9, py + 22, 'start'], [px - 9, py + 22, 'end']];
      const box = ([x, y, an]) => ({ x: an === 'end' ? x - w : x, y: y - 17, width: w, height: 21 });
      const at = spots.find(sp => free(box(sp))) || spots[0];
      addText(g, parts, at[0], at[1], t, { size: 17, color, anchor: at[2] }); taken.push(box(at));
    }
  },
});
