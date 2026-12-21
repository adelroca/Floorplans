// Storage adapter. The editor only talks to this interface:
//   listProjects(cb) -> unsubscribe        loadProject(id) -> {project, floors}
//   watchProject(id, cb) -> unsubscribe    saveProject(project)   saveFloor(floor)
//   deleteProject(id)                      uploadFile(blob) -> {id, url}
// Today: Claude artifact database (+ assets). Later: swap for a REST/Postgres backend
// with the same documents: projects/{id} and projects/{id}/floors/{floorId}.
import { migrateProject, migrateFloor } from './schema.js';

const clean = (o) => JSON.parse(JSON.stringify(o));

export class ArtifactStore {
  constructor(db, assets) { this.db = db; this.assets = assets; this.kind = 'cloud'; }
  listProjects(cb, onErr) {
    return this.db.collection('projects').onSnapshot((s) => cb(s.docs.map((d) => migrateProject(d.data())), s.metadata), onErr);
  }
  async loadProject(id) {
    const p = await this.db.doc('projects/' + id).get();
    if (!p.exists) return null;
    const fs = await this.db.collection('projects/' + id + '/floors').get();
    return { project: migrateProject(p.data()), floors: fs.docs.map((d) => migrateFloor(d.data())) };
  }
  watchFloors(id, cb, onErr) {
    return this.db.collection('projects/' + id + '/floors').onSnapshot((s) => cb(s.docs.map((d) => ({ data: migrateFloor(d.data()), pending: d.metadata.hasPendingWrites })), s.metadata), onErr);
  }
  saveProject(p) { return this.db.doc('projects/' + p.id).set(clean(p)); }
  saveFloor(f) { return this.db.doc('projects/' + f.projectId + '/floors/' + f.id).set(clean(f)); }
  deleteFloor(f) { return this.db.doc('projects/' + f.projectId + '/floors/' + f.id).delete(); }
  async deleteProject(p) {
    for (const fid of p.floorIds || []) await this.db.doc('projects/' + p.id + '/floors/' + fid).delete();
    await this.db.doc('projects/' + p.id).delete();
  }
  async uploadFile(blob) {
    if (!this.assets) throw new Error('Uploads need editor access to this tool');
    const a = await this.assets.upload(blob);
    return { id: a.id, url: a.url || '/_blob/' + a.id };
  }
}

// Fallback for local development / offline: localStorage + object URLs (images not persisted across reloads).
export class LocalStore {
  constructor() { this.kind = 'local'; this.listeners = new Set(); }
  _all() { try { return JSON.parse(localStorage.getItem('fp.projects') || '{}'); } catch { return {}; } }
  _put(all) { try { localStorage.setItem('fp.projects', JSON.stringify(all)); } catch (e) { console.warn(e); } this.listeners.forEach((f) => f()); }
  listProjects(cb) {
    const emit = () => cb(Object.values(this._all()).map((x) => migrateProject(x.project)), { fromCache: false });
    this.listeners.add(emit); setTimeout(emit);
    return () => this.listeners.delete(emit);
  }
  async loadProject(id) {
    const x = this._all()[id];
    return x ? { project: migrateProject(x.project), floors: Object.values(x.floors || {}).map(migrateFloor) } : null;
  }
  watchFloors() { return () => {}; }
  async saveProject(p) { const all = this._all(); all[p.id] ||= { floors: {} }; all[p.id].project = clean(p); this._put(all); }
  async saveFloor(f) { const all = this._all(); all[f.projectId] ||= { floors: {} }; all[f.projectId].floors[f.id] = clean(f); this._put(all); }
  async deleteFloor(f) { const all = this._all(); delete all[f.projectId]?.floors[f.id]; this._put(all); }
  async deleteProject(p) { const all = this._all(); delete all[p.id]; this._put(all); }
  async uploadFile(blob) { return { id: 'local_' + Math.random().toString(36).slice(2), url: URL.createObjectURL(blob) }; }
}

export async function openStore() {
  const c = globalThis.claude;
  if (c?.use) {
    try {
      const db = await Promise.race([c.use('db'), new Promise((r) => setTimeout(() => r(null), 15000))]);
      if (db) {
        let assets = null;
        try { assets = await c.use('assets'); } catch {}
        return new ArtifactStore(db, assets);
      }
    } catch (e) { console.warn('db unavailable', e); }
  }
  return new LocalStore();
}
