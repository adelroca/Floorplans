# Floorplans

In-house 2D floorplan tool: upload architect plans (PDF / image / Floorplanner FML), calibrate the scale, redraw the internal layout (walls, partitions, doors, windows, skylights, stairwells), name and colour rooms, and export the ARP room tables (Rooms + Common areas). Claude can read and edit plans through an MCP endpoint.

This branch is the **Next.js** version: standalone, runs locally, data in a SQLite file. No login yet.

## Run it

Requires Node 20+.

```bash
npm install
npm run dev          # http://localhost:3000
# or: npm run build && npm start
```

Data lives in `./data/` (`floorplans.db` + `uploads/`). Change it with `FLOORPLANS_DATA_DIR`.

## Let Claude edit plans (MCP)

```bash
claude mcp add --transport http floorplans http://localhost:3000/api/mcp
```

Tools: `list_projects`, `get_plan`, `apply_ops`, `export_arp`. They run the same code as the editor (`lib/core/ops.js`), and the open editor picks up Claude's changes within a few seconds. Set `MCP_TOKEN` to require `Authorization: Bearer <token>`.

## Structure

| Path | Role |
| --- | --- |
| `app/page.tsx` | Page shell (React); mounts the editor module |
| `app/api/projects/...` | REST API: projects, floors, `ops` (apply edit operations), `export` (ARP Markdown) |
| `app/api/assets/...` | Upload / serve plan files (PDF, PNG, JPEG, WebP) |
| `app/api/mcp/route.ts` | MCP server (Streamable HTTP, stateless) |
| `lib/core/` | **Shared by browser and server**: `schema.js` (data model), `geometry.js` (wall graph, rooms, net areas), `analysis.js`, `ops.js` (edit API), `export.js` (ARP) |
| `lib/server/db.ts` | SQLite persistence: the only file to rewrite to use the back-office database |
| `lib/server/plans.ts` | Server-side load / apply ops / export |
| `lib/store.js` | Browser storage adapter (calls the REST API, polls for remote changes) |
| `lib/editor.js`, `lib/app.js`, `lib/importers.js` | SVG editor, UI controller, PDF/FML import |
| `public/vendor/` | pdf.js 3.11.174 (PDF rendering in the browser) |

## Data

- Project: `{ id, name, streetSide, floorIds, sources, ... }`
- Floor: `{ id, projectId, level, floorType, background, walls, openings, skylights, stairs, rooms }`

Metres, x to the right, y down. Every field is documented at the top of `lib/core/schema.js`.

## Not done yet (next steps for production)

1. Auth and permissions (or move into the back-office, which already has them).
2. Swap `lib/server/db.ts` for the real database, and `data/uploads` for S3.
3. Port the editor panels (`lib/app.js`) to React components. The editor engine (`lib/editor.js`) can stay framework-agnostic.
4. Convert `lib/core` to TypeScript (it is plain JS with JSDoc today).
5. DWG import (needs a server-side converter).
