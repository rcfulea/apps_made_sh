/**
 * Agent API (/api/v1/...)
 * A simpler, read-friendly view of the garden for LLM agents, documented in
 * AGENT_API.md. Months here are 1-12 (Jan = 1); stored data uses 0-11.
 */

const GardenLogic = require('./public/js/garden-logic.js');

const MONTH_NAMES = GardenLogic.MONTH_NAMES;
const toApiMonths = (months) => months.map(m => m + 1);
const monthNames = (months) => months.map(m => MONTH_NAMES[m]);

class ApiError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

function parseApiMonths(months) {
    if (months === undefined || months === null) return null;
    if (!Array.isArray(months) || months.length === 0 || !months.every(m => Number.isInteger(m) && m >= 1 && m <= 12)) {
        throw new ApiError('months must be a non-empty array of month numbers 1-12');
    }
    return Array.from(new Set(months.map(m => m - 1))).sort((a, b) => a - b);
}

function plantSummary(plant) {
    const cal = GardenLogic.calendarOf(plant);
    const out = {
        id: plant.id,
        name: plant.label,
        family: plant.family || null,
        perSquareFoot: plant.perSquare || 1,
        companions: plant.companions || [],
        antagonists: plant.antagonists || [],
    };
    if (cal) {
        out.calendar = {
            sowIndoors: toApiMonths(cal.sowIndoor),
            sowOutdoors: toApiMonths(cal.sowOutdoor),
            plantOut: toApiMonths(cal.plantOut),
            harvest: toApiMonths(cal.harvest),
            frostTender: cal.tender,
            perennial: cal.perennial,
            care: cal.care.map(c => ({ months: toApiMonths(c.months), task: c.task })),
        };
        out.defaultSeason = toApiMonths(GardenLogic.inGroundMonths(plant));
    }
    return out;
}

function findArea(beds, name) {
    const wanted = String(name || '').trim().toLowerCase();
    const bed = beds.find(b => b.id === name) || beds.find(b => String(b.name).toLowerCase() === wanted);
    if (!bed) throw new ApiError(`No area named "${name}". Areas: ${beds.map(b => b.name).join(', ') || 'none'}`, 404);
    return bed;
}

function describeGarden(current, plants) {
    const beds = (current && current.beds) || [];
    const plantings = GardenLogic.listPlantings(beds, plants);
    return {
        planName: current && current.currentPlanName && current.currentPlanName !== 'default' ? current.currentPlanName : null,
        cellSize: '1 cell = 1 square foot (about 30 cm)',
        areas: beds.map(bed => {
            const { zones } = GardenLogic.computeZones(bed);
            return {
                name: bed.name,
                id: bed.id,
                width: bed.width,
                height: bed.height,
                notes: bed.notes || '',
                beds: zones.map(z => ({
                    name: z.name,
                    cellCount: z.cells.length,
                    cells: z.cells.map(i => [i % bed.width, Math.floor(i / bed.width)]),
                })),
                plantings: plantings.filter(p => p.bed === bed).map(p => ({
                    x: p.x,
                    y: p.y,
                    bed: p.zone ? p.zone.name : null,
                    plantId: p.plantId,
                    plant: p.label,
                    variety: p.variety,
                    months: toApiMonths(p.months),
                    monthNames: monthNames(p.months),
                    seasonInferred: p.inferred,
                })),
            };
        }),
    };
}

/**
 * Add a planting to a stored cell (0-based months), refusing month overlaps
 */
function addPlantingToCell(bed, cellIndex, plantId, variety, months) {
    const existing = GardenLogic.cellPlantings(bed.cells[cellIndex]);
    const clash = existing.find(p => (p.activeMonths || GardenLogic.ALL_MONTHS).some(m => months.includes(m)));
    if (clash) return clash;
    bed.cells[cellIndex] = { plantings: existing.concat([{ plantId, variety: variety || '', activeMonths: months }]) };
    return null;
}

async function handle(ctx) {
    const { pathname, method, url, parseBody, sendJSON, userGarden, saveGardens } = ctx;
    const plants = ctx.plants();
    const route = pathname.replace(/^\/api\/v1/, '');
    const g = userGarden();
    const current = g.current || { beds: [] };
    if (!current.beds) current.beds = [];
    const settings = GardenLogic.normalizeSettings(g.settings);

    const commit = () => {
        // Bump the revision so an open browser tab sees the change instead of overwriting it
        g.current = current;
        g.rev++;
        saveGardens();
    };

    try {
        // ---------- Read ----------
        if (route === '/overview' && method === 'GET') {
            const garden = describeGarden(current, plants);
            const month = new Date().getMonth();
            const tasks = GardenLogic.buildTasks({ beds: current.beds, plants, month, settings });
            sendJSON({
                planName: garden.planName,
                frostDates: { lastFrost: settings.lastFrost, firstFrost: settings.firstFrost, format: 'MM-DD' },
                areas: garden.areas.map(a => ({
                    name: a.name, width: a.width, height: a.height,
                    outlinedBeds: a.beds.map(b => b.name),
                    plantedCells: new Set(a.plantings.map(p => `${p.x},${p.y}`)).size,
                    plants: Array.from(new Set(a.plantings.map(p => p.plant))),
                })),
                thisMonth: { month: month + 1, name: MONTH_NAMES[month], taskCount: tasks.tasks.length, notes: tasks.notes },
                savedPlans: Object.keys(g.plans || {}),
            });
            return true;
        }

        if (route === '/garden' && method === 'GET') {
            sendJSON(describeGarden(current, plants));
            return true;
        }

        if (route === '/plants' && method === 'GET') {
            const q = (url.searchParams.get('q') || '').toLowerCase();
            const list = plants.filter(p => !q || p.id.includes(q) || String(p.label).toLowerCase().includes(q) || String(p.family || '').toLowerCase().includes(q));
            sendJSON({ plants: list.map(plantSummary) });
            return true;
        }

        if (route.startsWith('/plants/') && method === 'GET') {
            const id = decodeURIComponent(route.slice('/plants/'.length));
            const plant = plants.find(p => p.id === id);
            if (!plant) throw new ApiError(`No plant with id "${id}"`, 404);
            sendJSON(plantSummary(plant));
            return true;
        }

        if (route === '/tasks' && method === 'GET') {
            const m = url.searchParams.has('month') ? parseInt(url.searchParams.get('month')) : new Date().getMonth() + 1;
            if (!(m >= 1 && m <= 12)) throw new ApiError('month must be 1-12');
            const result = GardenLogic.buildTasks({ beds: current.beds, plants, month: m - 1, settings });
            sendJSON({
                month: m,
                monthName: result.monthName,
                notes: result.notes,
                tasks: result.tasks.map(t => ({
                    type: t.type, title: t.title, plant: t.label, plantId: t.plantId, variety: t.variety,
                    location: t.location, cells: t.cells, detail: t.text || null, warning: t.warning,
                })),
                couldSowNow: result.couldSow,
            });
            return true;
        }

        if (route === '/timeline' && method === 'GET') {
            sendJSON({
                rows: GardenLogic.buildTimeline({ beds: current.beds, plants }).map(r => ({
                    location: r.location, plant: r.label, plantId: r.plantId, variety: r.variety, cells: r.cells,
                    inGround: toApiMonths(r.months), sowIndoors: toApiMonths(r.sowIndoor), harvest: toApiMonths(r.harvest),
                    seasonInferred: r.inferred,
                })),
            });
            return true;
        }

        if (route === '/plans' && method === 'GET') {
            sendJSON({ plans: Object.keys(g.plans || {}) });
            return true;
        }

        if (route.startsWith('/plans/') && method === 'GET') {
            const name = decodeURIComponent(route.slice('/plans/'.length));
            const plan = (g.plans || {})[name];
            if (!plan) throw new ApiError(`No saved plan named "${name}"`, 404);
            sendJSON(describeGarden(plan, plants));
            return true;
        }

        // ---------- Write (current working garden) ----------
        if (route === '/plantings' && method === 'POST') {
            const body = await parseBody();
            const bed = findArea(current.beds, body.area);
            const plant = plants.find(p => p.id === body.plantId);
            if (!plant) throw new ApiError(`No plant with id "${body.plantId}". Use GET /api/v1/plants?q=... to find ids`, 404);
            const months = parseApiMonths(body.months) || GardenLogic.inGroundMonths(plant);

            let targets;
            if (Number.isInteger(body.x) && Number.isInteger(body.y)) {
                if (body.x < 0 || body.y < 0 || body.x >= bed.width || body.y >= bed.height) {
                    throw new ApiError(`Cell (${body.x},${body.y}) is outside "${bed.name}" (${bed.width}x${bed.height})`);
                }
                targets = [body.y * bed.width + body.x];
            } else if (body.bed) {
                const { zones } = GardenLogic.computeZones(bed);
                const zone = zones.find(z => z.name.toLowerCase() === String(body.bed).toLowerCase());
                if (!zone) throw new ApiError(`No outlined bed "${body.bed}" in "${bed.name}". Beds: ${zones.map(z => z.name).join(', ') || 'none'}`, 404);
                const count = Number.isInteger(body.count) && body.count > 0 ? body.count : 1;
                // Free cells first: no planting overlapping the requested months
                targets = zone.cells.filter(i => !GardenLogic.cellPlantings(bed.cells[i])
                    .some(p => (p.activeMonths || GardenLogic.ALL_MONTHS).some(m => months.includes(m)))).slice(0, count);
                if (targets.length < count) throw new ApiError(`Only ${targets.length} free cells in "${zone.name}" for those months (asked for ${count})`, 409);
            } else {
                throw new ApiError('Give either x and y, or bed (an outlined bed name) with optional count');
            }

            const placed = [];
            for (const idx of targets) {
                const clash = addPlantingToCell(bed, idx, plant.id, body.variety, months);
                if (clash) {
                    throw new ApiError(`Cell (${idx % bed.width},${Math.floor(idx / bed.width)}) already has ${clash.plantId} in some of those months`, 409);
                }
                placed.push([idx % bed.width, Math.floor(idx / bed.width)]);
            }
            commit();
            sendJSON({ success: true, area: bed.name, plant: plant.label, months: toApiMonths(months), cells: placed }, 201);
            return true;
        }

        if (route === '/plantings' && method === 'DELETE') {
            const body = await parseBody();
            const bed = findArea(current.beds, body.area);
            if (!Number.isInteger(body.x) || !Number.isInteger(body.y) || body.x < 0 || body.y < 0 || body.x >= bed.width || body.y >= bed.height) {
                throw new ApiError('x and y (inside the area) are required');
            }
            const idx = body.y * bed.width + body.x;
            const before = GardenLogic.cellPlantings(bed.cells[idx]);
            const after = body.plantId ? before.filter(p => p.plantId !== body.plantId) : [];
            const removed = before.length - after.length;
            bed.cells[idx] = after.length ? { plantings: after } : null;
            if (removed) commit();
            sendJSON({ success: true, removed });
            return true;
        }

        if (route === '/journal' && method === 'GET') {
            const all = ctx.loadJournal()[ctx.session.username] || [];
            const category = url.searchParams.get('category');
            const limit = Math.min(parseInt(url.searchParams.get('limit')) || 50, 500);
            sendJSON({ entries: all.filter(e => !category || e.category === category).slice(0, limit) });
            return true;
        }

        if (route === '/harvests' && method === 'POST') {
            const body = await parseBody();
            const plant = plants.find(p => p.id === body.plantId);
            if (!plant) throw new ApiError(`No plant with id "${body.plantId}". Use GET /api/v1/plants?q=... to find ids`, 404);
            const unit = body.unit || 'g';
            if (!['g', 'kg'].includes(unit)) throw new ApiError('unit must be "g" or "kg"');
            const weight = body.weight === undefined || body.weight === null ? null : Number(body.weight);
            if (weight !== null && !(weight >= 0)) throw new ApiError('weight must be a positive number');
            const all = ctx.loadJournal();
            const entry = ctx.newJournalEntry({
                category: 'harvest', plantId: plant.id, variety: body.variety || '',
                weightG: weight === null ? null : Math.round(weight * (unit === 'kg' ? 1000 : 1) * 10) / 10,
                count: body.count ?? null, date: body.date, content: body.note || '',
            });
            all[ctx.session.username] = [entry].concat(all[ctx.session.username] || []);
            ctx.saveJournal(all);
            sendJSON({ success: true, entry }, 201);
            return true;
        }

        if (route === '/harvests' && method === 'GET') {
            const year = url.searchParams.get('year');
            const plantId = url.searchParams.get('plantId');
            const limit = Math.min(parseInt(url.searchParams.get('limit')) || 100, 1000);
            const entries = (ctx.loadJournal()[ctx.session.username] || [])
                .filter(e => e.category === 'harvest' && (!year || (e.date || '').startsWith(year)))
                .map(e => {
                    const plant = GardenLogic.harvestPlant(e, plants);
                    return { id: e.id, date: e.date, plantId: plant ? plant.id : null, plant: plant ? plant.label : e.title,
                        variety: e.variety || '', weightG: GardenLogic.harvestGrams(e), count: e.count ?? null, note: e.content || '' };
                })
                .filter(e => !plantId || e.plantId === plantId)
                .slice(0, limit);
            sendJSON({ harvests: entries });
            return true;
        }

        if (route === '/harvests/summary' && method === 'GET') {
            const year = url.searchParams.get('year') || String(new Date().getFullYear());
            const summary = GardenLogic.summarizeHarvests(ctx.loadJournal()[ctx.session.username] || [], plants, year === 'all' ? null : year);
            sendJSON({
                year: summary.year || 'all',
                totalG: Math.round(summary.totalG),
                byMonthG: summary.monthTotals.map(Math.round),
                plants: summary.plants.map(p => ({
                    plantId: p.plantId, plant: p.label, totalG: Math.round(p.totalG), count: p.count, pickings: p.pickings,
                    first: p.first, last: p.last, byMonthG: p.byMonth.map(Math.round),
                    varieties: p.varieties.map(v => ({ variety: v.variety, totalG: Math.round(v.totalG), count: v.count, pickings: v.pickings, first: v.first, last: v.last })),
                })),
            });
            return true;
        }

        if (route === '/journal' && method === 'POST') {
            const body = await parseBody();
            const all = ctx.loadJournal();
            const entry = ctx.newJournalEntry({ ...body, photo: null });
            all[ctx.session.username] = [entry].concat(all[ctx.session.username] || []);
            ctx.saveJournal(all);
            sendJSON({ success: true, entry }, 201);
            return true;
        }

        return false;
    } catch (error) {
        if (error instanceof ApiError) {
            ctx.sendError(error.message, error.status);
            return true;
        }
        throw error;
    }
}

module.exports = { handle, describeGarden, plantSummary };
