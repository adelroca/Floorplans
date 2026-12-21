// Client-side storage adapter. The editor only talks to this interface:
//   listProjects(cb) -> unsubscribe        loadProject(id) -> {project, floors}
//   watchFloors(id, cb) -> unsubscribe     saveProject(project)   saveFloor(floor)
//   deleteFloor(floor)  deleteProject(project)  uploadFile(blob) -> {id, url}
// ApiStore talks to this app's REST API (app/api/*). Swap the server side for the
// back-office database without touching the editor.
import { migrateProject, migrateFloor } from './core/schema.js';

async function req(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = new Error((await res.text().catch(() => '')) || res.statusText);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

export class ApiStore {
  constructor() { this.kind = 'api'; }

  listProjects(cb, onErr) {
    let stop = false;
    const tick = async () => {
      try { const list = await req('GET', '/api/projects'); if (!stop) cb(list.map(migrateProject), { fromCache: false }); }
      catch (e) { onErr?.(e); }
    };
    tick();
    const t = setInterval(tick, 10000);
    this.refreshList = tick;
    return () => { stop = true; clearInterval(t); };
  }

  async loadProject(id) {
    try {
      const d = await req('GET', `/api/projects/${encodeURIComponent(id)}`);
      return { project: migrateProject(d.project), floors: d.floors.map(migrateFloor) };
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  /** Polls for changes made elsewhere (another tab, or Claude through the MCP endpoint). */
  watchFloors(id, cb) {
    let stop = false, since = 0;
    const tick = async () => {
      try {
        const d = await req('GET', `/api/projects/${encodeURIComponent(id)}?since=${since}`);
        if (stop) return;
        since = d.serverTime;
        if (d.floors.length) cb(d.floors.map((f) => ({ data: migrateFloor(f), pending: false })), { fromCache: false });
      } catch {}
    };
    const t = setInterval(tick, 3000);
    tick();
    return () => { stop = true; clearInterval(t); };
  }

  async saveProject(p) { await req('PUT', `/api/projects/${encodeURIComponent(p.id)}`, p); this.refreshList?.(); }
  saveFloor(f) { return req('PUT', `/api/projects/${encodeURIComponent(f.projectId)}/floors/${encodeURIComponent(f.id)}`, f); }
  deleteFloor(f) { return req('DELETE', `/api/projects/${encodeURIComponent(f.projectId)}/floors/${encodeURIComponent(f.id)}`); }
  async deleteProject(p) { await req('DELETE', `/api/projects/${encodeURIComponent(p.id)}`); this.refreshList?.(); }

  async uploadFile(blob) {
    const fd = new FormData();
    fd.append('file', blob, blob.name || 'upload');
    const res = await fetch('/api/assets', { method: 'POST', body: fd });
    if (!res.ok) throw new Error('Upload failed');
    return res.json();
  }
}

export async function openStore() {
  return new ApiStore();
}
