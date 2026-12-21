// Local persistence: one SQLite file (data/floorplans.db) + uploaded files in data/uploads.
// Same two document types as the client: projects and floors, stored as JSON.
// To move to the back-office, reimplement these functions against its database.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.FLOORPLANS_DATA_DIR || path.join(process.cwd(), 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

type Json = Record<string, unknown>;

const g = globalThis as unknown as { __fpdb?: Database.Database };
const db =
  g.__fpdb ??
  (() => {
    const d = new Database(path.join(DATA_DIR, 'floorplans.db'));
    d.pragma('journal_mode = WAL');
    d.exec(`
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS floors (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS floors_project ON floors(project_id);
      CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, mime TEXT NOT NULL, name TEXT, size INTEGER, created_at INTEGER NOT NULL);
    `);
    return d;
  })();
g.__fpdb = db;

// strictly increasing clock so clients polling with ?since= never miss a write
let last = 0;
const now = () => (last = Math.max(Date.now(), last + 1));

export function listProjects(): Json[] {
  return db.prepare('SELECT json FROM projects ORDER BY updated_at DESC').all().map((r: any) => JSON.parse(r.json));
}

export function getProject(id: string): Json | null {
  const r: any = db.prepare('SELECT json FROM projects WHERE id = ?').get(id);
  return r ? JSON.parse(r.json) : null;
}

export function getFloors(projectId: string, since = 0): Json[] {
  return db
    .prepare('SELECT json FROM floors WHERE project_id = ? AND updated_at > ?')
    .all(projectId, since)
    .map((r: any) => JSON.parse(r.json));
}

export function putProject(p: Json) {
  db.prepare('INSERT INTO projects (id, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at').run(
    String(p.id),
    JSON.stringify(p),
    now(),
  );
}

export function putFloor(f: Json) {
  db.prepare('INSERT INTO floors (id, project_id, json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, project_id = excluded.project_id, updated_at = excluded.updated_at').run(
    String(f.id),
    String(f.projectId),
    JSON.stringify(f),
    now(),
  );
}

export function deleteFloor(id: string) {
  db.prepare('DELETE FROM floors WHERE id = ?').run(id);
}

export function deleteProject(id: string) {
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM floors WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  });
  tx();
}

export function addAsset(id: string, mime: string, name: string, size: number) {
  db.prepare('INSERT INTO assets (id, mime, name, size, created_at) VALUES (?, ?, ?, ?, ?)').run(id, mime, name, size, Date.now());
}

export function getAsset(id: string): { id: string; mime: string; name: string } | null {
  return (db.prepare('SELECT id, mime, name FROM assets WHERE id = ?').get(id) as any) ?? null;
}

export const serverTime = () => now();
