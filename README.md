# Floorplans

In-house 2D floorplan tool: upload architect plans (PDF / image / Floorplanner FML), calibrate the scale, redraw the internal layout (walls, partitions, doors, windows, skylights, stairwells), name and colour rooms, and export the ARP room tables (Rooms + Common areas).

Currently runs as a Claude artifact (database + uploads provided by the Claude runtime). Built to be moved to proper hosting.

## Structure

| File | Role |
| --- | --- |
| `index.html`, `css/app.css` | Shell and styles |
| `js/schema.js` | Data model (plain JSON, metres, y down), room categories and colours |
| `js/geometry.js` | Pure geometry: wall graph, enclosed faces, net areas |
| `js/analysis.js` | Derived data: spaces, house side, near commons, stair link checks |
| `js/ops.js` | **Edit API**: every change is a JSON op (`add_wall`, `set_room`, ...). Used by the UI and by Claude; becomes the MCP server's tools once hosted |
| `js/store.js` | **Storage adapter** (Claude artifact db today, localStorage fallback). Swap this for a REST/Postgres backend |
| `js/importers.js` | PDF (pdf.js), images, FML |
| `js/export.js` | ARP export as Markdown / TSV |
| `js/editor.js` | SVG editor, tools, snapping |
| `js/ai.js` | In-app "Ask Claude" using the ops API |
| `js/app.js` | UI wiring, panels, dialogs, keyboard shortcuts |
| `vendor/` | pdf.js 3.11.174, polygon-clipping 0.15.7 |

## Data

- `projects/{projectId}`: `{ id, name, streetSide, floorIds, sources, ... }`
- `projects/{projectId}/floors/{floorId}`: `{ level, floorType, background, walls, openings, skylights, stairs, rooms }`

See the header comment of `js/schema.js` for every field.

## Run locally

No build step. `python3 -m http.server` in this folder, then open http://localhost:8000 (runs in offline mode, data kept in the browser).

## Migration to hosting (next steps)

1. Implement `store.js` against an API (same two document types).
2. Replace `assets` uploads with object storage (S3/GCS).
3. Expose `ops.js` + `get_plan` as an MCP server so Claude can edit plans directly.
4. Add auth (Google Workspace SSO).
