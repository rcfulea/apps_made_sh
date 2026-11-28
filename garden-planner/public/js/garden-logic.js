/**
 * Garden Logic
 * Pure functions shared by the browser (window.GardenLogic) and the server
 * (require('./public/js/garden-logic.js')): outlined zones, plant calendars,
 * monthly tasks and timeline rows. No DOM access here.
 *
 * Month conventions:
 *   - Saved plan data (planting.activeMonths) uses 0-11 (Jan = 0)
 *   - plant.calendar (plant-calendar.json) uses 1-12 (Jan = 1), easier to edit
 *   - Everything this module returns uses 0-11 unless stated otherwise
 */
(function (root, factory) {
    const lib = factory();
    if (typeof module === 'object' && module.exports) module.exports = lib;
    else root.GardenLogic = lib;
})(typeof self !== 'undefined' ? self : this, function () {
    const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const ALL_MONTHS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

    // ==========================================
    // Outlined zones (cells fully enclosed by borders)
    // ==========================================

    const SIDES = ['top', 'right', 'bottom', 'left'];
    const OPPOSITE_SIDE = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
    const SIDE_DELTA = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };

    /**
     * Split a bed into outlined zones.
     * A border line between two cells exists if either cell holds the key for it.
     * Cells reachable from outside the bed without crossing a line are "open ground";
     * every other connected group of cells is one outlined zone.
     * Works on live beds (borders: Set) and on saved plan data (borders: Array).
     * @returns {{ zoneOf: number[], zones: {id: number, anchor: number, cells: number[], name: string}[] }}
     *          zoneOf[cellIndex] is the zone id, or -1 for open ground.
     */
    function computeZones(bed) {
        const width = bed.width;
        const height = bed.height;
        const borders = bed.borders instanceof Set ? bed.borders : new Set(bed.borders || []);
        const total = width * height;
        const OPEN = -2;
        const zoneOf = new Array(total).fill(-1);

        const isBlocked = (idx, side) => {
            if (borders.has(`${idx}-${side}`)) return true;
            const [dx, dy] = SIDE_DELTA[side];
            const nx = (idx % width) + dx;
            const ny = Math.floor(idx / width) + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) return false;
            return borders.has(`${ny * width + nx}-${OPPOSITE_SIDE[side]}`);
        };

        const flood = (seeds, mark) => {
            const stack = [...seeds];
            const cells = [];
            seeds.forEach(i => { zoneOf[i] = mark; });
            while (stack.length) {
                const idx = stack.pop();
                cells.push(idx);
                const x = idx % width;
                const y = Math.floor(idx / width);
                SIDES.forEach(side => {
                    const [dx, dy] = SIDE_DELTA[side];
                    const nx = x + dx, ny = y + dy;
                    if (nx < 0 || ny < 0 || nx >= width || ny >= height) return;
                    const n = ny * width + nx;
                    if (zoneOf[n] !== -1 || isBlocked(idx, side)) return;
                    zoneOf[n] = mark;
                    stack.push(n);
                });
            }
            return cells;
        };

        // Open ground: everything reachable from outside the bed's edge
        const openSeeds = [];
        for (let idx = 0; idx < total; idx++) {
            const x = idx % width;
            const y = Math.floor(idx / width);
            const onEdge = (y === 0 && !isBlocked(idx, 'top')) ||
                (y === height - 1 && !isBlocked(idx, 'bottom')) ||
                (x === 0 && !isBlocked(idx, 'left')) ||
                (x === width - 1 && !isBlocked(idx, 'right'));
            if (onEdge && zoneOf[idx] === -1) {
                zoneOf[idx] = OPEN;
                openSeeds.push(idx);
            }
        }
        flood(openSeeds, OPEN);

        const zones = [];
        for (let idx = 0; idx < total; idx++) {
            if (zoneOf[idx] !== -1) continue;
            const id = zones.length;
            const cells = flood([idx], id).sort((a, b) => a - b);
            const name = (bed.zoneNames && bed.zoneNames[idx]) || `Bed ${id + 1}`;
            zones.push({ id, anchor: idx, cells, name });
        }

        for (let idx = 0; idx < total; idx++) {
            if (zoneOf[idx] === OPEN) zoneOf[idx] = -1;
        }

        return { zoneOf, zones };
    }

    /**
     * Where a cell is, for display: "Area › Outlined bed" or just "Area"
     */
    function locationLabel(bed, zoneInfo, cellIndex) {
        const z = zoneInfo.zoneOf[cellIndex];
        return z >= 0 ? `${bed.name} › ${zoneInfo.zones[z].name}` : bed.name;
    }

    // ==========================================
    // Plantings (handles the legacy single-planting cell format)
    // ==========================================

    function cellPlantings(cell) {
        if (!cell) return [];
        if (cell.plantings) return cell.plantings;
        if (cell.plantId) return [{ plantId: cell.plantId, variety: cell.variety || '', activeMonths: cell.activeMonths || ALL_MONTHS }];
        return [];
    }

    // ==========================================
    // Plant calendars
    // ==========================================

    /**
     * Calendar with 0-based months, or null if the plant has none
     */
    function calendarOf(plant) {
        const cal = plant && plant.calendar;
        if (!cal) return null;
        const m = (list) => (list || []).map(n => n - 1).filter(n => n >= 0 && n < 12);
        return {
            sowIndoor: m(cal.sowIndoor),
            sowOutdoor: m(cal.sowOutdoor),
            plantOut: m(cal.plantOut),
            harvest: m(cal.harvest),
            tender: !!cal.tender,
            perennial: !!cal.perennial,
            care: (cal.care || []).map(c => ({ months: m(c.months), task: c.task })),
        };
    }

    /**
     * Months the plant is normally in the ground (0-based), from the first
     * month it goes outside through its last harvest month (wrapping the year).
     * Perennials and plants without a calendar: all year.
     */
    function inGroundMonths(plant) {
        const cal = calendarOf(plant);
        if (!cal || cal.perennial) return ALL_MONTHS.slice();

        let starts = cal.plantOut.concat(cal.sowOutdoor);
        if (starts.length === 0) starts = cal.sowIndoor;
        if (starts.length === 0 || cal.harvest.length === 0) return ALL_MONTHS.slice();

        const set = new Set(starts);
        const sorted = Array.from(set).sort((a, b) => a - b);
        // First month of the first run (a month whose previous month is not a start month)
        const start = sorted.find(m => !set.has((m + 11) % 12)) ?? sorted[0];

        let lastOffset = 0;
        for (let k = 0; k < 12; k++) {
            if (cal.harvest.includes((start + k) % 12)) lastOffset = k;
        }
        const months = [];
        for (let k = 0; k <= lastOffset; k++) months.push((start + k) % 12);
        return months.sort((a, b) => a - b);
    }

    /**
     * Split a month list into runs of consecutive months, wrapping Dec→Jan.
     * @returns {{start: number, end: number, months: number[]}[]}
     */
    function monthRuns(months) {
        const set = new Set(months);
        if (set.size === 0) return [];
        if (set.size === 12) return [{ start: 0, end: 11, months: ALL_MONTHS.slice(), fullYear: true }];
        const runs = [];
        ALL_MONTHS.forEach(m => {
            if (!set.has(m) || set.has((m + 11) % 12)) return; // not a run start
            const run = [m];
            let next = (m + 1) % 12;
            while (set.has(next)) { run.push(next); next = (next + 1) % 12; }
            runs.push({ start: m, end: run[run.length - 1], months: run });
        });
        return runs;
    }

    // ==========================================
    // Companion matching
    // ==========================================

    const GROUP_FAMILIES = {
        brassica: 'Brassicaceae', brassicas: 'Brassicaceae',
        legume: 'Fabaceae', legumes: 'Fabaceae',
        allium: 'Amaryllidaceae', alliums: 'Amaryllidaceae',
        cucurbit: 'Cucurbitaceae', cucurbits: 'Cucurbitaceae',
        nightshade: 'Solanaceae', nightshades: 'Solanaceae',
    };

    function words(str) {
        return String(str || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(w => {
            if (w.endsWith('oes')) return w.slice(0, -2);          // tomatoes → tomato
            if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y'; // strawberries → strawberry
            if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1); // beans → bean
            return w;
        });
    }

    /**
     * Does a companion/antagonist term ("beans", "brassicas", "onion") refer to this plant?
     * Whole-word match against the plant's id and name, or a family group name.
     */
    function matchesTerm(term, plant) {
        if (!plant) return false;
        const t = String(term || '').toLowerCase().trim();
        if (GROUP_FAMILIES[t]) return plant.family === GROUP_FAMILIES[t];
        const termWords = words(t);
        if (termWords.length === 0) return false;
        const plantWords = new Set(words(plant.id).concat(words(plant.label)));
        return termWords.every(w => plantWords.has(w));
    }

    /**
     * Relationship of `other` to `plant`: 'companion', 'antagonist' or null.
     * Checked both ways, since the data often lists a pair on one side only.
     */
    function relationship(plant, other) {
        if (!plant || !other) return null;
        const anti = (a, b) => (a.antagonists || []).some(t => matchesTerm(t, b));
        const comp = (a, b) => (a.companions || []).some(t => matchesTerm(t, b));
        if (anti(plant, other) || anti(other, plant)) return 'antagonist';
        if (comp(plant, other) || comp(other, plant)) return 'companion';
        return null;
    }

    // ==========================================
    // Frost dates
    // ==========================================

    // Northern England averages (Met Office / RHS guidance for the region)
    const DEFAULT_SETTINGS = { lastFrost: '05-15', firstFrost: '10-15' };

    function parseMonthDay(str) {
        const [m, d] = String(str || '').split('-').map(Number);
        if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
        return { month: m - 1, day: d, text: `${d} ${MONTH_NAMES[m - 1]}` };
    }

    function normalizeSettings(settings) {
        const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
        return {
            lastFrost: parseMonthDay(s.lastFrost) ? s.lastFrost : DEFAULT_SETTINGS.lastFrost,
            firstFrost: parseMonthDay(s.firstFrost) ? s.firstFrost : DEFAULT_SETTINGS.firstFrost,
        };
    }

    // ==========================================
    // Plant placement in a garden: one entry per planting
    // ==========================================

    /**
     * Every planting in the garden with its plant, location and the months it
     * is in the ground. Plantings left at the default "all year" for a plant
     * that has a calendar use the calendar's season instead (inferred: true).
     */
    function listPlantings(beds, plants) {
        const byId = new Map((plants || []).map(p => [p.id, p]));
        const out = [];
        (beds || []).forEach(bed => {
            const zoneInfo = computeZones(bed);
            (bed.cells || []).forEach((cell, idx) => {
                cellPlantings(cell).forEach(p => {
                    const plant = byId.get(p.plantId) || null;
                    let months = (p.activeMonths && p.activeMonths.length) ? p.activeMonths.slice() : ALL_MONTHS.slice();
                    let inferred = false;
                    const cal = calendarOf(plant);
                    if (months.length === 12 && cal && !cal.perennial) {
                        months = inGroundMonths(plant);
                        inferred = true;
                    }
                    out.push({
                        bed, cellIndex: idx,
                        x: idx % bed.width, y: Math.floor(idx / bed.width),
                        zone: zoneInfo.zoneOf[idx] >= 0 ? zoneInfo.zones[zoneInfo.zoneOf[idx]] : null,
                        location: locationLabel(bed, zoneInfo, idx),
                        plantId: p.plantId,
                        plant,
                        label: plant ? plant.label : p.plantId,
                        variety: p.variety || '',
                        months: months.sort((a, b) => a - b),
                        inferred,
                    });
                });
            });
        });
        return out;
    }

    // ==========================================
    // Monthly tasks
    // ==========================================

    const TASK_TYPES = {
        sowIndoor: { order: 1, title: 'Sow indoors', icon: '🪴' },
        sowOutdoor: { order: 2, title: 'Sow outdoors', icon: '🌱' },
        plantOut: { order: 3, title: 'Plant out', icon: '🌿' },
        care: { order: 4, title: 'Care', icon: '✂️' },
        harvest: { order: 5, title: 'Harvest', icon: '🧺' },
        clear: { order: 6, title: 'Clear & reuse space', icon: '🧹' },
    };

    /**
     * Tasks for one month (0-11) based on the plan and plant calendars.
     * @returns {{ month, monthName, notes: string[], tasks: object[], couldSow: object[] }}
     */
    function buildTasks({ beds, plants, month, settings }) {
        const s = normalizeSettings(settings);
        const lastFrost = parseMonthDay(s.lastFrost);
        const firstFrost = parseMonthDay(s.firstFrost);
        const grouped = new Map();
        const inPlan = new Set();

        const add = (type, item, extra = {}) => {
            const key = [type, item.plantId, item.variety, item.location, extra.text || ''].join('|');
            if (!grouped.has(key)) {
                grouped.set(key, {
                    type, title: TASK_TYPES[type].title, icon: TASK_TYPES[type].icon,
                    plantId: item.plantId, label: item.label, variety: item.variety,
                    location: item.location, cells: 0, warning: null, ...extra,
                });
            }
            grouped.get(key).cells++;
        };

        listPlantings(beds, plants).forEach(item => {
            inPlan.add(item.plantId);
            const cal = calendarOf(item.plant);
            const inGround = item.months.includes(month);

            if (cal && cal.perennial) {
                if (inGround && cal.harvest.includes(month)) add('harvest', item);
                cal.care.forEach(c => { if (c.months.includes(month)) add('care', item, { text: c.task }); });
                return;
            }

            monthRuns(item.months).forEach(run => {
                if (run.fullYear) return; // no season known: nothing to schedule

                // Sow indoors in the 1-4 months before it goes out, when the calendar allows
                const monthsBefore = (run.start - month + 12) % 12;
                if (cal && cal.sowIndoor.includes(month) && monthsBefore >= 1 && monthsBefore <= 4) {
                    add('sowIndoor', item);
                }

                if (month === run.start) {
                    const raisedIndoors = cal && cal.sowIndoor.length > 0 && (cal.plantOut.length > 0 || cal.sowOutdoor.length === 0);
                    const type = raisedIndoors || (cal && cal.plantOut.includes(month)) ? 'plantOut' : 'sowOutdoor';
                    let warning = null;
                    if (cal && cal.tender && lastFrost) {
                        if (month < lastFrost.month || month > firstFrost.month) warning = `Frost-tender: last frost is around ${lastFrost.text} — keep under cover`;
                        else if (month === lastFrost.month) warning = `Frost-tender: wait until after ${lastFrost.text}`;
                    }
                    add(type, item, warning ? { warning } : {});
                }

                if (cal && inGround && cal.harvest.includes(month)) add('harvest', item);

                if (month === (run.end + 1) % 12) add('clear', item);
            });
        });

        const tasks = Array.from(grouped.values()).sort((a, b) =>
            TASK_TYPES[a.type].order - TASK_TYPES[b.type].order ||
            a.label.localeCompare(b.label) || a.location.localeCompare(b.location));

        const notes = [];
        if (lastFrost && month === (lastFrost.month + 11) % 12) notes.push(`Start hardening off tender plants — average last frost is around ${lastFrost.text}.`);
        if (lastFrost && month === lastFrost.month) notes.push(`Average last frost around ${lastFrost.text}. Plant out tender crops only after it, and keep fleece handy.`);
        if (firstFrost && month === firstFrost.month) notes.push(`First frosts expected around ${firstFrost.text}. Harvest tender crops (tomatoes, beans, squash) before then.`);

        // Plants not in the plan that can be sown this month
        const couldSow = (plants || []).filter(p => {
            if (inPlan.has(p.id)) return false;
            const cal = calendarOf(p);
            return cal && !cal.perennial && (cal.sowIndoor.includes(month) || cal.sowOutdoor.includes(month));
        }).map(p => {
            const cal = calendarOf(p);
            return { plantId: p.id, label: p.label, indoor: cal.sowIndoor.includes(month), outdoor: cal.sowOutdoor.includes(month) };
        }).sort((a, b) => a.label.localeCompare(b.label));

        return { month, monthName: MONTH_NAMES[month], notes, tasks, couldSow };
    }

    // ==========================================
    // Timeline (Gantt) rows
    // ==========================================

    /**
     * One row per plant/variety/season per location, for the season timeline.
     * Months are 0-based. sowIndoor = indoor sowing months before it goes out.
     */
    function buildTimeline({ beds, plants }) {
        const rows = new Map();
        listPlantings(beds, plants).forEach(item => {
            const key = [item.location, item.plantId, item.variety, item.months.join(',')].join('|');
            if (!rows.has(key)) {
                const cal = calendarOf(item.plant);
                const runs = monthRuns(item.months);
                const sowIndoor = [];
                if (cal && !cal.perennial) {
                    runs.forEach(run => {
                        if (run.fullYear) return;
                        cal.sowIndoor.forEach(m => {
                            const before = (run.start - m + 12) % 12;
                            if (before >= 1 && before <= 4) sowIndoor.push(m);
                        });
                    });
                }
                rows.set(key, {
                    location: item.location,
                    areaName: item.bed.name,
                    plantId: item.plantId,
                    label: item.label,
                    icon: item.plant ? (item.plant.file || item.plant.id + '.svg') : null,
                    variety: item.variety,
                    months: item.months,
                    harvest: cal ? cal.harvest.filter(m => item.months.includes(m)) : [],
                    sowIndoor: Array.from(new Set(sowIndoor)).sort((a, b) => a - b),
                    inferred: item.inferred,
                    cells: 0,
                });
            }
            rows.get(key).cells++;
        });
        return Array.from(rows.values()).sort((a, b) =>
            a.location.localeCompare(b.location) || (a.months[0] ?? 0) - (b.months[0] ?? 0) || a.label.localeCompare(b.label));
    }

    // ==========================================
    // Harvests (journal entries with category "harvest")
    // ==========================================

    const UNIT_GRAMS = { g: 1, kg: 1000, lb: 453.592 };

    /**
     * Weight of a harvest entry in grams: weightG, or legacy value + valueUnit
     */
    function harvestGrams(entry) {
        if (typeof entry.weightG === 'number' && entry.weightG >= 0) return entry.weightG;
        const factor = UNIT_GRAMS[entry.valueUnit];
        return factor && typeof entry.value === 'number' ? entry.value * factor : null;
    }

    /**
     * Which plant a harvest entry is for: its plantId, or (older entries) the
     * plant whose name best matches the title. Returns a plant or null.
     */
    function harvestPlant(entry, plants) {
        if (entry.plantId) return (plants || []).find(p => p.id === entry.plantId) || null;
        const titleWords = new Set(words(entry.title));
        let best = null;
        let bestScore = 0;
        (plants || []).forEach(p => {
            const w = words(p.label);
            if (w.length && w.every(x => titleWords.has(x)) && w.length > bestScore) {
                best = p;
                bestScore = w.length;
            }
        });
        return best;
    }

    /**
     * Harvest totals for a year ('' or null = all years):
     * per vegetable, per variety, per month. Weights in grams.
     */
    function summarizeHarvests(entries, plants, year) {
        const byPlant = new Map();
        const monthTotals = new Array(12).fill(0);
        let totalG = 0;

        (entries || []).forEach(e => {
            if (e.category !== 'harvest') return;
            if (year && !(e.date || '').startsWith(String(year))) return;
            const grams = harvestGrams(e);
            const count = typeof e.count === 'number' ? e.count : (e.valueUnit === 'count' && typeof e.value === 'number' ? e.value : 0);
            if (grams === null && !count) return;

            const plant = harvestPlant(e, plants);
            const key = plant ? plant.id : `title:${(e.title || '(untitled)').toLowerCase()}`;
            if (!byPlant.has(key)) {
                byPlant.set(key, {
                    plantId: plant ? plant.id : null,
                    label: plant ? plant.label : (e.title || '(untitled)'),
                    icon: plant ? (plant.file || plant.id + '.svg') : null,
                    totalG: 0, count: 0, pickings: 0, first: null, last: null,
                    byMonth: new Array(12).fill(0),
                    varieties: new Map(),
                });
            }
            const row = byPlant.get(key);
            const varietyName = (e.variety || '').trim();
            const vKey = varietyName.toLowerCase();
            if (!row.varieties.has(vKey)) row.varieties.set(vKey, { variety: varietyName, totalG: 0, count: 0, pickings: 0, first: null, last: null });
            const v = row.varieties.get(vKey);
            const month = e.date ? parseInt(e.date.slice(5, 7)) - 1 : -1;

            [row, v].forEach(r => {
                r.totalG += grams || 0;
                r.count += count;
                r.pickings++;
                if (e.date && (!r.first || e.date < r.first)) r.first = e.date;
                if (e.date && (!r.last || e.date > r.last)) r.last = e.date;
            });
            if (month >= 0 && month < 12) {
                row.byMonth[month] += grams || 0;
                monthTotals[month] += grams || 0;
            }
            totalG += grams || 0;
        });

        const plantsOut = Array.from(byPlant.values()).map(r => ({
            ...r,
            varieties: Array.from(r.varieties.values()).sort((a, b) => b.totalG - a.totalG),
        })).sort((a, b) => b.totalG - a.totalG || a.label.localeCompare(b.label));

        return { year: year || null, totalG, monthTotals, plants: plantsOut };
    }

    /**
     * CSV of harvest entries (newest first) for a year ('' = all)
     */
    function harvestsToCsv(entries, plants, year) {
        const cell = (v) => {
            const str = v === null || v === undefined ? '' : String(v);
            const safe = /^[=+\-@]/.test(str) ? `'${str}` : str; // stop spreadsheet formula injection
            return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        };
        const rows = [['date', 'vegetable', 'variety', 'weight_g', 'weight_kg', 'count', 'notes']];
        (entries || []).filter(e => e.category === 'harvest' && (!year || (e.date || '').startsWith(String(year))))
            .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
            .forEach(e => {
                const plant = harvestPlant(e, plants);
                const grams = harvestGrams(e);
                rows.push([e.date, plant ? plant.label : e.title, e.variety || '',
                    grams === null ? '' : Math.round(grams * 10) / 10,
                    grams === null ? '' : Math.round(grams) / 1000,
                    e.count ?? '', e.content || '']);
            });
        return rows.map(r => r.map(cell).join(',')).join('\n') + '\n';
    }

    /**
     * "450 g" / "1.25 kg"
     */
    function formatWeight(grams) {
        if (grams === null || grams === undefined) return '';
        if (grams < 1000) return `${Math.round(grams)} g`;
        return `${+(grams / 1000).toFixed(2)} kg`;
    }

    return {
        MONTH_NAMES,
        ALL_MONTHS,
        SIDES,
        OPPOSITE_SIDE,
        SIDE_DELTA,
        DEFAULT_SETTINGS,
        computeZones,
        locationLabel,
        cellPlantings,
        calendarOf,
        inGroundMonths,
        monthRuns,
        matchesTerm,
        relationship,
        normalizeSettings,
        parseMonthDay,
        listPlantings,
        buildTasks,
        buildTimeline,
        harvestGrams,
        harvestPlant,
        summarizeHarvests,
        formatWeight,
        harvestsToCsv,
    };
});
