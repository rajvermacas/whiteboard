/* Whiteboard Teacher — 3D, drawn the way a teacher draws it on a board (not a model you can spin):
 *   solid   a cube, cuboid, pyramid, prism, cylinder, cone, sphere or hemisphere, hidden edges dashed, with measured
 *           edges labelled (l, w, h, r, …) and one face shaded if asked
 *   axes3d  x, y, z axes over a floor grid, with points (dashed drop lines to the floor), vectors, lines and a surface
 * One view for both: x comes toward the viewer (lower left), y goes right, z up (a right-handed textbook view), turned
 * `turn` degrees about z and seen `tilt` degrees from above, projected without perspective.
 * The normalisers join MORE_SHAPES (shapes2.js) and reject what cannot be drawn with the reason in normalizeWhy. */
'use strict';
const SOLID_SHAPES = ['cube', 'cuboid', 'pyramid', 'prism', 'cylinder', 'cone', 'sphere', 'hemisphere'];
// the measures each solid has (its proportions in "dims", their names in "labels") and their default proportions
const SOLID_DIMS = {
  cube: { a: 1 }, cuboid: { l: 1.6, w: 1, h: 1.1 }, pyramid: { l: 1, w: 1, h: 1.1 }, prism: { b: 1, h: 0.85, l: 1.7 },
  cylinder: { r: 0.5, h: 1.2 }, cone: { r: 0.55, h: 1.2 }, sphere: { r: 1 }, hemisphere: { r: 1 },
};
const SOLID_LABELS = { cone: ['r', 'h', 's'] };   // s: the slant height, which is measured, not given
const SOLID_SHADE = { cube: ['top', 'front', 'side', 'base'], cuboid: ['top', 'front', 'side', 'base'], pyramid: ['base', 'front', 'side'], prism: ['front', 'top', 'side', 'base'], cylinder: ['top', 'base'], cone: ['base'], hemisphere: ['base'] };
const SURFACES = { paraboloid: (x, y) => x * x + y * y, saddle: (x, y) => x * x - y * y, wave: (x, y) => Math.sin(x) * Math.cos(y) };

function view3d(turn, tilt) {
  const a = turn * Math.PI / 180, e = tilt * Math.PI / 180, sa = Math.sin(a), ca = Math.cos(a), se = Math.sin(e), ce = Math.cos(e);
  return { p: ([x, y, z]) => [-x * sa + y * ca, (x * ca + y * sa) * se - z * ce], toViewer: [ca * ce, sa * ce, se], se };
}
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lineD = (A, B) => `M${f1(A[0])} ${f1(A[1])} L${f1(B[0])} ${f1(B[1])}`;
// a label next to point m, pushed `gap` away from point o (the middle of the drawing), so it sits outside
function labelOut(g, parts, m, o, text, color, gap = 14, size = 19) {
  let dx = m[0] - o[0], dy = m[1] - o[1]; const n = Math.hypot(dx, dy) || 1; dx /= n; dy /= n;
  const x = m[0] + dx * gap, y = m[1] + dy * gap + size * 0.35;
  addText(g, parts, x, y, text, { size, color, anchor: dx > 0.35 ? 'start' : dx < -0.35 ? 'end' : 'middle', font: 'math' });
}

const SHAPES3D = {
  solid(c, raw, label) {
    const kind = String(raw.cmd || raw.type || '').toLowerCase(), shape = String(raw.shape ?? (SOLID_SHAPES.includes(kind) ? kind : '')).toLowerCase();
    if (!SOLID_SHAPES.includes(shape)) return bad(`solid needs "shape": one of ${SOLID_SHAPES.join(', ')}`);
    const keys = Object.keys(SOLID_DIMS[shape]), dims = { ...SOLID_DIMS[shape] };
    if (raw.dims != null) {
      if (typeof raw.dims !== 'object' || Array.isArray(raw.dims)) return bad(`solid "dims" is an object of ${keys.join(', ')} (the proportions), like {"${keys[0]}":2}`);
      for (const [k, v] of Object.entries(raw.dims)) {
        if (!keys.includes(k)) return bad(`a ${shape} has dims ${keys.join(', ')}, not "${k}"`);
        if (!finite(v) || Number(v) <= 0) return bad(`solid dims.${k} must be a positive number`);
        dims[k] = Number(v);
      }
      const vals = Object.values(dims); if (Math.max(...vals) / Math.min(...vals) > 6) return bad('solid dims are too lopsided to draw (more than 6 to 1)');
    }
    const lk = SOLID_LABELS[shape] || keys, labels = {};
    if (raw.labels != null) {
      if (typeof raw.labels !== 'object' || Array.isArray(raw.labels)) return bad(`solid "labels" is an object naming the measures ${lk.join(', ')}, like {"${lk[0]}":"5 cm"}`);
      for (const [k, v] of Object.entries(raw.labels)) { if (!lk.includes(k)) return bad(`a ${shape} has labels ${lk.join(', ')}, not "${k}"`); labels[k] = clip(v, 12); }
    }
    c.shade = raw.shade ? String(raw.shade).toLowerCase() : null;
    if (c.shade && !(SOLID_SHADE[shape] || []).includes(c.shade)) return bad(`a ${shape} can shade ${(SOLID_SHADE[shape] || ['nothing']).join(', ')}`);
    c.shape = shape; c.dims = dims; c.labels = labels; c.size = num(raw.size, 170, 80, 400);
    c.turn = num(raw.turn, 25, 0, 70); c.tilt = num(raw.tilt, 25, 10, 45);
    c.label = label; c.sub = clip(raw.sub, 26) || null; c.color = col(raw.color, '#1d6fb8');
  },
  axes3d(c, raw, label) {
    if (['x', 'y', 'z'].some(k => Array.isArray(raw[k]))) return bad('axes3d ranges are "xRange", "yRange", "zRange" (x, y are its position)');
    for (const k of ['x', 'y', 'z']) {
      const r = range(raw[k + 'Range'] ?? raw[k + 'r']);
      if (!r || r[0] > 0 || r[1] <= 0) return bad(`axes3d needs "${k}Range" like [0, 4] or [-3, 3]: low ≤ 0 < high`);
      if (r[1] - r[0] > 12) return bad(`axes3d ${k}Range spans more than 12`);
      c[k + 'r'] = r;
    }
    c.unit = raw.unit != null ? num(raw.unit, 40, 12, 90) : null;   // unset: fitted to the ranges when drawn (so an update of the ranges re-fits it)
    const lim = { points: 8, vectors: 6, lines: 6 };
    for (const k in lim) if (Array.isArray(raw[k]) && raw[k].length > lim[k]) return bad(`axes3d: at most ${lim[k]} ${k}`);
    const tri = v => Array.isArray(v) && v.length === 3 && v.every(finite) ? v.map(Number) : null;
    const L = list => Array.isArray(list) ? list : [];
    c.points = L(raw.points).map(p => { const at = p && tri(p.at ?? p); return at && { at, label: clip(p.label, 16) || null }; });
    c.vectors = L(raw.vectors).map(v => { const to = v && tri(v.to ?? v); return to && { from: tri(v.from) || [0, 0, 0], to, label: clip(v.label, 12) || null, color: v.color ? col(v.color) : null }; });
    c.lines = L(raw.lines).map(l => { const a = l && tri(l.from), b = l && tri(l.to); return a && b && { from: a, to: b, label: clip(l.label, 14) || null, dash: !!l.dash }; });
    if ([c.points, c.vectors, c.lines].some(a => a.some(v => !v))) return bad('axes3d: each point needs "at":[x,y,z], each vector "to":[x,y,z], each line "from" and "to" [x,y,z]');
    const off = [...c.points.map(p => p.at), ...c.vectors.flatMap(v => [v.from, v.to]), ...c.lines.flatMap(l => [l.from, l.to])]
      .find(q => ['x', 'y', 'z'].some((k, i) => q[i] < c[k + 'r'][0] || q[i] > c[k + 'r'][1]));
    if (off) return bad(`axes3d: (${off.join(', ')}) is outside the ranges: widen them`);
    c.surface = raw.surface ? String(raw.surface).toLowerCase() : null;
    if (c.surface === 'plane') {
      const k = Array.isArray(raw.coef) && raw.coef.length === 3 && raw.coef.every(finite) ? raw.coef.map(Number) : null;
      if (!k) return bad('axes3d surface "plane" needs "coef":[a,b,c] for z = a·x + b·y + c'); c.coef = k;
    } else if (c.surface && !SURFACES[c.surface]) return bad(`axes3d "surface" must be one of ${Object.keys(SURFACES).join(', ')}, plane`);
    if (c.surface) {   // most of it must lie inside the z range, or the mesh is cut to shreds
      const f = c.surface === 'plane' ? (x, y) => c.coef[0] * x + c.coef[1] * y + c.coef[2] : SURFACES[c.surface];
      const zs = []; for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) zs.push(f(c.xr[0] + (c.xr[1] - c.xr[0]) * i / 20, c.yr[0] + (c.yr[1] - c.yr[0]) * j / 20));
      const outside = zs.filter(z => z < c.zr[0] || z > c.zr[1]).length / zs.length, lo = Math.min(...zs), hi = Math.max(...zs);
      if (outside > 0.2) return bad(`axes3d: over these x and y ranges the ${c.surface} goes from z = ${+lo.toFixed(2)} to ${+hi.toFixed(2)}, mostly outside zRange: widen zRange or narrow xRange / yRange`);
    }
    c.surfaceLabel = clip(raw.surfaceLabel, 18) || null;
    c.turn = num(raw.turn, 25, 0, 80); c.tilt = num(raw.tilt, 22, 10, 45);
    c.xLabel = clip(raw.xLabel, 8) || 'x'; c.yLabel = clip(raw.yLabel, 8) || 'y'; c.zLabel = clip(raw.zLabel, 8) || 'z';
    c.label = label; c.color = col(raw.color, '#1d6fb8');
  },
};
Object.assign(MORE_SHAPES, SHAPES3D);

// flat-faced solids: vertices, faces (each with its name for shading) and which measure each edge shows
function polyhedron(shape, d) {
  if (shape === 'cube' || shape === 'cuboid') {
    const [w, l, h] = shape === 'cube' ? [d.a, d.a, d.a] : [d.w, d.l, d.h];
    const V = [[0, 0, 0], [w, 0, 0], [w, l, 0], [0, l, 0], [0, 0, h], [w, 0, h], [w, l, h], [0, l, h]];
    return { V, F: [[[0, 1, 2, 3], 'base'], [[4, 5, 6, 7], 'top'], [[1, 2, 6, 5], 'front'], [[2, 3, 7, 6], 'side'], [[0, 3, 7, 4], 'back'], [[0, 1, 5, 4], 'left']],
      edge: (a, b) => { const u = V[a], v = V[b]; return u[0] !== v[0] ? 'w' : u[1] !== v[1] ? 'l' : 'h'; } };
  }
  if (shape === 'pyramid') {
    const V = [[0, 0, 0], [d.w, 0, 0], [d.w, d.l, 0], [0, d.l, 0], [d.w / 2, d.l / 2, d.h]];
    return { V, F: [[[0, 1, 2, 3], 'base'], [[1, 2, 4], 'front'], [[2, 3, 4], 'side'], [[3, 0, 4], 'back'], [[0, 1, 4], 'left']],
      edge: (a, b) => a === 4 || b === 4 ? 'slant' : V[a][0] !== V[b][0] ? 'w' : 'l', height: [[d.w / 2, d.l / 2, 0], V[4]] };
  }
  // prism: a triangle (base b along y, height h up) at each end, the length l along x toward the viewer
  const V = [[0, 0, 0], [0, d.b, 0], [0, d.b / 2, d.h], [d.l, 0, 0], [d.l, d.b, 0], [d.l, d.b / 2, d.h]];
  return { V, F: [[[3, 4, 5], 'front'], [[0, 1, 2], 'back'], [[0, 1, 4, 3], 'base'], [[1, 2, 5, 4], 'side'], [[0, 2, 5, 3], 'top']],
    edge: (a, b) => V[a][0] !== V[b][0] ? 'l' : V[a][1] !== V[b][1] && V[a][2] === V[b][2] ? 'b' : 'tri', height: [[d.l, d.b / 2, 0], V[5]] };
}

function drawPolyhedron(c, g, parts, r, vw) {
  const { V, F, edge, height } = polyhedron(c.shape, c.dims);
  const ext = Math.max(...V.flat()) || 1, k = c.size / ext / 1.25;
  const raw = V.map(v => vw.p(v.map(x => x * k))), mnx = Math.min(...raw.map(q => q[0])), mny = Math.min(...raw.map(q => q[1]));
  const P = v => { const q = vw.p(v.map(x => x * k)); return [c.x + q[0] - mnx, c.y + q[1] - mny]; };
  const S = V.map(P), cen = V.reduce((s, v) => s.map((t, i) => t + v[i] / V.length), [0, 0, 0]), c2 = P(cen);
  const visible = F.map(([f]) => {   // outward normal toward the viewer
    const [A, B, C] = f.map(i => V[i]), u = B.map((t, i) => t - A[i]), w = C.map((t, i) => t - A[i]);
    let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (dot3(n, A.map((t, i) => t - cen[i])) < 0) n = n.map(t => -t);
    return dot3(n, vw.toViewer) > 1e-9;
  });
  const edges = new Map();
  F.forEach(([f], i) => f.forEach((a, j) => { const b = f[(j + 1) % f.length], key = Math.min(a, b) + '-' + Math.max(a, b); edges.set(key, edges.get(key) || visible[i]); }));
  const poly = f => 'M' + f.map(i => S[i].map(f1).join(' ')).join(' L') + ' Z';
  addFill(g, parts, F.filter((_, i) => visible[i]).map(([f]) => poly(f)).join(' '), c.color, 0.1);
  if (c.shade) { const f = F.find(([, name]) => name === c.shade); if (f) addFill(g, parts, poly(f[0]), '#e07800', 0.3); }
  let solid = '', hidden = '';
  for (const [key, vis] of edges) { const [a, b] = key.split('-').map(Number), s = roughSeg(S[a][0], S[a][1], S[b][0], S[b][1], r, 0.5) + ' '; if (vis) solid += s; else hidden += s; }
  if (hidden) addStroke(g, parts, hidden, c.color, { width: 2, dash: true });
  addStroke(g, parts, solid, c.color, { width: 3 });
  // each measure goes on one visible edge of its kind: lengths on the lowest one, heights on the rightmost
  const L = c.labels, lab = '#7a48c2', vis = [...edges].filter(([, v]) => v).map(([key]) => key.split('-').map(Number));
  const mid = ([a, b]) => [(S[a][0] + S[b][0]) / 2, (S[a][1] + S[b][1]) / 2];
  const pick = (kind, by) => { const es = vis.filter(([a, b]) => edge(a, b) === kind); return es.length ? es.reduce((m, e) => by(mid(e)) > by(mid(m)) ? e : m) : null; };
  const put = (text, kind, by) => { const e = text && pick(kind, by); if (e) labelOut(g, parts, mid(e), c2, text, lab); };
  if (c.shape === 'cube') { put(L.a, 'l', m => m[1]); put(L.a, 'h', m => m[0]); }
  else if (c.shape === 'cuboid') { put(L.l, 'l', m => m[1]); put(L.w, 'w', m => m[1]); put(L.h, 'h', m => m[0]); }
  else if (c.shape === 'pyramid') { put(L.l, 'l', m => m[1]); put(L.w, 'w', m => m[1]); }
  else { put(L.b, 'b', m => m[1]); put(L.l, 'l', m => m[1]); }
  if (height && L.h) {   // the height: a dashed line straight up to the top, named beside it
    const A = P(height[0]), B = P(height[1]);
    addStroke(g, parts, lineD(A, B), lab, { width: 2, dash: true });
    addText(g, parts, (A[0] + B[0]) / 2 + 7, (A[1] + B[1]) / 2 + 12, L.h, { size: 19, color: lab, font: 'math' });
  }
}

// round solids: a circle seen from `tilt` above is an ellipse; the back half of a rim that is hidden is dashed
function drawRound(c, g, parts, r, vw) {
  const d = c.dims, ext = c.shape === 'cylinder' || c.shape === 'cone' ? Math.max(2 * d.r, d.h) : 2 * d.r, k = c.size / ext / 1.15;
  const R = d.r * k, ry = R * vw.se, lab = '#7a48c2', cx = c.x + R;
  const arc = (y, top) => `M${f1(cx - R)} ${f1(y)} A${f1(R)} ${f1(ry)} 0 0 ${top ? 1 : 0} ${f1(cx + R)} ${f1(y)}`;
  const radius = (y, text, above) => {   // a short name sits on the radius, a long one just outside the rim
    addStroke(g, parts, lineD([cx, y], [cx + R, y]), lab, { width: 2, dash: true }); if (!text) return;
    if (measureW(g, text, 19) > R * 0.35) addText(g, parts, cx + R + 9, y + 6, text, { size: 19, color: lab, font: 'math' });
    else addText(g, parts, cx + R / 2, y + (above ? -7 : 20), text, { size: 19, color: lab, anchor: 'middle', font: 'math' });
  };
  if (c.shape === 'sphere') {
    const cy = c.y + R;
    addFill(g, parts, roughEllipse(cx, cy, R, R, r, 1), c.color, 0.1);
    addStroke(g, parts, roughEllipse(cx, cy, R, R, r, 1.04), c.color, { width: 3 });
    addStroke(g, parts, arc(cy, true), c.color, { width: 2, dash: true });
    addStroke(g, parts, arc(cy, false), c.color, { width: 2.4 });
    radius(cy, c.labels.r, true);
    return;
  }
  if (c.shape === 'hemisphere') {   // dome up on its flat round base
    const by = c.y + R, dome = `M${f1(cx - R)} ${f1(by)} A${f1(R)} ${f1(R)} 0 0 1 ${f1(cx + R)} ${f1(by)}`;
    addFill(g, parts, dome + ` A${f1(R)} ${f1(ry)} 0 0 1 ${f1(cx - R)} ${f1(by)} Z`, c.color, 0.1);
    if (c.shade === 'base') addFill(g, parts, roughEllipse(cx, by, R, ry, r, 1), '#e07800', 0.3);
    addStroke(g, parts, arc(by, true), c.color, { width: 2, dash: true });
    addStroke(g, parts, dome + ' ' + arc(by, false), c.color, { width: 3 });
    radius(by, c.labels.r, true);
    return;
  }
  const H = d.h * k * Math.cos(Math.asin(vw.se)), cone = c.shape === 'cone', top = c.y + (cone ? 0 : ry), bot = top + H;
  const body = cone ? `M${f1(cx - R)} ${f1(bot)} L${f1(cx)} ${f1(top)} L${f1(cx + R)} ${f1(bot)} A${f1(R)} ${f1(ry)} 0 0 1 ${f1(cx - R)} ${f1(bot)} Z`
    : `M${f1(cx - R)} ${f1(top)} L${f1(cx - R)} ${f1(bot)} A${f1(R)} ${f1(ry)} 0 0 0 ${f1(cx + R)} ${f1(bot)} L${f1(cx + R)} ${f1(top)} A${f1(R)} ${f1(ry)} 0 0 0 ${f1(cx - R)} ${f1(top)} Z`;
  addFill(g, parts, body, c.color, 0.1);
  if (c.shade === 'top' && !cone) addFill(g, parts, roughEllipse(cx, top, R, ry, r, 1), '#e07800', 0.3);
  if (c.shade === 'base') addFill(g, parts, roughEllipse(cx, bot, R, ry, r, 1), '#e07800', 0.3);
  const sides = cone ? `M${f1(cx - R)} ${f1(bot)} L${f1(cx)} ${f1(top)} L${f1(cx + R)} ${f1(bot)}` : `${lineD([cx - R, top], [cx - R, bot])} ${lineD([cx + R, top], [cx + R, bot])}`;
  addStroke(g, parts, arc(bot, true), c.color, { width: 2, dash: true });
  addStroke(g, parts, arc(bot, false) + ' ' + sides + (cone ? '' : ' ' + roughEllipse(cx, top, R, ry, r, 1.04)), c.color, { width: 3 });
  const L = c.labels;
  if (cone) {
    radius(bot, L.r, true);
    if (L.h) { addStroke(g, parts, lineD([cx, top], [cx, bot]), lab, { width: 2, dash: true }); const my = (top + bot) / 2, roomy = measureW(g, L.h, 19) < R / 2 - 14;   // inside the cone if it fits, else outside its left side
      addText(g, parts, roomy ? cx - 7 : cx - R / 2 - 12, my + 6, L.h, { size: 19, color: lab, anchor: 'end', font: 'math' }); }
    if (L.s) labelOut(g, parts, [(cx + R + cx) / 2, (top + bot) / 2], [cx, (top + bot) / 2 + 20], L.s, lab);
  } else {
    radius(top, L.r, true);
    if (L.h) addText(g, parts, cx + R + 9, Math.max((top + bot) / 2 + 6, top + 34), L.h, { size: 19, color: lab, font: 'math' });
  }
}

Object.assign(builders, {
  solid(c, g, parts, r) {
    const vw = view3d(c.turn, c.tilt);
    if (['cylinder', 'cone', 'sphere', 'hemisphere'].includes(c.shape)) drawRound(c, g, parts, r, vw); else drawPolyhedron(c, g, parts, r, vw);
    const bb = g.getBBox();
    if (c.label) addText(g, parts, bb.x + bb.width / 2, bb.y + bb.height + 28, c.label, { size: 21, anchor: 'middle', weight: 700 });
    if (c.sub) addText(g, parts, bb.x + bb.width / 2, bb.y + bb.height + (c.label ? 50 : 28), c.sub, { size: 16, color: '#7d848c', anchor: 'middle' });
  },
  axes3d(c, g, parts, r) {
    const vw = view3d(c.turn, c.tilt), R = [c.xr, c.yr, c.zr], U = c.unit || clamp(220 / Math.max(...R.map(([a, b]) => b - a)), 18, 70);
    // place the drawing so its corner of the box (all lows/highs) starts at c.x, c.y
    const corners = [0, 1].flatMap(i => [0, 1].flatMap(j => [0, 1].map(k => vw.p([R[0][i] * U, R[1][j] * U, R[2][k] * U]))));
    const top = c.label ? 44 : 0, ox = c.x + 30 - Math.min(...corners.map(q => q[0])), oy = c.y + top + 30 - Math.min(...corners.map(q => q[1]));
    const P = v => { const q = vw.p(v.map(t => t * U)); return [ox + q[0], oy + q[1]]; };
    const taken = [], box = (x, y, t, size, anchor) => { const w = measureW(g, t, size); return { x: anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x, y: y - size, width: w, height: size * 1.25 }; };
    const free = b => !taken.some(t => overlaps(b, t, 2));
    const write = (x, y, t, o) => { addText(g, parts, x, y, t, o); taken.push(box(x, y, t, o.size, o.anchor)); };
    // the floor grid (z = 0) at every whole unit
    let grid = '';
    for (let i = Math.ceil(c.xr[0]); i <= c.xr[1]; i++) grid += lineD(P([i, c.yr[0], 0]), P([i, c.yr[1], 0])) + ' ';
    for (let j = Math.ceil(c.yr[0]); j <= c.yr[1]; j++) grid += lineD(P([c.xr[0], j, 0]), P([c.xr[1], j, 0])) + ' ';
    parts.push({ el: el('path', { d: grid, fill: 'none', stroke: '#e3e6ea', 'stroke-width': 1.1 }, g), kind: 'fade' });
    // the axes, each a little past its range, with ticks named every few units
    const AX = [['#d1382c', c.xLabel], ['#2a8a3e', c.yLabel], ['#1d6fb8', c.zLabel]];
    AX.forEach(([color, name], i) => {
      const lo = [0, 0, 0], hi = [0, 0, 0]; lo[i] = R[i][0]; hi[i] = R[i][1] + 0.7;
      const A = P(lo), B = P(hi), ang = Math.atan2(B[1] - A[1], B[0] - A[0]);
      addStroke(g, parts, roughSeg(A[0], A[1], B[0], B[1], r, 0.4), color, { width: 2.4 });
      arrowHead(g, parts, B, ang, color, 11, 2.4);
      write(B[0] + 13 * Math.cos(ang), B[1] + 13 * Math.sin(ang) + 7, name, { size: 21, color, anchor: Math.cos(ang) > 0.3 ? 'start' : Math.cos(ang) < -0.3 ? 'end' : 'middle', font: 'math' });
      const step = Math.max(1, niceStep((R[i][1] - R[i][0]) / 5));
      for (let v = Math.ceil(R[i][0] / step) * step; v <= R[i][1] + 1e-9; v += step) {
        if (Math.abs(v) < 1e-9) continue;
        const at = [0, 0, 0]; at[i] = v; const q = P(at), t = String(+v.toFixed(4));
        parts.push({ el: el('circle', { cx: f1(q[0]), cy: f1(q[1]), r: 2.2, fill: color }, g), kind: 'fade' });
        const [tx, ty, an] = i === 2 ? [q[0] - 8, q[1] + 5, 'end'] : [q[0] + (i === 0 ? -8 : 0), q[1] + 19, i === 0 ? 'end' : 'middle'];
        if (free(box(tx, ty, t, 14, an))) write(tx, ty, t, { size: 14, color: '#7d848c', anchor: an });   // a tick name that would sit on another is left out
      }
    });
    if (c.surface) {   // a wire mesh, cut where it leaves the z range
      const f = c.surface === 'plane' ? (x, y) => c.coef[0] * x + c.coef[1] * y + c.coef[2] : SURFACES[c.surface], n = 10, m = 24;
      let d = '', hi = null;
      const run = pts => { let pen = false; for (const [x, y] of pts) { const z = f(x, y); if (!Number.isFinite(z) || z < c.zr[0] || z > c.zr[1]) { pen = false; continue; } const q = P([x, y, z]); d += (pen ? 'L' : 'M') + f1(q[0]) + ' ' + f1(q[1]) + ' '; pen = true; if (!hi || q[0] > hi[0]) hi = q; } };
      for (let i = 0; i <= n; i++) {
        const x = c.xr[0] + (c.xr[1] - c.xr[0]) * i / n, y = c.yr[0] + (c.yr[1] - c.yr[0]) * i / n;
        run(Array.from({ length: m + 1 }, (_, j) => [x, c.yr[0] + (c.yr[1] - c.yr[0]) * j / m]));
        run(Array.from({ length: m + 1 }, (_, j) => [c.xr[0] + (c.xr[1] - c.xr[0]) * j / m, y]));
      }
      if (d) addStroke(g, parts, d, c.color, { width: 1.5 });
      if (c.surfaceLabel && hi) { const spots = [[hi[0] + 10, hi[1] + 6, 'start'], [hi[0] + 10, hi[1] - 18, 'start'], [hi[0] + 10, hi[1] + 30, 'start']]; const at = spots.find(([x, y, a]) => free(box(x, y, c.surfaceLabel, 18, a))) || spots[0]; write(at[0], at[1], c.surfaceLabel, { size: 18, color: c.color, anchor: at[2], weight: 700 }); }
    }
    // a label in the first spot round point q that keeps off everything written so far
    const near = (q, t, color, size = 17) => {
      const spots = [[q[0] + 10, q[1] - 9, 'start'], [q[0] - 10, q[1] - 9, 'end'], [q[0] + 10, q[1] + 22, 'start'], [q[0] - 10, q[1] + 22, 'end'], [q[0], q[1] - 16, 'middle'], [q[0] + 14, q[1] + 6, 'start'], [q[0] - 14, q[1] + 6, 'end'],
        [q[0] + 22, q[1] - 26, 'start'], [q[0] - 22, q[1] - 26, 'end'], [q[0] + 22, q[1] + 40, 'start'], [q[0] - 22, q[1] + 40, 'end']];
      const at = spots.find(([x, y, a]) => free(box(x, y, t, size, a))) || spots[0];
      write(at[0], at[1], t, { size, color, anchor: at[2], weight: 700 });
    };
    for (const l of c.lines) {
      const A = P(l.from), B = P(l.to);
      addStroke(g, parts, roughSeg(A[0], A[1], B[0], B[1], r, 0.4), '#7a48c2', { width: 2.6, dash: l.dash });
      if (l.label) near(B, l.label, '#7a48c2');
    }
    for (const p of c.points) {   // dashed drop lines: down to the floor, then across to the x and y axes
      const [x, y, z] = p.at, A = P(p.at), F = P([x, y, 0]);
      addStroke(g, parts, [lineD(A, F), lineD(F, P([x, 0, 0])), lineD(F, P([0, y, 0]))].join(' '), '#9aa1a9', { width: 1.6, dash: true });
      parts.push({ el: el('circle', { cx: f1(A[0]), cy: f1(A[1]), r: 5.5, fill: '#7a48c2' }, g), kind: 'fade' });
      taken.push({ x: A[0] - 6, y: A[1] - 6, width: 12, height: 12 });
      near(A, p.label || `(${p.at.join(', ')})`, '#7a48c2');
    }
    for (const v of c.vectors) {
      const color = v.color || '#e07800', A = P(v.from), B = P(v.to);
      addStroke(g, parts, roughSeg(A[0], A[1], B[0], B[1], r, 0.4), color, { width: 3.2 });
      arrowHead(g, parts, B, Math.atan2(B[1] - A[1], B[0] - A[0]), color, 13, 3.2);
      if (v.label) near(B, v.label, color, 18);
    }
    const bb = g.getBBox();
    if (c.label) addText(g, parts, bb.x + bb.width / 2, bb.y - 14, c.label, { size: 24, color: '#1f2328', anchor: 'middle', weight: 700 });
  },
});
