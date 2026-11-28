# Garden Planner — Agent API

API for an LLM agent to read and change a user's garden plan. This document is
served at `GET /api/docs` (no login needed).

## Authentication

Every endpoint below needs an API token, sent as a header:

```
Authorization: Bearer gp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

A user creates tokens in the web app: **⚙️ Settings → Agent API tokens → Create**.
The token acts as that user and sees only their garden. It cannot change
passwords, manage tokens or use admin functions. Revoke it in the same place.

Errors come back as JSON `{ "error": "message" }` with status 400 (bad input),
401 (missing/invalid token), 404 (unknown area/plant/plan) or 409 (conflict, e.g. cell already planted).

## Concepts

- **Area**: a rectangular grid the user drew (e.g. "Back garden"). Cells are 1 square foot (~30 cm).
  Cell coordinates are `x` (column, 0 = left) and `y` (row, 0 = top).
- **Outlined bed**: a group of cells inside an area fully enclosed by outline lines
  (e.g. a raised bed). Named by the user, otherwise "Bed 1", "Bed 2"… in reading order.
  Cells outside every outline are open ground (`"bed": null`).
- **Planting**: a plant in a cell for a set of months. One cell can hold several plantings
  in different months (e.g. lettuce Apr–Jun, then leeks Jul–Mar).
- **Months are numbers 1–12** (1 = January) everywhere in this API.
- **Plant calendar**: sowing/planting/harvest months timed for northern England.
  `defaultSeason` is when the plant is normally in the ground; used when you don't give `months`.
- **Frost dates** are the user's settings (`MM-DD`), default last frost `05-15`, first frost `10-15`.
- The API reads and writes the user's **current working garden** (what they see in the app).
  Saved plans are read-only here. Changes appear in the app on next load; if the user has
  unsaved edits open, they will be warned instead of overwriting your change.

## Read

### `GET /api/v1/overview`
Short summary: areas, outlined bed names, plants per area, this month's task count and frost notes, saved plan names.
Start here.

### `GET /api/v1/garden`
Full layout of the current garden.

```json
{
  "planName": "2026",
  "areas": [{
    "name": "Back garden", "width": 8, "height": 4, "notes": "",
    "beds": [{ "name": "Tomato bed", "cellCount": 6, "cells": [[1,1],[2,1],[3,1],[1,2],[2,2],[3,2]] }],
    "plantings": [{ "x": 1, "y": 1, "bed": "Tomato bed", "plantId": "tomato-roma", "plant": "Tomato (roma)",
                    "variety": "San Marzano", "months": [6,7,8,9,10], "monthNames": ["Jun","Jul","Aug","Sep","Oct"],
                    "seasonInferred": false }]
  }]
}
```
`seasonInferred: true` means the user never set months, so the plant's normal season is assumed.

### `GET /api/v1/plants?q=tomato`
Plant catalogue (optional search over id, name and family). Each plant:
```json
{ "id": "tomato-roma", "name": "Tomato (roma)", "family": "Solanaceae", "perSquareFoot": 1,
  "companions": ["basil","carrot"], "antagonists": ["potato","fennel"],
  "calendar": { "sowIndoors": [3,4], "sowOutdoors": [], "plantOut": [6], "harvest": [8,9,10],
                "frostTender": true, "perennial": false, "care": [] },
  "defaultSeason": [6,7,8,9,10] }
```
Use the `id` when adding plantings.

### `GET /api/v1/plants/{id}`
One plant, same shape.

### `GET /api/v1/tasks?month=5`
Jobs for a month (default: current month), based on what is planted and the plant calendars.
```json
{ "month": 5, "monthName": "May",
  "notes": ["Average last frost around 15 May. Plant out tender crops only after it, and keep fleece handy."],
  "tasks": [{ "type": "sowIndoor", "title": "Sow indoors", "plant": "Courgette", "plantId": "courgette",
              "variety": "", "location": "Back garden › Bed 2", "cells": 2, "detail": null, "warning": null }],
  "couldSowNow": [{ "plantId": "radish", "label": "Radish", "indoor": false, "outdoor": true }] }
```
Task `type` is one of `sowIndoor`, `sowOutdoor`, `plantOut`, `care`, `harvest`, `clear`.
`warning` flags frost risk for tender plants. `couldSowNow` lists plants not in the plan that can be sown this month.

### `GET /api/v1/timeline`
Season view: one row per plant per location with `inGround`, `sowIndoors` and `harvest` months.

### `GET /api/v1/plans` and `GET /api/v1/plans/{name}`
Saved plan names, and one saved plan in the same shape as `/api/v1/garden`.

### `GET /api/v1/harvests?year=2026&plantId=courgette&limit=100`
Harvest records, newest first (all filters optional):
```json
{ "harvests": [{ "id": "m3x…", "date": "2026-08-14", "plantId": "courgette", "plant": "Courgette",
                 "variety": "Defender", "weightG": 450, "count": 3, "note": "" }] }
```
`weightG` is grams (null if only a count was logged).

### `GET /api/v1/harvests/summary?year=2026`
Totals per vegetable and variety (default: current year; `year=all` for everything):
```json
{ "year": "2026", "totalG": 18450, "byMonthG": [0,0,0,0,0,1200,5400,8100,3750,0,0,0],
  "plants": [{ "plantId": "courgette", "plant": "Courgette", "totalG": 6200, "count": 14, "pickings": 9,
               "first": "2026-07-02", "last": "2026-09-20", "byMonthG": [0,0,0,0,0,0,2100,3000,1100,0,0,0],
               "varieties": [{ "variety": "Defender", "totalG": 6200, "count": 14, "pickings": 9,
                               "first": "2026-07-02", "last": "2026-09-20" }] }] }
```

### `GET /api/v1/journal?category=harvest&limit=20`
Garden journal entries, newest first. Categories: `general`, `observation`, `planting`,
`harvest`, `pest`, `weather`, `task`, `amendment`.

## Write

### `POST /api/v1/plantings`
Add a plant. Either a specific cell:
```json
{ "area": "Back garden", "x": 2, "y": 1, "plantId": "basil", "variety": "Genovese", "months": [6,7,8,9] }
```
or a number of free cells in an outlined bed:
```json
{ "area": "Back garden", "bed": "Tomato bed", "plantId": "lettuce-little-gemm", "count": 4 }
```
- `area` and `bed` match names case-insensitively.
- `months` is optional; default is the plant's `defaultSeason`.
- A cell is "free" if nothing is planted there in any of those months.
- 409 if a cell already has a planting in those months, or the bed lacks enough free cells.

Response: `{ "success": true, "area": "...", "plant": "...", "months": [...], "cells": [[x,y], ...] }`

### `DELETE /api/v1/plantings`
```json
{ "area": "Back garden", "x": 2, "y": 1, "plantId": "basil" }
```
Removes that plant from the cell (omit `plantId` to clear the cell). Response: `{ "success": true, "removed": 1 }`.

### `POST /api/v1/harvests`
Log a harvest (preferred over `/journal` for weights — it shows up in the harvest totals per variety):
```json
{ "plantId": "tomato-roma", "variety": "San Marzano", "weight": 1.8, "unit": "kg", "count": 22,
  "date": "2026-08-14", "note": "first big picking" }
```
- `plantId` required (find it with `GET /api/v1/plants?q=tomato`); `variety` optional free text —
  reuse the exact spelling from earlier harvests or the garden plan so totals group correctly.
- `weight` with `unit` `"g"` (default) or `"kg"`; `count` optional. At least one of weight, count or note.
- `date` defaults to today (`YYYY-MM-DD`).

Response: `{ "success": true, "entry": { ... "weightG": 1800 ... } }`

### `POST /api/v1/journal`
```json
{ "title": "Courgettes", "content": "Picked 6 courgettes from Bed 2", "category": "harvest",
  "date": "2026-08-14", "value": 1.8, "valueUnit": "kg" }
```
`content` is required; `date` defaults to today (`YYYY-MM-DD`). For harvest weights use `POST /api/v1/harvests` instead.

## Typical agent flows

- *"What should I do in the garden this month?"* → `GET /api/v1/tasks`
- *"What's in the tomato bed?"* → `GET /api/v1/garden`, filter plantings by `bed`
- *"Plant 4 lettuces in bed 2"* → `GET /api/v1/plants?q=lettuce` for the id → `POST /api/v1/plantings` with `bed` and `count`
- *"I harvested 2 kg of Charlotte potatoes"* → `GET /api/v1/plants?q=potato` → `POST /api/v1/harvests` with `plantId`, `variety: "Charlotte"`, `weight: 2`, `unit: "kg"`
- *"How much have the courgettes produced this year?"* → `GET /api/v1/harvests/summary`
