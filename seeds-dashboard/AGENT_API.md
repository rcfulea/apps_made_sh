# Seeds Dashboard — API guide for an LLM agent

Give this file to the agent (e.g. as a Hermes skill) together with:
- `BASE_URL` — where the dashboard runs, e.g. `http://192.168.1.50:3000`
- `AUTH` — the `AUTH_USER:AUTH_PASSWORD` pair from the server's `.env`
- `INBOX` — the folder where new plant photos are dropped

The latest version of this guide is always served at `GET $BASE_URL/api/docs` — read it
before starting a task.

Every request needs HTTP Basic auth: `curl -u "$AUTH" ...`. Without it you get `401`.

## Endpoints

| Task | Request |
|---|---|
| Read this guide | `curl -u "$AUTH" "$BASE_URL/api/docs"` |
| Find plants by name | `curl -u "$AUTH" "$BASE_URL/api/plants?q=tomato"` |
| List all plants | `curl -u "$AUTH" "$BASE_URL/api/plants"` |
| Get one plant | `curl -u "$AUTH" "$BASE_URL/api/plants/12"` |
| Upload photo(s) to a plant | `curl -u "$AUTH" -F "images=@/path/photo.jpg" "$BASE_URL/api/plants/12/images"` |
| Update text fields | `curl -u "$AUTH" -X PUT -H 'Content-Type: application/json' -d '{"description":"..."}' "$BASE_URL/api/plants/12"` |
| Create a plant | `curl -u "$AUTH" -X POST -H 'Content-Type: application/json' -d '{"name":"Basil Genovese","type":["Herb"]}' "$BASE_URL/api/plants"` |

Uploads: jpg/jpeg/png/gif/webp, max 10 MB each, up to 10 per request (repeat `-F "images=@..."`).

`PUT` only changes the fields you send. Do not delete plants or images unless the user explicitly asks.

## Plant fields

| Field | Type |
|---|---|
| `name`, `description`, `location`, `dateSown`, `sowingInstructions`, `plantingOutInstruction`, `pruningInstructions`, `preferences`, `careInstructions`, `commonProblems`, `linkToWebsite` | string |
| `thisYear`, `edible`, `indoorSeed`, `outdoorSeed`, `goodForPollinators`, `archived` | boolean |
| `sowingMonth`, `plantingOutMonth`, `pruningMonth`, `harvestMonth`, `flowering` | array of full month names (`"March"`, not `"Mar"`) |
| `type` | array of: `Vegetable`, `Flowers`, `Herb`, `Perennial`, `Annual` |
| `soilPreference`, `images` | array of strings |

Invalid input returns `400` with a `details` list explaining what to fix.

## Workflow: new photos in the inbox

For each image file in `INBOX` (skip the `processed/` subfolder):
1. Look at the image (and seed-packet text, if visible) to work out which plant it shows.
2. Search: `GET /api/plants?q=<name>`. If several match, pick the closest; if none match or you are unsure, ask the user instead of guessing.
3. Upload the photo to that plant's id.
4. If asked to add a description to an existing plant: `GET` the plant first. If `description` is empty, write one; if it has text, append to it rather than replacing it.
5. Move the file to `INBOX/processed/` so it is not uploaded twice.
6. Report which photos went to which plant.

## Creating a new entry

When the user asks for a new plant, fill it in the same way as the existing entries:
1. Fetch 2–3 existing plants of the same `type` (e.g. `GET /api/plants?q=tomato`) and copy their style: which fields are filled, how long and in what tone the text is, how instructions are phrased.
2. `POST` the new plant with every field you can fill reliably (name, type, edible, sowing/planting-out/harvest/flowering months, sowing and care instructions, soil, pollinators, etc.). Use information from the seed packet in the photo where available; leave a field empty rather than invent facts.
3. Upload the photo(s) to the returned `id`.
