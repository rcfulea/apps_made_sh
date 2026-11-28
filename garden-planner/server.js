/**
 * Garden Planner Server
 * Node.js HTTP server with no external dependencies
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const GardenLogic = require('./public/js/garden-logic.js');
const AgentAPI = require('./agent-api.js');

// Configuration
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');

// Data files
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const GARDENS_FILE = path.join(DATA_DIR, 'gardens.json');
const PLANTS_FILE = path.join(DATA_DIR, 'plants.json');
const JOURNAL_FILE = path.join(DATA_DIR, 'journal.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const PLANT_DEFAULTS_FILE = path.join(__dirname, 'plant-defaults.json');

const BACKUP_KEEP_DAYS = parseInt(process.env.BACKUP_KEEP_DAYS) || 14;
const MAX_BODY_BYTES = 20 * 1024 * 1024; // photos are sent base64 in JSON
const ALLOW_REGISTRATION = process.env.ALLOW_REGISTRATION !== 'false';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

// ==========================================
// Data Helpers
// ==========================================

function loadJSON(filePath, defaultValue = {}) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
        return defaultValue;
    }
}

function saveJSON(filePath, data) {
    const tempPath = filePath + '.tmp';
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tempPath, filePath);
}

// Load data
let users = loadJSON(USERS_FILE, { users: [] }).users || [];
let gardens = loadJSON(GARDENS_FILE, {});
let plants = loadJSON(PLANTS_FILE, { plants: [] });

function saveUsers() {
    saveJSON(USERS_FILE, { users });
}

/**
 * Merge built-in plant data (calendars, label fixes) into plants.json.
 * Only fills gaps, so changes made in the app win.
 */
function applyPlantDefaults() {
    const defaults = loadJSON(PLANT_DEFAULTS_FILE, { plants: {} }).plants || {};
    let changed = false;
    (plants.plants || []).forEach(plant => {
        const d = defaults[plant.id];
        if (!d) return;
        if (d.calendar && !plant.calendar) {
            plant.calendar = d.calendar;
            changed = true;
        }
        if (d.fixLabel && plant.label === d.fixLabel[0]) {
            plant.label = d.fixLabel[1];
            changed = true;
        }
    });
    if (changed) saveJSON(PLANTS_FILE, plants);
}
applyPlantDefaults();

// ==========================================
// Daily backups: data/backups/YYYY-MM-DD/*.json, oldest pruned
// ==========================================

function runDailyBackup() {
    try {
        const day = new Date().toISOString().slice(0, 10);
        const dir = path.join(BACKUP_DIR, day);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
            [USERS_FILE, GARDENS_FILE, PLANTS_FILE, JOURNAL_FILE].forEach(file => {
                if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dir, path.basename(file)));
            });
            console.log(`Backup written to ${dir}`);
        }
        const days = fs.readdirSync(BACKUP_DIR).filter(n => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
        days.slice(0, Math.max(0, days.length - BACKUP_KEEP_DAYS)).forEach(old => {
            fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true });
        });
    } catch (error) {
        console.error('Backup failed:', error);
    }
}
runDailyBackup();
setInterval(runDailyBackup, 60 * 60 * 1000).unref();

function saveGardens() {
    saveJSON(GARDENS_FILE, gardens);
}

// ==========================================
// Session Management
// ==========================================

// Load persisted sessions, dropping any that already expired
const now = Date.now();
const sessions = Object.fromEntries(
    Object.entries(loadJSON(SESSIONS_FILE, {}))
        .filter(([, s]) => s.expiresAt > now)
);
saveJSON(SESSIONS_FILE, sessions); // persist the cleaned-up state

function generateSessionId() {
    return crypto.randomBytes(32).toString('hex');
}

function parseCookies(cookieHeader) {
    const cookies = {};
    if (!cookieHeader) return cookies;

    cookieHeader.split(';').forEach(cookie => {
        const [name, ...rest] = cookie.trim().split('=');
        cookies[name] = rest.join('=');
    });

    return cookies;
}

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Auth for a request: browser session cookie, or "Authorization: Bearer <token>"
 * with a per-user API token (marked viaToken so account management stays cookie-only).
 */
function getSession(req) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
        const hash = hashToken(authHeader.slice(7).trim());
        for (const user of users) {
            const token = (user.apiTokens || []).find(t => t.hash === hash);
            if (token) {
                token.lastUsed = new Date().toISOString();
                return { username: user.username, isAdmin: user.isAdmin, viaToken: true };
            }
        }
        return null;
    }
    return getCookieSession(req);
}

function getCookieSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies.sid;
    if (!sid || !sessions[sid]) return null;
    if (sessions[sid].expiresAt < Date.now()) {
        delete sessions[sid];
        return null;
    }
    return sessions[sid];
}

function createSession(res, username, isAdmin) {
    const sid = generateSessionId();
    sessions[sid] = { username, isAdmin, expiresAt: Date.now() + SESSION_TTL_MS };

    saveJSON(SESSIONS_FILE, sessions);
    res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}`);
    return sessions[sid];
}

function destroySession(req, res) {
    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies.sid;

    if (sid && sessions[sid]) {
        delete sessions[sid];
        saveJSON(SESSIONS_FILE, sessions);
    }

    res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
}

// ==========================================
// Password Hashing
// ==========================================

// OWASP recommendation for PBKDF2-HMAC-SHA512. Older accounts used 1000 and
// are re-hashed on their next successful login.
const PBKDF2_ITERATIONS = 210000;
const LEGACY_PBKDF2_ITERATIONS = 1000;

function hashPassword(password, salt = null) {
    salt = salt || crypto.randomBytes(16).toString('hex');
    const hash = crypto.pbkdf2Sync(String(password), salt, PBKDF2_ITERATIONS, 64, 'sha512').toString('hex');
    return { salt, hash, iterations: PBKDF2_ITERATIONS };
}

function verifyPassword(password, salt, hash, iterations = LEGACY_PBKDF2_ITERATIONS) {
    if (typeof password !== 'string' || !salt || !hash) return false;
    const result = crypto.pbkdf2Sync(password, salt, iterations, 64, 'sha512');
    const expected = Buffer.from(hash, 'hex');
    return expected.length === result.length && crypto.timingSafeEqual(result, expected);
}

function setPassword(user, password) {
    const { salt, hash, iterations } = hashPassword(password);
    user.salt = salt;
    user.hashedPassword = hash;
    user.iterations = iterations;
}

// Simple login throttle: 10 failed attempts per IP per 15 minutes
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const loginFailures = new Map();

function loginBlocked(ip) {
    const entry = loginFailures.get(ip);
    if (!entry || entry.resetAt < Date.now()) return false;
    return entry.count >= LOGIN_MAX_FAILURES;
}

function recordLoginFailure(ip) {
    const entry = loginFailures.get(ip);
    if (!entry || entry.resetAt < Date.now()) {
        loginFailures.set(ip, { count: 1, resetAt: Date.now() + LOGIN_WINDOW_MS });
    } else {
        entry.count++;
    }
}

// ==========================================
// MIME Types
// ==========================================

const MIME_TYPES = {
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'application/javascript',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.webmanifest': 'application/manifest+json',
    '.gif': 'image/gif',
    '.md': 'text/markdown; charset=utf-8',
    '.ico': 'image/x-icon',
};

// ==========================================
// Static File Server
// ==========================================

function serveStatic(req, res) {
    let urlPath = req.url.split('?')[0];

    // Default to index.html; /harvest is the phone harvest logger
    if (urlPath === '/') {
        urlPath = '/index.html';
    } else if (urlPath === '/harvest' || urlPath === '/harvest/') {
        urlPath = '/harvest.html';
    }

    try {
        urlPath = decodeURIComponent(urlPath);
    } catch {
        res.statusCode = 400;
        res.end('Bad Request');
        return;
    }

    // Serve from public directory
    let filePath = path.resolve(PUBLIC_DIR, '.' + urlPath);

    // Security: only files inside public/ (data/ holds users and sessions)
    if (urlPath === '/data/plants.json') {
        filePath = PLANTS_FILE;
    } else if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Uploaded SVGs/photos must never run script, even if opened directly
    if (urlPath.startsWith('/icons/') || urlPath.startsWith('/uploads/')) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    }

    fs.readFile(filePath, (err, data) => {
        if (err) {
            if (err.code === 'ENOENT') {
                // SPA fallback
                fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (err2, html) => {
                    if (err2) {
                        res.statusCode = 404;
                        res.end('Not Found');
                    } else {
                        res.setHeader('Content-Type', 'text/html');
                        res.end(html);
                    }
                });
            } else {
                res.statusCode = 500;
                res.end('Server Error');
            }
            return;
        }

        const ext = path.extname(filePath).toLowerCase();
        res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
        if (['.html', '.js', '.css'].includes(ext)) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        }
        res.end(data);
    });
}

// ==========================================
// Journal helpers
// ==========================================

const SAFE_PHOTO_PATH = /^\/uploads\/journal\/[A-Za-z0-9._-]+$/;
const JOURNAL_CATEGORIES = ['general', 'observation', 'planting', 'harvest', 'pest', 'weather', 'task', 'amendment'];

/**
 * Build a journal entry from request data, on top of an existing entry when
 * editing. Harvest entries carry plantId / variety / weightG (grams) / count
 * and don't need notes. Throws { status: 400 } on invalid input.
 */
function newJournalEntry(body, existing = null) {
    const merged = { ...(existing || {}), ...body };
    const bad = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
    const num = (v) => (v === null || v === undefined || v === '') ? null : Number(v);

    const category = JOURNAL_CATEGORIES.includes(merged.category) ? merged.category : 'general';
    const entry = {
        id: existing ? existing.id : Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex'),
        date: /^\d{4}-\d{2}-\d{2}$/.test(merged.date || '') ? merged.date : new Date().toISOString().split('T')[0],
        title: String(merged.title || ''),
        content: String(merged.content || ''),
        category,
        value: num(merged.value) !== null && !isNaN(num(merged.value)) ? num(merged.value) : null,
        valueUnit: String(merged.valueUnit || ''),
        photo: merged.photo && SAFE_PHOTO_PATH.test(merged.photo) ? merged.photo : null,
    };

    if (category === 'harvest') {
        const weightG = num(merged.weightG);
        const count = num(merged.count);
        if (weightG !== null && !(weightG >= 0 && weightG <= 1e6)) bad('weightG must be grams between 0 and 1,000,000');
        if (count !== null && !(Number.isInteger(count) && count >= 0 && count <= 100000)) bad('count must be a whole number');
        let plant = null;
        if (merged.plantId) {
            plant = (plants.plants || []).find(p => p.id === merged.plantId);
            if (!plant) bad(`Unknown plantId "${merged.plantId}"`);
        }
        entry.plantId = plant ? plant.id : null;
        entry.variety = String(merged.variety || '').trim().slice(0, 80);
        entry.weightG = weightG;
        entry.count = count;
        if (!entry.title && plant) entry.title = plant.label + (entry.variety ? ` (${entry.variety})` : '');
        if (!weightG && !count && !entry.value && !entry.content) bad('A harvest needs a weight, a count or a note');
    } else if (!entry.content) {
        bad('Content is required');
    }
    return entry;
}

// ==========================================
// API Handlers
// ==========================================

function handleAPI(req, res) {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const method = req.method;
    const pathname = url.pathname;

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

    // Parse JSON body helper
    const parseBody = () => new Promise((resolve, reject) => {
        let body = '';
        let size = 0;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(Object.assign(new Error('Request too large'), { status: 413 }));
                req.destroy();
                return;
            }
            body += chunk;
        });
        req.on('end', () => {
            try {
                resolve(body ? JSON.parse(body) : {});
            } catch {
                reject(new Error('Invalid JSON'));
            }
        });
    });

    // Response helpers
    const sendJSON = (data, status = 200) => {
        res.statusCode = status;
        res.end(JSON.stringify(data));
    };

    const sendError = (message, status = 400) => {
        res.statusCode = status;
        res.end(JSON.stringify({ error: message }));
    };

    // Route handling
    (async () => {
        try {
            // ==========================================
            // Auth Routes
            // ==========================================

            if (pathname === '/api/setup-required' && method === 'GET') {
                return sendJSON({ setupRequired: users.length === 0 });
            }

            if (pathname === '/api/setup' && method === 'POST') {
                if (users.length > 0) {
                    return sendError('Setup already completed', 400);
                }

                const { username, password } = await parseBody();

                if (!username || !password) {
                    return sendError('Username and password required');
                }

                const admin = { username: String(username), isAdmin: true };
                setPassword(admin, password);
                users.push(admin);
                saveUsers();

                return sendJSON({ success: true }, 201);
            }

            if (pathname === '/api/login' && method === 'POST') {
                const ip = req.socket.remoteAddress;
                if (loginBlocked(ip)) return sendError('Too many failed logins, try again in 15 minutes', 429);

                const { username, password } = await parseBody();

                const user = users.find(u => u.username === username);
                if (!user || !verifyPassword(password, user.salt, user.hashedPassword, user.iterations)) {
                    recordLoginFailure(ip);
                    return sendError('Invalid credentials', 401);
                }

                if ((user.iterations || LEGACY_PBKDF2_ITERATIONS) < PBKDF2_ITERATIONS) {
                    setPassword(user, password);
                    saveUsers();
                }

                createSession(res, username, user.isAdmin);
                return sendJSON({ username, isAdmin: user.isAdmin });
            }

            if (pathname === '/api/register' && method === 'POST') {
                if (!ALLOW_REGISTRATION) return sendError('Registration is disabled', 403);

                const { username, password } = await parseBody();

                if (!username || !password) {
                    return sendError('Username and password required');
                }

                if (users.find(u => u.username === username)) {
                    return sendError('Username already exists');
                }

                const newUser = { username: String(username), isAdmin: false };
                setPassword(newUser, password);
                users.push(newUser);
                saveUsers();

                createSession(res, username, false);
                return sendJSON({ username, isAdmin: false }, 201);
            }

            if (pathname === '/api/logout' && method === 'POST') {
                destroySession(req, res);
                return sendJSON({ success: true });
            }

            if (pathname === '/api/me' && method === 'GET') {
                const session = getSession(req);
                if (!session) {
                    return sendError('Not authenticated', 401);
                }
                return sendJSON({ username: session.username, isAdmin: session.isAdmin });
            }

            if (pathname === '/api/change-password' && method === 'POST') {
                const session = getCookieSession(req);
                if (!session) return sendError('Not authenticated', 401);

                const { currentPassword, newPassword } = await parseBody();
                const user = users.find(u => u.username === session.username);

                if (!user || !verifyPassword(currentPassword, user.salt, user.hashedPassword, user.iterations)) {
                    return sendError('Current password incorrect', 400);
                }
                if (!newPassword) return sendError('New password required', 400);

                setPassword(user, newPassword);
                saveUsers();

                return sendJSON({ success: true });
            }

            // ==========================================
            // Plants Route (public read, auth for write)
            // ==========================================

            if (pathname === '/api/plants' && method === 'GET') {
                return sendJSON(plants);
            }

            // ==========================================
            // Garden Routes (require auth)
            // ==========================================

            if (pathname === '/api/docs' && method === 'GET') {
                res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
                res.statusCode = 200;
                return res.end(fs.readFileSync(path.join(__dirname, 'AGENT_API.md'), 'utf8'));
            }

            // Everything below needs a logged-in user (cookie or API token)
            const session = getSession(req);
            if (!session) return sendError('Not authenticated', 401);

            const userGarden = () => {
                if (!gardens[session.username]) gardens[session.username] = { current: null, plans: {} };
                const g = gardens[session.username];
                if (!g.plans) g.plans = {};
                if (typeof g.rev !== 'number') g.rev = 0;
                return g;
            };

            // Optimistic concurrency: the browser sends the rev it loaded; a
            // different rev means the agent API (or another tab) changed it since
            const isGardenData = (data) => data && typeof data === 'object' && !Array.isArray(data) && Array.isArray(data.beds);

            const conflict = (data) => {
                const g = userGarden();
                return typeof data.baseRev === 'number' && data.baseRev !== g.rev;
            };
            const storeCurrent = (data) => {
                const g = userGarden();
                delete data.baseRev;
                g.current = data;
                g.rev++;
                return g.rev;
            };

            if (pathname === '/api/garden' && method === 'GET') {
                const g = userGarden();
                return sendJSON({ ...(g.current || { beds: [] }), rev: g.rev });
            }

            if (pathname === '/api/garden' && method === 'POST') {
                const data = await parseBody();
                if (!isGardenData(data)) return sendError('Garden data must be an object with a beds array');
                if (conflict(data)) return sendJSON({ error: 'Garden was changed elsewhere', rev: userGarden().rev }, 409);
                const rev = storeCurrent(data);
                saveGardens();
                return sendJSON({ success: true, rev });
            }

            if (pathname === '/api/settings' && method === 'GET') {
                return sendJSON(GardenLogic.normalizeSettings(userGarden().settings));
            }

            if (pathname === '/api/settings' && method === 'POST') {
                const body = await parseBody();
                const merged = { ...GardenLogic.normalizeSettings(userGarden().settings), ...body };
                if (!GardenLogic.parseMonthDay(merged.lastFrost) || !GardenLogic.parseMonthDay(merged.firstFrost)) {
                    return sendError('Frost dates must be MM-DD, e.g. 05-15');
                }
                userGarden().settings = GardenLogic.normalizeSettings(merged);
                saveGardens();
                return sendJSON(userGarden().settings);
            }

            // API tokens for agents (managed from the browser only)
            if (pathname === '/api/tokens' || pathname.startsWith('/api/tokens/')) {
                if (session.viaToken) return sendError('Use the web app to manage tokens', 403);
                const user = users.find(u => u.username === session.username);
                if (!user) return sendError('Not authenticated', 401);
                user.apiTokens = user.apiTokens || [];

                if (pathname === '/api/tokens' && method === 'GET') {
                    return sendJSON({ tokens: user.apiTokens.map(({ id, label, createdAt, lastUsed }) => ({ id, label, createdAt, lastUsed })) });
                }
                if (pathname === '/api/tokens' && method === 'POST') {
                    const { label } = await parseBody();
                    const token = 'gp_' + crypto.randomBytes(24).toString('hex');
                    const entry = { id: crypto.randomBytes(6).toString('hex'), label: String(label || 'Agent').slice(0, 60), hash: hashToken(token), createdAt: new Date().toISOString(), lastUsed: null };
                    user.apiTokens.push(entry);
                    saveUsers();
                    return sendJSON({ id: entry.id, label: entry.label, token }, 201);
                }
                if (pathname.startsWith('/api/tokens/') && method === 'DELETE') {
                    const id = decodeURIComponent(pathname.split('/api/tokens/')[1]);
                    user.apiTokens = user.apiTokens.filter(t => t.id !== id);
                    saveUsers();
                    return sendJSON({ success: true });
                }
            }

            // Agent-friendly API (/api/v1/...), documented in AGENT_API.md
            if (pathname.startsWith('/api/v1/')) {
                const handled = await AgentAPI.handle({
                    pathname, method, url, session, parseBody, sendJSON, sendError,
                    userGarden, saveGardens, plants: () => plants.plants || [],
                    loadJournal: () => loadJSON(JOURNAL_FILE, {}),
                    saveJournal: (data) => saveJSON(JOURNAL_FILE, data),
                    newJournalEntry,
                });
                if (handled) return;
                return sendError('Not Found', 404);
            }

            if (pathname === '/api/plans' && method === 'GET') {
                const userGardens = gardens[session.username];
                const plans = userGardens?.plans ? Object.keys(userGardens.plans) : [];
                return sendJSON({ plans });
            }

            if (pathname.startsWith('/api/plans/') && method === 'POST') {
                const planName = decodeURIComponent(pathname.split('/api/plans/')[1]);
                const data = await parseBody();
                if (!isGardenData(data)) return sendError('Garden data must be an object with a beds array');
                if (conflict(data)) return sendJSON({ error: 'Garden was changed elsewhere', rev: userGarden().rev }, 409);

                const rev = storeCurrent(data);
                userGarden().plans[planName] = data;
                saveGardens();

                return sendJSON({ success: true, rev });
            }

            if (pathname.startsWith('/api/plans/') && method === 'GET') {
                const planName = decodeURIComponent(pathname.split('/api/plans/')[1]);
                const data = gardens[session.username]?.plans?.[planName];

                if (!data) return sendError('Plan not found', 404);
                return sendJSON(data);
            }

            if (pathname.startsWith('/api/plans/') && method === 'DELETE') {
                const planName = decodeURIComponent(pathname.split('/api/plans/')[1]);

                if (gardens[session.username]?.plans?.[planName]) {
                    delete gardens[session.username].plans[planName];
                    saveGardens();
                }

                return sendJSON({ success: true });
            }

            // ==========================================
            // Journal Photo Upload Route
            // ==========================================

            if (pathname === '/api/journal/photo' && method === 'POST') {
                const session = getSession(req);
                if (!session) return sendError('Not authenticated', 401);

                const { filename, data } = await parseBody();
                if (!filename || !data) return sendError('Filename and data required', 400);

                const ext = path.extname(filename).toLowerCase();
                if (!['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) {
                    return sendError('Only image files allowed', 400);
                }

                const uploadsDir = path.join(PUBLIC_DIR, 'uploads', 'journal');
                if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

                const safeName = Date.now() + '-' + crypto.randomBytes(4).toString('hex') + ext;
                const base64Data = data.replace(/^data:[^;]+;base64,/, '');
                fs.writeFileSync(path.join(uploadsDir, safeName), Buffer.from(base64Data, 'base64'));

                return sendJSON({ path: `/uploads/journal/${safeName}` });
            }

            // ==========================================
            // Icon Upload Route
            // ==========================================

            if (pathname === '/api/upload-icon' && method === 'POST') {
                const session = getSession(req);
                if (!session) return sendError('Not authenticated', 401);

                const { filename, content } = await parseBody();

                if (!filename || !content) {
                    return sendError('Filename and content are required');
                }

                // Sanitize filename - only allow alphanumeric, hyphens, underscores, dots
                const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase();
                if (!safeName.endsWith('.svg')) {
                    return sendError('Only SVG files are allowed');
                }

                // Validate that content looks like SVG
                if (!content.includes('<svg') && !content.includes('<?xml')) {
                    return sendError('File does not appear to be a valid SVG');
                }

                // Save to public/icons/
                const iconsDir = path.join(PUBLIC_DIR, 'icons');
                if (!fs.existsSync(iconsDir)) {
                    fs.mkdirSync(iconsDir, { recursive: true });
                }

                const filePath = path.join(iconsDir, safeName);
                fs.writeFileSync(filePath, content, 'utf8');

                return sendJSON({ filename: safeName, success: true }, 201);
            }

            // ==========================================
            // Plants Write Routes
            // ==========================================

            if (pathname === '/api/plants' && method === 'POST') {
                const session = getSession(req);
                if (!session) return sendError('Not authenticated', 401);

                const plantData = await parseBody();

                if (!plantData.label) {
                    return sendError('Plant name (label) is required');
                }

                // Generate ID from label if not provided
                const id = plantData.id || plantData.label.toLowerCase().replace(/[^a-z0-9]/g, '-');

                // Check for duplicate
                if (plants.plants.find(p => p.id === id)) {
                    return sendError('Plant with this ID already exists');
                }

                const newPlant = {
                    id,
                    label: plantData.label,
                    family: plantData.family || '',
                    file: plantData.file || `${id}.svg`,
                    perSquare: plantData.perSquare ? parseInt(plantData.perSquare) : 4,
                    companions: plantData.companions || [],
                    antagonists: plantData.antagonists || [],
                };

                plants.plants.push(newPlant);
                saveJSON(PLANTS_FILE, plants);

                return sendJSON(newPlant, 201);
            }

            if (pathname.startsWith('/api/plants/') && method === 'PUT') {
                const session = getSession(req);
                if (!session) return sendError('Not authenticated', 401);

                const plantId = decodeURIComponent(pathname.split('/api/plants/')[1]);
                const plantData = await parseBody();

                const plantIndex = plants.plants.findIndex(p => p.id === plantId);
                if (plantIndex === -1) {
                    return sendError('Plant not found', 404);
                }

                // Update plant
                plants.plants[plantIndex] = {
                    ...plants.plants[plantIndex],
                    label: plantData.label || plants.plants[plantIndex].label,
                    family: plantData.family ?? plants.plants[plantIndex].family,
                    file: plantData.file || plants.plants[plantIndex].file,
                    perSquare: plantData.perSquare !== undefined
                        ? parseInt(plantData.perSquare)
                        : plants.plants[plantIndex].perSquare,
                    companions: plantData.companions ?? plants.plants[plantIndex].companions,
                    antagonists: plantData.antagonists ?? plants.plants[plantIndex].antagonists,
                    calendar: plantData.calendar ?? plants.plants[plantIndex].calendar,
                };

                saveJSON(PLANTS_FILE, plants);
                return sendJSON(plants.plants[plantIndex]);
            }

            if (pathname.startsWith('/api/plants/') && method === 'DELETE') {
                const session = getSession(req);
                if (!session) return sendError('Not authenticated', 401);

                const plantId = decodeURIComponent(pathname.split('/api/plants/')[1]);

                const plantIndex = plants.plants.findIndex(p => p.id === plantId);
                if (plantIndex === -1) {
                    return sendError('Plant not found', 404);
                }

                plants.plants.splice(plantIndex, 1);
                saveJSON(PLANTS_FILE, plants);

                return sendJSON({ success: true });
            }

            // ==========================================
            // Admin Routes
            // ==========================================

            if (pathname === '/api/admin/users' && method === 'GET') {
                if (!session?.isAdmin || session.viaToken) return sendError('Admin required', 403);

                const userList = users.map(u => ({
                    username: u.username,
                    isAdmin: u.isAdmin,
                }));

                return sendJSON({ users: userList });
            }

            if (pathname.startsWith('/api/admin/users/') && method === 'DELETE') {
                if (!session?.isAdmin || session.viaToken) return sendError('Admin required', 403);

                const username = decodeURIComponent(pathname.split('/api/admin/users/')[1].split('/')[0]);

                if (username === session.username) {
                    return sendError('Cannot delete yourself', 400);
                }

                users = users.filter(u => u.username !== username);
                saveUsers();

                Object.keys(sessions).forEach(sid => {
                    if (sessions[sid].username === username) delete sessions[sid];
                });
                saveJSON(SESSIONS_FILE, sessions);

                return sendJSON({ success: true });
            }

            // ==========================================
            // Journal Routes
            // ==========================================

            if (pathname === '/api/journal' && method === 'GET') {
                const allJournals = loadJSON(JOURNAL_FILE, {});
                const userEntries = allJournals[session.username] || [];
                return sendJSON({ entries: userEntries });
            }

            if (pathname === '/api/journal' && method === 'POST') {
                const body = await parseBody();
                if (body.photo && !SAFE_PHOTO_PATH.test(body.photo)) return sendError('Invalid photo path', 400);

                const allJournals = loadJSON(JOURNAL_FILE, {});
                if (!allJournals[session.username]) allJournals[session.username] = [];

                const entry = newJournalEntry(body);

                allJournals[session.username].unshift(entry);
                saveJSON(JOURNAL_FILE, allJournals);
                return sendJSON({ success: true, entry });
            }

            if (pathname.startsWith('/api/journal/') && method === 'PUT') {
                const entryId = decodeURIComponent(pathname.split('/api/journal/')[1]);
                const body = await parseBody();
                if (body.photo && !SAFE_PHOTO_PATH.test(body.photo)) return sendError('Invalid photo path', 400);

                const allJournals = loadJSON(JOURNAL_FILE, {});
                const userEntries = allJournals[session.username] || [];
                const index = userEntries.findIndex(e => e.id === entryId);
                if (index === -1) return sendError('Entry not found', 404);

                const old = userEntries[index];
                const entry = newJournalEntry(body, old);
                // Replaced or removed photo: delete the old file
                if (old.photo && old.photo !== entry.photo && SAFE_PHOTO_PATH.test(old.photo)) {
                    try { fs.unlinkSync(path.join(PUBLIC_DIR, old.photo)); } catch {}
                }
                userEntries[index] = entry;
                allJournals[session.username] = userEntries;
                saveJSON(JOURNAL_FILE, allJournals);
                return sendJSON({ success: true, entry });
            }

            if (pathname.startsWith('/api/journal/') && method === 'DELETE') {
                const entryId = decodeURIComponent(pathname.split('/api/journal/')[1]);
                const allJournals = loadJSON(JOURNAL_FILE, {});
                const userEntries = allJournals[session.username] || [];

                // Clean up photo file if present
                const entry = userEntries.find(e => e.id === entryId);
                if (entry?.photo && SAFE_PHOTO_PATH.test(entry.photo)) {
                    const photoPath = path.join(PUBLIC_DIR, entry.photo);
                    try { fs.unlinkSync(photoPath); } catch {}
                }

                allJournals[session.username] = userEntries.filter(e => e.id !== entryId);
                saveJSON(JOURNAL_FILE, allJournals);
                return sendJSON({ success: true });
            }

            // 404 for unknown API routes
            sendError('Not Found', 404);

        } catch (error) {
            if (error.status) return sendError(error.message, error.status);
            if (error.message === 'Invalid JSON') return sendError('Invalid JSON', 400);
            console.error('API Error:', error);
            sendError('Server Error', 500);
        }
    })();
}

// ==========================================
// Main Server
// ==========================================

const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/')) {
        handleAPI(req, res);
    } else {
        serveStatic(req, res);
    }
});

server.listen(PORT, () => {
    console.log(`🌱 Garden Planner running at http://localhost:${PORT}`);
});
