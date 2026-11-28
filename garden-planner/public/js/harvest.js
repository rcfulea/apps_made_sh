/**
 * Harvest logger (phone page at /harvest)
 * Pick vegetable → variety → weight → Save. Entries are journal entries with
 * category "harvest" and plantId / variety / weightG (grams) / count.
 */
(() => {
    const $ = (id) => document.getElementById(id);
    const L = GardenLogic;

    let plants = [];
    let gardenBeds = [];
    let entries = [];
    let selectedPlant = null;
    let unit = localStorage.getItem('harvestUnit') === 'kg' ? 'kg' : 'g';
    let editingId = null;
    let photoPath = null;
    let saving = false;

    // ==========================================
    // Helpers
    // ==========================================

    function escapeHtml(str) {
        return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    async function api(path, options = {}) {
        const res = await fetch('/api' + path, {
            ...options,
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: options.body ? JSON.stringify(options.body) : undefined,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
        return data;
    }

    let toastTimer = null;
    function toast(message, isError = false) {
        const el = $('hv-toast');
        el.textContent = message;
        el.classList.toggle('error', isError);
        el.classList.remove('hidden');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.add('hidden'), 2500);
    }

    function todayStr() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function shiftDate(str, days) {
        const [y, m, d] = str.split('-').map(Number);
        const date = new Date(y, m - 1, d + days);
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    }

    function prettyDate(str) {
        const [y, m, d] = str.split('-').map(Number);
        return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
    }

    function parseNumber(str) {
        const n = parseFloat(String(str || '').replace(',', '.').trim());
        return isNaN(n) ? null : n;
    }

    const isVegetable = (p) => !p.id.startsWith('obj-') && p.category !== 'infrastructure';
    const iconSrc = (p) => `/icons/${encodeURIComponent(p.file || p.id + '.svg')}`;

    // ==========================================
    // Startup & login
    // ==========================================

    async function start() {
        try {
            await api('/me');
        } catch {
            $('hv-login').classList.remove('hidden');
            return;
        }
        $('hv-login').classList.add('hidden');
        $('hv-app').classList.remove('hidden');

        $('hv-date').value = todayStr();
        setUnit(unit);

        const [plantData, garden, journal] = await Promise.all([
            api('/plants'), api('/garden').catch(() => ({ beds: [] })), api('/journal'),
        ]);
        plants = (plantData.plants || []).filter(isVegetable);
        gardenBeds = garden.beds || [];
        entries = journal.entries || [];

        // Prefill from a link, e.g. /harvest?plant=courgette&variety=Defender
        const params = new URLSearchParams(location.search);
        const preset = plants.find(p => p.id === params.get('plant'));
        if (preset) choosePlant(preset, params.get('variety') || '');

        renderPlantChips();
        renderDay();
    }

    $('hv-login-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        $('hv-login-error').textContent = '';
        try {
            await api('/login', { method: 'POST', body: { username: $('hv-username').value.trim(), password: $('hv-password').value } });
            start();
        } catch (error) {
            $('hv-login-error').textContent = error.message;
        }
    });

    // ==========================================
    // Vegetable picker
    // ==========================================

    function plantScores() {
        const month = new Date().getMonth();
        const inPlan = new Set();
        const inSeason = new Set();
        L.listPlantings(gardenBeds, plants).forEach(p => {
            inPlan.add(p.plantId);
            const cal = L.calendarOf(p.plant);
            if (cal && cal.harvest.includes(month)) inSeason.add(p.plantId);
        });
        const recent = new Set(entries.filter(e => e.category === 'harvest' && e.plantId && e.date >= shiftDate(todayStr(), -30)).map(e => e.plantId));
        const scores = {};
        plants.forEach(p => {
            scores[p.id] = (recent.has(p.id) ? 4 : 0) + (inSeason.has(p.id) ? 2 : 0) + (inPlan.has(p.id) ? 1 : 0);
        });
        return scores;
    }

    function renderPlantChips() {
        const q = $('hv-plant-search').value.trim().toLowerCase();
        const scores = plantScores();
        let list = plants.filter(p => !q || p.label.toLowerCase().includes(q) || p.id.includes(q));
        list.sort((a, b) => (scores[b.id] - scores[a.id]) || a.label.localeCompare(b.label));
        if (!q) list = list.filter(p => scores[p.id] > 0).concat(list.filter(p => scores[p.id] === 0)).slice(0, 18);

        $('hv-plant-chips').innerHTML = list.length === 0
            ? '<p class="hv-muted">No match — check the spelling.</p>'
            : list.map(p => `
                <button class="hv-chip${scores[p.id] > 0 ? ' suggested' : ''}" data-plant-id="${escapeHtml(p.id)}">
                    <img src="${iconSrc(p)}" alt=""><span>${escapeHtml(p.label)}</span>
                </button>`).join('');
    }

    $('hv-plant-search').addEventListener('input', renderPlantChips);
    $('hv-plant-chips').addEventListener('click', (e) => {
        const chip = e.target.closest('[data-plant-id]');
        if (!chip) return;
        choosePlant(plants.find(p => p.id === chip.dataset.plantId));
    });
    $('hv-plant-clear').addEventListener('click', () => choosePlant(null));

    function choosePlant(plant, variety = '') {
        selectedPlant = plant || null;
        $('hv-plant-picker').classList.toggle('hidden', !!plant);
        $('hv-plant-chosen').classList.toggle('hidden', !plant);
        $('hv-plant-clear').classList.toggle('hidden', !plant);
        $('hv-variety-card').classList.toggle('hidden', !plant);
        $('hv-variety').value = variety;
        if (plant) {
            $('hv-plant-chosen').innerHTML = `<img src="${iconSrc(plant)}" alt=""><strong>${escapeHtml(plant.label)}</strong>`;
            renderVarietyChips();
        } else {
            $('hv-plant-search').value = '';
            renderPlantChips();
        }
    }

    // ==========================================
    // Variety
    // ==========================================

    function knownVarieties(plantId) {
        const seen = new Map();
        const add = (v) => {
            const name = (v || '').trim();
            if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
        };
        entries.filter(e => e.category === 'harvest' && e.plantId === plantId).forEach(e => add(e.variety));
        L.listPlantings(gardenBeds, plants).filter(p => p.plantId === plantId).forEach(p => add(p.variety));
        return Array.from(seen.values());
    }

    function renderVarietyChips() {
        const current = $('hv-variety').value.trim().toLowerCase();
        const varieties = knownVarieties(selectedPlant.id);
        $('hv-variety-chips').innerHTML = varieties.map(v =>
            `<button class="hv-chip small${v.toLowerCase() === current ? ' active' : ''}" data-variety="${escapeHtml(v)}">${escapeHtml(v)}</button>`).join('');
        $('hv-variety').placeholder = varieties.length ? 'Or type another variety' : 'Variety name';
    }

    $('hv-variety-chips').addEventListener('click', (e) => {
        const chip = e.target.closest('[data-variety]');
        if (!chip) return;
        const same = $('hv-variety').value.trim().toLowerCase() === chip.dataset.variety.toLowerCase();
        $('hv-variety').value = same ? '' : chip.dataset.variety;
        renderVarietyChips();
    });
    $('hv-variety').addEventListener('input', () => renderVarietyChips());

    // ==========================================
    // Weight, count, date
    // ==========================================

    function setUnit(next) {
        unit = next;
        localStorage.setItem('harvestUnit', unit);
        document.querySelectorAll('.hv-unit-toggle button').forEach(b => b.classList.toggle('active', b.dataset.unit === unit));
        $('hv-weight').placeholder = unit === 'kg' ? '0.0' : '0';
    }
    document.querySelectorAll('.hv-unit-toggle button').forEach(b => b.addEventListener('click', () => setUnit(b.dataset.unit)));

    function stepCount(delta) {
        const n = Math.max(0, (parseInt($('hv-count').value) || 0) + delta);
        $('hv-count').value = n ? String(n) : '';
    }
    $('hv-count-minus').addEventListener('click', () => stepCount(-1));
    $('hv-count-plus').addEventListener('click', () => stepCount(1));

    $('hv-date-prev').addEventListener('click', () => { $('hv-date').value = shiftDate($('hv-date').value || todayStr(), -1); renderDay(); });
    $('hv-date-next').addEventListener('click', () => { $('hv-date').value = shiftDate($('hv-date').value || todayStr(), 1); renderDay(); });
    $('hv-date').addEventListener('change', renderDay);

    // ==========================================
    // Photo (resized on the phone before upload)
    // ==========================================

    $('hv-photo-btn').addEventListener('click', () => $('hv-photo-input').click());
    $('hv-photo-input').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const dataUrl = await resizeImage(file, 1600);
            $('hv-photo-preview').src = dataUrl;
            $('hv-photo-preview').classList.remove('hidden');
            const result = await api('/journal/photo', { method: 'POST', body: { filename: 'harvest.jpg', data: dataUrl } });
            photoPath = result.path;
        } catch (error) {
            toast('Photo upload failed: ' + error.message, true);
            clearPhoto();
        }
    });
    $('hv-photo-preview').addEventListener('click', clearPhoto);

    function clearPhoto() {
        photoPath = null;
        $('hv-photo-input').value = '';
        $('hv-photo-preview').src = '';
        $('hv-photo-preview').classList.add('hidden');
    }

    function resizeImage(file, maxSize) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
                const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
                const canvas = document.createElement('canvas');
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                URL.revokeObjectURL(img.src);
                resolve(canvas.toDataURL('image/jpeg', 0.85));
            };
            img.onerror = reject;
            img.src = URL.createObjectURL(file);
        });
    }

    // ==========================================
    // Save / edit / delete
    // ==========================================

    $('hv-save').addEventListener('click', save);

    async function save() {
        if (saving) return;
        if (!selectedPlant) return toast('Pick a vegetable first', true);
        const weight = parseNumber($('hv-weight').value);
        const count = parseInt($('hv-count').value) || null;
        if ($('hv-weight').value.trim() && (weight === null || weight < 0)) return toast('Weight must be a number', true);
        if (!weight && !count) return toast('Enter a weight (or how many)', true);

        const body = {
            category: 'harvest',
            date: $('hv-date').value || todayStr(),
            plantId: selectedPlant.id,
            variety: $('hv-variety').value.trim(),
            weightG: weight ? Math.round(weight * (unit === 'kg' ? 1000 : 1) * 10) / 10 : null,
            count,
            content: $('hv-note').value.trim(),
            title: '',
            photo: photoPath,
        };

        saving = true;
        try {
            if (editingId) {
                const { entry } = await api(`/journal/${encodeURIComponent(editingId)}`, { method: 'PUT', body });
                entries = entries.map(e => e.id === entry.id ? entry : e);
                toast(`Updated ${entry.title}`);
            } else {
                const { entry } = await api('/journal', { method: 'POST', body });
                entries.unshift(entry);
                toast(`Saved ${entry.title}${entry.weightG ? ' — ' + L.formatWeight(entry.weightG) : ''}`);
            }
            resetForm();
            renderDay();
        } catch (error) {
            toast(error.status === 401 ? 'Signed out — reload to sign in' : error.message, true);
        } finally {
            saving = false;
        }
    }

    // Keep date and unit for the next item in the basket
    function resetForm() {
        editingId = null;
        $('hv-weight').value = '';
        $('hv-count').value = '';
        $('hv-note').value = '';
        clearPhoto();
        $('hv-save').textContent = 'Save harvest';
        $('hv-cancel-edit').classList.add('hidden');
        choosePlant(null);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    $('hv-cancel-edit').addEventListener('click', resetForm);

    function startEdit(entry) {
        editingId = entry.id;
        const plant = L.harvestPlant(entry, plants);
        choosePlant(plant, entry.variety || '');
        const grams = L.harvestGrams(entry);
        if (grams !== null) {
            if (grams >= 1000) { setUnit('kg'); $('hv-weight').value = String(+(grams / 1000).toFixed(3)); }
            else { setUnit('g'); $('hv-weight').value = String(+grams.toFixed(1)); }
        } else {
            $('hv-weight').value = '';
        }
        $('hv-count').value = entry.count ? String(entry.count) : '';
        $('hv-note').value = entry.content || '';
        photoPath = entry.photo || null;
        if (photoPath) {
            $('hv-photo-preview').src = photoPath;
            $('hv-photo-preview').classList.remove('hidden');
        }
        if (entry.content || entry.photo) $('hv-note').closest('details').open = true;
        $('hv-date').value = entry.date;
        $('hv-save').textContent = 'Update harvest';
        $('hv-cancel-edit').classList.remove('hidden');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    async function remove(entry) {
        if (!confirm(`Delete ${entry.title || 'this harvest'}?`)) return;
        try {
            await api(`/journal/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
            entries = entries.filter(e => e.id !== entry.id);
            if (editingId === entry.id) resetForm();
            renderDay();
            toast('Deleted');
        } catch (error) {
            toast(error.message, true);
        }
    }

    // ==========================================
    // Day list
    // ==========================================

    function renderDay() {
        const date = $('hv-date').value || todayStr();
        $('hv-day-title').textContent = date === todayStr() ? 'Logged today' : `Logged ${prettyDate(date)}`;
        const dayEntries = entries.filter(e => e.category === 'harvest' && e.date === date);
        const total = dayEntries.reduce((sum, e) => sum + (L.harvestGrams(e) || 0), 0);
        $('hv-day-total').textContent = total ? L.formatWeight(total) : '';

        const list = $('hv-day-list');
        if (dayEntries.length === 0) {
            list.innerHTML = '<p class="hv-muted">Nothing logged yet.</p>';
            return;
        }
        list.innerHTML = dayEntries.map(e => {
            const plant = L.harvestPlant(e, plants);
            const grams = L.harvestGrams(e);
            return `<div class="hv-entry" data-id="${escapeHtml(e.id)}">
                ${plant ? `<img src="${iconSrc(plant)}" alt="">` : '<span class="hv-entry-icon">🧺</span>'}
                <div class="hv-entry-text">
                    <strong>${escapeHtml(plant ? plant.label : e.title)}</strong>
                    ${e.variety ? `<span>${escapeHtml(e.variety)}</span>` : ''}
                    ${e.content ? `<small>${escapeHtml(e.content)}</small>` : ''}
                </div>
                <div class="hv-entry-amount">${grams !== null ? L.formatWeight(grams) : ''}${e.count ? `<small>×${e.count}</small>` : ''}</div>
                <button class="hv-icon-btn" data-action="edit" aria-label="Edit">✏️</button>
                <button class="hv-icon-btn" data-action="delete" aria-label="Delete">🗑</button>
            </div>`;
        }).join('');
    }

    $('hv-day-list').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const entry = entries.find(x => x.id === btn.closest('[data-id]').dataset.id);
        if (!entry) return;
        if (btn.dataset.action === 'edit') startEdit(entry);
        else remove(entry);
    });

    // ==========================================
    // Totals
    // ==========================================

    document.querySelectorAll('.hv-tab').forEach(tab => tab.addEventListener('click', () => {
        document.querySelectorAll('.hv-tab').forEach(t => t.classList.toggle('active', t === tab));
        const totals = tab.dataset.tab === 'totals';
        $('hv-tab-log').classList.toggle('hidden', totals);
        $('hv-tab-totals').classList.toggle('hidden', !totals);
        if (totals) renderTotals(true);
    }));

    function renderTotals(refreshYears) {
        const harvests = entries.filter(e => e.category === 'harvest');
        if (refreshYears) {
            const years = Array.from(new Set(harvests.map(e => (e.date || '').slice(0, 4)).filter(Boolean)));
            const thisYear = String(new Date().getFullYear());
            if (!years.includes(thisYear)) years.push(thisYear);
            years.sort((a, b) => b - a);
            const current = $('hv-year').value || thisYear;
            $('hv-year').innerHTML = years.map(y => `<option value="${y}"${y === current ? ' selected' : ''}>${y}</option>`).join('') +
                `<option value=""${current === '' ? ' selected' : ''}>All years</option>`;
        }
        const year = $('hv-year').value;
        $('hv-totals').innerHTML = totalsHtml(L.summarizeHarvests(harvests, plants, year),
            year ? L.summarizeHarvests(harvests, plants, String(Number(year) - 1)) : null, year);
    }

    function totalsHtml(summary, previous, year) {
        if (summary.plants.length === 0) return `<p class="hv-muted">No harvests logged${year ? ` in ${year}` : ''} yet.</p>`;
        const prevBy = new Map((previous ? previous.plants : []).map(p => [p.plantId || p.label, p]));
        const maxMonth = Math.max(...summary.monthTotals, 1);
        const vs = (now, before) => before && before.totalG ? ` <small class="hv-muted">(${Number(year) - 1}: ${L.formatWeight(before.totalG)})</small>` : '';

        return `
            <div class="hv-total-big">${L.formatWeight(summary.totalG)}${previous && previous.totalG ? `<small> vs ${L.formatWeight(previous.totalG)} in ${Number(year) - 1}</small>` : ''}</div>
            <div class="hv-months">${summary.monthTotals.map((g, m) => `
                <div class="hv-month" title="${L.MONTH_NAMES[m]}: ${L.formatWeight(g)}">
                    <div class="hv-month-bar" style="height:${Math.round((g / maxMonth) * 100)}%"></div>
                    <span>${L.MONTH_NAMES[m][0]}</span>
                </div>`).join('')}
            </div>
            ${summary.plants.map(p => `
                <details class="hv-total-plant">
                    <summary>
                        ${p.icon ? `<img src="/icons/${encodeURIComponent(p.icon)}" alt="">` : ''}
                        <strong>${escapeHtml(p.label)}</strong>
                        <span>${L.formatWeight(p.totalG)}${p.count ? ` · ${p.count} pcs` : ''}${vs(p, prevBy.get(p.plantId || p.label))}</span>
                    </summary>
                    <table>
                        ${p.varieties.map(v => `<tr>
                            <td>${escapeHtml(v.variety || 'No variety')}</td>
                            <td>${L.formatWeight(v.totalG)}${v.count ? ` · ${v.count}` : ''}</td>
                            <td class="hv-muted">${v.pickings}× ${v.first ? prettyDate(v.first) : ''}${v.last && v.last !== v.first ? ` – ${prettyDate(v.last)}` : ''}</td>
                        </tr>`).join('')}
                    </table>
                </details>`).join('')}`;
    }

    $('hv-year').addEventListener('change', () => renderTotals(false));

    $('hv-csv').addEventListener('click', () => {
        const year = $('hv-year').value;
        const blob = new Blob([L.harvestsToCsv(entries, plants, year)], { type: 'text/csv' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `harvests-${year || 'all'}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });

    start();
})();
