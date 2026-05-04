// user-sync.js — AnimeSAO Pro Cloud Sync v1.0
// Mirrors library, history, algorithm, profile and stats to Firebase RTDB.
// Uses localStorage monkey-patching so zero changes to script.js are needed.

import { initializeApp, getApps } from 'firebase/app';
import { getDatabase, ref, set, get } from 'firebase/database';

const FB_CONFIG = {
    apiKey:            'AIzaSyCr1bcF_Lc1lKNoTmVYqIduwDqZIxK-mrM',
    authDomain:        'cerberusai-87db2.firebaseapp.com',
    projectId:         'cerberusai-87db2',
    storageBucket:     'cerberusai-87db2.firebasestorage.app',
    messagingSenderId: '942100846980',
    appId:             '1:942100846980:web:b1437acb40fc973a0d25d1',
    databaseURL:       'https://cerberusai-87db2-default-rtdb.firebaseio.com'
};

let _app, _db, _uid = null;
let _restoring = false;

try {
    _app = getApps().find(a => a.name === 'animesao-pro') ?? initializeApp(FB_CONFIG, 'animesao-pro');
    _db  = getDatabase(_app);
} catch (e) { console.warn('[UserSync] Firebase init:', e.message); }

// ── Helpers ──────────────────────────────────────────────────────────
const fbKey   = id  => String(id).replace(/[.#$\/\[\]]/g, '_');
const parse   = key => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } };
const _timers = {};
function debounce(key, fn, ms = 1800) {
    clearTimeout(_timers[key]);
    _timers[key] = setTimeout(fn, ms);
}

// ── Array merge: prefer the entry with the newer timestamp ───────────
function mergeArrays(local = [], cloud = [], idKey, timeKey) {
    const map = new Map();
    local.forEach(item  => map.set(String(item[idKey]), item));
    cloud.forEach(item  => {
        const cur = map.get(String(item[idKey]));
        if (!cur || (item[timeKey] || 0) > (cur[timeKey] || 0)) {
            map.set(String(item[idKey]), item);
        }
    });
    return Array.from(map.values());
}

// ── Silent localStorage write (won't re-trigger sync) ────────────────
const _origSet = localStorage.setItem.bind(localStorage);
function silentSet(key, value) {
    _restoring = true;
    _origSet(key, value);
    _restoring = false;
}

// ── Save functions ───────────────────────────────────────────────────
async function saveLibrary() {
    if (!_db || !_uid) return;
    try {
        const raw = parse('anime_library') || [];
        const map = {};
        raw.forEach(item => { if (item?.id) map[fbKey(item.id)] = item; });
        await set(ref(_db, `users/${_uid}/library`), map);
    } catch (e) { console.warn('[UserSync] saveLibrary:', e.message); }
}

async function saveHistory() {
    if (!_db || !_uid) return;
    try {
        const raw = parse('anime_history') || [];
        const map = {};
        raw.forEach(item => { if (item?.id) map[fbKey(item.id)] = item; });
        await set(ref(_db, `users/${_uid}/history`), map);
    } catch (e) { console.warn('[UserSync] saveHistory:', e.message); }
}

async function saveAlgorithm() {
    if (!_db || !_uid) return;
    try {
        const genres      = parse('anime_prefs') || {};
        const lastSession = Number(localStorage.getItem('last_session_time') || Date.now());
        await set(ref(_db, `users/${_uid}/algorithm`), { genres, lastSessionTime: lastSession, updatedAt: Date.now() });
    } catch (e) { console.warn('[UserSync] saveAlgorithm:', e.message); }
}

async function saveProfileExtended() {
    if (!_db || !_uid) return;
    try {
        const data = {
            username:       localStorage.getItem('profile_username') || '',
            bio:            localStorage.getItem('profile_bio')      || '',
            favoriteGenres: parse('profile_genres') || [],
            photoURL:       localStorage.getItem('profile_photo')    || '',
            updatedAt:      Date.now()
        };
        await set(ref(_db, `users/${_uid}/profileExtended`), data);
    } catch (e) { console.warn('[UserSync] saveProfileExtended:', e.message); }
}

async function saveStats() {
    if (!_db || !_uid) return;
    try {
        const library = parse('anime_library') || [];
        const history = parse('anime_history') || [];
        const stats = {
            totalLibrary: library.length,
            watched:      new Set(history.map(h => h.id)).size,
            completed:    library.filter(i => i.status === 'completed').length,
            pending:      library.filter(i => i.status === 'pending').length,
            favorites:    library.filter(i => i.favorite).length,
            updatedAt:    Date.now()
        };
        await set(ref(_db, `users/${_uid}/stats`), stats);
    } catch (e) { console.warn('[UserSync] saveStats:', e.message); }
}

// ── Queue a debounced save ───────────────────────────────────────────
function queueSave(type) {
    if (!_uid) return;
    debounce(type, () => {
        if (type === 'library')   { saveLibrary();   saveStats(); }
        if (type === 'history')   { saveHistory();   saveStats(); }
        if (type === 'algorithm') { saveAlgorithm(); }
        if (type === 'profile')   { saveProfileExtended(); }
    });
}

// ── Pull all cloud data and merge into localStorage + AppState ────────
async function syncDown(uid) {
    if (!_db) return;
    _uid = uid;

    try {
        // ── Library ────────────────────────────────────────────────
        const libSnap = await get(ref(_db, `users/${uid}/library`));
        if (libSnap.val()) {
            const cloudLib = Object.values(libSnap.val());
            const localLib = parse('anime_library') || [];
            const merged   = mergeArrays(localLib, cloudLib, 'id', 'addedAt');
            silentSet('anime_library', JSON.stringify(merged));
            if (window.AppState) window.AppState.library = merged;
        }

        // ── History / Progress ─────────────────────────────────────
        const histSnap = await get(ref(_db, `users/${uid}/history`));
        if (histSnap.val()) {
            const cloudHist = Object.values(histSnap.val());
            const localHist = parse('anime_history') || [];
            const merged    = mergeArrays(localHist, cloudHist, 'id', 'watchedAt');
            const sorted    = merged.sort((a, b) => (b.watchedAt || 0) - (a.watchedAt || 0)).slice(0, 100);
            silentSet('anime_history', JSON.stringify(sorted));
            if (window.AppState) window.AppState.history = sorted;
        }

        // ── Algorithm / AI prefs ───────────────────────────────────
        const algoSnap = await get(ref(_db, `users/${uid}/algorithm`));
        if (algoSnap.val()?.genres) {
            const cloud     = algoSnap.val();
            const localTime = Number(localStorage.getItem('last_session_time') || 0);
            if ((cloud.lastSessionTime || 0) > localTime) {
                silentSet('anime_prefs', JSON.stringify(cloud.genres));
                silentSet('last_session_time', String(cloud.lastSessionTime));
                if (window.AppState) window.AppState.prefs = cloud.genres;
            }
        }

        // ── Extended profile ───────────────────────────────────────
        const profSnap = await get(ref(_db, `users/${uid}/profileExtended`));
        if (profSnap.val()) {
            const p = profSnap.val();
            if (p.username)       silentSet('profile_username', p.username);
            if (p.bio)            silentSet('profile_bio',      p.bio);
            if (p.favoriteGenres) silentSet('profile_genres',   JSON.stringify(p.favoriteGenres));
            if (p.photoURL)       silentSet('profile_photo',    p.photoURL);
        }

        console.log('[UserSync] Sync down complete ✓');
        window.showToast?.('☁️ Datos sincronizados');

        // Refresh UI panels if they are open
        window.Library?.render?.();
        window.Settings?.updateProfileStats?.();
        window.ProfileEditor?.applyToCard?.();

    } catch (e) {
        console.warn('[UserSync] syncDown error:', e.message);
    }
}

// ── Save everything immediately (e.g. before logout) ─────────────────
async function saveAll() {
    await Promise.all([
        saveLibrary(),
        saveHistory(),
        saveAlgorithm(),
        saveProfileExtended(),
        saveStats()
    ]);
}

// ── Monkey-patch localStorage.setItem ────────────────────────────────
// Intercepts writes from script.js without touching its source code.
localStorage.setItem = function (key, value) {
    _origSet(key, value);
    if (_restoring) return;
    if (key === 'anime_library')  queueSave('library');
    if (key === 'anime_history')  queueSave('history');
    if (key === 'anime_prefs')    queueSave('algorithm');
    if (['profile_username', 'profile_bio', 'profile_genres', 'profile_photo'].includes(key))
        queueSave('profile');
};

// ── Public API ────────────────────────────────────────────────────────
window.UserSync = {
    onLogin(uid)  { _uid = uid; syncDown(uid); },
    onLogout()    { _uid = null; },
    saveAll,
    queueSave
};

console.log('[UserSync] Cloud sync module ready ✓');
