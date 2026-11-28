/**
 * Season Module
 * Gantt-style timeline of every planting, grouped by area / outlined bed.
 * Shown instead of the garden grid while the 📅 Season toggle is on.
 */

const Season = (() => {
    const viewEl = document.getElementById('season-view');
    const gardenEl = document.getElementById('garden-area');
    let active = false;

    function escapeHtml(str) {
        return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function init() {
        State.subscribe('bedsChange', () => { if (active) render(); });
        State.subscribe('plantsChange', () => { if (active) render(); });
    }

    function setActive(on) {
        active = !!on;
        viewEl?.classList.toggle('hidden', !active);
        gardenEl?.classList.toggle('hidden', active);
        if (active) render();
    }

    function isActive() {
        return active;
    }

    function render() {
        if (!viewEl) return;
        const rows = GardenLogic.buildTimeline({
            beds: State.getProperty('beds') || [],
            plants: State.getProperty('plants') || [],
        });
        const thisMonth = new Date().getMonth();
        const months = GardenLogic.MONTH_NAMES;

        if (rows.length === 0) {
            viewEl.innerHTML = '<div class="garden-empty"><div class="garden-empty-icon">📅</div><h3>Nothing planted yet</h3><p>Plant something in the garden view to see its season here.</p></div>';
            return;
        }

        const header = `<div class="season-row season-header">
            <div class="season-label"></div>
            ${months.map((m, i) => `<div class="season-month${i === thisMonth ? ' now' : ''}">${m}</div>`).join('')}
        </div>`;

        let lastLocation = null;
        const body = rows.map(row => {
            let group = '';
            if (row.location !== lastLocation) {
                lastLocation = row.location;
                group = `<div class="season-group">${escapeHtml(row.location)}</div>`;
            }
            const cells = months.map((_, m) => {
                const cls = row.harvest.includes(m) ? 'harvest'
                    : row.months.includes(m) ? 'grow'
                    : row.sowIndoor.includes(m) ? 'sow' : '';
                const title = cls === 'harvest' ? 'Harvest' : cls === 'grow' ? 'Growing' : cls === 'sow' ? 'Sow indoors' : '';
                return `<div class="season-cell${m === thisMonth ? ' now' : ''}">${cls ? `<span class="bar ${cls}" title="${title}"></span>` : ''}</div>`;
            }).join('');
            const name = row.label + (row.variety ? ` (${row.variety})` : '');
            return `${group}<div class="season-row">
                <div class="season-label" title="${escapeHtml(name)}">
                    ${row.icon ? `<img src="icons/${escapeHtml(row.icon)}" alt="">` : ''}
                    <span>${escapeHtml(name)}</span>
                    <span class="season-count">×${row.cells}${row.inferred ? ' <em title="Months not set for this planting — showing its usual season">≈</em>' : ''}</span>
                </div>
                ${cells}
            </div>`;
        }).join('');

        viewEl.innerHTML = `
            <div class="season-legend">
                <span><span class="bar sow"></span> Sow indoors</span>
                <span><span class="bar grow"></span> In the ground</span>
                <span><span class="bar harvest"></span> Harvest</span>
                <span><em>≈</em> usual season (months not set)</span>
            </div>
            <div class="season-grid">${header}${body}</div>`;
    }

    return { init, setActive, isActive, render };
})();
