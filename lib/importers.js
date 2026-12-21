// File importers: PDF / images become floor backgrounds, FML (Floorplanner) becomes walls + rooms.
import { uid } from './core/schema.js';
import { centroid } from './core/geometry.js';

const PT_PER_M = 72 / 0.0254; // PDF points per real metre at 1:1

let pdfReady = null;
function pdfjs() {
  if (!pdfReady) {
    pdfReady = new Promise((res, rej) => {
      if (globalThis.pdfjsLib) return res(globalThis.pdfjsLib);
      const s = document.createElement('script');
      s.src = '/vendor/pdf.min.js';
      s.onload = () => { globalThis.pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.js'; res(globalThis.pdfjsLib); };
      s.onerror = () => rej(new Error('Could not load the PDF reader'));
      document.head.appendChild(s);
    });
  }
  return pdfReady;
}

/** Render every page of a PDF to PNG blobs. onProgress(i, n). */
export async function pdfToImages(file, onProgress) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    onProgress?.(i, doc.numPages);
    const page = await doc.getPage(i);
    const vp1 = page.getViewport({ scale: 1 });
    const scale = Math.min(4, 4200 / Math.max(vp1.width, vp1.height));
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    const thumb = document.createElement('canvas');
    const ts = 180 / Math.max(canvas.width, canvas.height);
    thumb.width = canvas.width * ts; thumb.height = canvas.height * ts;
    thumb.getContext('2d').drawImage(canvas, 0, 0, thumb.width, thumb.height);
    pages.push({ blob, widthPx: canvas.width, heightPx: canvas.height, pxPerPt: scale, thumb: thumb.toDataURL('image/jpeg', 0.7) });
    page.cleanup();
  }
  return pages;
}

export async function imageToPage(file) {
  const url = URL.createObjectURL(file);
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const c = document.createElement('canvas');
  const ts = 180 / Math.max(img.width, img.height);
  c.width = img.width * ts; c.height = img.height * ts;
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return { blob: file, widthPx: img.naturalWidth, heightPx: img.naturalHeight, pxPerPt: null, thumb: c.toDataURL('image/jpeg', 0.7) };
}

/** Pixels per metre for a page rendered from a PDF drawn at 1:denominator. */
export const pxPerMFromScale = (pxPerPt, denominator) => (pxPerPt * PT_PER_M) / denominator;

// ---------- FML (Floorplanner) ----------
const CAT_WORDS = [
  ['bedroom', /chambre|bedroom|\bbed\b|studio/i], ['hallway', /hall|couloir|corridor|d[ée]gagement|entr[ée]e|palier|landing/i],
  ['commons', /kitchen|cuisine|living|salon|s[ée]jour|dining|salle [àa] manger|gym|cowork|cinema|fun/i],
  ['garden', /garden|jardin|terrace|terrasse|cour|courtyard|balcon/i], ['storage', /storage|cave|bins|poubelle|tech|local|rangement|cellier/i],
];
function guessCategory(name) {
  for (const [k, re] of CAT_WORDS) if (re.test(name || '')) return k;
  return 'other';
}

/**
 * Parse a Floorplanner .fml file (XML or JSON flavour). Returns [{name, walls, openings, rooms}] in metres.
 * Floorplanner stores centimetres.
 */
export async function parseFML(file) {
  const text = await file.text();
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) return parseFmlJson(JSON.parse(t));
  return parseFmlXml(new DOMParser().parseFromString(t, 'application/xml'));
}

function parseFmlJson(j) {
  const floorsIn = j.floors || j.project?.floors || (Array.isArray(j) ? j : []);
  return floorsIn.map((fl, i) => {
    const design = (fl.designs && fl.designs[0]) || fl;
    const s = 0.01;
    const walls = [], openings = [], rooms = [];
    for (const w of design.walls || []) {
      const id = uid('w_');
      const a = { x: w.a.x * s, y: w.a.y * s }, b = { x: w.b.x * s, y: w.b.y * s };
      const thickness = (w.thickness || 20) * s;
      walls.push({ id, a, b, thickness, kind: thickness < 0.15 ? 'partition' : 'wall' });
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      for (const o of w.openings || []) {
        const kind = /window/i.test(o.type || o.refid || '') ? 'window' : 'door';
        const width = (o.width || (kind === 'door' ? 90 : 120)) * s;
        const offset = o.t != null ? o.t * L : L / 2;
        openings.push({ id: uid('o_'), wallId: id, kind, width, offset, thickness: kind === 'door' ? 0.05 : 0.08, hinge: o.mirrored?.[0] ? 'end' : 'start', swing: o.mirrored?.[1] ? 'right' : 'left' });
      }
    }
    for (const a of design.areas || []) {
      const poly = (a.poly || a.points || []).map((p) => ({ x: p.x * s, y: p.y * s }));
      if (poly.length < 3) continue;
      const c = centroid(poly);
      rooms.push({ id: uid('r_'), x: c.x, y: c.y, category: guessCategory(a.name), typology: '', label: a.name || '', side: 'auto', nearCommons: 'auto' });
    }
    return { name: fl.name || `Floor ${i}`, level: fl.level ?? i, walls, openings, rooms };
  });
}

function parseFmlXml(doc) {
  if (doc.querySelector('parsererror')) throw new Error('This FML file could not be read');
  const s = 0.01;
  const pts = (str) => (str || '').split(',').map((q) => q.trim().split(/\s+/).map(Number)).filter((q) => q.length >= 2 && q.every(Number.isFinite));
  return [...doc.querySelectorAll('floor')].map((fl, i) => {
    const walls = [], rooms = [];
    for (const ln of fl.querySelectorAll('line')) {
      const type = ln.querySelector('type')?.textContent || '';
      if (type && !/wall/i.test(type)) continue;
      const p = pts(ln.querySelector('points')?.textContent);
      const th = parseFloat(ln.querySelector('thickness')?.textContent) || 20;
      for (let k = 0; k + 1 < p.length; k++) {
        walls.push({ id: uid('w_'), a: { x: p[k][0] * s, y: p[k][1] * s }, b: { x: p[k + 1][0] * s, y: p[k + 1][1] * s }, thickness: th * s, kind: th < 15 ? 'partition' : 'wall' });
      }
    }
    for (const ar of fl.querySelectorAll('area')) {
      const p = pts(ar.querySelector('points')?.textContent).map(([x, y]) => ({ x: x * s, y: y * s }));
      if (p.length < 3) continue;
      const name = ar.querySelector('name')?.textContent || '';
      const c = centroid(p);
      rooms.push({ id: uid('r_'), x: c.x, y: c.y, category: guessCategory(name), typology: '', label: name, side: 'auto', nearCommons: 'auto' });
    }
    return { name: fl.querySelector('name')?.textContent || `Floor ${i}`, level: i, walls, openings: [], rooms };
  });
}
