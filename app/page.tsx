'use client';
// The editor is a framework-agnostic module (lib/app.js + lib/editor.js) that drives
// this markup. React renders the shell; a later step can port panels to React components.
import { useEffect } from 'react';

export default function Home() {
  useEffect(() => {
    import('@/lib/app.js').then((m) => m.mount());
  }, []);

  return (
    <>
      <header id="top">
        <span className="brand">Floorplans</span>
        <div id="top-editor" hidden>
          <button id="back" className="btn ghost" title="All projects">← Projects</button>
          <input id="proj-name" aria-label="Project name" />
          <span id="save-state" className="muted">Saved</span>
          <span className="spacer" />
          <button id="warn" className="btn warn" hidden />
          <div id="view-toggles" className="seg">
            <button data-toggle="showAreas" title="Areas (A)">Areas</button>
            <button data-toggle="showBg" title="Background plan (B)">Plan</button>
            <button data-toggle="showGhost" title="Floor below (L)">Below</button>
            <button data-toggle="snapOn" title="Snapping (G)">Snap</button>
          </div>
          <button id="ask-btn" className="btn" hidden title="Ask Claude (⌘K)">Ask Claude</button>
          <button id="export-btn" className="btn primary" title="Export (⌘E)">Export</button>
          <button id="help-btn" className="btn ghost" title="Shortcuts (?)">?</button>
        </div>
      </header>

      <main id="home">
        <div className="hero">
          <div>
            <h1>Your floorplan projects</h1>
            <p>Upload the architect&apos;s plans, redraw the internal layout, name the rooms and export the room list.</p>
            <button id="new-btn" className="btn primary big">New project</button>
            <p id="home-status" className="muted" />
          </div>
          <svg className="hero-art" viewBox="0 0 320 200" aria-hidden="true">
            <rect x="10" y="10" width="300" height="180" fill="#f5a9c4" />
            <rect x="10" y="10" width="120" height="110" fill="#8fc3ee" />
            <rect x="130" y="10" width="70" height="180" fill="#f6d860" />
            <rect x="200" y="100" width="110" height="90" fill="#f5a9c4" />
            <rect x="10" y="120" width="120" height="70" fill="#d8b994" />
            <path d="M10 10h300v180H10zM130 10v180M200 10v180M10 120h120M200 100h110" fill="none" stroke="#121212" strokeWidth="6" />
            <path d="M130 40a30 30 0 0 1 30 30" fill="none" stroke="#121212" strokeWidth="1.5" strokeDasharray="4 2" />
            <text x="70" y="65" fontSize="12" textAnchor="middle" fontFamily="Inter">Kitchen</text>
            <text x="255" y="55" fontSize="12" textAnchor="middle" fontFamily="Inter">Bedroom</text>
            <text x="255" y="150" fontSize="12" textAnchor="middle" fontFamily="Inter">12.40 m²</text>
          </svg>
        </div>
        <section id="projects" className="projects" />
      </main>

      <main id="editor" hidden>
        <nav id="tools" aria-label="Tools" />
        <section id="stage">
          <svg id="canvas" data-tool="select" />
          <div id="floor-badge"><div id="floors" /></div>
          <div id="hud"><span id="floor-title" /></div>
          <div id="zoom">
            <button id="zoom-out" title="Zoom out (−)">−</button>
            <button id="zoom-fit" title="Fit (F)">Fit</button>
            <button id="zoom-in" title="Zoom in (+)">+</button>
          </div>
          <footer id="status"><span id="hint" /><span id="coords" /></footer>
        </section>
        <aside id="panel" />
      </main>

      <dialog id="dlg" />
      <div id="toast" role="status" />
    </>
  );
}
