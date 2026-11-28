# 🌱 Self-Hosted Garden Planner

A beautiful, web-based garden planning application with drag-and-drop planting, seasonal visibility, companion planting guides, and Square Foot Gardening support.

![Garden Planner](public/icons/screenshot.png)

## Features

- **Visual Bed Design**: Create multiple garden beds with custom dimensions
- **Drag & Drop Plants**: Easy plant placement with SVG icons
- **Seasonal Timeline**: View what's growing throughout the year
- **Square Foot Gardening Mode**: Shows plants per square foot
- **Companion Planting**: Visual indicators for good/bad plant neighbors
- **Outline Mode**: Drag rectangles to outline beds inside an area (Shift+drag or 🧽 Erase to remove lines). Outlined beds can be named and are used by Summary, Stats, crop Rotation and companion hints
- **Planting calendar**: 70+ plants with sow / plant-out / harvest months for northern England; new plantings get their usual season automatically
- **Monthly tasks** (✅ Tasks): what to sow, plant out, harvest and clear each month, with frost warnings from your frost dates (⚙️ Settings)
- **Season view** (📅 Season): Gantt-style timeline of every planting, grouped by outlined bed
- **Print** (🖨️): the garden grid with plant names, the season view, or the task list
- **Autosave**: changes are saved automatically; if the garden was changed elsewhere (e.g. by an agent) you are asked before anything is overwritten
- **Harvest log** (🧺, or `/harvest` on your phone): tap the vegetable, pick or type the variety, enter grams or kg (and optionally how many), save — repeat for the next item. Totals per vegetable and variety, by month, compared with last year, and CSV export. Add the page to your phone's home screen for one-tap access
- **Agent API**: token-based REST API for a local LLM agent, documented at `/api/docs` ([AGENT_API.md](AGENT_API.md))
- **Save/Load Plans**: Multiple named garden plans per user
- **Multi-User Support**: User accounts with password authentication
- **Admin Panel**: Manage users and their permissions

## Quick Start with Docker

```bash
# Clone the repository
git clone https://github.com/YOUR_USERNAME/garden-planner.git
cd garden-planner

# Copy the example config and set your password
cp data/users.json.example data/users.json
# Edit data/users.json and change the default password!

# Build and run with Docker
docker build -t garden-planner .
docker run -p 3000:3000 -v $(pwd)/data:/app/data garden-planner
```

Then open http://localhost:3000

## Manual Installation

```bash
# Install dependencies
npm install

# Copy user config
cp data/users.json.example data/users.json
# Edit data/users.json with your credentials

# Start the server
npm start
```

## Configuration

### User Setup

Copy `data/users.json.example` to `data/users.json` and configure your users:

```json
{
  "users": [
    {
      "username": "admin",
      "password": "your-secure-password",
      "isAdmin": true
    }
  ]
}
```

> ⚠️ **Important**: Change the default password before running!

### Data Storage

- User credentials: `data/users.json` (PBKDF2-SHA512 hashes)
- Gardens and saved plans: `data/gardens.json`
- Journal: `data/journal.json`, photos in `public/uploads/journal/`
- Plants: `data/plants.json`. Built-in calendars and label fixes from `plant-defaults.json` are merged in at start-up (only filling gaps, so edits in the app are kept)
- **Backups**: a copy of the data files is written daily to `data/backups/YYYY-MM-DD/`, keeping the last 14 days

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `ALLOW_REGISTRATION` | `true` | Set to `false` to stop new accounts being created from the login page |
| `BACKUP_KEEP_DAYS` | `14` | Number of daily backups kept |

### Agent API

Create a token in **⚙️ Settings → Agent API tokens**, then call the API with `Authorization: Bearer <token>`.
The full reference is served at `GET /api/docs`.

## Screenshots

### Main Interface
Drag plants from the palette to your garden beds. The timeline slider shows seasonal visibility.

### Square Foot Mode
Shows how many plants fit per square foot based on spacing requirements.

### Outline Mode
Drag across cells to outline a bed; drag the same rectangle again to remove it, or hold Shift (or toggle 🧽 Erase) to wipe any lines in the dragged area. Every group of cells fully enclosed by lines becomes an outlined bed:
- **Summary** lists each outlined bed with its plants, can count only outlined cells, and lets you rename beds (✏️)
- **Stats** shows outlined bed count and utilization
- **Companion hints** only compare plants within the same outlined bed
- **Rotation** flags a plant family grown in the same spot in more than one saved plan, grouped by outlined bed

## Tech Stack

- **Backend**: Node.js + Express
- **Frontend**: Vanilla JavaScript, HTML5, CSS3
- **Storage**: JSON files (no database required)
- **Container**: Docker support included

## License

MIT License - feel free to use and modify for your own garden planning needs!
