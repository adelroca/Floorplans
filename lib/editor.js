// 2D plan editor: SVG rendering, tools, snapping, hit-testing.
import { polygonClipping, add, sub, mul, dist, norm, perp, len, projectOnSegment, boxPolygon, toBoxLocal, pointInPolygon, bbox } from './core/geometry.js';
import { analyzeFloor, floorBounds, houseSide } from './core/analysis.js';
import { wallAt, openingGeometry } from './core/ops.js';
import { CATEGORIES, roomTitle, DEFAULTS, uid } from './core/schema.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f2 = (v) => (Math.round(v * 100) / 100).toFixed(2);
const pathOf = (rings) => rings.map((r) => 'M' + r.map((p) => (Array.isArray(p) ? p[0] + ',' + p[1] : p.x + ',' + p.y)).join('L') + 'Z').join('');

export const TOOLS = {
  select: { key: 'V', label: 'Select / move' },
  wall: { key: 'W', label: 'Wall' },
  partition: { key: 'P', label: 'Partition' },
  door: { key: 'D', label: 'Door' },
  window: { key: 'N', label: 'Window' },
  skylight: { key: 'K', label: 'Skylight (velux)' },
  stair: { key: 'S', label: 'Stairwell' },
  room: { key: 'R', label: 'Room' },
  measure: { key: 'M', label: 'Measure' },
  calibrate: { key: 'C', label: 'Set scale' },
  pan: { key: 'H', label: 'Pan' },
  bgmove: { key: 'U', label: 'Move background plan' },
  bgcrop: { key: 'J', label: 'Crop background plan' },
};

export class Editor {
  constructor(svg, app) {
    this.svg = svg; this.app = app;
    this.view = { x: -2, y: -2, k: 40 }; // world top-left, px per metre
    this.tool = 'select';
    this.sel = new Set();
    this.showAreas = true; this.showBg = true; this.showGhost = true; this.snapOn = true;
    this.draft = null; // in-progress tool state
    this.hover = null; this.cursor = { x: 0, y: 0 };
    this.lenBuf = '';
    this.roomCategory = 'bedroom'; this.roomTypology = 'Private';
    this.thickness = { wall: DEFAULTS.wallThickness, partition: DEFAULTS.partitionThickness };
    this.bindEvents();
    new ResizeObserver(() => this.render()).observe(svg);
  }

  get floor() { return this.app.floor; }

  // ---------- coordinates ----------
  toWorld(e) {
    const r = this.svg.getBoundingClientRect();
    return { x: (e.clientX - r.left) / this.view.k + this.view.x, y: (e.clientY - r.top) / this.view.k + this.view.y };
  }
  px(n) { return n / this.view.k; }

  zoomAt(screen, factor) {
    const r = this.svg.getBoundingClientRect();
    const sx = screen.x - r.left, sy = screen.y - r.top;
    const wx = sx / this.view.k + this.view.x, wy = sy / this.view.k + this.view.y;
    this.view.k = Math.min(800, Math.max(4, this.view.k * factor));
    this.view.x = wx - sx / this.view.k; this.view.y = wy - sy / this.view.k;
    this.render();
  }

  fit() {
    const f = this.floor; if (!f) return;
    let b = floorBounds(f);
    const bg = f.background;
    if (bg && this.showBg && (!b || b.w < 1)) {
      const c = bg.crop || { x: 0, y: 0, w: bg.widthPx, h: bg.heightPx };
      b = { minX: bg.x + c.x / bg.pxPerM, minY: bg.y + c.y / bg.pxPerM, w: c.w / bg.pxPerM, h: c.h / bg.pxPerM };
    }
    if (!b) b = { minX: 0, minY: 0, w: 20, h: 15 };
    const r = this.svg.getBoundingClientRect();
    const k = Math.min((r.width - 80) / Math.max(b.w, 1), (r.height - 80) / Math.max(b.h, 1));
    this.view.k = Math.max(4, Math.min(400, k));
    this.view.x = b.minX - ((r.width / this.view.k) - b.w) / 2;
    this.view.y = b.minY - ((r.height / this.view.k) - b.h) / 2;
    this.render();
  }

  setTool(t) {
    this.cancelDraft();
    this.tool = t;
    this.svg.dataset.tool = t;
    this.app.onToolChange?.(t);
    this.render();
  }

  cancelDraft() {
    if (this.draft?.kind === 'wallchain' && this.draft.added) this.app.endChange();
    this.draft = null; this.lenBuf = ''; this.render();
  }

  // ---------- snapping ----------
  snap(p, from, e) {
    const guides = [];
    if (!this.snapOn || e?.shiftKey && !from) return { p, guides };
    const f = this.floor, tol = this.px(10);
    let best = null;
    // endpoints
    for (const w of f.walls) for (const q of [w.a, w.b]) {
      if (this.draft?.ignore?.has(q)) continue;
      const d = dist(p, q); if (d < tol && (!best || d < best.d)) best = { p: { ...q }, d, type: 'end' };
    }
    if (best) return { p: best.p, guides: [{ type: 'pt', p: best.p }] };
    let out = { ...p };
    // angle snapping from previous point
    if (from && !e?.shiftKey) {
      const v = sub(p, from), L = len(v);
      if (L > 0) {
        const ang = Math.atan2(v.y, v.x), step = Math.PI / 4;
        const sn = Math.round(ang / step) * step;
        if (Math.abs(sn - ang) < (7 * Math.PI) / 180) out = add(from, { x: Math.cos(sn) * L, y: Math.sin(sn) * L });
      }
    }
    // on a wall line
    let onWall = null;
    for (const w of f.walls) {
      if (this.draft?.ignoreWalls?.has(w.id)) continue;
      const pr = projectOnSegment(out, w.a, w.b);
      if (pr.d < this.px(8) && (!onWall || pr.d < onWall.d)) onWall = pr;
    }
    if (onWall) { out = onWall.point; guides.push({ type: 'pt', p: out }); }
    else {
      // align with existing endpoints (x or y)
      let ax = null, ay = null;
      for (const w of f.walls) for (const q of [w.a, w.b]) {
        if (this.draft?.ignore?.has(q)) continue;
        if (Math.abs(q.x - out.x) < this.px(6) && (!ax || Math.abs(q.x - out.x) < Math.abs(ax.x - out.x))) ax = q;
        if (Math.abs(q.y - out.y) < this.px(6) && (!ay || Math.abs(q.y - out.y) < Math.abs(ay.y - out.y))) ay = q;
      }
      if (ax && (!from || Math.abs(from.x - out.x) > 1e-6 || true)) { out.x = ax.x; guides.push({ type: 'line', a: ax, b: { ...out } }); }
      if (ay) { out.y = ay.y; guides.push({ type: 'line', a: ay, b: { ...out } }); }
      out = { x: Math.round(out.x * 100) / 100, y: Math.round(out.y * 100) / 100 };
    }
    return { p: out, guides };
  }

  // ---------- hit testing ----------
  hit(p) {
    const f = this.floor, tol = this.px(7);
    for (const o of f.openings) {
      const w = f.walls.find((x) => x.id === o.wallId); if (!w) continue;
      const g = openingGeometry(w, o);
      if (projectOnSegment(p, g.a, g.b).d < w.thickness / 2 + tol) return { type: 'opening', id: o.id };
    }
    for (const s of [...f.stairs, ...f.skylights]) if (pointInPolygon(p, boxPolygon(s))) return { type: f.stairs.includes(s) ? 'stair' : 'skylight', id: s.id };
    let bw = null;
    for (const w of f.walls) { const d = projectOnSegment(p, w.a, w.b).d; if (d < w.thickness / 2 + tol * 0.6 && (!bw || d < bw.d)) bw = { d, w }; }
    if (bw) return { type: 'wall', id: bw.w.id };
    for (const r of f.rooms) if (dist(p, r) < this.px(24)) return { type: 'room', id: r.id };
    const an = analyzeFloor(f);
    let sp = null;
    for (const s of an.spaces) if (s.room && pointInPolygon(p, s.face.poly) && (!sp || s.face.area < sp.face.area)) sp = s;
    if (sp) return { type: 'room', id: sp.room.id };
    return null;
  }

  handleAt(p) {
    if (this.sel.size !== 1) return null;
    const id = [...this.sel][0];
    const w = this.floor.walls.find((x) => x.id === id);
    if (!w) return null;
    if (dist(p, w.a) < this.px(9)) return { wall: w, end: 'a' };
    if (dist(p, w.b) < this.px(9)) return { wall: w, end: 'b' };
    return null;
  }

  // ---------- events ----------
  bindEvents() {
    const s = this.svg;
    s.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) this.zoomAt({ x: e.clientX, y: e.clientY }, Math.exp(-e.deltaY * 0.01));
      else { this.view.x += e.deltaX / this.view.k; this.view.y += e.deltaY / this.view.k; this.render(); }
    }, { passive: false });
    s.addEventListener('pointerdown', (e) => this.onDown(e));
    s.addEventListener('pointermove', (e) => this.onMove(e));
    s.addEventListener('pointerup', (e) => this.onUp(e));
    s.addEventListener('dblclick', (e) => { if (this.draft?.kind === 'wallchain') this.cancelDraft(); else if (this.tool === 'select') { const h = this.hit(this.toWorld(e)); if (h?.type === 'room') this.app.focusRoomLabel?.(); } });
    s.addEventListener('contextmenu', (e) => { e.preventDefault(); if (this.draft) this.cancelDraft(); });
  }

  onDown(e) {
    if (!this.floor) return;
    this.svg.setPointerCapture(e.pointerId);
    const p = this.toWorld(e);
    if (e.button === 1 || this.tool === 'pan' || this.app.spaceDown) { this.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y }; return; }
    if (e.button !== 0) return;
    const t = this.tool;
    if (t === 'select') return this.selectDown(p, e);
    if (t === 'wall' || t === 'partition') return this.wallClick(p, e);
    if (t === 'door' || t === 'window') {
      const h = wallAt(this.floor, p, this.px(14));
      if (!h) return this.app.toast('Click on a wall to place a ' + t);
      const width = DEFAULTS[t].width;
      this.app.commit([{ op: 'add_opening', floorId: this.floor.id, wallId: h.wall.id, kind: t, offset: h.offset, width, thickness: this.app.openingThickness?.[t] }], { select: true });
      return;
    }
    if (t === 'skylight' || t === 'stair') { this.drag = { kind: 'box', start: this.snap(p, null, e).p, cur: p, tool: t }; return; }
    if (t === 'room') return this.roomClick(p);
    if (t === 'measure') { const q = this.snap(p, null, e).p; this.draft = { kind: 'measure', a: q, b: q }; this.drag = { kind: 'measure' }; return; }
    if (t === 'calibrate') return this.calibrateClick(p, e);
  }

  onMove(e) {
    if (!this.floor) return;
    const p = this.toWorld(e);
    this.cursor = p;
    this.app.onCursor?.(p);
    if (this.app.spaceDown && !this.drag) {
      if (this.lastPt) { this.view.x -= (e.clientX - this.lastPt.x) / this.view.k; this.view.y -= (e.clientY - this.lastPt.y) / this.view.k; this.render(); }
      this.lastPt = { x: e.clientX, y: e.clientY };
      return;
    }
    this.lastPt = { x: e.clientX, y: e.clientY };
    const d = this.drag;
    if (d?.kind === 'pan') { this.view.x = d.vx - (e.clientX - d.sx) / this.view.k; this.view.y = d.vy - (e.clientY - d.sy) / this.view.k; return this.render(); }
    if (d?.kind === 'move') return this.moveDrag(p, e);
    if (d?.kind === 'handle') {
      const { p: q, guides } = this.snap(p, d.other, e);
      for (const pt of d.points) { pt.x = q.x; pt.y = q.y; }
      this.guides = guides; this.app.liveChange(); return this.render();
    }
    if (d?.kind === 'marquee') { d.cur = p; return this.render(); }
    if (d?.kind === 'box') { d.cur = p; return this.render(); }
    if (d?.kind === 'measure') { this.draft.b = this.snap(p, this.draft.a, e).p; return this.render(); }
    if (this.draft?.kind === 'wallchain') {
      const { p: q, guides } = this.snap(p, this.draft.last, e);
      this.draft.cur = q; this.guides = guides; return this.render();
    }
    if (this.tool === 'wall' || this.tool === 'partition' || this.tool === 'calibrate' || this.tool === 'measure') { this.guides = this.snap(p, null, e).guides; this.render(); return; }
    if (this.tool === 'door' || this.tool === 'window') { this.hover = wallAt(this.floor, p, this.px(14)); return this.render(); }
    if (this.tool === 'room') { this.hover = p; return this.render(); }
    if (this.tool === 'select') {
      const h = this.handleAt(p) ? 'handle' : this.hit(p)?.type;
      this.svg.style.cursor = h === 'handle' ? 'crosshair' : h ? 'move' : '';
    }
  }

  onUp(e) {
    const d = this.drag; this.drag = null; this.guides = null;
    if (this.draft && !this.draft.kind) this.draft = null;
    if (!d) return;
    if (d.kind === 'move' || d.kind === 'handle') { if (d.moved) this.app.endChange(); else this.app.cancelChange(); }
    if (d.kind === 'marquee') {
      const a = d.start, b = d.cur;
      const box = { minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) };
      const inside = (q) => q.x >= box.minX && q.x <= box.maxX && q.y >= box.minY && q.y <= box.maxY;
      if (!e.shiftKey) this.sel.clear();
      const f = this.floor;
      for (const w of f.walls) if (inside(w.a) && inside(w.b)) this.sel.add(w.id);
      for (const x of [...f.stairs, ...f.skylights, ...f.rooms]) if (inside(x)) this.sel.add(x.id);
      this.app.onSelection();
    }
    if (d.kind === 'box') {
      const a = d.start, b = this.snap(d.cur, null, e).p;
      const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      const def = DEFAULTS[d.tool];
      const big = w > 0.3 && h > 0.3;
      const o = { op: d.tool === 'stair' ? 'add_stair' : 'add_skylight', floorId: this.floor.id, x: big ? (a.x + b.x) / 2 : a.x, y: big ? (a.y + b.y) / 2 : a.y, w: big ? w : def.w, h: big ? h : def.h };
      this.app.commit([o], { select: true });
      this.setTool('select');
    }
    if (d.kind === 'measure') { /* keep the measure line displayed */ }
    this.render();
  }

  selectDown(p, e) {
    const hd = this.handleAt(p);
    if (hd) {
      this.app.beginChange();
      const w = hd.wall; const q = w[hd.end];
      const pts = [];
      for (const x of this.floor.walls) for (const k of ['a', 'b']) if (dist(x[k], q) < 0.03) pts.push(x[k]);
      this.drag = { kind: 'handle', points: pts, other: hd.end === 'a' ? { ...w.b } : { ...w.a }, moved: false };
      this.draft = { ignore: new Set(pts) };
      this.drag.moved = true;
      return;
    }
    const h = this.hit(p);
    if (!h) { this.drag = { kind: 'marquee', start: p, cur: p }; if (!e.shiftKey) { this.sel.clear(); this.app.onSelection(); } return; }
    if (e.shiftKey) { this.sel.has(h.id) ? this.sel.delete(h.id) : this.sel.add(h.id); this.app.onSelection(); return this.render(); }
    if (!this.sel.has(h.id)) { this.sel.clear(); this.sel.add(h.id); this.app.onSelection(); }
    // prepare move
    this.app.beginChange();
    const f = this.floor;
    const ids = this.sel;
    const pts = new Set();
    const movingWalls = f.walls.filter((w) => ids.has(w.id));
    for (const w of movingWalls) { pts.add(w.a); pts.add(w.b); }
    // connected endpoints follow (walls stay joined)
    for (const w of f.walls) if (!ids.has(w.id)) for (const k of ['a', 'b']) for (const m of movingWalls) if (dist(w[k], m.a) < 0.03 || dist(w[k], m.b) < 0.03) pts.add(w[k]);
    const items = [...f.stairs, ...f.skylights, ...f.rooms].filter((x) => ids.has(x.id));
    const ops = f.openings.filter((o) => ids.has(o.id));
    this.drag = {
      kind: 'move', start: p, moved: false,
      pts: [...pts].map((q) => ({ q, x: q.x, y: q.y })), items: items.map((it) => ({ it, x: it.x, y: it.y })),
      ops: ops.map((o) => ({ o, offset: o.offset })),
    };
    this.draft = { ignore: pts, ignoreWalls: new Set(movingWalls.map((w) => w.id)) };
  }

  moveDrag(p, e) {
    const d = this.drag;
    let dx = p.x - d.start.x, dy = p.y - d.start.y;
    if (Math.hypot(dx, dy) < this.px(3) && !d.moved) return;
    d.moved = true;
    if (!e.altKey) { dx = Math.round(dx * 100) / 100; dy = Math.round(dy * 100) / 100; }
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    // snap a moving wall endpoint onto other geometry
    if (d.pts.length && this.snapOn) {
      for (const it of d.pts) {
        const cand = { x: it.x + dx, y: it.y + dy };
        const s = this.snap(cand, null, {});
        if (s.guides.length && dist(s.p, cand) < this.px(8)) { dx += s.p.x - cand.x; dy += s.p.y - cand.y; this.guides = s.guides; break; }
      }
    }
    for (const it of d.pts) { it.q.x = Math.round((it.x + dx) * 1000) / 1000; it.q.y = Math.round((it.y + dy) * 1000) / 1000; }
    for (const it of d.items) { it.it.x = Math.round((it.x + dx) * 1000) / 1000; it.it.y = Math.round((it.y + dy) * 1000) / 1000; }
    for (const it of d.ops) {
      const w = this.floor.walls.find((x) => x.id === it.o.wallId); if (!w) continue;
      const dir = norm(sub(w.b, w.a));
      const L = dist(w.a, w.b);
      it.o.offset = Math.round(Math.min(L - it.o.width / 2, Math.max(it.o.width / 2, it.offset + dir.x * dx + dir.y * dy)) * 1000) / 1000;
    }
    this.app.liveChange();
    this.render();
  }

  wallClick(p, e) {
    const { p: q } = this.snap(p, this.draft?.last, e);
    const kind = this.tool;
    if (this.draft?.kind !== 'wallchain') { this.draft = { kind: 'wallchain', start: q, last: q, cur: q, added: false }; return this.render(); }
    this.addWallSegment(q);
  }

  addWallSegment(q) {
    const d = this.draft;
    if (dist(q, d.last) < 0.02) { this.cancelDraft(); return; }
    if (!d.added) { this.app.beginChange(); d.added = true; }
    const kind = this.tool === 'partition' ? 'partition' : 'wall';
    this.app.commit([{ op: 'add_wall', floorId: this.floor.id, a: d.last, b: q, kind, thickness: this.thickness[kind] }], { noUndo: true });
    // closing a loop or ending on an existing wall finishes the chain
    const closes = dist(q, d.start) < 0.02;
    const onOther = this.floor.walls.slice(0, -1).some((w) => projectOnSegment(q, w.a, w.b).d < 0.02);
    d.last = q; d.cur = q; this.lenBuf = '';
    if (closes || onOther) { this.app.endChange(); this.draft = null; }
    this.render();
  }

  typeLength(ch) {
    if (this.draft?.kind !== 'wallchain') return false;
    if (ch === 'Backspace') this.lenBuf = this.lenBuf.slice(0, -1);
    else this.lenBuf += ch;
    this.render(); return true;
  }
  commitTypedLength() {
    const d = this.draft;
    if (d?.kind !== 'wallchain' || !this.lenBuf) return false;
    const cm = parseFloat(this.lenBuf.replace(',', '.'));
    if (!(cm > 0)) { this.lenBuf = ''; return true; }
    const dir = norm(sub(d.cur, d.last));
    const v = len(sub(d.cur, d.last)) > 1e-6 ? dir : { x: 1, y: 0 };
    this.addWallSegment(add(d.last, mul(v, cm / 100)));
    return true;
  }

  roomClick(p) {
    const an = analyzeFloor(this.floor);
    let sp = null;
    for (const s of an.spaces) if (pointInPolygon(p, s.face.poly) && (!sp || s.face.area < sp.face.area)) sp = s;
    if (!sp) return this.app.toast('No closed shape here: close the walls first');
    if (sp.room) {
      this.app.commit([{ op: 'update_item', floorId: this.floor.id, id: sp.room.id, category: this.roomCategory, typology: this.roomTypology }]);
      this.sel = new Set([sp.room.id]); this.app.onSelection();
      return;
    }
    const c = sp.centroid;
    const at = pointInPolygon(c, sp.face.poly) ? c : p;
    this.app.commit([{ op: 'set_room', floorId: this.floor.id, x: at.x, y: at.y, category: this.roomCategory, typology: this.roomTypology }], { select: true });
  }

  calibrateClick(p, e) {
    const q = this.snap(p, this.draft?.a, e).p;
    if (!this.floor.background) return this.app.toast('Upload a plan first');
    if (this.draft?.kind !== 'calib') { this.draft = { kind: 'calib', a: q, b: q }; return this.render(); }
    this.draft.b = q; this.render();
    const a = this.draft.a, b = q;
    this.draft = null;
    this.app.askCalibration(dist(a, b), a);
  }

  // ---------- rendering ----------
  render() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = null; this.draw(); });
  }

  draw() {
    const f = this.floor;
    const { x, y, k } = this.view;
    if (!f) { this.svg.innerHTML = ''; return; }
    const out = [];
    const px = (n) => n / k;
    out.push(`<g transform="scale(${k}) translate(${-x},${-y})">`);
    // grid
    out.push(this.gridSvg());
    // background
    const bg = f.background;
    if (bg && bg.url && this.showBg && bg.visible !== false) {
      const c = bg.crop;
      if (c) out.push(`<clipPath id="bgclip"><rect x="${bg.x + c.x / bg.pxPerM}" y="${bg.y + c.y / bg.pxPerM}" width="${c.w / bg.pxPerM}" height="${c.h / bg.pxPerM}"/></clipPath>`);
      out.push(`<image href="${esc(bg.url)}" x="${bg.x}" y="${bg.y}" width="${bg.widthPx / bg.pxPerM}" height="${bg.heightPx / bg.pxPerM}" opacity="${bg.opacity ?? 0.5}" preserveAspectRatio="none" ${c ? 'clip-path="url(#bgclip)"' : ''}/>`);
    }
    // ghost of floor below
    const below = this.app.floorBelow?.();
    if (below && this.showGhost) {
      for (const w of below.walls) out.push(`<line x1="${w.a.x}" y1="${w.a.y}" x2="${w.b.x}" y2="${w.b.y}" stroke="#2e6f8e" stroke-opacity=".35" stroke-width="${w.thickness}" />`);
      for (const s of below.stairs) out.push(`<path d="${pathOf([boxPolygon(s)])}" fill="none" stroke="#2e6f8e" stroke-width="${px(1.5)}" stroke-dasharray="${px(5)} ${px(4)}"/>`);
    }
    const an = analyzeFloor(f);
    // rooms
    for (const s of an.spaces) {
      if (!s.room) {
        if (this.tool === 'room' && this.hover && pointInPolygon(this.hover, s.face.poly)) out.push(`<path d="${pathOf(s.net.rings)}" fill="${CATEGORIES[this.roomCategory].color}" fill-opacity=".45" fill-rule="evenodd"/>`);
        continue;
      }
      const sel = this.sel.has(s.room.id);
      out.push(`<path d="${pathOf(s.net.rings)}" fill="${CATEGORIES[s.room.category]?.color || '#ccc'}" fill-opacity="${sel ? 0.95 : 0.78}" fill-rule="evenodd" ${sel ? `stroke="#e3120b" stroke-width="${px(2)}"` : ''}/>`);
    }
    // walls
    const pc = polygonClipping;
    const wallRings = (polys) => {
      if (!polys.length) return '';
      if (!pc) return pathOf(polys);
      try { return pc.union(...polys.map((p) => [p.map((q) => [q.x, q.y])])).map((mp) => pathOf(mp)).join(''); } catch { return pathOf(polys); }
    };
    const wp = an.wallPolys;
    const fullIdx = f.walls.map((w, i) => (w.kind === 'partition' ? -1 : i)).filter((i) => i >= 0);
    const partIdx = f.walls.map((w, i) => (w.kind === 'partition' ? i : -1)).filter((i) => i >= 0);
    out.push(`<path d="${wallRings(fullIdx.map((i) => wp[i]))}" fill="var(--wall)" fill-rule="nonzero"/>`);
    out.push(`<path d="${wallRings(partIdx.map((i) => wp[i]))}" fill="var(--partition)" fill-rule="nonzero"/>`);
    for (const w of f.walls) if (this.sel.has(w.id)) {
      out.push(`<path d="${pathOf([wp[f.walls.indexOf(w)]])}" fill="#e3120b" fill-opacity=".35" stroke="#e3120b" stroke-width="${px(1.5)}"/>`);
    }
    // openings
    for (const o of f.openings) {
      const w = f.walls.find((q) => q.id === o.wallId); if (!w) continue;
      out.push(this.openingSvg(w, o, this.sel.has(o.id)));
    }
    if ((this.tool === 'door' || this.tool === 'window') && this.hover) {
      const h = this.hover, def = DEFAULTS[this.tool];
      const L = dist(h.wall.a, h.wall.b);
      out.push(`<g opacity=".6">${this.openingSvg(h.wall, { kind: this.tool, offset: Math.min(Math.max(h.offset, def.width / 2), L - def.width / 2), width: def.width, thickness: def.thickness, hinge: 'start', swing: 'left' }, true)}</g>`);
    }
    // stairs & skylights
    for (const s of f.stairs) out.push(this.stairSvg(s, this.sel.has(s.id)));
    for (const s of f.skylights) out.push(this.skylightSvg(s, this.sel.has(s.id)));
    // labels: always fitted inside the room
    for (const s of an.spaces) if (s.room) out.push(this.labelSvg(s));
    for (const r of an.orphans) out.push(`<text x="${r.x}" y="${r.y}" class="lbl orphan" font-size="${px(12)}" text-anchor="middle">⚠ ${esc(roomTitle(r))} (not closed)</text>`);
    // street / garden markers
    out.push(this.sidesSvg());
    // selected wall dimensions & handles
    if (this.sel.size === 1) {
      const w = f.walls.find((q) => this.sel.has(q.id));
      if (w) {
        out.push(this.dimSvg(w.a, w.b, w.thickness / 2 + px(14)));
        for (const q of [w.a, w.b]) out.push(`<circle cx="${q.x}" cy="${q.y}" r="${px(5)}" fill="#fff" stroke="#e3120b" stroke-width="${px(2)}"/>`);
      }
    }
    // drafts
    const d = this.draft;
    if (d?.kind === 'wallchain') {
      const th = this.thickness[this.tool === 'partition' ? 'partition' : 'wall'];
      out.push(`<line x1="${d.last.x}" y1="${d.last.y}" x2="${d.cur.x}" y2="${d.cur.y}" stroke="#e3120b" stroke-opacity=".55" stroke-width="${th}"/>`);
      out.push(this.dimSvg(d.last, d.cur, th / 2 + px(14), this.lenBuf ? this.lenBuf + ' cm ⏎' : null));
    }
    if (d?.kind === 'measure' || d?.kind === 'calib') {
      out.push(`<line x1="${d.a.x}" y1="${d.a.y}" x2="${d.b.x}" y2="${d.b.y}" stroke="#e3120b" stroke-width="${px(2)}" stroke-dasharray="${px(6)} ${px(3)}"/>`);
      for (const q of [d.a, d.b]) out.push(`<circle cx="${q.x}" cy="${q.y}" r="${px(4)}" fill="#e3120b"/>`);
      if (d.kind === 'measure') out.push(this.dimSvg(d.a, d.b, px(14)));
    }
    if (this.drag?.kind === 'marquee') {
      const a = this.drag.start, b = this.drag.cur;
      out.push(`<rect x="${Math.min(a.x, b.x)}" y="${Math.min(a.y, b.y)}" width="${Math.abs(b.x - a.x)}" height="${Math.abs(b.y - a.y)}" fill="#2e6f8e" fill-opacity=".08" stroke="#2e6f8e" stroke-width="${px(1)}" stroke-dasharray="${px(4)} ${px(3)}"/>`);
    }
    if (this.drag?.kind === 'crop') {
      const a = this.drag.start, b = this.drag.cur;
      out.push(`<rect x="${Math.min(a.x, b.x)}" y="${Math.min(a.y, b.y)}" width="${Math.abs(b.x - a.x)}" height="${Math.abs(b.y - a.y)}" fill="#2e6f8e" fill-opacity=".1" stroke="#2e6f8e" stroke-width="${px(2)}" stroke-dasharray="${px(6)} ${px(3)}"/>`);
    }
    if (this.drag?.kind === 'box') {
      const a = this.drag.start, b = this.drag.cur;
      out.push(`<rect x="${Math.min(a.x, b.x)}" y="${Math.min(a.y, b.y)}" width="${Math.abs(b.x - a.x)}" height="${Math.abs(b.y - a.y)}" fill="none" stroke="#e3120b" stroke-width="${px(1.5)}"/>`);
    }
    for (const g of this.guides || []) {
      if (g.type === 'pt') out.push(`<circle cx="${g.p.x}" cy="${g.p.y}" r="${px(4)}" fill="none" stroke="#e3120b" stroke-width="${px(1.5)}"/>`);
      if (g.type === 'line') out.push(`<line x1="${g.a.x}" y1="${g.a.y}" x2="${g.b.x}" y2="${g.b.y}" stroke="#2e6f8e" stroke-width="${px(1)}" stroke-dasharray="${px(3)} ${px(3)}"/>`);
    }
    out.push('</g>');
    this.svg.innerHTML = out.join('');
  }

  /** Extent [min,max] of the room along a horizontal (axis 'x') or vertical line through p. */
  spanAt(rings, p, axis) {
    const hits = [];
    const [u, v] = axis === 'x' ? ['x', 'y'] : ['y', 'x'];
    for (const r of rings) for (let i = 0; i < r.length; i++) {
      const a = Array.isArray(r[i]) ? { x: r[i][0], y: r[i][1] } : r[i];
      const bb = r[(i + 1) % r.length], b = Array.isArray(bb) ? { x: bb[0], y: bb[1] } : bb;
      if ((a[v] > p[v]) !== (b[v] > p[v])) hits.push(a[u] + ((p[v] - a[v]) / (b[v] - a[v])) * (b[u] - a[u]));
    }
    hits.sort((m, n) => m - n);
    for (let i = 0; i + 1 < hits.length; i += 2) if (p[u] >= hits[i] && p[u] <= hits[i + 1]) return [hits[i], hits[i + 1]];
    return null;
  }

  /** Point used for the label: the room's own point if it is well inside, else the most central point of the room. */
  labelAnchor(rings, seed) {
    const pts = rings.flatMap((r) => r.map((p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : p)));
    if (pts.length < 3) return null;
    const inside = (q) => { let n = 0; for (const r of rings) if (pointInPolygon(q, r.map((p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : p)))) n++; return n % 2 === 1; };
    const clearance = (q) => {
      let d = Infinity;
      for (const r of rings) for (let i = 0; i < r.length; i++) {
        const a = Array.isArray(r[i]) ? { x: r[i][0], y: r[i][1] } : r[i], bb = r[(i + 1) % r.length], b = Array.isArray(bb) ? { x: bb[0], y: bb[1] } : bb;
        d = Math.min(d, projectOnSegment(q, a, b).d);
      }
      return d;
    };
    const b = bbox(pts);
    let best = null, bd = 0;
    for (let i = 1; i < 16; i++) for (let j = 1; j < 16; j++) {
      const q = { x: b.minX + (b.w * i) / 16, y: b.minY + (b.h * j) / 16 };
      if (!inside(q)) continue;
      const d = clearance(q);
      if (d > bd) { bd = d; best = q; }
    }
    if (inside(seed) && clearance(seed) >= Math.min(0.5, bd * 0.6)) return seed;
    return best;
  }

  /**
   * Label rules: centred in the room at the seed point, text sized to fit the free width and height.
   * Tries "Name · Typology" on one line, then on two lines; if still unreadable keeps only the area,
   * then nothing (select the room to see it in the side panel).
   */
  labelSvg(s) {
    const r = s.room, rings = s.net.rings, k = this.view.k;
    let c = this.labelAnchor(rings, { x: r.x, y: r.y });
    if (!c) return '';
    const hs = this.spanAt(rings, c, 'x');
    if (!hs) return '';
    c.x = (hs[0] + hs[1]) / 2;
    const vs = this.spanAt(rings, c, 'y') || [c.y - 0.5, c.y + 0.5];
    c.y = (vs[0] + vs[1]) / 2;
    const hs2 = this.spanAt(rings, c, 'x') || hs;
    const W = (hs2[1] - hs2[0]) * 0.86, H = (vs[1] - vs[0]) * 0.8;
    const title = roomTitle(r), area = f2(s.net.area) + ' m²';
    const parts = title.split(' · ');
    const layouts = [[title], parts.length > 1 ? parts : null].filter(Boolean).map((l) => (this.showAreas ? [...l, area] : l));
    if (this.showAreas) layouts.push([area]);
    const CH = 0.58, LH = 1.2, MAX = 0.3, MIN = 7 / k;
    let best = null;
    for (const lines of layouts) {
      const longest = Math.max(...lines.map((t) => t.length));
      const fs = Math.min(MAX, Math.max(14, Math.min(26, 9 + Math.sqrt(s.net.area))) / k, W / (longest * CH), H / (lines.length * LH));
      if (fs >= MIN && (!best || fs > best.fs * 1.15)) best = { lines, fs };
      if (best && best.fs >= Math.min(MAX, 13 / k)) break;
    }
    if (!best) return '';
    const { lines, fs } = best;
    const y0 = c.y - ((lines.length - 1) * fs * LH) / 2 + fs * 0.35;
    return lines.map((t, i) => `<text x="${c.x}" y="${y0 + i * fs * LH}" class="lbl${t === area ? ' area' : ''}" font-size="${fs}" text-anchor="middle">${esc(t)}</text>`).join('');
  }

  gridSvg() {
    const { x, y, k } = this.view;
    const r = this.svg.getBoundingClientRect();
    const step = k > 60 ? 0.5 : k > 15 ? 1 : 5;
    const x0 = Math.floor(x / step) * step, y0 = Math.floor(y / step) * step;
    const x1 = x + r.width / k, y1 = y + r.height / k;
    let d = '';
    for (let gx = x0; gx < x1; gx += step) d += `M${gx},${y0}V${y1}`;
    for (let gy = y0; gy < y1; gy += step) d += `M${x0},${gy}H${x1}`;
    return `<path d="${d}" stroke="var(--grid)" stroke-width="${1 / k}" fill="none"/>`;
  }

  dimSvg(a, b, off, override) {
    const L = dist(a, b); if (L < 0.01) return '';
    const dir = norm(sub(b, a)), n = perp(dir);
    const p = add(mul(add(a, b), 0.5), mul(n, -off));
    let ang = (Math.atan2(dir.y, dir.x) * 180) / Math.PI;
    if (ang > 90 || ang < -90) ang += 180;
    const fs = this.px(12);
    const txt = override || f2(L) + ' m';
    return `<g transform="translate(${p.x},${p.y}) rotate(${ang})"><rect x="${-fs * txt.length * 0.32}" y="${-fs * 0.8}" width="${fs * txt.length * 0.64}" height="${fs * 1.2}" rx="${fs * 0.2}" fill="var(--bg)" fill-opacity=".9"/><text class="dim" font-size="${fs}" text-anchor="middle" y="${fs * 0.1}">${esc(txt)}</text></g>`;
  }

  openingSvg(w, o, sel) {
    const g = openingGeometry(w, o);
    const n = perp(g.d), t = w.thickness / 2 + 0.005;
    const gap = [add(g.a, mul(n, t)), add(g.b, mul(n, t)), sub(g.b, mul(n, t)), sub(g.a, mul(n, t))];
    const col = sel ? '#e3120b' : 'var(--ink)';
    const sw = this.px(1.4);
    let s = `<path d="${pathOf([gap])}" fill="var(--bg)"/>`;
    if (o.kind === 'door') {
      const side = o.swing === 'right' ? -1 : 1;
      const hinge = o.hinge === 'end' ? g.b : g.a, other = o.hinge === 'end' ? g.a : g.b;
      const nn = mul(n, side);
      const hingeFace = add(hinge, mul(nn, w.thickness / 2)), otherFace = add(other, mul(nn, w.thickness / 2));
      const leafEnd = add(hingeFace, mul(nn, o.width));
      const sweep = (o.hinge === 'end') === (side === 1) ? 1 : 0;
      s += `<line x1="${hingeFace.x}" y1="${hingeFace.y}" x2="${leafEnd.x}" y2="${leafEnd.y}" stroke="${col}" stroke-width="${o.thickness || 0.04}"/>`;
      s += `<path d="M${leafEnd.x},${leafEnd.y}A${o.width},${o.width} 0 0 ${sweep} ${otherFace.x},${otherFace.y}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-dasharray="${this.px(4)} ${this.px(2)}"/>`;
    } else {
      const ht = (o.thickness || 0.08) / 2;
      s += `<path d="${pathOf([gap])}" fill="var(--bg)" stroke="${col}" stroke-width="${sw}"/>`;
      s += `<line x1="${add(g.a, mul(n, ht)).x}" y1="${add(g.a, mul(n, ht)).y}" x2="${add(g.b, mul(n, ht)).x}" y2="${add(g.b, mul(n, ht)).y}" stroke="${col}" stroke-width="${sw}"/>`;
      s += `<line x1="${sub(g.a, mul(n, ht)).x}" y1="${sub(g.a, mul(n, ht)).y}" x2="${sub(g.b, mul(n, ht)).x}" y2="${sub(g.b, mul(n, ht)).y}" stroke="${col}" stroke-width="${sw}"/>`;
    }
    if (sel) s += this.dimSvg(g.a, g.b, w.thickness / 2 + this.px(16));
    return s;
  }

  stairSvg(s, sel) {
    const col = sel ? '#e3120b' : 'var(--ink)', sw = this.px(1.3);
    const long = s.h >= s.w;
    const L = long ? s.h : s.w, W = long ? s.w : s.h;
    const n = Math.max(2, Math.round(L / 0.26));
    let lines = '';
    for (let i = 1; i < n; i++) {
      const t = -L / 2 + (i * L) / n;
      lines += long ? `M${-W / 2},${t}H${W / 2}` : `M${t},${-W / 2}V${W / 2}`;
    }
    const arrow = long ? `M0,${L / 2 - 0.15}V${-L / 2 + 0.2}M-0.12,${-L / 2 + 0.38}L0,${-L / 2 + 0.2}L0.12,${-L / 2 + 0.38}` : `M${-L / 2 + 0.15},0H${L / 2 - 0.2}M${L / 2 - 0.38},-0.12L${L / 2 - 0.2},0L${L / 2 - 0.38},0.12`;
    const fs = this.px(11);
    return `<g transform="translate(${s.x},${s.y}) rotate(${s.rot || 0})"><rect x="${-s.w / 2}" y="${-s.h / 2}" width="${s.w}" height="${s.h}" fill="var(--bg)" fill-opacity=".85" stroke="${col}" stroke-width="${sw * 1.5}"/><path d="${lines}" stroke="${col}" stroke-width="${sw}" fill="none"/><path d="${arrow}" stroke="${col}" stroke-width="${sw * 1.4}" fill="none"/><text class="dim" font-size="${fs}" text-anchor="middle" y="${long ? L / 2 - 0.05 - fs * 0.2 : fs * 1.4}" x="0">${s.dir === 'down' ? 'DN' : 'UP'}</text></g>`;
  }

  skylightSvg(s, sel) {
    const col = sel ? '#e3120b' : '#2e6f8e', sw = this.px(1.5);
    return `<g transform="translate(${s.x},${s.y}) rotate(${s.rot || 0})"><rect x="${-s.w / 2}" y="${-s.h / 2}" width="${s.w}" height="${s.h}" fill="#7fc4e8" fill-opacity=".25" stroke="${col}" stroke-width="${sw}" stroke-dasharray="${this.px(6)} ${this.px(3)}"/><path d="M${-s.w / 2},${-s.h / 2}L${s.w / 2},${s.h / 2}M${s.w / 2},${-s.h / 2}L${-s.w / 2},${s.h / 2}" stroke="${col}" stroke-width="${sw * 0.7}" stroke-dasharray="${this.px(6)} ${this.px(3)}"/></g>`;
  }

  sidesSvg() {
    const f = this.floor, b = floorBounds(f);
    if (!b || b.w < 1) return '';
    const s = this.app.project.streetSide || 'bottom';
    const opp = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }[s];
    const fs = this.px(12), m = this.px(26);
    const pos = (side) => ({
      top: { x: b.minX + b.w / 2, y: b.minY - m, r: 0 }, bottom: { x: b.minX + b.w / 2, y: b.maxY + m + fs * 0.6, r: 0 },
      left: { x: b.minX - m, y: b.minY + b.h / 2, r: -90 }, right: { x: b.maxX + m, y: b.minY + b.h / 2, r: 90 },
    }[side]);
    const lab = (side, txt, cls) => { const p = pos(side); return `<text class="side ${cls}" font-size="${fs}" text-anchor="middle" transform="translate(${p.x},${p.y}) rotate(${p.r})">${txt}</text>`; };
    return lab(s, 'STREET SIDE', 'street') + lab(opp, 'GARDEN SIDE', 'garden');
  }
}
