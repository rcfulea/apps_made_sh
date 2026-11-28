/**
 * Borders Module
 * Handles outline mode: drag a rectangle to draw (or erase) border lines.
 * CRITICAL: Borders are stored SEPARATELY from cells to prevent overwriting
 *
 * Lines are drawn as an SVG overlay on top of the grid, so cell highlights
 * (selected, companion, drag-over) never hide them.
 */

const Borders = (() => {
    // Grid geometry — must match .cell / .bed-grid in garden.css
    const CELL = 60;
    const GAP = 2;
    const PAD = 3;
    const STEP = CELL + GAP;

    let isDrawing = false;
    let isErasing = false;
    let eraserOn = false;
    let startCell = null;
    let lastCell = null;
    let startBedId = null;
    let selectionRect = null;

    /**
     * Initialize outline mode handlers
     */
    function init() {
        const gardenArea = document.getElementById('garden-area');
        if (!gardenArea) return;

        State.subscribe('modeChange', (mode) => {
            gardenArea.classList.toggle('border-mode', mode === 'border');
            if (mode !== 'border') cancelDrawing();
        });

        gardenArea.addEventListener('pointerdown', (e) => {
            if (State.getProperty('mode') !== 'border' || e.button !== 0) return;
            const cellEl = e.target.closest('.cell');
            if (!cellEl) return;
            e.preventDefault();
            startDrawing(cellEl.dataset.bedId, parseInt(cellEl.dataset.cellIndex), cellEl, e.shiftKey || eraserOn);
        });

        // Track the pointer over the whole document (works for touch, where
        // the pointer is captured by the start cell and mouseenter never fires)
        document.addEventListener('pointermove', (e) => {
            if (!isDrawing) return;
            const cellEl = document.elementFromPoint(e.clientX, e.clientY)?.closest('.cell');
            if (cellEl && cellEl.dataset.bedId === startBedId) {
                lastCell = parseInt(cellEl.dataset.cellIndex);
                updateSelectionRect(startBedId, startCell, lastCell);
            }
        });

        document.addEventListener('pointerup', () => {
            if (isDrawing) finishDrawing();
        });
        document.addEventListener('pointercancel', cancelDrawing);
    }

    function setEraser(on) {
        eraserOn = !!on;
    }

    function startDrawing(bedId, cellIndex, cellEl, erase) {
        const gridEl = cellEl.closest('.bed-grid');
        if (!State.getBed(bedId) || !gridEl) return;

        cancelDrawing();
        isDrawing = true;
        isErasing = erase;
        startBedId = bedId;
        startCell = cellIndex;
        lastCell = cellIndex;

        selectionRect = document.createElement('div');
        selectionRect.className = 'border-selection' + (erase ? ' erasing' : '');
        gridEl.appendChild(selectionRect);

        updateSelectionRect(bedId, cellIndex, cellIndex);
    }

    function finishDrawing() {
        const bed = State.getBed(startBedId);
        if (!bed) {
            cancelDrawing();
            return;
        }

        const startX = startCell % bed.width;
        const startY = Math.floor(startCell / bed.width);
        const endX = lastCell % bed.width;
        const endY = Math.floor(lastCell / bed.width);
        const bedId = startBedId;
        const erase = isErasing;

        cancelDrawing();

        // State emits bedsChange, which re-renders the beds
        if (erase) {
            State.eraseBordersInRect(bedId, startX, startY, endX, endY);
        } else {
            State.applyBordersToRect(bedId, startX, startY, endX, endY);
        }
    }

    function cancelDrawing() {
        isDrawing = false;
        isErasing = false;
        startCell = null;
        lastCell = null;
        startBedId = null;

        if (selectionRect) {
            selectionRect.remove();
            selectionRect = null;
        }
    }

    function updateSelectionRect(bedId, startIdx, endIdx) {
        if (!selectionRect) return;

        const bed = State.getBed(bedId);
        if (!bed) return;

        const startX = startIdx % bed.width;
        const startY = Math.floor(startIdx / bed.width);
        const endX = endIdx % bed.width;
        const endY = Math.floor(endIdx / bed.width);

        const minX = Math.min(startX, endX);
        const maxX = Math.max(startX, endX);
        const minY = Math.min(startY, endY);
        const maxY = Math.max(startY, endY);

        selectionRect.style.left = `${PAD + minX * STEP}px`;
        selectionRect.style.top = `${PAD + minY * STEP}px`;
        selectionRect.style.width = `${(maxX - minX + 1) * STEP - GAP}px`;
        selectionRect.style.height = `${(maxY - minY + 1) * STEP - GAP}px`;
    }

    /**
     * SVG overlay markup for a bed's border lines and zone labels.
     * A line shared by two cells is drawn once, centred in the gap.
     */
    function renderOverlay(bed, zones) {
        const line = (k) => PAD + k * STEP - GAP / 2; // k-th grid line position
        const segments = new Set();

        bed.borders.forEach(key => {
            const [index, side] = key.split('-');
            const idx = parseInt(index);
            const x = idx % bed.width;
            const y = Math.floor(idx / bed.width);
            if (y >= bed.height) return;
            if (side === 'top') segments.add(`h,${y},${x}`);
            if (side === 'bottom') segments.add(`h,${y + 1},${x}`);
            if (side === 'left') segments.add(`v,${x},${y}`);
            if (side === 'right') segments.add(`v,${x + 1},${y}`);
        });

        const lines = Array.from(segments).map(seg => {
            const [dir, k, pos] = seg.split(',');
            const a = parseInt(k), b = parseInt(pos);
            return dir === 'h'
                ? `<line x1="${line(b)}" y1="${line(a)}" x2="${line(b + 1)}" y2="${line(a)}"/>`
                : `<line x1="${line(a)}" y1="${line(b)}" x2="${line(a)}" y2="${line(b + 1)}"/>`;
        }).join('');

        const labels = zones.map(zone => {
            const x = zone.anchor % bed.width;
            const y = Math.floor(zone.anchor / bed.width);
            const name = String(zone.name).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            return `<text x="${PAD + x * STEP + 5}" y="${PAD + y * STEP + 13}">${name}</text>`;
        }).join('');

        const w = PAD * 2 + bed.width * STEP - GAP;
        const h = PAD * 2 + bed.height * STEP - GAP;
        return `<svg class="border-overlay" width="${w}" height="${h}" aria-hidden="true">
            <g class="border-lines">${lines}</g><g class="zone-labels">${labels}</g></svg>`;
    }

    // Public API
    return {
        init,
        setEraser,
        cancelDrawing,
        renderOverlay,
    };
})();
