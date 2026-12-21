import { openStore } from './store.js';
import { newProject, newFloor, floorName, CATEGORIES, CATEGORY_KEYS, FLOOR_TYPES, floorTypeOf, uid, roomTitle, DEFAULTS, migrateFloor } from './core/schema.js';
import { applyOps, OpError } from './core/ops.js';
import { Editor, TOOLS } from './editor.js';
import { analyzeFloor, houseSide, nearCommons, stairWarnings } from './core/analysis.js';
import { pdfToImages, imageToPage, parseFML, pxPerMFromScale } from './importers.js';
import { buildExport, toMarkdown, toTSV, ROOM_COLUMNS } from './core/export.js';
import { askClaude } from './ai.js';
import { dist } from './core/geometry.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f2 = (v) => (Math.round(v * 100) / 100).toFixed(2);
const clone = (o) => JSON.parse(JSON.stringify(o));

const ICONS = {
  select: 'M5 3l14 8-6 1.5L10 19z', wall: 'M3 9h18v6H3z', partition: 'M3 11h18v2H3z', door: 'M4 20V4h2v16M6 4a14 14 0 0 1 14 14', window: 'M3 9h18v6H3zM3 12h18',
  skylight: 'M5 5h14v14H5zM5 5l14 14M19 5L5 19', stair: 'M4 4h16v16H4zM4 8h16M4 12h16M4 16h16', room: 'M4 4h16v16H4z M8 10h8M8 14h5', measure: 'M3 17L17 3l4 4L7 21zM7 13l2 2M10 10l2 2M13 7l2 2',
  calibrate: 'M4 20h16M4 20V8M20 20V8M8 4h8M12 4v10', bgcrop: 'M6 2v16h16M2 6h16v16', bgmove: 'M12 2v20M2 12h20M12 2l-3 3M12 2l3 3M12 22l-3-3M12 22l3-3M2 12l3-3M2 12l3 3M22 12l-3-3M22 12l-3 3', pan: 'M8 13V5a2 2 0 0 1 4 0v6V4a2 2 0 0 1 4 0v8V7a2 2 0 0 1 4 0v8a7 7 0 0 1-14 0v-3a2 2 0 0 1 4 0',
};

const SHORTCUTS = [
  ['Tools', [['V', 'Select / move'], ['W', 'Wall'], ['P', 'Partition'], ['D', 'Door'], ['N', 'Window'], ['K', 'Skylight (velux)'], ['S', 'Stairwell'], ['R', 'Room'], ['M', 'Measure'], ['C', 'Set scale (calibrate)'], ['J', 'Crop background plan'], ['U', 'Move background plan'], ['Hold Space + move mouse', 'Pan'], ['H', 'Pan tool']]],
  ['Drawing', [['Click', 'Add wall point'], ['0-9 then ⏎', 'Exact length in cm'], ['⏎ / Esc / dbl-click', 'Finish wall'], ['Shift', 'Free angle / no snap'], ['G', 'Snapping on/off']]],
  ['Edit', [['⌘/Ctrl Z', 'Undo'], ['⌘/Ctrl ⇧ Z / Ctrl Y', 'Redo'], ['⌫ / Del', 'Delete'], ['⌘/Ctrl C / V', 'Copy / paste'], ['⌘/Ctrl D', 'Duplicate'], ['⌘/Ctrl A', 'Select all'], ['Arrows', 'Nudge 1 cm (⇧ 10 cm)'], ['X / ⇧X', 'Flip door swing / hinge'], ['Q', 'Rotate stair / velux 90°'], ['1-6', 'Room category'], ['⇧ 1-7', 'Room typology']]],
  ['View', [['A', 'Show / hide areas'], ['B', 'Show / hide plan'], ['[ / ]', 'Plan opacity −/+'], ['L', 'Ghost of floor below'], ['F', 'Fit to screen'], ['+ / −', 'Zoom'], ['PgUp / PgDn', 'Floor up / down'], ['⌘/Ctrl E', 'Export'], ['⌘/Ctrl K', 'Ask Claude'], ['?', 'This help']]],
];

class App {
  constructor() {
    this.state = null; // {project, floors}
    this.floorId = null;
    this.undo = []; this.redo = [];
    this.dirtyFloors = new Set(); this.dirtyProject = false;
    this.lastSaved = new Map();
    this.boot();
  }

  async boot() {
    $('#home-status').textContent = 'Connecting…';
    this.store = await openStore();
    $('#home-status').textContent = this.store.kind === 'local' ? 'Offline mode: projects are kept in this browser only.' : '';
    this.editor = new Editor($('#canvas'), this);
    this.buildToolbar();
    this.bindKeys();
    this.bindStatic();
    this.unsubList = this.store.listProjects((list) => this.renderProjects(list), () => ($('#home-status').textContent = 'Could not load projects.'));
    const hash = location.hash.slice(1);
    if (hash.startsWith('p_')) this.openProject(hash);
    addEventListener('hashchange', () => { const h = location.hash.slice(1); if (!h) this.showHome(); else if (h !== this.state?.project.id) this.openProject(h); });
    window.claude?.use?.('sample').then((s) => { this.sample = s; $('#ask-btn').hidden = !s; }).catch(() => {});
  }

  // ---------- home ----------
  renderProjects(list) {
    this.projects = list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    const grid = $('#projects');
    if (!list.length) { grid.innerHTML = `<p class="empty">No projects yet. Create one from your PDF plans.</p>`; return; }
    grid.innerHTML = list.map((p) => `<a class="card" href="#${esc(p.id)}" data-id="${esc(p.id)}">
      <div class="thumb">${p.thumb ? `<img src="${esc(p.thumb)}" alt="">` : '<span>No plan</span>'}</div>
      <div class="meta"><b>${esc(p.name)}</b><small>${(p.floorIds || []).length} floors · edited ${esc(new Date(p.updatedAt).toLocaleDateString())}</small></div></a>`).join('');
  }

  showHome() {
    this.flushSave();
    this.unsubFloors?.(); this.unsubFloors = null;
    this.state = null;
    $('#home').hidden = false; $('#editor').hidden = true; $('#top-editor').hidden = true;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }

  async openProject(id) {
    const data = await this.store.loadProject(id).catch(() => null);
    if (!data) { this.toast('Project not found'); return this.showHome(); }
    data.floors.sort((a, b) => a.level - b.level);
    this.state = data;
    this.undo = []; this.redo = [];
    for (const f of data.floors) this.lastSaved.set(f.id, JSON.stringify(f));
    this.floorId = data.floors.find((f) => f.level === 0)?.id || data.floors[0]?.id;
    $('#home').hidden = true; $('#editor').hidden = false; $('#top-editor').hidden = false;
    if (location.hash.slice(1) !== id) location.hash = id;
    this.editor.sel.clear();
    this.renderTop(); this.renderPanel();
    requestAnimationFrame(() => this.editor.fit());
    this.unsubFloors?.();
    this.unsubFloors = this.store.watchFloors(id, (docs) => this.onRemoteFloors(docs));
  }

  /** Changes made elsewhere (another tab, or Claude editing the database directly). */
  onRemoteFloors(docs) {
    if (!this.state) return;
    let changed = false;
    for (const { data, pending } of docs) {
      if (pending || data.projectId !== this.state.project.id) continue;
      const json = JSON.stringify(data);
      if (this.lastSaved.get(data.id) === json || this.dirtyFloors.has(data.id) || this.editor.drag) continue;
      const i = this.state.floors.findIndex((f) => f.id === data.id);
      if (i >= 0) this.state.floors[i] = data; else this.state.floors.push(data);
      this.lastSaved.set(data.id, json);
      changed = true;
    }
    if (changed) { this.state.floors.sort((a, b) => a.level - b.level); this.renderTop(); this.renderPanel(); this.editor.render(); this.toast('Plan updated'); }
  }

  get project() { return this.state?.project; }
  get floor() { return this.state?.floors.find((f) => f.id === this.floorId) || null; }
  floorBelow() {
    const fs = this.state?.floors || [], i = fs.findIndex((f) => f.id === this.floorId);
    return i > 0 ? fs[i - 1] : null;
  }
  floorAbove(f = this.floor) {
    const fs = this.state?.floors || [], i = fs.findIndex((x) => x.id === f.id);
    return i >= 0 && i < fs.length - 1 ? fs[i + 1] : null;
  }

  // ---------- changes / undo / save ----------
  snapshot() { return JSON.stringify(this.state.floors) + '\u0000' + JSON.stringify(this.state.project); }
  restore(s) {
    const [fl, pr] = s.split('\u0000');
    this.state.floors = JSON.parse(fl).map(migrateFloor); this.state.project = JSON.parse(pr);
    for (const f of this.state.floors) this.dirtyFloors.add(f.id);
    this.dirtyProject = true;
    if (!this.floor) this.floorId = this.state.floors[0]?.id;
    for (const id of [...this.editor.sel]) if (!this.findItem(id)) this.editor.sel.delete(id);
    this.scheduleSave(); this.refresh();
  }
  pushUndo(s = this.snapshot()) { this.undo.push(s); if (this.undo.length > 200) this.undo.shift(); this.redo = []; }
  doUndo() { if (!this.undo.length) return this.toast('Nothing to undo'); this.redo.push(this.snapshot()); this.restore(this.undo.pop()); }
  doRedo() { if (!this.redo.length) return; this.undo.push(this.snapshot()); this.restore(this.redo.pop()); }

  beginChange() { this.pending = this.snapshot(); }
  endChange() { if (this.pending) { this.pushUndo(this.pending); this.pending = null; } this.markDirty(this.floorId); this.refresh(); }
  cancelChange() { this.pending = null; }
  liveChange() { this.markDirty(this.floorId, true); this.renderPanel(true); }

  commit(ops, opts = {}) {
    const before = this.snapshot();
    let res;
    try { res = applyOps(this.state, ops); }
    catch (e) {
      this.restore(before);
      const msg = e instanceof OpError ? e.message : 'Edit failed: ' + e.message;
      this.toast(msg); return { error: msg };
    }
    if (!opts.noUndo) this.pushUndo(before);
    res.changedFloors.forEach((id) => this.markDirty(id, true));
    if (res.changedProject) this.dirtyProject = true;
    this.scheduleSave();
    if (opts.select && res.created.length) { this.editor.sel = new Set(res.created.slice(-1)); }
    this.refresh();
    return { created: res.created };
  }

  markDirty(fid, quiet) { if (fid) this.dirtyFloors.add(fid); this.state.project.updatedAt = new Date().toISOString(); this.dirtyProject = true; if (!quiet) this.scheduleSave(); else this.scheduleSave(); }

  scheduleSave() {
    $('#save-state').textContent = 'Saving…';
    clearTimeout(this.saveT);
    this.saveT = setTimeout(() => this.flushSave(), 700);
  }
  async flushSave() {
    clearTimeout(this.saveT);
    if (!this.state || this.saving) { if (this.saving) this.saveT = setTimeout(() => this.flushSave(), 400); return; }
    if (this.editor.drag) { this.saveT = setTimeout(() => this.flushSave(), 400); return; }
    this.saving = true;
    try {
      const ids = [...this.dirtyFloors]; this.dirtyFloors.clear();
      for (const id of ids) {
        const f = this.state.floors.find((x) => x.id === id);
        if (!f) continue;
        const json = JSON.stringify(f);
        if (this.lastSaved.get(id) === json) continue;
        await this.store.saveFloor(f);
        this.lastSaved.set(id, json);
      }
      const known = new Set(this.state.floors.map((f) => f.id));
      for (const fid of this.state.project.floorIds || []) if (!known.has(fid)) await this.store.deleteFloor({ id: fid, projectId: this.state.project.id }).catch(() => {});
      if (this.dirtyProject) { this.dirtyProject = false; this.state.project.floorIds = this.state.floors.map((f) => f.id); await this.store.saveProject(this.state.project); }
      $('#save-state').textContent = 'Saved';
    } catch (e) {
      console.error(e);
      $('#save-state').textContent = e?.code === 'quota_exceeded' ? 'Storage full' : 'Not saved — retrying';
      this.state && this.state.floors.forEach((f) => this.dirtyFloors.add(f.id));
      this.saveT = setTimeout(() => this.flushSave(), 4000);
    } finally { this.saving = false; }
  }

  refresh() { this.renderTop(); this.renderPanel(); this.editor.render(); }

  findItem(id) {
    const f = this.floor; if (!f) return null;
    for (const k of ['walls', 'openings', 'stairs', 'skylights', 'rooms']) { const it = f[k].find((x) => x.id === id); if (it) return { k, it }; }
    return null;
  }

  // ---------- UI: top bar & floors ----------
  renderTop() {
    if (!this.state) return;
    const nm = $('#proj-name');
    if (document.activeElement !== nm) nm.value = this.project.name;
    $('#floors').innerHTML = this.state.floors.slice().reverse().map((f) => `<button class="floor ${f.id === this.floorId ? 'on' : ''}" data-floor="${esc(f.id)}" title="${esc(f.name)}">${f.level}</button>`).join('') + `<button class="floor add" id="add-floor" title="Add a floor">+</button>`;
    const warns = stairWarnings(this.state.floors);
    const w = $('#warn');
    w.hidden = !warns.length;
    w.textContent = `⚠ ${warns.length} stair${warns.length > 1 ? 's' : ''} not linked`;
    w.title = warns.map((x) => x.msg).join('\n');
    $('#floor-title').textContent = this.floor ? `${this.floor.name} · ${floorTypeOf(this.floor)}` : '';
    $$('#view-toggles button').forEach((b) => b.classList.toggle('on', !!this.editor[b.dataset.toggle]));
  }

  setFloor(id) {
    if (!id || id === this.floorId) return;
    this.editor.cancelDraft();
    this.floorId = id; this.editor.sel.clear();
    this.refresh();
  }
  stepFloor(dir) {
    const fs = this.state.floors, i = fs.findIndex((f) => f.id === this.floorId);
    const n = fs[i + dir]; if (n) this.setFloor(n.id);
  }

  buildToolbar() {
    const order = ['select', 'wall', 'partition', 'door', 'window', 'skylight', 'stair', 'room', 'measure', 'calibrate', 'bgcrop', 'bgmove', 'pan'];
    $('#tools').innerHTML = order.map((t) => `<button data-tool="${t}" title="${esc(TOOLS[t].label)} (${TOOLS[t].key})"><svg viewBox="0 0 24 24"><path d="${ICONS[t]}"/></svg><kbd>${TOOLS[t].key}</kbd></button>`).join('');
    this.onToolChange('select');
  }
  onToolChange(t) {
    $$('#tools button').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
    const hints = {
      select: 'Click to select · drag to move · drag empty space to box-select · drag a wall end to reshape',
      wall: 'Click to start, click for each corner · type a length in cm + ⏎ · Esc or ⏎ to finish', partition: 'Same as walls, thinner by default',
      door: 'Click on a wall to place a door · X flips the swing', window: 'Click on a wall to place a window',
      skylight: 'Click to drop a velux or drag to size it', stair: 'Click to drop a stairwell or drag to size it',
      room: 'Click inside a closed shape to name it · 1-6 picks the category', measure: 'Drag to measure', calibrate: 'Click two points of a known distance on the plan',
      bgmove: 'Drag the background plan to align it', bgcrop: 'Drag a box around the drawing to hide the title block', pan: 'Drag to pan',
    };
    $('#hint').textContent = hints[t] || '';
    this.renderPanel();
  }

  // ---------- right panel ----------
  renderPanel(live) {
    const el = $('#panel');
    if (!this.state || !this.floor) { el.innerHTML = ''; return; }
    if (live && el.contains(document.activeElement)) return;
    const sel = [...this.editor.sel].map((id) => this.findItem(id)).filter(Boolean);
    if (this.editor.tool === 'room' && !sel.length) return (el.innerHTML = this.roomPickerHtml());
    if ((this.editor.tool === 'wall' || this.editor.tool === 'partition') && !sel.length) {
      const k = this.editor.tool;
      el.innerHTML = `<h3>${k === 'wall' ? 'Wall' : 'Partition'}</h3><label>Thickness (cm)<input id="def-th" type="number" step="1" min="1" value="${Math.round(this.editor.thickness[k] * 100)}"></label><p class="note">Applies to the next ${k}s you draw.</p>`;
      $('#def-th').onchange = (e) => (this.editor.thickness[k] = Math.max(0.01, +e.target.value / 100));
      return;
    }
    if (sel.length === 1) return (el.innerHTML = this.itemHtml(sel[0]), this.bindItem(sel[0]));
    if (sel.length > 1) { el.innerHTML = `<h3>${sel.length} items selected</h3><p class="note">Drag to move them together, ⌫ to delete, ⌘D to duplicate.</p>`; return; }
    el.innerHTML = this.floorHtml();
    this.bindFloor();
  }

  roomPickerHtml() {
    const e = this.editor;
    return `<h3>Room type</h3><div class="cats">${CATEGORY_KEYS.map((k, i) => `<button class="cat ${e.roomCategory === k ? 'on' : ''}" data-cat="${k}"><i style="background:${CATEGORIES[k].color}"></i>${esc(CATEGORIES[k].label)}<kbd>${i + 1}</kbd></button>`).join('')}</div>
    ${CATEGORIES[e.roomCategory].typologies.length ? `<label>Typology<select id="pick-typ">${CATEGORIES[e.roomCategory].typologies.map((t) => `<option ${t === e.roomTypology ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>` : ''}
    <p class="note">Click inside a closed shape to apply.</p>`;
  }

  setPickCategory(k) {
    const e = this.editor; e.roomCategory = k; e.roomTypology = CATEGORIES[k].typologies[0] || '';
    this.renderPanel(); e.render();
  }

  itemHtml({ k, it }) {
    const f = this.floor;
    const num = (id, label, v, step = 1, unit = 'cm') => `<label>${label}<span class="unit"><input id="${id}" type="number" step="${step}" value="${v}"><em>${unit}</em></span></label>`;
    if (k === 'walls') {
      const L = dist(it.a, it.b);
      return `<h3>${it.kind === 'partition' ? 'Partition' : 'Wall'}</h3>
        ${num('i-len', 'Length', Math.round(L * 1000) / 10, 1)}${num('i-th', 'Thickness', Math.round(it.thickness * 1000) / 10, 1)}
        <label>Type<select id="i-kind"><option value="wall" ${it.kind !== 'partition' ? 'selected' : ''}>Wall</option><option value="partition" ${it.kind === 'partition' ? 'selected' : ''}>Partition</option></select></label>
        <div class="row"><button class="btn" id="i-split">Split in two</button><button class="btn danger" id="i-del">Delete</button></div>`;
    }
    if (k === 'openings') {
      return `<h3>${it.kind === 'door' ? 'Door' : 'Window'}</h3>${num('i-w', 'Width', Math.round(it.width * 100), 1)}${num('i-th', 'Thickness', Math.round(it.thickness * 100), 1)}
        ${num('i-off', 'Distance from wall start', Math.round((it.offset - it.width / 2) * 100), 1)}
        <label>Type<select id="i-kind"><option value="door" ${it.kind === 'door' ? 'selected' : ''}>Door</option><option value="window" ${it.kind === 'window' ? 'selected' : ''}>Window</option></select></label>
        ${it.kind === 'door' ? `<div class="row"><button class="btn" id="i-swing">Flip swing (X)</button><button class="btn" id="i-hinge">Flip hinge (⇧X)</button></div>` : ''}
        <div class="row"><button class="btn danger" id="i-del">Delete</button></div>`;
    }
    if (k === 'stairs' || k === 'skylights') {
      const st = k === 'stairs';
      const others = st ? this.state.floors.filter((g) => g.id !== f.id && g.stairs.some((s) => s.linkId === it.linkId)).map((g) => g.level) : [];
      return `<h3>${st ? 'Stairwell' : 'Skylight (velux)'}</h3>${num('i-w', 'Width', Math.round(it.w * 100))}${num('i-h', 'Length', Math.round(it.h * 100))}${num('i-rot', 'Rotation', it.rot || 0, 15, '°')}
        ${st ? `<label>Direction<select id="i-dir"><option value="up" ${it.dir !== 'down' ? 'selected' : ''}>Up</option><option value="down" ${it.dir === 'down' ? 'selected' : ''}>Down</option></select></label>
        <p class="note">${others.length ? 'Linked with floors ' + others.join(', ') : 'Not linked to another floor yet.'}</p>
        <div class="row"><button class="btn" id="i-up">Copy to floor above</button><button class="btn" id="i-down">Copy to floor below</button></div>` : ''}
        <div class="row"><button class="btn danger" id="i-del">Delete</button></div>`;
    }
    if (k === 'rooms') {
      const an = analyzeFloor(f);
      const sp = an.spaces.find((s) => s.room === it);
      const cat = CATEGORIES[it.category] || CATEGORIES.other;
      const side = houseSide(it, f, this.project, sp);
      const near = sp ? nearCommons(it, sp, f, an, this.floorAbove()) : false;
      return `<h3>Room</h3><div class="big">${sp ? f2(sp.net.area) + ' m²' : 'Not closed'}</div>
        <div class="cats">${CATEGORY_KEYS.map((c, i) => `<button class="cat ${it.category === c ? 'on' : ''}" data-cat="${c}"><i style="background:${CATEGORIES[c].color}"></i>${esc(CATEGORIES[c].label)}<kbd>${i + 1}</kbd></button>`).join('')}</div>
        ${cat.typologies.length ? `<label>Typology<select id="i-typ">${cat.typologies.map((t) => `<option ${t === it.typology ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>` : ''}
        <label>Custom name<input id="i-label" value="${esc(it.label || '')}" placeholder="${esc(roomTitle({ ...it, label: '' }))}"></label>
        <label>House side<select id="i-side"><option value="auto">Auto (${esc(side)})</option>${['Street-side', 'Garden-side'].map((s) => `<option ${it.side === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
        <label>Under / next to common spaces<select id="i-near"><option value="auto">Auto (${near ? 'TRUE' : 'FALSE'})</option><option value="true" ${it.nearCommons === true ? 'selected' : ''}>TRUE</option><option value="false" ${it.nearCommons === false ? 'selected' : ''}>FALSE</option></select></label>
        <div class="row"><button class="btn danger" id="i-del">Remove name</button></div>`;
    }
    return '';
  }

  bindItem({ k, it }) {
    const f = this.floor, fid = f.id;
    const on = (id, ev, fn) => { const e = $('#' + id); if (e) e.addEventListener(ev, fn); };
    on('i-del', 'click', () => this.deleteSelection());
    if (k === 'walls') {
      on('i-len', 'change', (e) => {
        const L = +e.target.value / 100; if (!(L > 0.01)) return;
        const d = { x: it.b.x - it.a.x, y: it.b.y - it.a.y }, l0 = Math.hypot(d.x, d.y);
        this.commit([{ op: 'update_wall', floorId: fid, id: it.id, b: { x: it.a.x + (d.x / l0) * L, y: it.a.y + (d.y / l0) * L } }]);
      });
      on('i-th', 'change', (e) => this.commit([{ op: 'update_wall', floorId: fid, id: it.id, thickness: Math.max(1, +e.target.value) / 100 }]));
      on('i-kind', 'change', (e) => this.commit([{ op: 'update_wall', floorId: fid, id: it.id, kind: e.target.value, thickness: e.target.value === 'partition' ? DEFAULTS.partitionThickness : DEFAULTS.wallThickness }]));
      on('i-split', 'click', () => {
        const m = { x: (it.a.x + it.b.x) / 2, y: (it.a.y + it.b.y) / 2 };
        const nid = uid('w_');
        this.commit([{ op: 'add_wall', floorId: fid, id: nid, a: m, b: it.b, thickness: it.thickness, kind: it.kind }, { op: 'update_wall', floorId: fid, id: it.id, b: m }]);
      });
    }
    if (k === 'openings') {
      on('i-w', 'change', (e) => this.commit([{ op: 'update_opening', floorId: fid, id: it.id, width: +e.target.value / 100 }]));
      on('i-th', 'change', (e) => this.commit([{ op: 'update_opening', floorId: fid, id: it.id, thickness: +e.target.value / 100 }]));
      on('i-off', 'change', (e) => this.commit([{ op: 'update_opening', floorId: fid, id: it.id, offset: +e.target.value / 100 + it.width / 2 }]));
      on('i-kind', 'change', (e) => this.commit([{ op: 'update_opening', floorId: fid, id: it.id, kind: e.target.value }]));
      on('i-swing', 'click', () => this.flipDoor(false));
      on('i-hinge', 'click', () => this.flipDoor(true));
    }
    if (k === 'stairs' || k === 'skylights') {
      on('i-w', 'change', (e) => this.commit([{ op: 'update_item', floorId: fid, id: it.id, w: +e.target.value / 100 }]));
      on('i-h', 'change', (e) => this.commit([{ op: 'update_item', floorId: fid, id: it.id, h: +e.target.value / 100 }]));
      on('i-rot', 'change', (e) => this.commit([{ op: 'update_item', floorId: fid, id: it.id, rot: +e.target.value }]));
      on('i-dir', 'change', (e) => this.commit([{ op: 'update_item', floorId: fid, id: it.id, dir: e.target.value }]));
      const copy = (dir) => {
        const fs = this.state.floors, i = fs.findIndex((g) => g.id === fid), g = fs[i + dir];
        if (!g) return this.toast('No floor ' + (dir > 0 ? 'above' : 'below') + ' yet');
        if (g.stairs.some((s) => s.linkId === it.linkId)) return this.toast('Already linked on ' + g.name);
        this.commit([{ op: 'add_stair', floorId: g.id, x: it.x, y: it.y, w: it.w, h: it.h, rot: it.rot, linkId: it.linkId, dir: it.dir }]);
        this.toast('Stairwell copied to ' + g.name);
      };
      on('i-up', 'click', () => copy(1));
      on('i-down', 'click', () => copy(-1));
    }
    if (k === 'rooms') {
      $$('#panel [data-cat]').forEach((b) => b.addEventListener('click', () => this.commit([{ op: 'update_item', floorId: fid, id: it.id, category: b.dataset.cat }])));
      on('i-typ', 'change', (e) => this.commit([{ op: 'update_item', floorId: fid, id: it.id, typology: e.target.value }]));
      on('i-label', 'change', (e) => this.commit([{ op: 'update_item', floorId: fid, id: it.id, label: e.target.value.trim() }]));
      on('i-side', 'change', (e) => this.commit([{ op: 'update_item', floorId: fid, id: it.id, side: e.target.value }]));
      on('i-near', 'change', (e) => this.commit([{ op: 'update_item', floorId: fid, id: it.id, nearCommons: e.target.value === 'auto' ? 'auto' : e.target.value === 'true' }]));
    }
  }

  floorHtml() {
    const f = this.floor, bg = f.background, p = this.project;
    const an = analyzeFloor(f);
    const tot = {};
    for (const s of an.spaces) if (s.room) tot[s.room.category] = (tot[s.room.category] || 0) + s.net.area;
    const beds = an.spaces.filter((s) => s.room?.category === 'bedroom').length;
    return `<h3>${esc(f.name)}</h3>
      <div class="grid2"><label>Level<input id="fl-level" type="number" step="1" value="${f.level}"></label>
      <label>Floor type<select id="fl-type"><option value="auto">Auto (${esc(floorTypeOf({ ...f, floorType: 'auto' }))})</option>${FLOOR_TYPES.map((t) => `<option ${f.floorType === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
      <label>Name<input id="fl-name" value="${esc(f.name)}"></label>
      <h4>Plan in background</h4>
      ${bg ? `<label>Opacity <output>${Math.round((bg.opacity ?? 0.5) * 100)}%</output><input id="fl-op" type="range" min="0" max="1" step="0.05" value="${bg.opacity ?? 0.5}"></label>
        <p class="note">Scale: ${bg.calibrated ? 'calibrated' : 'from drawing scale (check it with C)'} · ${f2(bg.pxPerM)} px/m</p>
        <div class="row"><button class="btn" id="fl-cal">Set scale (C)</button><button class="btn" id="fl-crop">Crop (J)</button><button class="btn" id="fl-move">Move (U)</button>${bg.crop ? '<button class="btn" id="fl-uncrop">Uncrop</button>' : ''}</div>` : '<p class="note">No plan for this floor.</p>'}
      <div class="row"><button class="btn" id="fl-bg">${bg ? 'Replace plan' : 'Add plan'}</button>${bg ? '<button class="btn" id="fl-bg-del">Remove plan</button>' : ''}</div>
      <h4>Orientation</h4>
      <label>Street side is at the<select id="pj-street">${['top', 'bottom', 'left', 'right'].map((s) => `<option ${p.streetSide === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <h4>This floor</h4>
      <ul class="tot">${CATEGORY_KEYS.filter((c) => tot[c]).map((c) => `<li><i style="background:${CATEGORIES[c].color}"></i>${esc(CATEGORIES[c].label)}<b>${f2(tot[c])} m²</b></li>`).join('') || '<li class="note">No rooms named yet.</li>'}</ul>
      <p class="note">${beds} bedroom${beds === 1 ? '' : 's'}</p>
      <div class="row"><button class="btn danger" id="fl-del">Delete floor</button></div>`;
  }

  bindFloor() {
    const f = this.floor, fid = f.id;
    const on = (id, ev, fn) => { const e = $('#' + id); if (e) e.addEventListener(ev, fn); };
    on('fl-level', 'change', (e) => { this.commit([{ op: 'set_floor', floorId: fid, level: +e.target.value }]); this.state.floors.sort((a, b) => a.level - b.level); this.refresh(); });
    on('fl-type', 'change', (e) => this.commit([{ op: 'set_floor', floorId: fid, floorType: e.target.value }]));
    on('fl-name', 'change', (e) => this.commit([{ op: 'set_floor', floorId: fid, name: e.target.value }]));
    on('fl-op', 'input', (e) => { f.background.opacity = +e.target.value; e.target.previousElementSibling.textContent = Math.round(e.target.value * 100) + '%'; this.editor.render(); });
    on('fl-op', 'change', () => this.markDirty(fid));
    on('fl-cal', 'click', () => this.editor.setTool('calibrate'));
    on('fl-move', 'click', () => this.editor.setTool('bgmove'));
    on('fl-crop', 'click', () => this.editor.setTool('bgcrop'));
    on('fl-uncrop', 'click', () => { this.pushUndo(); delete f.background.crop; this.markDirty(fid); this.refresh(); });
    on('fl-bg', 'click', () => this.pickFile('.pdf,.png,.jpg,.jpeg,.webp', (file) => this.replaceBackground(file)));
    on('fl-bg-del', 'click', () => this.commit([{ op: 'set_floor', floorId: fid, background: null }]));
    on('pj-street', 'change', (e) => this.commit([{ op: 'set_project', streetSide: e.target.value }]));
    on('fl-del', 'click', () => this.confirm(`Delete ${f.name} and everything drawn on it?`, 'Delete floor', () => {
      this.pushUndo();
      this.state.floors = this.state.floors.filter((x) => x.id !== fid);
      this.dirtyProject = true; this.floorId = this.state.floors[0]?.id;
      this.scheduleSave(); this.refresh();
    }));
  }

  // ---------- actions ----------
  deleteSelection() {
    const f = this.floor;
    const ids = new Set([...this.editor.sel].filter((id) => this.findItem(id)));
    if (!ids.size) return;
    // an opening disappears with its wall: don't delete it twice
    const ops = [...ids].filter((id) => { const o = f.openings.find((x) => x.id === id); return !(o && ids.has(o.wallId)); }).map((id) => ({ op: 'delete', floorId: f.id, id }));
    this.editor.sel.clear();
    this.commit(ops);
  }

  copySelection() {
    const f = this.floor; const ids = this.editor.sel;
    if (!ids.size) return false;
    this.clip = {
      walls: clone(f.walls.filter((w) => ids.has(w.id))),
      openings: clone(f.openings.filter((o) => ids.has(o.wallId))),
      stairs: clone(f.stairs.filter((s) => ids.has(s.id))), skylights: clone(f.skylights.filter((s) => ids.has(s.id))), rooms: clone(f.rooms.filter((s) => ids.has(s.id))),
    };
    this.toast('Copied'); return true;
  }
  paste(offset = 0.5) {
    if (!this.clip) return;
    const f = this.floor, c = this.clip, ops = [], map = {}, sel = [];
    const sh = (p) => ({ x: p.x + offset, y: p.y + offset });
    for (const w of c.walls) { const id = uid('w_'); map[w.id] = id; sel.push(id); ops.push({ op: 'add_wall', floorId: f.id, id, a: sh(w.a), b: sh(w.b), thickness: w.thickness, kind: w.kind }); }
    for (const o of c.openings) ops.push({ op: 'add_opening', floorId: f.id, wallId: map[o.wallId], kind: o.kind, offset: o.offset, width: o.width, thickness: o.thickness, hinge: o.hinge, swing: o.swing });
    for (const s of c.stairs) { const id = uid('st_'); sel.push(id); ops.push({ op: 'add_stair', floorId: f.id, id, ...sh(s), w: s.w, h: s.h, rot: s.rot, dir: s.dir, linkId: offset ? undefined : s.linkId }); }
    for (const s of c.skylights) { const id = uid('s_'); sel.push(id); ops.push({ op: 'add_skylight', floorId: f.id, id, ...sh(s), w: s.w, h: s.h, rot: s.rot }); }
    for (const r of c.rooms) { const id = uid('r_'); sel.push(id); ops.push({ op: 'set_room', floorId: f.id, id, ...sh(r), category: r.category, typology: r.typology, label: r.label }); }
    if (this.commit(ops).error) return;
    this.editor.sel = new Set(sel); this.refresh();
  }

  flipDoor(hinge) {
    const f = this.floor;
    const ops = f.openings.filter((o) => this.editor.sel.has(o.id) && o.kind === 'door').map((o) => (hinge ? { op: 'update_opening', floorId: f.id, id: o.id, hinge: o.hinge === 'end' ? 'start' : 'end' } : { op: 'update_opening', floorId: f.id, id: o.id, swing: o.swing === 'right' ? 'left' : 'right' }));
    if (ops.length) this.commit(ops);
  }

  rotateSelection() {
    const f = this.floor;
    const ops = [...f.stairs, ...f.skylights].filter((s) => this.editor.sel.has(s.id)).map((s) => ({ op: 'update_item', floorId: f.id, id: s.id, rot: ((s.rot || 0) + 90) % 360 }));
    if (ops.length) this.commit(ops);
  }

  nudge(dx, dy) {
    const f = this.floor, ids = [...this.editor.sel];
    if (!ids.length) return;
    const opIds = f.openings.filter((o) => this.editor.sel.has(o.id));
    const ops = [{ op: 'move', floorId: f.id, ids, dx, dy }];
    for (const o of opIds) {
      const w = f.walls.find((x) => x.id === o.wallId); const L = dist(w.a, w.b);
      const ux = (w.b.x - w.a.x) / L, uy = (w.b.y - w.a.y) / L;
      ops.push({ op: 'update_opening', floorId: f.id, id: o.id, offset: Math.min(L - o.width / 2, Math.max(o.width / 2, o.offset + ux * dx + uy * dy)) });
    }
    this.commit(ops);
  }

  addFloor() {
    const levels = this.state.floors.map((f) => f.level);
    const level = levels.length ? Math.max(...levels) + 1 : 0;
    const id = uid('f_');
    this.commit([{ op: 'add_floor', level, id }]);
    this.state.floors.sort((a, b) => a.level - b.level);
    this.setFloor(id);
  }

  applyCrop(box) {
    const f = this.floor, bg = f.background;
    const crop = { x: (box.minX - bg.x) * bg.pxPerM, y: (box.minY - bg.y) * bg.pxPerM, w: (box.maxX - box.minX) * bg.pxPerM, h: (box.maxY - box.minY) * bg.pxPerM };
    const same = this.state.floors.filter((g) => g.background && g.background.sourceId === bg.sourceId && g.background.widthPx === bg.widthPx);
    this.pushUndo();
    // same PDF layout: same crop on every page (scaled to each page's own px/m)
    for (const g of same) {
      g.background.crop = { ...crop };
      this.markDirty(g.id);
    }
    this.editor.setTool('select');
    this.refresh(); this.editor.fit();
    this.toast(same.length > 1 ? `Cropped ${same.length} floors` : 'Cropped');
  }

  askCalibration(worldDist, anchor) {
    const f = this.floor;
    const sameSource = this.state.floors.filter((g) => g.background && g.background.sourceId && g.background.sourceId === f.background.sourceId).length > 1;
    this.dialog(`<h2>Set scale</h2><p>You measured <b>${f2(worldDist)} m</b> at the current scale. What is the real distance?</p>
      <label>Real distance<span class="unit"><input id="cal-d" type="number" step="0.01" min="0.01" autofocus><em>m</em></span></label>
      ${sameSource ? '<label class="check"><input type="checkbox" id="cal-all" checked> Apply to all floors from the same PDF</label>' : ''}
      <div class="row end"><button class="btn" value="cancel">Cancel</button><button class="btn primary" id="cal-ok">Apply</button></div>`, (dlg) => {
      $('#cal-ok', dlg).onclick = () => {
        const real = parseFloat($('#cal-d', dlg).value);
        if (!(real > 0)) return;
        this.pushUndo();
        const ratio = worldDist / real;
        const targets = $('#cal-all', dlg)?.checked ? this.state.floors.filter((g) => g.background && g.background.sourceId === f.background.sourceId) : [f];
        for (const g of targets) {
          const b = g.background;
          const ax = g === f ? anchor.x : b.x, ay = g === f ? anchor.y : b.y;
          const ix = (ax - b.x) * b.pxPerM, iy = (ay - b.y) * b.pxPerM;
          b.pxPerM *= ratio; b.calibrated = true;
          b.x = ax - ix / b.pxPerM; b.y = ay - iy / b.pxPerM;
          this.markDirty(g.id);
        }
        dlg.close(); this.refresh(); this.toast('Scale set'); this.editor.setTool('select');
      };
    });
  }

  // ---------- new project / import ----------
  pickFile(accept, cb) {
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept;
    i.onchange = () => i.files[0] && cb(i.files[0]);
    i.click();
  }

  newProjectDialog(initialFile) {
    this.dialog(`<h2>New project</h2>
      <label>Project name<input id="np-name" placeholder="e.g. Paris 17 · Legendre" autofocus></label>
      <div id="np-drop" class="drop"><b>Drop your plans here</b><span>PDF, FML (Floorplanner) or image · DWG: export to PDF first</span><button class="btn" id="np-pick">Choose file</button></div>
      <div id="np-step2"></div>
      <div class="row end"><button class="btn" value="cancel">Cancel</button><button class="btn primary" id="np-ok">Create project</button></div>`, (dlg) => {
      const handle = (file) => this.importIntoDialog(file, dlg);
      $('#np-pick', dlg).onclick = () => this.pickFile('.pdf,.fml,.xml,.json,.dwg,.png,.jpg,.jpeg,.webp', handle);
      const drop = $('#np-drop', dlg);
      drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('over'));
      drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); e.dataTransfer.files[0] && handle(e.dataTransfer.files[0]); });
      $('#np-ok', dlg).onclick = () => this.createProject(dlg);
      if (initialFile) handle(initialFile);
    });
  }

  async importIntoDialog(file, dlg) {
    const name = file.name.toLowerCase();
    const step = $('#np-step2', dlg);
    if (!$('#np-name', dlg).value) $('#np-name', dlg).value = file.name.replace(/\.[^.]+$/, '');
    this.importData = null;
    try {
      if (name.endsWith('.dwg')) { step.innerHTML = `<p class="warn">DWG files can't be read in the browser yet. Export the drawing to PDF from your CAD tool (one page per floor) and drop the PDF here.</p>`; return; }
      if (name.endsWith('.fml') || name.endsWith('.xml') || name.endsWith('.json')) {
        const floors = await parseFML(file);
        if (!floors.length) throw new Error('No floors found in this file');
        this.importData = { kind: 'fml', file, floors };
        step.innerHTML = `<p class="ok">Found ${floors.length} floor${floors.length > 1 ? 's' : ''} · ${floors.reduce((s, f) => s + f.walls.length, 0)} walls · ${floors.reduce((s, f) => s + f.rooms.length, 0)} rooms.</p>` + this.floorsSetupHtml(floors.length, floors.length);
        this.bindFloorsSetup(dlg, floors.length);
        return;
      }
      step.innerHTML = `<p class="note" id="np-prog">Reading plan…</p>`;
      let pages;
      if (name.endsWith('.pdf')) pages = await pdfToImages(file, (i, n) => { const p = $('#np-prog', dlg); if (p) p.textContent = `Reading page ${i} of ${n}…`; });
      else pages = [await imageToPage(file)];
      this.importData = { kind: name.endsWith('.pdf') ? 'pdf' : 'image', file, pages };
      step.innerHTML = this.floorsSetupHtml(pages.length, pages.length);
      this.bindFloorsSetup(dlg, pages.length);
    } catch (e) {
      console.error(e);
      step.innerHTML = `<p class="warn">Could not read this file: ${esc(e.message)}</p>`;
    }
  }

  floorsSetupHtml(n, pagesCount) {
    const d = this.importData;
    return `<div class="grid3">
      <label>Number of floors<input id="np-n" type="number" min="1" max="30" value="${n}"></label>
      <label>Lowest level<input id="np-low" type="number" step="1" value="0" title="-1 if the first page is a basement"></label>
      <label>Street side<select id="np-street"><option value="bottom">Bottom of plan</option><option value="top">Top of plan</option><option value="left">Left</option><option value="right">Right</option></select></label></div>
      ${d.kind === 'pdf' ? `<label>Drawing scale<span class="unit"><em>1 :</em><input id="np-scale" type="number" value="100" min="1"></span></label>` : ''}
      <div id="np-map" class="map"></div>
      <p class="note">${pagesCount} page${pagesCount > 1 ? 's' : ''} found. You can fine-tune the scale later with C on a known dimension.</p>`;
  }

  bindFloorsSetup(dlg, pagesCount) {
    const d = this.importData;
    const draw = () => {
      const n = Math.max(1, Math.min(30, +$('#np-n', dlg).value || 1)), low = +$('#np-low', dlg).value || 0;
      const prev = $$('#np-map select', dlg).map((s) => s.value);
      $('#np-map', dlg).innerHTML = Array.from({ length: n }, (_, i) => {
        const lvl = low + i;
        const opts = d.kind === 'fml' ? d.floors.map((f, j) => `<option value="${j}" ${(prev[i] ?? String(i)) === String(j) ? 'selected' : ''}>${esc(f.name)}</option>`) : d.pages.map((p, j) => `<option value="${j}" ${(prev[i] ?? String(i)) === String(j) ? 'selected' : ''}>Page ${j + 1}</option>`);
        const thumb = d.pages?.[+(prev[i] ?? i)]?.thumb || d.pages?.[i]?.thumb;
        return `<div class="mrow">${thumb ? `<img src="${thumb}" alt="">` : '<span class="ph"></span>'}<b>${esc(floorName(lvl))}</b><select data-i="${i}"><option value="">No plan</option>${opts.join('')}</select></div>`;
      }).join('');
      $$('#np-map select', dlg).forEach((s) => s.onchange = draw);
    };
    $('#np-n', dlg).oninput = draw; $('#np-low', dlg).oninput = draw;
    draw();
  }

  async createProject(dlg) {
    const d = this.importData;
    const name = $('#np-name', dlg).value.trim() || 'Untitled project';
    const p = newProject(name);
    const btn = $('#np-ok', dlg); btn.disabled = true; btn.textContent = 'Creating…';
    try {
      const floors = [];
      if (!d) {
        floors.push(newFloor(p.id, 0));
      } else {
        p.streetSide = $('#np-street', dlg).value;
        const low = +$('#np-low', dlg).value || 0;
        const sels = $$('#np-map select', dlg);
        const scale = +($('#np-scale', dlg)?.value) || 100;
        let sourceId = null;
        if (d.kind === 'pdf') {
          btn.textContent = 'Uploading PDF…';
          const src = await this.store.uploadFile(d.file);
          sourceId = src.id;
          p.sources.push({ assetId: src.id, url: src.url, name: d.file.name, kind: 'pdf', pages: d.pages.length });
        }
        const uploaded = {};
        for (let i = 0; i < sels.length; i++) {
          const f = newFloor(p.id, low + i);
          const v = sels[i].value;
          if (v !== '' && d.kind !== 'fml') {
            const pg = d.pages[+v];
            if (!uploaded[v]) { btn.textContent = `Uploading plan ${i + 1}/${sels.length}…`; uploaded[v] = await this.store.uploadFile(pg.blob); }
            const pxPerM = pg.pxPerPt ? pxPerMFromScale(pg.pxPerPt, scale) : 100;
            f.background = { assetId: uploaded[v].id, url: uploaded[v].url, widthPx: pg.widthPx, heightPx: pg.heightPx, pxPerM, x: 0, y: 0, opacity: 0.5, visible: true, sourcePage: +v + 1, sourceId: sourceId || uploaded[v].id, calibrated: false };
            if (!p.thumb && pg.thumb && pg.thumb.length < 60000) p.thumb = pg.thumb;
          }
          if (v !== '' && d.kind === 'fml') {
            const src = d.floors[+v];
            Object.assign(f, { walls: src.walls, openings: src.openings, rooms: src.rooms.map((r) => ({ ...r, typology: r.typology || CATEGORIES[r.category]?.typologies[0] || '' })) });
          }
          floors.push(f);
        }
      }
      p.floorIds = floors.map((f) => f.id);
      for (const f of floors) await this.store.saveFloor(f);
      await this.store.saveProject(p);
      dlg.close();
      this.openProject(p.id);
    } catch (e) {
      console.error(e);
      btn.disabled = false; btn.textContent = 'Create project';
      this.toast('Could not create the project: ' + (e.message || e.code));
    }
  }

  async replaceBackground(file) {
    const f = this.floor;
    try {
      this.toast('Reading plan…');
      let pages = file.name.toLowerCase().endsWith('.pdf') ? await pdfToImages(file) : [await imageToPage(file)];
      let page = pages[0];
      if (pages.length > 1) {
        const idx = await new Promise((res) => this.dialog(`<h2>Which page?</h2><div class="pages">${pages.map((p, i) => `<button class="pg" data-i="${i}"><img src="${p.thumb}" alt=""><span>Page ${i + 1}</span></button>`).join('')}</div><div class="row end"><button class="btn" value="cancel">Cancel</button></div>`, (dlg) => { $$('.pg', dlg).forEach((b) => b.onclick = () => { dlg.close(); res(+b.dataset.i); }); dlg.addEventListener('close', () => res(null), { once: true }); }));
        if (idx == null) return;
        page = pages[idx];
      }
      const up = await this.store.uploadFile(page.blob);
      this.pushUndo();
      f.background = { assetId: up.id, url: up.url, widthPx: page.widthPx, heightPx: page.heightPx, pxPerM: page.pxPerPt ? pxPerMFromScale(page.pxPerPt, 100) : 100, x: 0, y: 0, opacity: 0.5, visible: true, sourceId: up.id, calibrated: false };
      this.markDirty(f.id); this.refresh(); this.editor.fit();
    } catch (e) { this.toast('Could not use this file: ' + e.message); }
  }

  // ---------- export ----------
  exportDialog() {
    const e = buildExport(this.project, this.state.floors);
    const table = (head, rows) => `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    const short = ROOM_COLUMNS.map((c) => c.replace(/ \(.*$/, ''));
    this.dialog(`<h2>Export · ${esc(this.project.name)}</h2>
      <div class="row"><button class="btn primary" id="ex-md">Copy as Markdown</button><button class="btn" id="ex-rooms">Copy Rooms for Sheets</button><button class="btn" id="ex-common">Copy Common areas for Sheets</button></div>
      <h3>Rooms <small>${e.roomRows.length} bedrooms</small></h3>${table(short, e.roomRows)}
      <h3>Common areas <small>m² per floor</small></h3>${table(['Floor', ...e.levels.map(String)], e.commonRows)}
      <p class="note">Bedrooms are listed from the lowest floor up. "Delta to standard room" and "Size" are left empty. Studios export as Private+Toilet with "studio" in the comment column.</p>
      <div class="row end"><button class="btn" value="cancel">Close</button></div>`, (dlg) => {
      dlg.classList.add('wide');
      const copy = async (txt) => { try { await navigator.clipboard.writeText(txt); this.toast('Copied'); } catch { this.toast('Copy was blocked by the browser'); } };
      $('#ex-md', dlg).onclick = () => copy(toMarkdown(this.project, this.state.floors));
      $('#ex-rooms', dlg).onclick = () => copy(toTSV(this.project, this.state.floors, 'rooms'));
      $('#ex-common', dlg).onclick = () => copy(toTSV(this.project, this.state.floors, 'common'));
    });
  }

  // ---------- Ask Claude ----------
  askDialog() {
    if (!this.sample) return this.toast('Claude is not available here');
    this.dialog(`<h2>Ask Claude</h2><p class="note">Describe a change on ${esc(this.floor.name)}. Claude edits the plan with the same tools as you, and ⌘Z undoes it.</p>
      <textarea id="ask-q" rows="3" placeholder="e.g. Split the big bedroom on the street side into two equal rooms with a partition and a door each" autofocus></textarea>
      <div id="ask-out" class="note"></div>
      <div class="row end"><button class="btn" value="cancel">Close</button><button class="btn primary" id="ask-go">Ask</button></div>`, (dlg) => {
      const go = async () => {
        const q = $('#ask-q', dlg).value.trim(); if (!q) return;
        const out = $('#ask-out', dlg), btn = $('#ask-go', dlg);
        btn.disabled = true; out.textContent = 'Thinking…';
        const before = this.snapshot();
        try {
          const txt = await askClaude(this.sample, this, q, ({ text }) => (out.textContent = text));
          out.textContent = txt;
          if (this.snapshot() !== before) this.collapseUndo(before);
        } catch (e) { out.textContent = e.code === 'not_granted' ? 'Claude access was not granted.' : 'Claude could not finish: ' + (e.message || e.code); }
        btn.disabled = false;
      };
      $('#ask-go', dlg).onclick = go;
      $('#ask-q', dlg).addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go(); });
    });
  }
  collapseUndo(before) {
    // make the whole Claude edit a single undo step
    const i = this.undo.lastIndexOf(before);
    if (i >= 0) this.undo.splice(i + 1);
  }

  // ---------- generic UI ----------
  dialog(html, init) {
    const dlg = $('#dlg');
    dlg.className = '';
    dlg.innerHTML = `<form method="dialog">${html}</form>`;
    $('form', dlg).addEventListener('submit', (e) => { if (e.submitter?.value !== 'cancel') e.preventDefault(); });
    dlg.showModal();
    init?.(dlg);
    return dlg;
  }
  confirm(msg, label, fn) {
    this.dialog(`<p>${esc(msg)}</p><div class="row end"><button class="btn" value="cancel">Cancel</button><button class="btn danger" id="cf-ok">${esc(label)}</button></div>`, (dlg) => { $('#cf-ok', dlg).onclick = () => { dlg.close(); fn(); }; });
  }
  helpDialog() {
    this.dialog(`<h2>Keyboard shortcuts</h2><div class="keys">${SHORTCUTS.map(([t, list]) => `<section><h4>${t}</h4>${list.map(([k, v]) => `<div><kbd>${esc(k)}</kbd><span>${esc(v)}</span></div>`).join('')}</section>`).join('')}</div><div class="row end"><button class="btn" value="cancel">Close</button></div>`, (d) => d.classList.add('wide'));
  }
  toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(this.toastT); this.toastT = setTimeout(() => t.classList.remove('show'), 2200);
  }
  onCursor(p) { $('#coords').textContent = `x ${f2(p.x)}  y ${f2(p.y)} m`; }
  onSelection() { this.renderPanel(); this.editor.render(); }
  focusRoomLabel() { $('#i-label')?.focus(); }

  bindStatic() {
    $('#new-btn').onclick = () => this.newProjectDialog();
    $('#home').addEventListener('dragover', (e) => e.preventDefault());
    $('#home').addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) this.newProjectDialog(f); });
    $('#back').onclick = () => { location.hash = ''; this.showHome(); };
    $('#proj-name').addEventListener('change', (e) => this.commit([{ op: 'set_project', name: e.target.value.trim() || 'Untitled project' }]));
    $('#floors').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.id === 'add-floor') this.addFloor(); else this.setFloor(b.dataset.floor); });
    $('#tools').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) this.editor.setTool(b.dataset.tool); });
    $('#panel').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b && this.editor.tool === 'room' && !this.editor.sel.size) this.setPickCategory(b.dataset.cat); });
    $('#panel').addEventListener('change', (e) => { if (e.target.id === 'pick-typ') this.editor.roomTypology = e.target.value; });
    $('#view-toggles').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; this.editor[b.dataset.toggle] = !this.editor[b.dataset.toggle]; this.refresh(); });
    $('#export-btn').onclick = () => this.exportDialog();
    $('#ask-btn').onclick = () => this.askDialog();
    $('#help-btn').onclick = () => this.helpDialog();
    $('#warn').onclick = () => { const w = stairWarnings(this.state.floors)[0]; if (w) { this.setFloor(w.floor.id); this.editor.sel = new Set([w.stair.id]); this.refresh(); } };
    $('#zoom-in').onclick = () => this.zoomCenter(1.25); $('#zoom-out').onclick = () => this.zoomCenter(0.8); $('#zoom-fit').onclick = () => this.editor.fit();
    addEventListener('beforeunload', () => this.flushSave());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.flushSave(); });
  }
  zoomCenter(f) { const r = $('#canvas').getBoundingClientRect(); this.editor.zoomAt({ x: r.left + r.width / 2, y: r.top + r.height / 2 }, f); }

  bindKeys() {
    addEventListener('keyup', (e) => { if (e.code === 'Space') { this.spaceDown = false; $('#canvas').classList.remove('panning'); } });
    addEventListener('keydown', (e) => {
      if (!this.state || $('#dlg').open) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') { if (e.key === 'Escape') document.activeElement.blur(); return; }
      const ed = this.editor, mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
      const stop = () => e.preventDefault();
      // typing a length while drawing
      if (ed.draft?.kind === 'wallchain' && !mod && (/^[0-9.,]$/.test(e.key) || (e.key === 'Backspace' && ed.lenBuf))) { stop(); ed.typeLength(e.key); return; }
      if (e.key === 'Enter') { stop(); if (!ed.commitTypedLength()) ed.cancelDraft(); return; }
      if (e.key === 'Escape') { if (ed.draft) ed.cancelDraft(); else if (ed.tool !== 'select') ed.setTool('select'); else { ed.sel.clear(); this.onSelection(); } return; }
      if (e.code === 'Space') { stop(); if (!this.spaceDown) this.editor.lastPt = null; this.spaceDown = true; $('#canvas').classList.add('panning'); return; }
      if (mod) {
        if (k === 'z') { stop(); e.shiftKey ? this.doRedo() : this.doUndo(); }
        else if (k === 'y') { stop(); this.doRedo(); }
        else if (k === 'c') { if (this.copySelection()) stop(); }
        else if (k === 'v') { stop(); this.paste(); }
        else if (k === 'd') { stop(); if (this.copySelection()) this.paste(); }
        else if (k === 'a') { stop(); const f = this.floor; ed.sel = new Set([...f.walls, ...f.stairs, ...f.skylights, ...f.rooms].map((x) => x.id)); this.onSelection(); }
        else if (k === 'e') { stop(); this.exportDialog(); }
        else if (k === 'k') { stop(); this.askDialog(); }
        else if (k === 's') { stop(); this.flushSave(); }
        else if (k === '0') { stop(); ed.fit(); }
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') { stop(); this.deleteSelection(); return; }
      if (e.key.startsWith('Arrow')) {
        stop(); const s = e.shiftKey ? 0.1 : 0.01;
        if (e.altKey && e.key === 'ArrowUp') return this.stepFloor(1);
        if (e.altKey && e.key === 'ArrowDown') return this.stepFloor(-1);
        this.nudge(e.key === 'ArrowLeft' ? -s : e.key === 'ArrowRight' ? s : 0, e.key === 'ArrowUp' ? -s : e.key === 'ArrowDown' ? s : 0);
        return;
      }
      if (e.key === 'PageUp') { stop(); return this.stepFloor(1); }
      if (e.key === 'PageDown') { stop(); return this.stepFloor(-1); }
      if (/^Digit[1-7]$/.test(e.code)) {
        const n = +e.code.slice(5) - 1;
        const room = [...ed.sel].map((id) => this.findItem(id)).find((x) => x?.k === 'rooms');
        if (e.shiftKey) {
          if (room) { const t = CATEGORIES[room.it.category].typologies[n]; if (t) this.commit([{ op: 'update_item', floorId: this.floorId, id: room.it.id, typology: t }]); }
          else if (ed.tool === 'room') { const t = CATEGORIES[ed.roomCategory].typologies[n]; if (t) { ed.roomTypology = t; this.renderPanel(); } }
          return;
        }
        const cat = CATEGORY_KEYS[n]; if (!cat) return;
        if (room) this.commit([{ op: 'update_item', floorId: this.floorId, id: room.it.id, category: cat }]);
        else { if (ed.tool !== 'room') ed.setTool('room'); this.setPickCategory(cat); }
        return;
      }
      if (e.key === '?') return this.helpDialog();
      if (e.key === '[' || e.key === ']') {
        const bg = this.floor.background; if (!bg) return;
        bg.opacity = Math.max(0, Math.min(1, Math.round(((bg.opacity ?? 0.5) + (e.key === ']' ? 0.1 : -0.1)) * 10) / 10));
        this.markDirty(this.floorId); this.toast(`Plan opacity ${Math.round(bg.opacity * 100)}%`); return this.refresh();
      }
      if (e.key === '+' || e.key === '=') return this.zoomCenter(1.25);
      if (e.key === '-') return this.zoomCenter(0.8);
      const toggles = { a: 'showAreas', b: 'showBg', l: 'showGhost', g: 'snapOn' };
      if (toggles[k] && !e.shiftKey) { ed[toggles[k]] = !ed[toggles[k]]; this.toast({ a: 'Areas', b: 'Background plan', l: 'Floor below', g: 'Snapping' }[k] + (ed[toggles[k]] ? ' on' : ' off')); return this.refresh(); }
      if (k === 'x') return this.flipDoor(e.shiftKey);
      if (k === 'q') return this.rotateSelection();
      if (k === 'f') return ed.fit();
      const tool = Object.entries(TOOLS).find(([, t]) => t.key.toLowerCase() === k);
      if (tool) { ed.setTool(tool[0]); return; }
    });
  }
}

// background-move tool lives here because it needs the floor's background
const origDown = Editor.prototype.onDown;
Editor.prototype.onDown = function (e) {
  if (this.tool === 'bgcrop' && e.button === 0 && this.floor?.background) {
    this.svg.setPointerCapture(e.pointerId);
    const p = this.toWorld(e);
    this.drag = { kind: 'crop', start: p, cur: p };
    return;
  }
  if (this.tool === 'bgmove' && e.button === 0 && this.floor?.background) {
    this.svg.setPointerCapture(e.pointerId);
    const bg = this.floor.background, p = this.toWorld(e);
    this.app.beginChange();
    this.drag = { kind: 'bg', start: p, x: bg.x, y: bg.y, moved: true };
    return;
  }
  return origDown.call(this, e);
};
const origMove = Editor.prototype.onMove;
Editor.prototype.onMove = function (e) {
  if (this.drag?.kind === 'crop') { this.drag.cur = this.toWorld(e); return this.render(); }
  if (this.drag?.kind === 'bg') {
    const p = this.toWorld(e), bg = this.floor.background;
    bg.x = this.drag.x + p.x - this.drag.start.x; bg.y = this.drag.y + p.y - this.drag.start.y;
    return this.render();
  }
  return origMove.call(this, e);
};
const origUp = Editor.prototype.onUp;
Editor.prototype.onUp = function (e) {
  if (this.drag?.kind === 'bg') { this.drag = null; this.app.endChange(); return; }
  if (this.drag?.kind === 'crop') {
    const { start: a, cur: b } = this.drag; this.drag = null;
    if (Math.abs(b.x - a.x) < 0.5 || Math.abs(b.y - a.y) < 0.5) return this.render();
    this.app.applyCrop({ minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) });
    return;
  }
  return origUp.call(this, e);
};

export function mount() {
  if (!window.fpApp) window.fpApp = new App();
  return window.fpApp;
}
