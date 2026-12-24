// Cinema backend: one JSON API for the TV app. Merges Trakt + TMDB + OMDb discovery with the
// *arr stack (Sonarr, Radarr, Prowlarr-synced indexers, Bazarr) and Deluge. All API keys stay here.
// User-facing strings are sent as keys/codes; the TV app translates them (en-US / pt-BR).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

// Optional env file next to the app (KEY=value lines); real environment variables win.
for (const f of [process.env.CINEMA_ENV_FILE, path.join(__dirname, '..', '.env'), path.join(__dirname, '..', 'secrets.env')]) {
  if (!f || !fs.existsSync(f)) continue;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const config = require('./config');
const trailers = require('./trailers').create(config.DATA_DIR);
const VERSION = require('../package.json').version;
const PORT = Number(process.env.PORT || 3817);
const C = () => config.get();
const IMG = 'https://image.tmdb.org/t/p/';
const log = (...a) => console.log(new Date().toISOString(), ...a);

// ── helpers ─────────────────────────────────────────────────────────────────
class HttpError extends Error { constructor(status, msg, code) { super(msg); this.status = status; this.code = code; } }

async function getJSON(url, opts = {}) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeout || 15000) });
  const text = await r.text();
  if (!r.ok) {
    const detail = /^\s*</.test(text) ? '' : ': ' + text.slice(0, 160);
    throw new HttpError(502, `${new URL(url).host} ${r.status}${detail}`);
  }
  return text ? JSON.parse(text) : null;
}

// Data from external services is kept on disk for a day and served stale while it refreshes;
// only the live library state (Sonarr/Radarr) is memory-only.
const store = require('./cache').create(config.DATA_DIR);
const DAY = 24 * 3600e3;
const cached = (key, ttlMs, fn, opts) => store.get(key, ttlMs, fn, opts);
function clearCaches(all) { store.clear(all); }

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const n = i++; try { out[n] = await fn(items[n]); } catch { out[n] = null; } }
  }));
  return out;
}

function need(v, what) { if (!v) throw new HttpError(503, `${what} is not configured (Settings)`, 'not_configured'); return v; }
const lang = () => C().prefs.metadataLanguage || 'en-US';
const lang2 = () => lang().slice(0, 2);
const region = () => (C().prefs.region || 'US').toUpperCase();
const has = (svc) => !!(C()[svc].url && (C()[svc].apiKey || C()[svc].password));

// ── external APIs ───────────────────────────────────────────────────────────
const tmdb = (p, q = {}) => {
  const u = new URL('https://api.themoviedb.org/3' + p);
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return getJSON(u, { headers: { Authorization: 'Bearer ' + need(C().tmdb.token, 'TMDB'), Accept: 'application/json' } });
};
const trakt = (p) => getJSON('https://api.trakt.tv' + p, {
  headers: { 'Content-Type': 'application/json', 'User-Agent': `Cinema/${VERSION}`, 'trakt-api-version': '2', 'trakt-api-key': need(C().trakt.clientId, 'Trakt') },
});
const arr = (svc, p, opts = {}) => {
  const s = C()[svc];
  need(s.url, svc);
  return getJSON(s.url + p, { ...opts, headers: { 'X-Api-Key': need(s.apiKey, svc), 'Content-Type': 'application/json', ...(opts.headers || {}) } });
};

// TMDB details in the metadata language, English fallback for empty overview/title.
async function tmdbDetails(type, id) {
  const kind = type === 'show' ? 'tv' : 'movie';
  return cached(`tmdb:${lang()}:${kind}:${id}`, DAY, () => fetchDetails(type, id));
}
async function fetchDetails(type, id) {
  const kind = type === 'show' ? 'tv' : 'movie';
  {
    const d = await tmdb(`/${kind}/${id}`, { language: lang(),
      append_to_response: `external_ids,videos,credits,images,recommendations,${kind === 'tv' ? 'content_ratings' : 'release_dates'}`,
      include_image_language: `${lang2()},en,null`, include_video_language: `${lang2()},en,null` });
    if (!d.overview && lang() !== 'en-US') {
      const en = await tmdb(`/${kind}/${id}`, { language: 'en-US' });
      d.overview = en.overview; if (!d.title && !d.name) { d.title = en.title; d.name = en.name; }
    }
    return d;
  }
}

async function omdbRatings(imdbId) {
  if (!imdbId || !C().omdb.apiKey) return null;
  return cached(`omdb:${imdbId}`, 7 * 24 * 3600e3, async () => {
    const d = await getJSON(`https://www.omdbapi.com/?i=${imdbId}&apikey=${C().omdb.apiKey}`);
    if (d.Response !== 'True') return null;
    const rt = (d.Ratings || []).find((r) => r.Source === 'Rotten Tomatoes');
    return { imdb: d.imdbRating !== 'N/A' ? d.imdbRating : null, imdbVotes: d.imdbVotes, rottenTomatoes: rt ? rt.Value : null, metascore: d.Metascore !== 'N/A' ? d.Metascore : null };
  });
}

// ── library state (Sonarr/Radarr), refreshed every minute ───────────────────
// Download state of a Sonarr/Radarr queue record, as the TV shows it.
function queueState(r) {
  const t = r.trackedDownloadState || '', st = String(r.status || '').toLowerCase();
  if (/importBlocked|failedPending/.test(t) || r.trackedDownloadStatus === 'error') return 'blocked';
  if (/importPending|importing/.test(t)) return 'importing';
  if (st === 'paused') return 'paused';
  if (st === 'queued' || st === 'delay') return 'queued';
  return 'downloading';
}
const STATE_RANK = { downloading: 5, queued: 4, paused: 3, importing: 2, blocked: 1 };
// Aggregate queue records per key: progress over unique downloads (a season pack counts once).
function aggregate(records, keyOf) {
  const out = new Map();
  for (const r of records) {
    const k = keyOf(r); if (k == null) continue;
    if (!out.has(k)) out.set(k, { dls: new Map(), eps: 0, state: null, timeleft: null });
    const a = out.get(k), st = queueState(r);
    a.eps++;
    if (!a.state || STATE_RANK[st] > STATE_RANK[a.state]) a.state = st;
    if (st === 'downloading' && r.timeleft && (!a.timeleft || r.timeleft > a.timeleft)) a.timeleft = r.timeleft;
    a.dls.set(r.downloadId || r.id, { size: r.size || 0, left: r.sizeleft || 0 });
  }
  for (const [k, a] of out) {
    let size = 0, left = 0;
    for (const d of a.dls.values()) { size += d.size; left += d.left; }
    out.set(k, { progress: size ? Math.min(100, Math.max(0, Math.round(100 * (size - left) / size))) : 0, state: a.state, eps: a.eps, timeleft: a.timeleft });
  }
  return out;
}

async function library() {
  return cached('library', 15e3, async () => {   // live: memory only, 15 s (download progress)
    const [series, movies, sq, rq] = await Promise.all([
      has('sonarr') ? arr('sonarr', '/api/v3/series') : [],
      has('radarr') ? arr('radarr', '/api/v3/movie') : [],
      has('sonarr') ? arr('sonarr', '/api/v3/queue?pageSize=500&includeEpisode=true') : { records: [] },
      has('radarr') ? arr('radarr', '/api/v3/queue?pageSize=500') : { records: [] },
    ]);
    const seasonOf = (r) => (r.seasonNumber != null ? r.seasonNumber : r.episode ? r.episode.seasonNumber : null);
    return {
      byTvdb: new Map(series.map((s) => [s.tvdbId, s])),
      byTmdbShow: new Map(series.filter((s) => s.tmdbId).map((s) => [s.tmdbId, s])),
      byTmdbMovie: new Map(movies.map((m) => [m.tmdbId, m])),
      seriesById: new Map(series.map((s) => [s.id, s])),
      moviesById: new Map(movies.map((m) => [m.id, m])),
      dlSeries: aggregate(sq.records, (r) => r.seriesId),
      dlSeasons: aggregate(sq.records, (r) => (r.seriesId && seasonOf(r) != null ? `${r.seriesId}:${seasonOf(r)}` : null)),
      dlMovies: aggregate(rq.records, (r) => r.movieId),
    };
  }, { persist: false });
}

function statusOf(lib, type, ids) {
  if (type === 'show') {
    const s = (ids.tvdb && lib.byTvdb.get(ids.tvdb)) || (ids.tmdb && lib.byTmdbShow.get(ids.tmdb));
    if (!s) return { status: 'missing' };
    const st = s.statistics || {};
    const counts = { arrId: s.id, have: st.episodeFileCount || 0, total: st.episodeCount || 0 };
    if (lib.dlSeries.has(s.id)) return { status: 'downloading', ...counts, dl: lib.dlSeries.get(s.id) };
    return { status: st.episodeFileCount > 0 ? 'library' : 'wanted', ...counts };
  }
  const m = ids.tmdb && lib.byTmdbMovie.get(ids.tmdb);
  if (!m) return { status: 'missing' };
  if (lib.dlMovies.has(m.id)) return { status: 'downloading', arrId: m.id, dl: lib.dlMovies.get(m.id) };
  // Deleted from disk and unmonitored: Radarr no longer wants it, so it can be requested again.
  return { status: m.hasFile ? 'library' : m.monitored ? 'wanted' : 'missing', arrId: m.id };
}

// Everything downloading right now, keyed the way the TV tags its cards.
async function progress() {
  const lib = await library();
  const out = {};
  for (const [id, dl] of lib.dlMovies) { const m = lib.moviesById.get(id); if (m && m.tmdbId) out[`movie:${m.tmdbId}`] = dl; }
  for (const [id, dl] of lib.dlSeries) { const s = lib.seriesById.get(id); if (s && s.tmdbId) out[`show:${s.tmdbId}`] = dl; }
  for (const [k, dl] of lib.dlSeasons) {
    const [id, n] = k.split(':'); const s = lib.seriesById.get(Number(id));
    if (s && s.tmdbId) out[`season:${s.tmdbId}:${n}`] = dl;
  }
  return { items: out };
}

// ── cards ───────────────────────────────────────────────────────────────────
function pickLogo(d) {
  const logos = (d.images && d.images.logos) || [];
  const l = logos.find((x) => x.iso_639_1 === lang2()) || logos.find((x) => x.iso_639_1 === 'en') || logos.find((x) => !x.iso_639_1);
  return l ? IMG + 'w500' + l.file_path.replace(/\.svg$/, '.png') : null;
}

async function cardFromTmdb(type, tmdbId, extra = {}) {
  const d = await tmdbDetails(type, tmdbId);
  const ext = d.external_ids || {};
  return {
    type, tmdb: d.id, tvdb: ext.tvdb_id || extra.tvdb || null, imdb: ext.imdb_id || d.imdb_id || extra.imdb || null,
    title: d.title || d.name, year: (d.release_date || d.first_air_date || '').slice(0, 4),
    poster: d.poster_path ? IMG + 'w342' + d.poster_path : null,
    backdrop: d.backdrop_path ? IMG + 'w1280' + d.backdrop_path : null,
    thumb: d.backdrop_path ? IMG + 'w780' + d.backdrop_path : null,
    logo: pickLogo(d),
    overview: d.overview, rating: d.vote_average ? Math.round(d.vote_average * 10) / 10 : null,
    ...extra.meta,
  };
}

async function withStatus(cards) {
  const lib = await library().catch(() => null);
  return cards.filter(Boolean).map((c) => (lib ? { ...c, ...statusOf(lib, c.type, c) } : c));
}

// Rows: { id, titleKey | title, kind?, items }. "watchers" lets the TV render "1.2k watching".
async function traktRow(id, titleKey, p, type, withWatchers, ttl) {
  const list = await cached(`trakt:${p}`, ttl || DAY, () => trakt(p));
  const cards = await mapLimit(list.slice(0, 20), 6, (x) => {
    const o = x.show || x.movie || x; const t = o.ids && o.ids.tmdb;
    if (!t) return null;
    return cardFromTmdb(type, t, { tvdb: o.ids.tvdb, imdb: o.ids.imdb, meta: withWatchers ? { watchers: x.watchers } : {} });
  });
  return { id, titleKey, items: cards.filter(Boolean) };
}

const settle = (promises) => Promise.all(promises.map((p) => p.catch((e) => ({ error: e.message }))));
function finishRows(rows, top10Key) {
  const good = rows.filter((r) => r && r.items && r.items.length);
  const trending = good.find((r) => r.id.startsWith('trending'));
  if (trending && top10Key) good.splice(good.indexOf(trending) + 1, 0, { id: 'top10', titleKey: top10Key, kind: 'top10', items: trending.items.slice(0, 10) });
  return { rows: good, errors: rows.filter((r) => r && r.error).map((r) => r.error) };
}

// ── home / browse ───────────────────────────────────────────────────────────
async function withStatusRows(snap) {
  const lib = await library().catch(() => null);
  if (!lib) return snap;
  return { ...snap, rows: snap.rows.map((r) => ({ ...r, items: r.items.map((c) => ({ ...c, ...statusOf(lib, c.type, c) })) })) };
}

// Home changes through the day and from one day to the next:
// - "Watching right now" (Trakt live watchers, movies + shows) refreshes every 30 minutes;
// - every day a different set of genre rows, a "hidden gems" row and the order of the discovery rows;
// - the library's newest additions (5-minute cache, like the browse screens).
const dayNo = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60e3) / DAY);
function seeded(seed) { let x = seed % 2147483647 || 1; return () => (x = (x * 16807) % 2147483647) / 2147483647; }
function shuffled(arr, rnd) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

async function watchingNow() {
  return cached(`watching:${lang()}`, 30 * 60e3, async () => {
    const [shows, movies] = await Promise.all([
      cached('trakt:/shows/trending?limit=20#now', 30 * 60e3, () => trakt('/shows/trending?limit=20')),
      cached('trakt:/movies/trending?limit=20#now', 30 * 60e3, () => trakt('/movies/trending?limit=20'))]);
    const all = shows.map((x) => ({ x, type: 'show', o: x.show })).concat(movies.map((x) => ({ x, type: 'movie', o: x.movie })))
      .filter((e) => e.o && e.o.ids && e.o.ids.tmdb).sort((a, b) => (b.x.watchers || 0) - (a.x.watchers || 0)).slice(0, 20);
    const cards = await mapLimit(all, 6, (e) => cardFromTmdb(e.type, e.o.ids.tmdb, { tvdb: e.o.ids.tvdb, imdb: e.o.ids.imdb, meta: { watchers: e.x.watchers } }));
    return { id: 'watching-now', titleKey: 'row.watchingNow', items: cards.filter(Boolean) };
  });
}

async function hiddenGems(day) {
  const type = day % 2 ? 'show' : 'movie', kind = type === 'show' ? 'tv' : 'movie', page = 1 + (day % 5);
  const r = await cached(`gems:${lang()}:${kind}:${page}`, 7 * DAY, () => tmdb(`/discover/${kind}`, {
    language: lang(), sort_by: 'vote_average.desc', 'vote_count.gte': '800', 'vote_count.lte': '6000', 'vote_average.gte': '7.4',
    include_adult: 'false', page: String(page) }));
  const pick = shuffled((r.results || []).filter((x) => x.backdrop_path), seeded(day * 31 + 7)).slice(0, 15);
  const cards = await mapLimit(pick, 6, (x) => cardFromTmdb(type, x.id));
  return { id: `gems-${type}`, titleKey: type === 'show' ? 'row.gemsShows' : 'row.gemsMovies', items: cards.filter(Boolean) };
}

async function home() {
  const day = dayNo();
  const [snap, now, recentM, recentS] = await Promise.all([
    cached(`home2:${lang()}:${day}`, DAY, () => buildHome(day)),
    C().trakt.clientId ? watchingNow().catch(() => null) : null,
    cached(`recent:${lang()}:movie`, 5 * 60e3, () => recentlyAdded('movie')).catch(() => null),
    cached(`recent:${lang()}:show`, 5 * 60e3, () => recentlyAdded('show')).catch(() => null)]);
  const ok = (r) => r && r.items && r.items.length;
  // "watching now" replaces the trending-shows row (same titles); its top 10 stays right after it
  const rows = snap.rows.filter((r) => !(ok(now) && r.id === 'trending-shows'));
  if (ok(now)) rows.unshift(now);
  // the newest library additions after the top 10
  const at = rows.findIndex((r) => r.id === 'top10');
  const mine = [recentM && { ...recentM, titleKey: 'row.newMovies' }, recentS && { ...recentS, titleKey: 'row.newShows' }].filter(ok);
  rows.splice(at === -1 ? Math.min(rows.length, 2) : at + 1, 0, ...mine);
  return withStatusRows({ ...snap, rows });
}
async function buildHome(day) {
  const rnd = seeded(day * 7919 + 13);
  const discovery = await settle([
    traktRow('trending-shows', 'row.trendingShows', '/shows/trending?limit=20', 'show', true),
    traktRow('trending-movies', 'row.trendingMovies', '/movies/trending?limit=20', 'movie', true),
    traktRow('watched-shows', 'row.watchedShows', '/shows/watched/weekly?limit=20', 'show'),
    traktRow('watched-movies', 'row.watchedMovies', '/movies/watched/weekly?limit=20', 'movie'),
    traktRow('anticipated-shows', 'row.anticipatedShows', '/shows/anticipated?limit=20', 'show'),
    traktRow('anticipated-movies', 'row.anticipatedMovies', '/movies/anticipated?limit=20', 'movie'),
    traktRow('popular-movies', 'row.popularMovies', '/movies/popular?limit=20', 'movie'),
    hiddenGems(day),
  ]);
  // three genre rows of the day, movies and shows mixed
  const genres = shuffled(GENRES.movie.map((id) => ['movie', id]).concat(GENRES.show.map((id) => ['show', id])), rnd).slice(0, 3);
  const genreRows = await settle(genres.map(([type, id]) => genreRow(type, id).then((r) => ({ ...r, id: `${r.id}-${type}`, of: type }))));
  // the two trending rows lead (top 10 follows the first); the rest rotate daily
  const lead = discovery.slice(0, 2), rest = shuffled(discovery.slice(2).concat(genreRows), rnd);
  return finishRows(lead.concat(rest), 'row.top10Shows');
}

const GENRES = { show: [80, 18, 35, 10765, 9648, 16, 99], movie: [28, 53, 35, 878, 27, 18, 16, 10749] };

async function genreNames(kind) {
  return cached(`genres2:${lang()}:${kind}`, 7 * 24 * 3600e3, async () => {
    const r = await tmdb(`/genre/${kind}/list`, { language: lang() });
    return (r.genres || []).map((g) => [g.id, g.name]);   // JSON-safe for the disk cache
  }).then((pairs) => new Map(Array.isArray(pairs) ? pairs : []));
}

async function genreRow(type, id) {
  const kind = type === 'show' ? 'tv' : 'movie';
  const [names, r] = await Promise.all([genreNames(kind), cached(`discover:${lang()}:${kind}:${id}`, DAY, () => tmdb(`/discover/${kind}`, {
    language: lang(), with_genres: String(id), sort_by: 'popularity.desc', 'vote_count.gte': '300', include_adult: 'false' }))]);
  const cards = await mapLimit((r.results || []).filter((x) => x.backdrop_path).slice(0, 15), 6, (x) => cardFromTmdb(type, x.id));
  return { id: `genre-${id}`, title: names.get(id) || String(id), items: cards.filter(Boolean) };
}

async function recentlyAdded(type) {
  if (type === 'show') {
    if (!has('sonarr')) return null;
    const series = (await arr('sonarr', '/api/v3/series')).filter((s) => s.tmdbId && s.statistics && s.statistics.episodeFileCount > 0);
    const hist = await arr('sonarr', '/api/v3/history?pageSize=200&sortKey=date&sortDirection=descending&eventType=3').catch(() => ({ records: [] }));
    const order = [], seen = new Set();
    for (const h of hist.records) if (!seen.has(h.seriesId)) { seen.add(h.seriesId); order.push(h.seriesId); }
    const byId = new Map(series.map((s) => [s.id, s]));
    const ids = order.filter((id) => byId.has(id)).concat(series.map((s) => s.id).filter((id) => !seen.has(id)));
    const cards = await mapLimit(ids.slice(0, 20).map((id) => byId.get(id)), 6, (s) => cardFromTmdb('show', s.tmdbId));
    return { id: 'recent-shows', titleKey: 'row.recentShows', items: cards.filter(Boolean) };
  }
  if (!has('radarr')) return null;
  const have = (await arr('radarr', '/api/v3/movie')).filter((m) => m.hasFile && m.tmdbId)
    .sort((a, b) => String((b.movieFile && b.movieFile.dateAdded) || b.added).localeCompare(String((a.movieFile && a.movieFile.dateAdded) || a.added)));
  const cards = await mapLimit(have.slice(0, 20), 6, (m) => cardFromTmdb('movie', m.tmdbId));
  return { id: 'recent-movies', titleKey: 'row.recentMovies', items: cards.filter(Boolean) };
}

// "Because you watched X": TMDB recommendations for a title the profile watched (chosen on the TV).
async function because(req, type, tmdbId) {
  const d = await tmdbDetails(type, tmdbId);
  const recs = ((d.recommendations && d.recommendations.results) || []).filter((r) => r.backdrop_path).slice(0, 15);
  let cards = await withStatus(await mapLimit(recs, 6, (r) => cardFromTmdb(r.media_type === 'tv' ? 'show' : r.media_type === 'movie' ? 'movie' : type, r.id).catch(() => null)));
  if (req.kids) cards = await kidsFilter(req, cards);
  return { id: `because-${type}-${tmdbId}`, seed: d.title || d.name, items: cards };
}

// ── categories: the genres of the titles in the library ─────────────────────
// Sonarr/Radarr genres (English names) become keys ("science-fiction"); the TV translates them.
// "Discover" maps a genre to TMDB's own genre ids when TMDB has one for that kind (TMDB's TV list
// merges some, e.g. Action & Adventure, and has no Horror or Romance).
const genreKey = (name) => String(name).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const TMDB_GENRE = {
  movie: { action: 28, adventure: 12, animation: 16, comedy: 35, crime: 80, documentary: 99, drama: 18, family: 10751, fantasy: 14,
    history: 36, horror: 27, music: 10402, musical: 10402, mystery: 9648, romance: 10749, 'science-fiction': 878, 'tv-movie': 10770,
    thriller: 53, suspense: 53, war: 10752, western: 37, anime: 16, children: 10751 },
  show: { action: 10759, adventure: 10759, animation: 16, anime: 16, comedy: 35, crime: 80, documentary: 99, drama: 18, family: 10751,
    children: 10762, kids: 10762, mystery: 9648, reality: 10764, 'science-fiction': 10765, fantasy: 10765, soap: 10766,
    'talk-show': 10767, news: 10763, war: 10768, politics: 10768, western: 37 },
};
// TMDB genre ids as Sonarr/Radarr-style names, for titles that are only in Jellyfin.
const TMDB_NAMES = { 28: ['Action'], 12: ['Adventure'], 16: ['Animation'], 35: ['Comedy'], 80: ['Crime'], 99: ['Documentary'], 18: ['Drama'],
  10751: ['Family'], 14: ['Fantasy'], 36: ['History'], 27: ['Horror'], 10402: ['Music'], 9648: ['Mystery'], 10749: ['Romance'],
  878: ['Science Fiction'], 10770: ['TV Movie'], 53: ['Thriller'], 10752: ['War'], 37: ['Western'], 10759: ['Action', 'Adventure'],
  10762: ['Children'], 10763: ['News'], 10764: ['Reality'], 10765: ['Science Fiction', 'Fantasy'], 10766: ['Soap'], 10767: ['Talk Show'], 10768: ['War'] };
const PAGE = 30;
function libTitles(lib, type) {
  if (type === 'show') return [...lib.seriesById.values()].filter((s) => s.tmdbId && s.statistics && s.statistics.episodeFileCount > 0)
    .map((s) => ({ tmdb: s.tmdbId, tvdb: s.tvdbId, added: s.added || '', rating: (s.ratings && s.ratings.value) || 0, genres: s.genres || [] }));
  return [...lib.moviesById.values()].filter((m) => m.tmdbId && m.hasFile)
    .map((m) => { const r = m.ratings || {}; return { tmdb: m.tmdbId, added: (m.movieFile && m.movieFile.dateAdded) || m.added || '',
      rating: (r.imdb && r.imdb.value) || (r.tmdb && r.tmdb.value) || 0, genres: m.genres || [] }; });
}
const byRecent = (a, b) => String(b.added).localeCompare(String(a.added));
async function categories() {
  return cached(`categories:${lang()}`, 10 * 60e3, async () => {
    const lib = await library();
    return groupGenres((type) => libTitles(lib, type), true);
  }, { persist: false });
}
// titlesOf(type) -> [{ tmdb, added, genres }]; discover: offer "Discover more" where TMDB has the genre.
async function groupGenres(titlesOf, discover) {
  const out = {};
  for (const type of ['movie', 'show']) {
    const groups = new Map();
    for (const t of titlesOf(type).sort(byRecent)) for (const g of t.genres) {
      const key = genreKey(g); if (!key) continue;
      if (!groups.has(key)) groups.set(key, { key, name: g, items: [] });
      groups.get(key).items.push(t);
    }
    const list = [...groups.values()].sort((a, b) => b.items.length - a.items.length);
    const used = new Set();   // each tile gets a different title's picture where the genre allows
    for (const g of list) { g.cover = (g.items.find((t) => !used.has(t.tmdb)) || g.items[0]).tmdb; used.add(g.cover); }
    out[type] = await mapLimit(list, 6, async (g) => {
      const c = await cardFromTmdb(type, g.cover).catch(() => null);
      return { key: g.key, name: g.name, count: g.items.length, image: c && (c.thumb || c.backdrop), discover: discover && !!TMDB_GENRE[type][g.key] };
    });
    out[type] = out[type].filter(Boolean);
  }
  return out;
}
// One genre: the library's titles (sort 'recent' or 'top' = best rated), or TMDB's ('discover'), PAGE at a time.
async function category(type, key, sort, page) {
  page = Math.max(1, Number(page) || 1);
  if (sort === 'discover') {
    const id = TMDB_GENRE[type][key]; if (!id) throw new HttpError(404, 'No TMDB genre for this category', 'no_genre');
    const kind = type === 'show' ? 'tv' : 'movie';
    const r = await cached(`discover:${lang()}:${kind}:${id}:p${page}`, DAY, () => tmdb(`/discover/${kind}`, {
      language: lang(), with_genres: String(id), sort_by: 'popularity.desc', 'vote_count.gte': '100', include_adult: 'false', page: String(page),
      ...(kind === 'tv' && id !== 10767 && id !== 10763 ? { without_genres: '10767,10763' } : {}) }));
    const cards = await mapLimit((r.results || []).filter((x) => x.backdrop_path), 6, (x) => cardFromTmdb(type, x.id));
    return { items: await withStatus(cards), page, more: page < Math.min(r.total_pages || 1, 50) };
  }
  return genrePage(libTitles(await library(), type), type, key, sort, page);
}
async function genrePage(titles, type, key, sort, page) {
  const all = titles.filter((t) => t.genres.some((g) => genreKey(g) === key));
  all.sort(sort === 'top' ? (a, b) => b.rating - a.rating || byRecent(a, b) : byRecent);
  const slice = all.slice((page - 1) * PAGE, page * PAGE);
  const cards = await mapLimit(slice, 6, (t) => cardFromTmdb(type, t.tmdb, { tvdb: t.tvdb }));
  return { items: await withStatus(cards), page, more: page * PAGE < all.length, total: all.length };
}

async function buildBrowse(type) {
  const t = type === 'show';
  const base = await settle([
    traktRow(t ? 'trending-shows' : 'trending-movies', 'row.trendingNow', t ? '/shows/trending?limit=20' : '/movies/trending?limit=20', type, true),
    traktRow(t ? 'watched-shows' : 'watched-movies', 'row.mostWatchedWeek', t ? '/shows/watched/weekly?limit=20' : '/movies/watched/weekly?limit=20', type),
    traktRow(t ? 'anticipated-shows' : 'anticipated-movies', 'row.mostAnticipated', t ? '/shows/anticipated?limit=20' : '/movies/anticipated?limit=20', type),
    ...(t ? [] : [traktRow('popular-movies', 'row.allTimePopular', '/movies/popular?limit=20', 'movie')]),
  ]);
  const genres = await settle(GENRES[type].map((id) => genreRow(type, id)));
  const all = base.concat(genres);
  return { rows: all.filter((r) => r && r.items && r.items.length), errors: all.filter((r) => r && r.error).map((r) => r.error) };
}

async function browse(type) {
  const [snap, recent] = await Promise.all([cached(`browse:${lang()}:${type}`, DAY, () => buildBrowse(type)),
    // local library row: refreshed every 5 minutes in the background (served instantly meanwhile)
    cached(`recent:${lang()}:${type}`, 5 * 60e3, () => recentlyAdded(type)).catch(() => null)]);
  const out = finishRows([recent].concat(snap.rows), type === 'show' ? 'row.top10Shows' : 'row.top10Movies');
  return withStatusRows({ rows: out.rows, errors: snap.errors });
}

// ── daily pre-fetch: page snapshots + every title on them (details, ratings) ─
let lastWarm = null, warming = null;
function warm(force) {
  if (warming || !C().tmdb.token) return warming;
  const t0 = Date.now();
  warming = (async () => {
    const snaps = await Promise.all([
      cached(`home:${lang()}`, DAY, buildHome, { force }),
      cached(`browse:${lang()}:show`, DAY, () => buildBrowse('show'), { force }),
      cached(`browse:${lang()}:movie`, DAY, () => buildBrowse('movie'), { force }),
    ]);
    await Promise.all(['show', 'movie'].map((t) => cached(`recent:${lang()}:${t}`, 5 * 60e3, () => recentlyAdded(t), { force }).catch(() => null)));
    const titles = new Map();
    snaps.forEach((s) => s.rows.forEach((r) => r.items.forEach((c) => titles.set(c.type + c.tmdb, c))));
    await mapLimit([...titles.values()], 4, async (c) => {
      if (force) await cached(`tmdb:${lang()}:${c.type === 'show' ? 'tv' : 'movie'}:${c.tmdb}`, DAY, () => fetchDetails(c.type, c.tmdb), { force: true });
      if (c.imdb) await omdbRatings(c.imdb);
    });
    const kids = { items: [...kidsCatalogs.values()].flatMap((c) => c.items) };
    const recents = await Promise.all(['show', 'movie'].map((t) => cached(`recent:${lang()}:${t}`, 5 * 60e3, () => recentlyAdded(t)).catch(() => null)));
    const imgs = await warmImages(snaps.concat(recents.filter(Boolean), [kids.items.map((x) => x.card)])).catch((e) => ({ error: e.message }));
    lastWarm = { at: new Date().toISOString(), titles: titles.size, images: imgs, seconds: Math.round((Date.now() - t0) / 1000), forced: !!force };
    log('pre-fetch done', lastWarm);
  })().catch((e) => log('pre-fetch failed', e.message)).finally(() => { warming = null; });
  return warming;
}
function scheduleDaily(hour, fn) {
  const next = new Date(); next.setHours(hour, 0, 0, 0);
  if (next <= new Date()) next.setDate(next.getDate() + 1);
  setTimeout(() => { fn(); setInterval(fn, DAY); }, next - new Date());
}

async function search(q) {
  if (!q || q.trim().length < 2) return { items: [] };
  const r = await cached(`search:${lang()}:${q.toLowerCase()}`, DAY, () => tmdb('/search/multi', { query: q, language: lang(), include_adult: 'false' }));
  const hits = r.results.filter((x) => x.media_type === 'tv' || x.media_type === 'movie').slice(0, 20);
  const cards = await mapLimit(hits, 6, (x) => cardFromTmdb(x.media_type === 'tv' ? 'show' : 'movie', x.id));
  return { items: await withStatus(cards) };
}

// ── title page ──────────────────────────────────────────────────────────────
function certificationOf(type, d) {
  if (type === 'show') {
    const c = ((d.content_ratings && d.content_ratings.results) || []).find((r) => r.iso_3166_1 === region());
    return c ? c.rating || null : null;
  }
  const c = ((d.release_dates && d.release_dates.results) || []).find((r) => r.iso_3166_1 === region());
  return c ? (c.release_dates || []).map((x) => x.certification).find(Boolean) || null : null;
}
async function item(type, tmdbId) {
  const d = await tmdbDetails(type, tmdbId);
  const card = (await withStatus([await cardFromTmdb(type, tmdbId)]))[0];
  const vids = (d.videos && d.videos.results || []).filter((v) => v.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser'));
  const trailer = vids.find((v) => v.type === 'Trailer' && v.iso_639_1 === lang2()) || vids.find((v) => v.type === 'Trailer') || vids[0];
  const certification = certificationOf(type, d);
  const out = {
    ...card,
    tagline: d.tagline || null,
    genres: (d.genres || []).map((g) => g.name),
    runtime: d.runtime || (d.episode_run_time && d.episode_run_time[0]) || null,
    cast: ((d.credits && d.credits.cast) || []).slice(0, 8).map((c) => c.name),
    people: ((d.credits && d.credits.cast) || []).slice(0, 14).map((c) => ({ id: c.id, name: c.name, character: c.character,
      photo: c.profile_path ? IMG + 'w185' + c.profile_path : null })),
    creators: type === 'show' ? (d.created_by || []).map((c) => c.name)
      : ((d.credits && d.credits.crew) || []).filter((c) => c.job === 'Director').map((c) => c.name),
    network: type === 'show' ? ((d.networks || [])[0] || {}).name || null : ((d.production_companies || [])[0] || {}).name || null,
    certification,
    statusCode: d.status || null,   // "Returning Series", "Ended", "Released"… (translated on the TV)
    counts: type === 'show' ? { seasons: d.number_of_seasons, episodes: d.number_of_episodes } : null,
    nextEpisode: d.next_episode_to_air ? { date: d.next_episode_to_air.air_date, season: d.next_episode_to_air.season_number,
      episode: d.next_episode_to_air.episode_number, name: d.next_episode_to_air.name } : null,
    originalTitle: (d.original_name || d.original_title) !== (d.name || d.title) ? (d.original_name || d.original_title) : null,
    budget: d.budget || null, revenue: d.revenue || null,
    trailerYouTubeId: trailer ? trailer.key : null, trailerName: trailer ? trailer.name : null,
    recommendations: ((d.recommendations && d.recommendations.results) || []).filter((r) => r.backdrop_path).slice(0, 12).map((r) => ({
      type: r.media_type === 'tv' ? 'show' : 'movie', tmdb: r.id, title: r.title || r.name,
      year: (r.release_date || r.first_air_date || '').slice(0, 4), thumb: IMG + 'w780' + r.backdrop_path,
      backdrop: IMG + 'w1280' + r.backdrop_path, overview: r.overview, rating: r.vote_average ? Math.round(r.vote_average * 10) / 10 : null })),
    ratings: { tmdb: card.rating, ...(await omdbRatings(card.imdb).catch(() => null) || {}) },
    seasons: type === 'show' ? (d.seasons || []).filter((s) => s.season_number > 0)
      .map((s) => ({ number: s.season_number, episodes: s.episode_count, name: s.name,
        poster: s.poster_path ? IMG + 'w342' + s.poster_path : null, airYear: (s.air_date || '').slice(0, 4) || null })) : undefined,
  };
  if (type === 'show' && card.arrId) {
    const s = await arr('sonarr', `/api/v3/series/${card.arrId}`);
    const byNum = new Map((s.seasons || []).map((x) => [x.seasonNumber, x.statistics || {}]));
    const lib = await library().catch(() => null);
    out.seasons = out.seasons.map((x) => ({ ...x, have: (byNum.get(x.number) || {}).episodeFileCount || 0,
      dl: (lib && lib.dlSeasons.get(`${card.arrId}:${x.number}`)) || null }));
    out.subtitlesMissing = await bazarrMissing('series', card.arrId);
  } else if (type === 'movie' && card.arrId) {
    out.subtitlesMissing = await bazarrMissing('movies', card.arrId);
  }
  return out;
}

async function bazarrMissing(kind, arrId) {
  if (!has('bazarr')) return null;
  try {
    const p = kind === 'series' ? `/api/series?seriesid[]=${arrId}` : `/api/movies?radarrid[]=${arrId}`;
    const r = await getJSON(C().bazarr.url + p, { headers: { 'X-API-KEY': C().bazarr.apiKey }, timeout: 6000 });
    const x = (r.data || [])[0]; if (!x) return null;
    return kind === 'series' ? (x.episodeMissingCount || 0) : ((x.missing_subtitles || []).map((s) => s.name || s.code2));
  } catch { return null; }
}

// ── add / releases / grab ───────────────────────────────────────────────────
async function pickProfile(svc) {
  const preferred = C()[svc].qualityProfile;
  const profiles = await arr(svc, '/api/v3/qualityprofile');
  return (profiles.find((p) => preferred && p.name === preferred) || profiles.find((p) => /1080/.test(p.name)) || profiles[0]).id;
}

async function add({ type, tmdb: tmdbId }) {
  const card = await cardFromTmdb(type, tmdbId);
  store.del('library');
  if (type === 'show') {
    if (!card.tvdb) throw new HttpError(422, 'This series has no TVDB id; Sonarr cannot add it', 'no_tvdb');
    const [found] = await arr('sonarr', `/api/v3/series/lookup?term=tvdb:${card.tvdb}`);
    if (!found) throw new HttpError(404, 'Sonarr could not find this series');
    if (found.id) return { ok: true, already: true, arrId: found.id };
    const [root] = await arr('sonarr', '/api/v3/rootfolder');
    const s = await arr('sonarr', '/api/v3/series', { method: 'POST', body: JSON.stringify({ ...found, qualityProfileId: await pickProfile('sonarr'),
      rootFolderPath: root.path, monitored: true, seasonFolder: true, addOptions: { monitor: 'all', searchForMissingEpisodes: true } }) });
    log('added series', s.title); return { ok: true, arrId: s.id };
  }
  const [found] = await arr('radarr', `/api/v3/movie/lookup?term=tmdb:${tmdbId}`);
  if (!found) throw new HttpError(404, 'Radarr could not find this movie');
  if (found.id) {
    const cur = await arr('radarr', `/api/v3/movie/${found.id}`);
    if (cur.hasFile || cur.monitored) return { ok: true, already: true, arrId: found.id };
    // Its file was deleted and it was unmonitored: requesting it again monitors and searches it.
    await arr('radarr', '/api/v3/movie/editor', { method: 'PUT', body: JSON.stringify({ movieIds: [found.id], monitored: true }) });
    await arr('radarr', '/api/v3/command', { method: 'POST', body: JSON.stringify({ name: 'MoviesSearch', movieIds: [found.id] }) });
    log('re-requested movie', cur.title); return { ok: true, arrId: found.id };
  }
  const [root] = await arr('radarr', '/api/v3/rootfolder');
  const m = await arr('radarr', '/api/v3/movie', { method: 'POST', body: JSON.stringify({ ...found, qualityProfileId: await pickProfile('radarr'),
    rootFolderPath: root.path, monitored: true, minimumAvailability: 'released', addOptions: { searchForMovie: true } }) });
  log('added movie', m.title); return { ok: true, arrId: m.id };
}

// Interactive search: Sonarr/Radarr query every indexer Prowlarr syncs to them.
async function releases(type, tmdbId, seasonN, episodeId) {
  const card = (await withStatus([await cardFromTmdb(type, tmdbId)]))[0];
  if (!card.arrId) throw new HttpError(409, 'Add it to the library first', 'not_in_library');
  const svc = type === 'show' ? 'sonarr' : 'radarr';
  const p = type === 'show' ? (episodeId ? `/api/v3/release?episodeId=${Number(episodeId)}` : `/api/v3/release?seriesId=${card.arrId}&seasonNumber=${Number(seasonN) || 1}`)
                            : `/api/v3/release?movieId=${card.arrId}`;
  const list = await arr(svc, p, { timeout: 90000 });
  return {
    items: list.map((r) => ({
      guid: r.guid, indexerId: r.indexerId, indexer: r.indexer, title: r.title,
      size: r.size, seeders: r.seeders, leechers: r.leechers, quality: r.quality && r.quality.quality && r.quality.quality.name,
      age: r.ageHours != null ? r.ageHours : (r.age != null ? r.age * 24 : null),
      languages: (r.languages || []).map((l) => l.name), score: r.customFormatScore,
      approved: r.approved, rejections: r.rejections || [], fullSeason: !!r.fullSeason,
    })).sort((a, b) => (b.approved - a.approved) || ((b.seeders || 0) - (a.seeders || 0))).slice(0, 60),
  };
}

async function grab({ type, guid, indexerId }) {
  await arr(type === 'show' ? 'sonarr' : 'radarr', '/api/v3/release', { method: 'POST', body: JSON.stringify({ guid, indexerId }) });
  store.del('library');
  return { ok: true };
}

// ── Deluge Web JSON-RPC (cookie session) ────────────────────────────────────
let delugeCookie = null, rpcId = 0;
async function delugeRpc(method, params) {
  const r = await fetch(need(C().deluge.url, 'Deluge') + '/json', {
    method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json', ...(delugeCookie ? { Cookie: delugeCookie } : {}) },
    body: JSON.stringify({ method, params, id: ++rpcId }),
  });
  const c = r.headers.get('set-cookie'); if (c) delugeCookie = c.split(';')[0];
  return r.json();
}
async function deluge(method, params = []) {
  let j = await delugeRpc(method, params);
  if (j.error && /not authenticated/i.test(j.error.message || '')) {
    delugeCookie = null;
    const login = await delugeRpc('auth.login', [need(C().deluge.password, 'Deluge password')]);
    if (!login.result) throw new HttpError(502, 'Deluge rejected the password', 'bad_password');
    j = await delugeRpc(method, params);
  }
  if (j.error) throw new HttpError(502, 'Deluge: ' + j.error.message);
  return j.result;
}
async function delugeEnsureConnected() {
  if (await deluge('web.connected')) return;
  const hosts = await deluge('web.get_hosts');
  if (hosts && hosts[0]) await deluge('web.connect', [hosts[0][0]]);
}

async function downloads() {
  const out = { torrents: [], queue: [], errors: [] };
  if (C().deluge.url) {
    try {
      await delugeEnsureConnected();
      const ui = await deluge('web.update_ui', [['name', 'progress', 'state', 'download_payload_rate', 'upload_payload_rate', 'eta', 'total_size', 'label', 'num_seeds', 'time_added'], {}]);
      out.torrents = Object.entries(ui.torrents || {}).map(([hash, t]) => ({ hash, ...t }))
        .sort((a, b) => (a.state === 'Downloading' ? -1 : 0) - (b.state === 'Downloading' ? -1 : 0) || b.time_added - a.time_added);
      out.speed = { down: ui.stats && ui.stats.download_rate, up: ui.stats && ui.stats.upload_rate };   // external_ip intentionally dropped
    } catch (e) { out.errors.push(e.message); }
  }
  for (const svc of ['sonarr', 'radarr']) {
    if (!has(svc)) continue;
    try {
      const q = await arr(svc, `/api/v3/queue?pageSize=100&include${svc === 'sonarr' ? 'Series=true&includeEpisode=true' : 'Movie=true'}`);
      out.queue.push(...q.records.map((r) => ({
        svc, title: svc === 'sonarr' ? (r.series && r.series.title) : (r.movie && r.movie.title),
        season: r.episode ? r.episode.seasonNumber : null, episode: r.episode ? r.episode.episodeNumber : null,
        status: r.trackedDownloadState || r.status, size: r.size, left: r.sizeleft, timeleft: r.timeleft,
        messages: (r.statusMessages || []).flatMap((m) => m.messages || []).slice(0, 2),
      })));
    } catch (e) { out.errors.push(e.message); }
  }
  return out;
}

// ── torrent client (Deluge) ─────────────────────────────────────────────────
const LIST_FIELDS = ['name', 'state', 'progress', 'total_wanted', 'total_done', 'download_payload_rate', 'upload_payload_rate', 'eta',
  'num_seeds', 'total_seeds', 'num_peers', 'total_peers', 'ratio', 'label', 'time_added', 'queue', 'message', 'tracker_host', 'max_download_speed'];
const isHash = (h) => /^[a-f0-9]{40}$/i.test(h || '');

function torrentRow(hash, t) {
  return { hash, name: t.name, state: t.state, progress: Math.round((t.progress || 0) * 10) / 10, size: t.total_wanted, done: t.total_done,
    down: t.download_payload_rate || 0, up: t.upload_payload_rate || 0, eta: t.eta > 0 ? t.eta : null,
    seeds: t.num_seeds, seedsTotal: t.total_seeds, peers: t.num_peers, peersTotal: t.total_peers, ratio: t.ratio,
    label: t.label || null, added: t.time_added, queue: t.queue, message: t.message !== 'OK' ? t.message : null,
    tracker: t.tracker_host || null, limitDown: t.max_download_speed };
}

async function torrents() {
  need(C().deluge.url, 'Deluge');
  await delugeEnsureConnected();
  const ui = await deluge('web.update_ui', [LIST_FIELDS, {}]);
  const s = ui.stats || {};
  // external_ip is deliberately not passed on.
  return {
    stats: { down: s.download_rate || 0, up: s.upload_rate || 0, connections: s.num_connections, dht: s.dht_nodes,
             freeSpace: s.free_space, limitDown: s.max_download, limitUp: s.max_upload },
    paused: Object.values(ui.torrents || {}).every((t) => t.state === 'Paused') && Object.keys(ui.torrents || {}).length > 0,
    torrents: Object.entries(ui.torrents || {}).map(([h, t]) => torrentRow(h, t))
      .sort((a, b) => (b.state === 'Downloading') - (a.state === 'Downloading') || (b.added || 0) - (a.added || 0)),
  };
}

// Was this torrent imported by Sonarr/Radarr? Looked up in their history by download id (= torrent hash).
// state: imported | partial | pending | none (not a Sonarr/Radarr download). Cached 20 s (detail polls every 2 s).
async function importInfo(hash) {
  return cached(`import:${hash}`, 20e3, async () => {
    const id = hash.toUpperCase();
    for (const svc of ['sonarr', 'radarr']) {
      if (!has(svc)) continue;
      const h = await arr(svc, `/api/v3/history?page=1&pageSize=250&downloadId=${id}${svc === 'sonarr' ? '&includeEpisode=true' : ''}`).catch(() => null);
      const recs = (h && h.records) || [];
      if (!recs.length) continue;
      const lib = await library().catch(() => null);
      const imported = recs.filter((r) => r.eventType === 'downloadFolderImported');
      const failed = recs.some((r) => r.eventType === 'downloadFailed');
      const last = imported.length ? imported.map((r) => r.date).sort().pop() : null;
      if (svc === 'sonarr') {
        const s = lib && lib.seriesById.get(recs[0].seriesId);
        const want = new Set(recs.filter((r) => r.eventType === 'grabbed').map((r) => r.episodeId));
        const got = new Set(imported.map((r) => r.episodeId));
        const expected = Math.max(want.size, got.size);
        const seasons = [...new Set(recs.map((r) => r.episode && r.episode.seasonNumber).filter((n) => n != null))].sort((a, b) => a - b);
        return { svc, type: 'show', tmdb: s ? s.tmdbId : null, title: s ? s.title : null, seasons, imported: got.size, expected, date: last, failed,
          state: got.size && got.size >= expected ? 'imported' : got.size ? 'partial' : 'pending' };
      }
      const m = lib && lib.moviesById.get(recs[0].movieId);
      return { svc, type: 'movie', tmdb: m ? m.tmdbId : null, title: m ? m.title : null, imported: imported.length ? 1 : 0, expected: 1, date: last, failed,
        state: imported.length ? 'imported' : 'pending' };
    }
    return { state: 'none' };
  }, { persist: false });
}

async function torrentDetail(hash) {
  if (!isHash(hash)) throw new HttpError(400, 'Invalid torrent id');
  await delugeEnsureConnected();
  const t = await deluge('web.get_torrent_status', [hash, LIST_FIELDS.concat(['total_uploaded', 'all_time_download', 'seeding_time', 'active_time',
    'completed_time', 'num_files', 'files', 'file_progress', 'file_priorities', 'peers', 'max_upload_speed', 'is_finished'])]);
  if (!t || !t.name) throw new HttpError(404, 'Torrent not found');
  return {
    ...torrentRow(hash, t),
    import: await importInfo(hash).catch(() => ({ state: 'unknown' })),
    uploaded: t.total_uploaded, downloaded: t.all_time_download, seedingTime: t.seeding_time, activeTime: t.active_time,
    completed: t.completed_time > 0 ? t.completed_time : null, limitUp: t.max_upload_speed, finished: t.is_finished,
    files: (t.files || []).map((f, i) => ({ path: f.path, size: f.size, progress: Math.round(((t.file_progress || [])[i] || 0) * 1000) / 10,
      skipped: (t.file_priorities || [])[i] === 0 })).sort((a, b) => b.size - a.size),
    // peers: client, country and speeds only (no IP addresses)
    peerList: (t.peers || []).map((p) => ({ client: p.client, country: p.country, progress: Math.round((p.progress || 0) * 1000) / 10,
      down: p.down_speed, up: p.up_speed, seed: !!p.seed })).sort((a, b) => (b.down + b.up) - (a.down + a.up)),
  };
}

async function torrentAction(hash, action, body) {
  if (!isHash(hash)) throw new HttpError(400, 'Invalid torrent id');
  await delugeEnsureConnected();
  const ids = [hash];
  switch (action) {
    case 'pause': await deluge('core.pause_torrents', [ids]); break;
    case 'resume': await deluge('core.resume_torrents', [ids]); break;
    case 'recheck': await deluge('core.force_recheck', [ids]); break;
    case 'reannounce': await deluge('core.force_reannounce', [ids]); break;
    case 'top': case 'up': case 'down': case 'bottom': await deluge('core.queue_' + action, [ids]); break;
    case 'limit': await deluge('core.set_torrent_options', [ids, { max_download_speed: Number(body.down) > 0 ? Number(body.down) : -1 }]); break;
    case 'remove':
      if (body.withData && !body.force) {
        const imp = await importInfo(hash).catch(() => ({ state: 'unknown' }));
        if (imp.state === 'pending' || imp.state === 'partial') throw new HttpError(409, 'Not imported yet: deleting the files would lose this download', 'not_imported');
      }
      await deluge('core.remove_torrent', [hash, !!body.withData]); log('removed torrent', hash, body.withData ? '(with data)' : ''); break;
    default: throw new HttpError(400, 'Unsupported action');
  }
  return { ok: true };
}

async function sessionAction({ action, down }) {
  await delugeEnsureConnected();
  if (action === 'pause') await deluge('core.pause_session');
  else if (action === 'resume') await deluge('core.resume_session');
  else if (action === 'limit') await deluge('core.set_config', [{ max_download_speed: Number(down) > 0 ? Number(down) : -1 }]);
  else throw new HttpError(400, 'Unsupported action');
  return { ok: true };
}

async function upcoming() {
  const qs = `start=${new Date().toISOString()}&end=${new Date(Date.now() + 14 * 864e5).toISOString()}`;
  const [eps, movies] = await Promise.all([
    has('sonarr') ? arr('sonarr', `/api/v3/calendar?${qs}&includeSeries=true`).catch(() => []) : [],
    has('radarr') ? arr('radarr', `/api/v3/calendar?${qs}`).catch(() => []) : [],
  ]);
  const poster = (imgs) => { const p = (imgs || []).find((i) => i.coverType === 'poster'); return p ? (p.remoteUrl || null) : null; };
  const items = [
    ...eps.map((e) => ({ type: 'show', tmdb: e.series && e.series.tmdbId, title: e.series && e.series.title,
      season: e.seasonNumber, episode: e.episodeNumber, episodeTitle: e.title || '', date: e.airDateUtc, hasFile: e.hasFile, poster: poster(e.series && e.series.images) })),
    ...movies.map((m) => ({ type: 'movie', tmdb: m.tmdbId, title: m.title,
      release: m.digitalRelease ? 'digital' : (m.physicalRelease ? 'physical' : 'cinema'),
      date: m.digitalRelease || m.physicalRelease || m.inCinemas, hasFile: m.hasFile, poster: poster(m.images) })),
  ].filter((x) => x.date).sort((a, b) => a.date.localeCompare(b.date));
  return { items };
}

// ── season screen ───────────────────────────────────────────────────────────
async function seriesArrId(tmdbId) {
  const card = (await withStatus([await cardFromTmdb('show', tmdbId)]))[0];
  if (!card.arrId) throw new HttpError(409, 'Series is not in the library', 'not_in_library');
  return card.arrId;
}

async function tmdbSeason(tmdbId, n) {
  return cached(`tmdb:${lang()}:season2:${tmdbId}:${n}`, DAY, async () => {
    const loc = await tmdb(`/tv/${tmdbId}/season/${n}`, { language: lang() }).catch(() => ({ episodes: [] }));
    if (lang() !== 'en-US' && (loc.episodes || []).some((e) => !e.overview)) {
      const en = await tmdb(`/tv/${tmdbId}/season/${n}`, { language: 'en-US' }).catch(() => ({ episodes: [] }));
      const byNum = new Map((en.episodes || []).map((e) => [e.episode_number, e]));
      for (const e of loc.episodes || []) { const x = byNum.get(e.episode_number); if (x && !e.overview) e.overview = x.overview; }
    }
    return loc.episodes || [];   // plain array: cache entries are stored as JSON
  }).then((eps) => new Map((Array.isArray(eps) ? eps : []).map((e) => [e.episode_number, e])));
}

async function season(tmdbId, n) {
  const sid = await seriesArrId(tmdbId);
  const [eps, queue, tm, subs] = await Promise.all([
    arr('sonarr', `/api/v3/episode?seriesId=${sid}&seasonNumber=${n}&includeEpisodeFile=true`),
    arr('sonarr', `/api/v3/queue?pageSize=500&seriesIds=${sid}`).catch(() => ({ records: [] })),
    tmdbSeason(tmdbId, n),
    has('bazarr') ? getJSON(`${C().bazarr.url}/api/episodes?seriesid[]=${sid}`, { headers: { 'X-API-KEY': C().bazarr.apiKey }, timeout: 8000 })
      .then((r) => new Map((r.data || []).map((e) => [e.sonarrEpisodeId, e]))).catch(() => null) : null,
  ]);
  const q = new Map(queue.records.filter((r) => r.episodeId).map((r) => [r.episodeId, r]));
  const now = Date.now();
  const episodes = eps.sort((a, b) => a.episodeNumber - b.episodeNumber).map((e) => {
    const t = tm.get(e.episodeNumber) || {}, dl = q.get(e.id), f = e.episodeFile, b = subs && subs.get(e.id);
    const aired = e.airDateUtc ? Date.parse(e.airDateUtc) <= now : false;
    return {
      id: e.id, number: e.episodeNumber, title: t.name || e.title, overview: t.overview || e.overview || '',
      airDate: e.airDateUtc || null, runtime: t.runtime || e.runtime || null, monitored: e.monitored,
      still: t.still_path ? IMG + 'w780' + t.still_path : null,
      status: e.hasFile ? 'downloaded' : dl ? (/importBlocked|importPending|failedPending/.test(dl.trackedDownloadState || '') ? 'blocked' : 'downloading')
        : !aired ? 'unaired' : e.monitored ? 'missing' : 'unmonitored',
      blockReason: dl ? reasonCode(((dl.statusMessages || []).flatMap((m) => m.messages || []))[0] || '') : null,
      blockMessage: dl ? (((dl.statusMessages || []).flatMap((m) => m.messages || []))[0] || null) : null,
      downloadId: dl ? dl.downloadId : null,
      progress: dl && dl.size ? Math.round(100 * (1 - dl.sizeleft / dl.size)) : null,
      downloadState: dl ? (dl.trackedDownloadState || dl.status) : null, timeleft: dl ? dl.timeleft : null,
      file: f ? { quality: f.quality && f.quality.quality && f.quality.quality.name, size: f.size, releaseGroup: f.releaseGroup || null,
                  audio: (f.languages || []).map((l) => l.name), video: f.mediaInfo ? `${f.mediaInfo.videoCodec || ''} ${f.mediaInfo.resolution || ''}`.trim() : null } : null,
      subtitles: b ? (b.subtitles || []).map((s) => ({ name: s.name, code: s.code2, embedded: !s.path })) : null,
      missingSubtitles: b ? (b.missing_subtitles || []).map((s) => ({ name: s.name, code: s.code2, forced: !!s.forced, hi: !!s.hi })) : null,
    };
  });
  return { seriesId: sid, season: Number(n), episodes };
}

// A season of a show that is only in Jellyfin: its episodes there (all playable), with TMDB titles and stills.
async function jellyfinSeason(req, tmdbId, n) {
  const owned = await jellyfinOwned(req), j = owned.get(kidsKey('show', tmdbId));
  if (!j) throw new HttpError(409, 'Series is not in the library', 'not_in_library');
  const u = await whoAmI(req);
  const [r, tm] = await Promise.all([jfGet(req, `/Shows/${j.id}/Episodes?userId=${u.id}&season=${n}&Fields=Overview`), tmdbSeason(tmdbId, n).catch(() => new Map())]);
  const episodes = (r.Items || []).filter((e) => e.ParentIndexNumber === n && e.IndexNumber != null).sort((a, b) => a.IndexNumber - b.IndexNumber).map((e) => {
    const t = tm.get(e.IndexNumber) || {};
    return { id: null, number: e.IndexNumber, title: t.name || e.Name, overview: t.overview || e.Overview || '', airDate: e.PremiereDate || null,
      runtime: t.runtime || (e.RunTimeTicks ? Math.round(e.RunTimeTicks / 6e8) : null), monitored: false,
      still: t.still_path ? IMG + 'w780' + t.still_path : null, status: 'downloaded', file: null, subtitles: null, missingSubtitles: null };
  });
  return { seriesId: null, season: n, episodes, jellyfinOnly: true };
}

async function episodeSearch({ episodeId }) {
  const c = await arr('sonarr', '/api/v3/command', { method: 'POST', body: JSON.stringify({ name: 'EpisodeSearch', episodeIds: [Number(episodeId)] }) });
  return { ok: true, commandId: c.id };
}
async function seasonSearch({ seriesId, season: n }) {
  const c = await arr('sonarr', '/api/v3/command', { method: 'POST', body: JSON.stringify({ name: 'SeasonSearch', seriesId: Number(seriesId), seasonNumber: Number(n) }) });
  return { ok: true, commandId: c.id };
}

// ── subtitles (Bazarr): per-episode search, provider search, download, sync ─
const bz = (p, opts = {}) => getJSON(need(C().bazarr.url, 'Bazarr') + p, { ...opts, headers: { 'X-API-KEY': need(C().bazarr.apiKey, 'Bazarr'), ...(opts.headers || {}) }, timeout: opts.timeout || 120000 });
async function bzSend(method, p, params) {
  const r = await fetch(need(C().bazarr.url, 'Bazarr') + p + '?' + new URLSearchParams(params), {
    method, headers: { 'X-API-KEY': need(C().bazarr.apiKey, 'Bazarr') }, signal: AbortSignal.timeout(180000) });
  const text = await r.text();
  if (!r.ok) throw new HttpError(502, `Bazarr ${r.status}${/^\s*</.test(text) ? '' : ': ' + text.slice(0, 160)}`);
  return text;
}

async function episodeSubtitles({ seriesId, episodeId }) {
  const r = await bz(`/api/episodes?episodeid[]=${episodeId}`);
  const missing = ((r.data || [])[0] || {}).missing_subtitles || [];
  if (!missing.length) return { ok: true, searched: [], nothingMissing: true };
  const done = [];
  for (const m of missing) {
    const res = await fetch(`${C().bazarr.url}/api/episodes/subtitles?seriesid=${seriesId}&episodeid=${episodeId}&language=${m.code2}&forced=${!!m.forced}&hi=${!!m.hi}`,
      { method: 'PATCH', headers: { 'X-API-KEY': C().bazarr.apiKey }, signal: AbortSignal.timeout(120000) });
    done.push({ language: m.name, ok: res.ok });
  }
  return { ok: done.some((d) => d.ok), searched: done };
}

// The player identifies what it plays by TMDB id (+ season/episode); map that to Sonarr/Radarr ids.
async function resolveArr(type, tmdbId, seasonN, episodeN) {
  const card = (await withStatus([await cardFromTmdb(type, Number(tmdbId))]))[0];
  if (!card.arrId) throw new HttpError(409, type === 'show' ? 'Series is not in Sonarr' : 'Movie is not in Radarr', 'not_in_library');
  if (type === 'movie') return { kind: 'movie', radarrId: card.arrId };
  const ep = (await arr('sonarr', `/api/v3/episode?seriesId=${card.arrId}&seasonNumber=${Number(seasonN)}`)).find((e) => e.episodeNumber === Number(episodeN));
  if (!ep) throw new HttpError(404, 'Episode not found in Sonarr');
  return { kind: 'episode', seriesId: card.arrId, episodeId: ep.id };
}

async function subsState(q) {
  const t = await resolveArr(q.type, q.tmdb, q.season, q.episode);
  const r = t.kind === 'episode' ? await bz(`/api/episodes?episodeid[]=${t.episodeId}`) : await bz(`/api/movies?radarrid[]=${t.radarrId}`);
  const x = (r.data || [])[0] || {};
  return { target: t, subtitles: (x.subtitles || []).map((s) => ({ name: s.name, code: s.code2, path: s.path, forced: !!s.forced, hi: !!s.hi, embedded: !s.path })),
           missing: (x.missing_subtitles || []).map((s) => ({ name: s.name, code: s.code2 })) };
}

async function subsCandidates(q) {
  const t = await resolveArr(q.type, q.tmdb, q.season, q.episode);
  const r = t.kind === 'episode' ? await bz(`/api/providers/episodes?episodeid=${t.episodeId}`) : await bz(`/api/providers/movies?radarrid=${t.radarrId}`);
  return { target: t, items: (r.data || []).map((c, i) => ({
    i, provider: c.provider, language: (c.language && (c.language.name || c.language)) || c.language,
    languageCode: c.language && c.language.code2, score: c.score, hi: !!c.hearing_impaired, forced: !!c.forced,
    release: [].concat(c.release_info || []).join(' / ').slice(0, 140), original_format: c.original_format, subtitle: c.subtitle,
  })).sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 40) };
}

async function subsDownload(body) {
  const t = await resolveArr(body.type, body.tmdb, body.season, body.episode);
  const c = body.candidate || {};
  const common = { hi: String(!!c.hi), forced: String(!!c.forced), original_format: String(!!c.original_format), provider: c.provider, subtitle: c.subtitle };
  if (t.kind === 'episode') await bzSend('POST', '/api/providers/episodes', { seriesid: t.seriesId, episodeid: t.episodeId, ...common });
  else await bzSend('POST', '/api/providers/movies', { radarrid: t.radarrId, ...common });
  return { ok: true };
}

async function subsSync(body) {
  const st = await subsState(body);
  const sub = st.subtitles.find((s) => s.code === body.language && s.path);
  if (!sub) throw new HttpError(404, 'Only external subtitle files can be synced', 'external_only');
  const t = st.target;
  await bzSend('PATCH', '/api/subtitles', { action: 'sync', language: sub.code, path: sub.path, type: t.kind === 'episode' ? 'episode' : 'movie',
    id: t.kind === 'episode' ? t.episodeId : t.radarrId, forced: String(sub.forced), hi: String(sub.hi) });
  return { ok: true };
}

// ── subtitle previews: a few lines and the language of every text track of a Jellyfin video ─────
// Many tracks carry no language tag ("Undefined"), so the TV can't tell them apart: this reads each
// track's text (with the caller's own Jellyfin token), guesses its language and flags identical copies.
// Kept per track for 90 days; a different file or track list gives a different key.
const sublang = require('./sublang');
const TEXT_SUB = (codec) => !/pgs|dvd|dvb|vobsub/i.test(codec || '');
async function subsPeek(req, item, source) {
  if (!JF_ID.test(item) || (source && !JF_ID.test(source))) throw new HttpError(400, 'Invalid item id');
  const me = await whoAmI(req), base = need(C().jellyfin.url, 'Jellyfin URL'), token = req.headers['x-jellyfin-token'];
  const it = await jfGet(req, `/Users/${me.id}/Items/${item}`);
  const ms = (it.MediaSources || []).find((s) => s.Id === source) || (it.MediaSources || [])[0];
  if (!ms) return { tracks: [] };
  const subs = (ms.MediaStreams || []).filter((s) => s.Type === 'Subtitle' && TEXT_SUB(s.Codec)).slice(0, 60);
  const tracks = await mapLimit(subs, 3, (s) => {
    const sig = crypto.createHash('sha1').update([ms.Path, ms.Size, s.Path, s.Codec, s.Title, s.Language].join('|')).digest('hex').slice(0, 16);
    return cached(`subpeek:${item}:${ms.Id}:${s.Index}:${sig}`, 90 * DAY, async () => {
      const j = await getJSON(`${base}/Videos/${item}/${ms.Id}/Subtitles/${s.Index}/0/Stream.js`, { headers: jfAuth(token), timeout: 120000 });
      const lines = (j.TrackEvents || []).map((e) => sublang.clean(e.Text)).filter(Boolean);
      const d = sublang.detect(lines);
      return { lang: d.lang, sure: d.sure, hi: sublang.hearingImpaired(lines), count: lines.length, lines: sublang.sample(lines),
        hash: crypto.createHash('sha1').update(lines.join('\n')).digest('hex').slice(0, 16) };
    });
  });
  // Identical copies point at one original: a track with a language tag if there is one, else the first.
  const first = {}, tagged = (s) => (s.Language && !/^(und|undefined|unknown|mis|zxx)$/i.test(s.Language) ? 1 : 0);
  subs.map((s, i) => [s, tracks[i]]).sort((a, b) => tagged(b[0]) - tagged(a[0]))
    .forEach(([s, p]) => { if (p && p.count && first[p.hash] == null) first[p.hash] = s.Index; });
  return { tracks: subs.map((s, i) => {
    const p = tracks[i];
    if (!p) return { index: s.Index, error: true };
    const orig = p.count ? first[p.hash] : null;
    return { index: s.Index, lang: p.lang, sure: p.sure, hi: p.hi, count: p.count, lines: p.lines, same: orig != null && orig !== s.Index ? orig : null };
  }) };
}

// ── library sync: import finished downloads, surface blocked imports ───────
// scope: 'movie' (Radarr only), 'show' (Sonarr only) or anything else for both.
async function syncNow(scope) {
  const out = {};
  const svcs = scope === 'movie' ? ['radarr'] : scope === 'show' ? ['sonarr'] : ['sonarr', 'radarr'];
  for (const svc of svcs) {
    if (!has(svc)) continue;
    const c = await arr(svc, '/api/v3/command', { method: 'POST', body: JSON.stringify({ name: 'RefreshMonitoredDownloads' }) }).catch((e) => ({ error: e.message }));
    out[svc] = c.error ? c.error : 'ok';
  }
  clearCaches(false);
  if (scope !== 'movie') store.del(`recent:${lang()}:show`);
  if (scope !== 'show') store.del(`recent:${lang()}:movie`);
  return { ok: true, ...out };
}

function reasonCode(msg) {
  if (/Destination already exists/i.test(msg)) return 'destination_exists';
  if (/Manual Import required/i.test(msg)) return 'manual_import';
  if (/No files found are eligible/i.test(msg)) return 'no_eligible_files';
  if (/Not an upgrade/i.test(msg)) return 'not_upgrade';
  if (/sample/i.test(msg)) return 'sample_only';
  return 'other';
}

async function attention() {
  const items = [];
  for (const svc of ['sonarr', 'radarr']) {
    if (!has(svc)) continue;
    const q = await arr(svc, `/api/v3/queue?pageSize=500&include${svc === 'sonarr' ? 'Series=true&includeEpisode=true' : 'Movie=true'}`).catch(() => ({ records: [] }));
    const groups = new Map();
    for (const r of q.records.filter((x) => ['importBlocked', 'importPending', 'failedPending'].includes(x.trackedDownloadState) || x.trackedDownloadStatus === 'error')) {
      const k = r.downloadId || r.id; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r);
    }
    for (const [downloadId, recs] of groups) {
      const r = recs[0];
      const msg = recs.flatMap((x) => (x.statusMessages || []).flatMap((m) => m.messages || []))[0] || r.errorMessage || r.trackedDownloadState;
      const reason = reasonCode(msg);
      let action = null;
      if (svc === 'sonarr' && (reason === 'destination_exists' || reason === 'not_upgrade')) {
        if (recs.every((x) => x.episode && x.episode.hasFile)) action = 'clear';
        else if (reason === 'destination_exists') action = 'rescan';
      } else if (svc === 'radarr' && reason === 'manual_import') action = 'import';
      else if (svc === 'radarr' && (reason === 'destination_exists' || reason === 'not_upgrade') && r.movie && r.movie.hasFile) action = 'clear';
      items.push({ svc, downloadId, queueIds: recs.map((x) => x.id), title: r.title,
        name: svc === 'sonarr' ? (r.series ? r.series.title : '') : (r.movie ? r.movie.title : ''), episodes: svc === 'sonarr' ? recs.length : null,
        reason, raw: msg, action, movieId: r.movieId || null, seriesId: r.seriesId || null });
    }
  }
  return { items };
}

async function resolve({ svc, action, queueIds, downloadId, movieId, seriesId }) {
  if (!['sonarr', 'radarr'].includes(svc)) throw new HttpError(400, 'Invalid service');
  if (action === 'clear') {
    // Stop tracking the download only: files stay, the torrent keeps seeding.
    await arr(svc, '/api/v3/queue/bulk?removeFromClient=false&blocklist=false&skipRedownload=true', { method: 'DELETE', body: JSON.stringify({ ids: queueIds }) });
    return { ok: true };
  }
  if (action === 'rescan' && svc === 'sonarr') {
    // Sonarr re-reads the series folder and registers files already there; nothing is moved or deleted.
    await arr('sonarr', '/api/v3/command', { method: 'POST', body: JSON.stringify({ name: 'RescanSeries', seriesId: Number(seriesId) }) });
    store.del('library');
    return { ok: true };
  }
  if (action === 'import' && svc === 'radarr') {
    const files = await arr('radarr', `/api/v3/manualimport?downloadId=${encodeURIComponent(downloadId)}&filterExistingFiles=false`);
    const pick = files.filter((f) => !/sample/i.test(f.path)).map((f) => ({ path: f.path, movieId: (f.movie && f.movie.id) || movieId, downloadId,
      quality: f.quality, languages: f.languages, releaseGroup: f.releaseGroup, indexerFlags: f.indexerFlags || 0 }));
    if (!pick.length) throw new HttpError(404, 'No files to import');
    await arr('radarr', '/api/v3/command', { method: 'POST', body: JSON.stringify({ name: 'ManualImport', importMode: 'auto', files: pick }) });
    store.del('library');
    return { ok: true, files: pick.length };
  }
  throw new HttpError(400, 'Unsupported action');
}

// ── person page ─────────────────────────────────────────────────────────────
async function person(id) {
  return cached(`person:${lang()}:${id}`, 24 * 3600e3, async () => {
    const p = await tmdb(`/person/${id}`, { language: lang(), append_to_response: 'combined_credits,external_ids' });
    if (!p.biography && lang() !== 'en-US') { const en = await tmdb(`/person/${id}`, { language: 'en-US' }).catch(() => ({})); p.biography = en.biography || ''; }
    const seen = new Set();
    const credits = ((p.combined_credits && p.combined_credits.cast) || [])
      .concat(((p.combined_credits && p.combined_credits.crew) || []).filter((c) => c.job === 'Director'))
      .filter((c) => (c.media_type === 'movie' || c.media_type === 'tv') && c.backdrop_path && !(c.genre_ids || []).some((g) => g === 10767 || g === 10763))
      .filter((c) => { const k = c.media_type + c.id; if (seen.has(k)) return false; seen.add(k); return true; })
      .map((c) => ({ type: c.media_type === 'tv' ? 'show' : 'movie', tmdb: c.id, title: c.title || c.name,
        year: (c.release_date || c.first_air_date || '').slice(0, 4), thumb: IMG + 'w780' + c.backdrop_path, backdrop: IMG + 'w1280' + c.backdrop_path,
        poster: c.poster_path ? IMG + 'w342' + c.poster_path : null, overview: c.overview,
        rating: c.vote_average ? Math.round(c.vote_average * 10) / 10 : null,
        badge: c.character || null, badgeKey: !c.character && c.job === 'Director' ? 'role.director' : null, votes: c.vote_count || 0 }));
    const born = p.birthday ? new Date(p.birthday) : null, died = p.deathday ? new Date(p.deathday) : null;
    return {
      id: p.id, name: p.name, photo: p.profile_path ? IMG + 'h632' + p.profile_path : null, biography: p.biography || '',
      department: p.known_for_department || null, birthday: p.birthday, deathday: p.deathday,
      age: born ? Math.floor(((died || new Date()) - born) / (365.25 * 864e5)) : null, place: p.place_of_birth || null, count: credits.length,
      rows: [{ id: 'known', titleKey: 'row.knownFor', items: await withStatus(credits.slice().sort((a, b) => b.votes - a.votes).slice(0, 15)) },
             { id: 'recent', titleKey: 'row.filmography', items: await withStatus(credits.filter((c) => c.year).sort((a, b) => b.year.localeCompare(a.year)).slice(0, 25)) }]
        .filter((r) => r.items.length),
    };
  });
}


// ── trailers ────────────────────────────────────────────────────────────────
// YouTube refuses embeds from pages without a real origin (the TV app runs from local files),
// so the embed is served from this server. Fallback: open it in the TV's YouTube app via DIAL.
function trailerPage(id) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="referrer" content="strict-origin-when-cross-origin">
<style>html,body{margin:0;width:100%;height:100%;background:#000;overflow:hidden}iframe{position:absolute;top:0;left:0;width:100%;height:100%;border:0}</style></head>
<body><iframe src="https://www.youtube.com/embed/${id}?autoplay=1&rel=0&modestbranding=1&iv_load_policy=3&playsinline=1&controls=0"
allow="autoplay; encrypted-media; fullscreen" referrerpolicy="strict-origin-when-cross-origin"></iframe></body></html>`;
}
async function trailerOnTv(req, { id, tvIp }) {
  if (!/^[\w-]{6,20}$/.test(id || '')) throw new HttpError(400, 'Invalid video id');
  const ip = (tvIp || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new HttpError(400, 'Could not tell the TV address');
  const r = await fetch(`http://${ip}:8080/ws/apps/YouTube`, { method: 'POST', body: `v=${id}`,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' }, signal: AbortSignal.timeout(8000) });
  if (r.status >= 400) throw new HttpError(502, `TV refused to open YouTube (${r.status})`);
  return { ok: true };
}

// ── age ratings ─────────────────────────────────────────────────────────────
const PARENTAL_MAX_AGE = 13;
const RATING_AGES = { G: 0, PG: 10, 'PG-13': 13, R: 17, 'NC-17': 18, 'TV-Y': 0, 'TV-Y7': 7, 'TV-G': 0, 'TV-PG': 10, 'TV-14': 14, 'TV-MA': 17,
  L: 0, AL: 0, ER: 0, U: 0, A: 18, X: 18, AA: 14 };
// Minimum age for a rating string from TMDB ("16", "PG-13") or Jellyfin ("BR-16", "TV-MA"); null when unknown.
function ratingAge(r) {
  if (!r) return null;
  const s = String(r).trim().toUpperCase().replace(/^(?!TV-|PG-|NC-)[A-Z]{2}-/, '');   // "BR-16" -> "16"
  if (RATING_AGES[s] != null) return RATING_AGES[s];
  const n = s.match(/(\d{1,2})/);
  return n ? Number(n[1]) : null;
}
// ── profiles: one Cinema record per Jellyfin user (data/profiles.json) ─────
// { [jellyfinUserId]: { name, pin: 'salt:scrypt', kids } }. Adult profiles can have a 4-digit PIN that is asked
// when entering the profile; a kids profile has no PIN and needs an adult PIN to play movies rated above 13.
const crypto = require('crypto');
const PROFILES_FILE = path.join(config.DATA_DIR, 'profiles.json');
let profilesDb = (() => { try { return JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8')); } catch { return {}; } })();
function saveProfiles() {
  fs.mkdirSync(config.DATA_DIR, { recursive: true });
  fs.writeFileSync(PROFILES_FILE, JSON.stringify(profilesDb, null, 2), { mode: 0o600 });
}
function hashPin(pin) { const salt = crypto.randomBytes(8).toString('hex'); return salt + ':' + crypto.scryptSync(pin, salt, 32).toString('hex'); }
function pinMatches(stored, pin) {
  if (!stored || !pin) return false;
  const [salt, h] = stored.split(':');
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(String(pin), salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const adultPins = () => Object.values(profilesDb).filter((p) => p.pin && !p.kids).map((p) => p.pin);

// Too many wrong PINs lock that target for a minute (per profile id, or 'adult' for the parental unlock).
const pinFails = {};
function tryPin(key, ok) {
  const f = pinFails[key] || (pinFails[key] = { n: 0, until: 0 });
  if (Date.now() < f.until) throw new HttpError(429, 'Too many attempts, wait a minute', 'pin_wait');
  if (!ok()) { if (++f.n >= 5) { f.n = 0; f.until = Date.now() + 60000; } throw new HttpError(403, 'Wrong PIN', 'pin_wrong'); }
  f.n = 0; f.until = 0;
}

// The caller's Jellyfin user, proven by its own Jellyfin access token (X-Jellyfin-Token).
const whoCache = new Map();
async function whoAmI(req) {
  const token = req.headers['x-jellyfin-token'];
  if (!token) throw new HttpError(401, 'Sign in to Jellyfin first', 'no_profile');
  const hit = whoCache.get(token);
  if (hit && Date.now() - hit.at < 10 * 60e3) {
    if (hit.user.admin && !C().jellyfin.apiKey) ensureJellyfinKey(token).catch((e) => log('jellyfin api key:', e.message));
    return hit.user;
  }
  const me = await getJSON(need(C().jellyfin.url, 'Jellyfin URL') + '/Users/Me', { headers: { Authorization: 'MediaBrowser Client="Cinema", Device="Cinema server", DeviceId="cinema-server", Version="' + VERSION + '", Token="' + token.replace(/"/g, '') + '"' }, timeout: 8000 })
    .catch((e) => {
      if (hit && !/ 40[13]/.test(e.message)) return null;   // Jellyfin unreachable: trust the last answer for this token
      throw new HttpError(401, 'Jellyfin session not valid', 'no_profile');
    });
  if (!me) return hit.user;
  const user = { id: me.Id, name: me.Name, admin: !!(me.Policy && me.Policy.IsAdministrator) };
  if (user.admin) keyStatus.admins++;
  whoCache.set(token, { at: Date.now(), user });
  if (user.admin && !C().jellyfin.apiKey) ensureJellyfinKey(token).catch((e) => log('jellyfin api key:', e.message));
  return user;
}

// ── Jellyfin library rescans ─────────────────────────────────────────────────
// Rescans need admin rights, so the server runs them with its own API key: whichever profile asks
// (family and kids profiles are usually not admins). The key is created once, the first time an admin
// profile uses Cinema (Jellyfin › Dashboard › API Keys shows it as "Cinema"), or can be pasted in Settings.
let keyPending = null, keyStatus = { tried: null, error: null, admins: 0 };
function ensureJellyfinKey(adminToken) {
  if (keyPending) return keyPending;
  if (keyStatus.tried && Date.now() - Date.parse(keyStatus.tried) < 60e3) return Promise.resolve();   // at most once a minute
  keyStatus.tried = new Date().toISOString();
  keyPending = (async () => {
    const base = need(C().jellyfin.url, 'Jellyfin URL'), h = { headers: jfAuth(adminToken), timeout: 10000 };
    const list = async () => ((await getJSON(base + '/Auth/Keys', h)) || {}).Items || [];
    let mine = (await list()).filter((k) => k.AppName === 'Cinema');
    if (!mine.length) {
      await getJSON(base + '/Auth/Keys?app=Cinema', { ...h, method: 'POST' });
      mine = (await list()).filter((k) => k.AppName === 'Cinema');
    }
    const key = mine.sort((a, b) => String(b.DateCreated).localeCompare(String(a.DateCreated)))[0];
    if (!key || !key.AccessToken) throw new Error('could not create a key');
    config.update({ jellyfin: { apiKey: key.AccessToken } });
    keyStatus.error = null;
    log('jellyfin: API key for rescans saved');
  })().catch((e) => { keyStatus.error = e.message; throw e; }).finally(() => { keyPending = null; });
  return keyPending;
}
async function jfAdmin(req, method, p, body) {
  const key = C().jellyfin.apiKey, token = key || req.headers['x-jellyfin-token'];
  if (!token) throw new HttpError(401, 'Sign in to Jellyfin first', 'no_profile');
  try {
    const opts = { method, headers: jfAuth(token), timeout: 20000 };
    if (body !== undefined) { opts.headers = { ...opts.headers, 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
    return await getJSON(need(C().jellyfin.url, 'Jellyfin URL') + p, opts);
  } catch (e) {
    if (/ 40[13]\b/.test(e.message)) {
      throw new HttpError(403, key ? 'The Jellyfin API key in Settings is not valid' : 'Library rescans need a Jellyfin admin: open Cinema once on an admin profile, or add a Jellyfin API key in Settings', key ? 'jf_key_invalid' : 'jf_admin');
    }
    throw e;
  }
}
const JF_ID = /^[a-f0-9]{32}$/i;
async function jfLibraries(req) {
  const r = await jfAdmin(req, 'GET', '/Library/VirtualFolders');
  return (r || []).map((f) => ({ id: f.ItemId, name: f.Name, type: f.CollectionType || null, active: f.RefreshStatus === 'Active', percent: Math.round(f.RefreshProgress || 0) }));
}
async function jfScan(req, b) {
  if (b.scope === 'all') { await jfAdmin(req, 'POST', '/Library/Refresh'); return { ok: true }; }
  if (b.scope === 'library') {
    // Jellyfin's "Refresh metadata › Scan for new and updated files" on the Movies and Shows libraries:
    // only new and changed files get metadata; items already in the library are left alone.
    const libs = (await jfLibraries(req)).filter((l) => l.type === 'movies' || l.type === 'tvshows');
    if (!libs.length) throw new HttpError(404, 'Jellyfin has no Movies or Shows library', 'no_library');
    for (const l of libs) await jfAdmin(req, 'POST', `/Items/${l.id}/Refresh?Recursive=true&MetadataRefreshMode=Default&ImageRefreshMode=Default&ReplaceAllMetadata=false&ReplaceAllImages=false`);
    clearCaches(false);
    return { ok: true, ids: libs.map((l) => l.id) };
  }
  const want = b.scope === 'movie' ? 'movies' : b.scope === 'show' ? 'tvshows' : null;
  if (!want) throw new HttpError(400, 'Invalid scope');
  const libs = (await jfLibraries(req)).filter((l) => l.type === want);
  if (!libs.length) throw new HttpError(404, `Jellyfin has no ${b.scope === 'movie' ? 'Movies' : 'Shows'} library`, 'no_library');
  for (const l of libs) await jfAdmin(req, 'POST', `/Items/${l.id}/Refresh?Recursive=true&MetadataRefreshMode=Default&ImageRefreshMode=Default&ReplaceAllMetadata=false&ReplaceAllImages=false`);
  return { ok: true, ids: libs.map((l) => l.id) };
}
async function jfScanStatus(req) {
  const tasks = await jfAdmin(req, 'GET', '/ScheduledTasks?isHidden=false');
  const t = (tasks || []).find((x) => x.Key === 'RefreshLibrary');
  return t ? { running: t.State === 'Running', percent: Math.round(t.CurrentProgressPercentage || 0) } : { running: false, percent: 0 };
}
// Diagnostics: the streams Jellyfin lists for a movie (by TMDB id), read with the server's key.
async function jfStreams(req, type, tmdb, q) {
  if (!C().jellyfin.apiKey) return { key: false };
  const kind = type === 'show' ? 'Series' : 'Movie';
  const search = q ? `&SearchTerm=${encodeURIComponent(q)}` : '';
  const r = await jfAdmin(req, 'GET', `/Items?Recursive=true&IncludeItemTypes=${kind}${search}&Fields=MediaStreams,Path,ProviderIds,DateLastRefreshed,DateLastSaved`);
  // Jellyfin ignores AnyProviderIdEquals here, so match the TMDB id ourselves (a name search lists every hit)
  const mine = (r.Items || []).filter((it) => q || (it.ProviderIds && String(it.ProviderIds.Tmdb) === String(Number(tmdb))));
  return { key: true, items: mine.map((it) => ({ id: it.Id, name: it.Name, year: it.ProductionYear, ids: it.ProviderIds, path: it.Path, refreshed: it.DateLastRefreshed, saved: it.DateLastSaved,
    subs: (it.MediaStreams || []).filter((x) => x.Type === 'Subtitle').map((x) => ({ i: x.Index, lang: x.Language, ext: !!x.IsExternal, codec: x.Codec, path: x.Path ? x.Path.split('/').pop() : null })) })) };
}
// Jellyfin sometimes fails to match a folder (e.g. "Blade Runner 2099" read as a 2099 release) and leaves the
// item without provider ids, so nothing can find it by TMDB id. Find it by name and identify it as this TMDB title.
const normTitle = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
async function jfIdentify(req, b) {
  const type = b.type === 'show' ? 'show' : 'movie', tmdb = Number(b.tmdb);
  if (!tmdb || !b.title) throw new HttpError(400, 'type, tmdb and title are required');
  if (!C().jellyfin.apiKey) throw new HttpError(403, 'Needs the Jellyfin admin key', 'jf_admin');
  const kind = type === 'show' ? 'Series' : 'Movie', names = [b.title, b.originalTitle].filter(Boolean).map(normTitle);
  const found = [];
  for (const q of new Set([b.title, b.originalTitle].filter(Boolean))) {
    const r = await jfAdmin(req, 'GET', `/Items?Recursive=true&IncludeItemTypes=${kind}&SearchTerm=${encodeURIComponent(q)}&Fields=ProviderIds,Path`);
    for (const it of r.Items || []) if (!found.some((f) => f.Id === it.Id)) found.push(it);
  }
  const already = found.find((it) => it.ProviderIds && String(it.ProviderIds.Tmdb) === String(tmdb));
  let target;
  if (b.force) {
    // "Fix metadata": the Jellyfin item living in this title's Sonarr/Radarr folder, whatever Jellyfin matched it to
    const lib = await library(), arr = [...(type === 'show' ? lib.seriesById : lib.moviesById).values()].find((x) => x.tmdbId === tmdb);
    const folder = arr && arr.path ? arr.path.replace(/\/+$/, '').split('/').pop() : null;
    if (folder) {
      const all = await jfAdmin(req, 'GET', `/Items?Recursive=true&IncludeItemTypes=${kind}&Fields=ProviderIds,Path`);
      const dirOf = (it) => { const parts = String(it.Path || '').replace(/\/+$/, '').split('/'); return type === 'show' ? parts.pop() : parts[parts.length - 2]; };
      target = (all.Items || []).find((it) => dirOf(it) === folder);
    }
    target = target || already;
    if (!target) throw new HttpError(404, 'Jellyfin does not list this folder yet: sync first', 'jf_not_found');
  } else {
    if (already) return { id: already.Id, identified: false };
    // only touch items Jellyfin left unmatched, whose name is exactly this title
    target = found.find((it) => !(it.ProviderIds && it.ProviderIds.Tmdb) && names.includes(normTitle(it.Name)));
    if (!target) return { id: null };
  }
  const search = await jfAdmin(req, 'POST', `/Items/RemoteSearch/${type === 'show' ? 'Series' : 'Movie'}`,
    { ItemId: target.Id, SearchInfo: { Name: b.title, ProviderIds: { Tmdb: String(tmdb) } } });
  const pick = (search || []).find((x) => x.ProviderIds && String(x.ProviderIds.Tmdb) === String(tmdb)) || (search || [])[0];
  if (!pick) return { id: target.Id, identified: false };
  await jfAdmin(req, 'POST', `/Items/RemoteSearch/Apply/${target.Id}?ReplaceAllImages=true`, pick);
  if (b.force) await jfAdmin(req, 'POST', `/Items/${target.Id}/Refresh?Recursive=true&MetadataRefreshMode=FullRefresh&ImageRefreshMode=FullRefresh&ReplaceAllMetadata=true&ReplaceAllImages=true`);
  console.log(`[jf] identified "${target.Name}" as tmdb ${tmdb}`);
  return { id: target.Id, identified: true };
}
// One item (movie, series, season, episode). mode 'full' re-probes the files (new audio/subtitle files).
async function jfRefresh(req, b) {
  if (!JF_ID.test(b.id || '')) throw new HttpError(400, 'Invalid item id');
  const mode = b.mode === 'full' ? 'FullRefresh' : 'Default';
  await jfAdmin(req, 'POST', `/Items/${b.id}/Refresh?Recursive=${b.recursive === false ? 'false' : 'true'}&MetadataRefreshMode=${mode}&ImageRefreshMode=${b.recursive === false ? 'None' : 'Default'}&ReplaceAllMetadata=false&ReplaceAllImages=false`);
  return { ok: true };
}
const profileView = (p) => ({ name: p.name, locked: !!p.pin, kids: !!p.kids });
function profilesList() { return Object.fromEntries(Object.entries(profilesDb).map(([id, p]) => [id, profileView(p)])); }
async function myProfile(req) {
  const u = await whoAmI(req), p = profilesDb[u.id] || {};
  return { id: u.id, ...profileView({ ...p, name: u.name }), adultsLocked: adultPins().length > 0 };
}
// body: { pin?: '1234' | '' (set/clear), kids?: bool, currentPin?: own PIN (to change/clear it, or to set kids), adultPin?: (to leave kids) }
async function updateProfile(req, b) {
  const u = await whoAmI(req), p = { ...(profilesDb[u.id] || {}), name: u.name };
  if (p.pin && (typeof b.pin === 'string' || b.kids === true)) tryPin(u.id, () => pinMatches(p.pin, b.currentPin));
  if (typeof b.kids === 'boolean' && b.kids !== !!p.kids) {
    if (!b.kids && adultPins().length) tryPin('adult', () => adultPins().some((h) => pinMatches(h, b.adultPin)));
    p.kids = b.kids;
    if (p.kids) delete p.pin;
  }
  if (typeof b.pin === 'string') {
    const pin = b.pin.trim();
    if (pin && p.kids) throw new HttpError(400, 'A kids profile has no PIN', 'kids_no_pin');
    if (pin && !/^\d{4}$/.test(pin)) throw new HttpError(400, 'The PIN must have 4 digits', 'pin_format');
    if (pin) p.pin = hashPin(pin); else delete p.pin;
  }
  profilesDb[u.id] = p; saveProfiles();
  return myProfile(req);
}
function unlockProfile(id, b) {
  const p = profilesDb[id];
  if (!p || !p.pin) return { ok: true };
  tryPin(id, () => pinMatches(p.pin, b && b.pin));
  return { ok: true };
}

// ── parental lock: on a kids profile, movies rated above 13 need an adult profile's PIN ─────
async function parentalCheck(req, b) {
  const u = await whoAmI(req), p = profilesDb[u.id];
  if (!p || !p.kids || b.type !== 'movie') return { locked: false };
  let certification = null;
  if (b.tmdb && C().tmdb.token) certification = certificationOf('movie', await tmdbDetails('movie', Number(b.tmdb)).catch(() => ({})));
  if (!certification && b.rating) certification = String(b.rating);
  const age = ratingAge(certification);
  return { locked: age != null && age > PARENTAL_MAX_AGE, certification, age, noAdult: !adultPins().length };
}
function parentalUnlock(b) {
  const pins = adultPins();
  if (!pins.length) throw new HttpError(403, 'No adult profile has a PIN yet', 'no_adult_pin');
  tryPin('adult', () => pins.some((h) => pinMatches(h, b && b.pin)));
  return { ok: true };
}

// ── what is in Jellyfin (titles added straight to its folders are not in Sonarr/Radarr) ─────────
// Read with the caller's own Jellyfin token; per user, 10 minutes. Map 'movie:<tmdb>' / 'show:<tmdb>' -> { id, rating, added }.
const jfAuth = (token) => ({ Authorization: `MediaBrowser Client="Cinema", Device="Cinema server", DeviceId="cinema-server", Version="${VERSION}", Token="${String(token).replace(/"/g, '')}"` });
async function jfGet(req, p) {
  return getJSON(need(C().jellyfin.url, 'Jellyfin URL') + p, { headers: jfAuth(req.headers['x-jellyfin-token']), timeout: 20000 });
}
async function jellyfinOwned(req) {
  if (!req.headers['x-jellyfin-token']) return new Map();
  const u = await whoAmI(req).catch(() => null);
  if (!u) return new Map();
  return cached(`jfown:${u.id}`, 10 * 60e3, async () => {
    const r = await jfGet(req, `/Items?userId=${u.id}&Recursive=true&IncludeItemTypes=Movie,Series&Fields=ProviderIds,DateCreated,Path&EnableImages=false&EnableUserData=false`);
    return (r.Items || []).map((it) => {
      const tmdb = Number((it.ProviderIds || {}).Tmdb || (it.ProviderIds || {}).tmdb) || null;
      return tmdb ? [kidsKey(it.Type === 'Series' ? 'show' : 'movie', tmdb), { id: it.Id, rating: it.OfficialRating || null, added: it.DateCreated || '', path: it.Path || null }] : null;
    }).filter(Boolean);
  }, { persist: false }).then((pairs) => { const owned = new Map(pairs); adoptJellyfinOnly(owned); return owned; }).catch(() => new Map());
}

// Series put straight into Jellyfin's folders get added to Sonarr on their existing folder: monitored for
// what is already there only, no search, so nothing is downloaded again. A folder Sonarr/Radarr can't see under
// their root folders (by name) is left alone.
const adoptTried = new Set();
let adopting = null;
function adoptJellyfinOnly(owned) {
  if (adopting) return;
  adopting = (async () => {
    const lib = await library();
    const todo = [...owned.entries()].filter(([k, j]) => {
      if (adoptTried.has(k) || !j.path) return false;
      const [type, id] = k.split(':');
      return type === 'show' && has('sonarr') && !lib.byTmdbShow.has(Number(id));   // series only (movies stay as they are)
    });
    for (const [k, j] of todo) {
      adoptTried.add(k);
      const [type, id] = k.split(':');
      try { const r = await adopt(type, Number(id), j.path); log('adopted from Jellyfin', k, JSON.stringify(r)); } catch (e) { log('adopt failed', k, e.message); }
    }
    if (todo.length) store.del('library');
  })().catch((e) => log('adopt failed', e.message)).finally(() => { adopting = null; });
}
async function adopt(type, tmdbId, jfPath) {
  const svc = type === 'show' ? 'sonarr' : 'radarr';
  const folder = jfPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop().toLowerCase();
  const roots = await arr(svc, '/api/v3/rootfolder');
  const hit = roots.flatMap((r) => r.unmappedFolders || []).find((f) => String(f.name).toLowerCase() === folder);
  if (!hit) return { skipped: `no unmapped folder named "${folder}" under ${svc}'s root folders` };
  if (type === 'show') {
    const card = await cardFromTmdb('show', tmdbId);
    if (!card.tvdb) return { skipped: 'no TVDB id' };
    const [found] = await arr('sonarr', `/api/v3/series/lookup?term=tvdb:${card.tvdb}`);
    if (!found) return { skipped: 'Sonarr lookup found nothing' };
    if (found.id) return { already: found.id };
    const s = await arr('sonarr', '/api/v3/series', { method: 'POST', body: JSON.stringify({ ...found, path: hit.path, qualityProfileId: await pickProfile('sonarr'),
      monitored: true, seasonFolder: true, addOptions: { monitor: 'existing', searchForMissingEpisodes: false, searchForCutoffUnmetEpisodes: false } }) });
    return { sonarr: s.id, path: hit.path };
  }
  const [found] = await arr('radarr', `/api/v3/movie/lookup?term=tmdb:${tmdbId}`);
  if (!found) return { skipped: 'Radarr lookup found nothing' };
  if (found.id) return { already: found.id };
  const m = await arr('radarr', '/api/v3/movie', { method: 'POST', body: JSON.stringify({ ...found, path: hit.path, qualityProfileId: await pickProfile('radarr'),
    monitored: true, minimumAvailability: 'released', addOptions: { searchForMovie: false } }) });
  return { radarr: m.id, path: hit.path };
}
// Cards Sonarr/Radarr don't know but Jellyfin has are in the library too (any depth of a response).
function markJellyfin(v, owned) {
  if (!owned.size || !v || typeof v !== 'object') return v;
  if (Array.isArray(v)) { v.forEach((x) => markJellyfin(x, owned)); return v; }
  if ((v.type === 'movie' || v.type === 'show') && v.tmdb && v.status === 'missing' && owned.has(kidsKey(v.type, v.tmdb))) { v.status = 'library'; v.jellyfinOnly = true; }
  for (const k of Object.keys(v)) if (v[k] && typeof v[k] === 'object') markJellyfin(v[k], owned);
  return v;
}

// ── kids profiles: only downloaded titles rated up to PARENTAL_MAX_AGE, and none of the adult screens ─
// req.kids is set by the router from the caller's Jellyfin token.
async function isKids(req) {
  if (!req.headers['x-jellyfin-token']) return false;
  try { const u = await whoAmI(req); return !!(profilesDb[u.id] && profilesDb[u.id].kids); } catch { return false; }
}
const kidsKey = (type, tmdb) => `${type}:${tmdb}`;
// Rating from TMDB for the region, else Jellyfin's, else what Radarr/Sonarr hold. Unknown = not allowed.
// Per kids user (their Jellyfin library is part of it); the last ones are kept for the image pre-fetch.
const kidsCatalogs = new Map();
async function kidsCatalog(req) {
  const u = req ? await whoAmI(req).catch(() => null) : null;
  const owned = req ? await jellyfinOwned(req) : new Map();
  const out = await cached(`kids:${lang()}:${region()}:${u ? u.id : '-'}`, 10 * 60e3, async () => {
    const lib = await library();
    const all = new Map();
    for (const m of lib.byTmdbMovie.values()) if (m.hasFile && m.tmdbId) all.set(kidsKey('movie', m.tmdbId), { type: 'movie', tmdb: m.tmdbId, cert: m.certification, added: (m.movieFile && m.movieFile.dateAdded) || m.added, arrGenres: m.genres });
    for (const x of lib.seriesById.values()) if (x.tmdbId && x.statistics && x.statistics.episodeFileCount > 0) all.set(kidsKey('show', x.tmdbId), { type: 'show', tmdb: x.tmdbId, tvdb: x.tvdbId, cert: x.certification, added: x.added, arrGenres: x.genres });
    for (const [k, j] of owned) {
      const [type, id] = k.split(':'), cur = all.get(k);
      all.set(k, { ...cur, type, tmdb: Number(id), cert: (cur && cur.cert) || null, jfRating: j.rating, added: (cur && cur.added) || j.added });
    }
    const items = await mapLimit([...all.values()], 6, async (it) => {
      const d = await tmdbDetails(it.type, it.tmdb);
      const certification = certificationOf(it.type, d) || it.jfRating || it.cert || null, age = ratingAge(certification);
      if (age == null || age > PARENTAL_MAX_AGE) return null;
      const card = await cardFromTmdb(it.type, it.tmdb);
      // categories: Sonarr/Radarr genres like the adult screen, TMDB's for titles only Jellyfin has
      const cats = it.arrGenres && it.arrGenres.length ? it.arrGenres : [...new Set((d.genres || []).flatMap((g) => TMDB_NAMES[g.id] || []))];
      return { card, tvdb: it.tvdb, added: it.added || '', genres: (d.genres || []).map((g) => g.name), cats };
    });
    const ok = items.filter(Boolean);
    return { items: ok, keys: ok.map((x) => kidsKey(x.card.type, x.card.tmdb)) };
  }, { persist: false });
  if (u) kidsCatalogs.set(u.id, out);
  return out;
}
async function kidsAllowed(req) { const c = await kidsCatalog(req); return new Set(c.keys); }
async function kidsRows(req, types) {
  const all = (await kidsCatalog(req)).items.filter((x) => types.includes(x.card.type));
  const rows = [];
  for (const type of types) {
    const recent = all.filter((x) => x.card.type === type).sort((a, b) => String(b.added).localeCompare(String(a.added))).slice(0, 20);
    rows.push({ id: `recent-${type}s`, titleKey: type === 'show' ? 'row.recentShows' : 'row.recentMovies', items: recent.map((x) => x.card) });
  }
  const byGenre = new Map();
  for (const x of all) for (const g of x.genres) { if (!byGenre.has(g)) byGenre.set(g, []); byGenre.get(g).push(x.card); }
  // Genre rows: newest first, kept short for older TVs.
  const newest = (a, b) => String(b.added || '').localeCompare(String(a.added || ''));
  const addedOf = new Map(all.map((x) => [kidsKey(x.card.type, x.card.tmdb), x.added]));
  [...byGenre.entries()].filter(([, v]) => v.length >= 2).sort((a, b) => b[1].length - a[1].length).slice(0, 10)
    .forEach(([g, v]) => rows.push({ id: `genre-${g}`, title: g, items: v.map((c) => ({ c, added: addedOf.get(kidsKey(c.type, c.tmdb)) }))
      .sort(newest).slice(0, 20).map((x) => x.c) }));
  if (types.length === 1) {   // Movies / Shows tabs: everything, A-Z
    const az = all.map((x) => x.card).sort((a, b) => String(a.title).localeCompare(String(b.title)));
    rows.push({ id: 'all', titleKey: 'row.kidsAll', items: az });
  }
  return withStatusRows({ rows: rows.filter((r) => r.items.length), errors: [] });
}
// Categories for a kids profile: the same two screens, built from its own catalog only.
async function kidsTitles(req) {
  const { items } = await kidsCatalog(req);
  return (type) => items.filter((x) => x.card.type === type)
    .map((x) => ({ tmdb: x.card.tmdb, tvdb: x.tvdb, added: x.added, rating: x.card.rating || 0, genres: x.cats }));
}
async function kidsCategory(req, type, key, sort, page) {
  if (sort === 'discover') throw new HttpError(403, 'Not available on a kids profile', 'kids_blocked');
  return genrePage((await kidsTitles(req))(type), type, key, sort, Math.max(1, Number(page) || 1));
}
// Subtitles for a kids profile: search, download and sync, only for titles in its catalog.
const kidsSubs = async (req, q) => { if (req.kids) await kidsGuard(req, q.type, Number(q.tmdb)); return q; };
async function kidsEpisodeSubs(req, b) {
  if (!req.kids) return b;
  const s = (await library()).seriesById.get(Number(b.seriesId));
  await kidsGuard(req, 'show', s ? s.tmdbId : 0);
  const ep = await arr('sonarr', `/api/v3/episode/${Number(b.episodeId)}`);
  if (ep.seriesId !== s.id) throw new HttpError(403, 'Not available on a kids profile', 'kids_blocked');
  return { seriesId: s.id, episodeId: ep.id };
}
async function kidsGuard(req, type, tmdbId) {
  if (!(await kidsAllowed(req)).has(kidsKey(type, tmdbId))) throw new HttpError(403, 'Not available on a kids profile', 'kids_blocked');
}
async function kidsFilter(req, items) { const ok = await kidsAllowed(req); return items.filter((c) => ok.has(kidsKey(c.type, c.tmdb))); }
const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
async function kidsSearch(req, q) {
  if (!q || q.trim().length < 2) return { items: [] };
  const want = fold(q.trim()), cat = await kidsCatalog(req);
  const local = cat.items.map((x) => x.card).filter((c) => fold(c.title).includes(want));
  const seen = new Set(local.map((c) => kidsKey(c.type, c.tmdb)));
  const tm = await search(q).then((r) => kidsFilter(req, r.items)).catch(() => []);
  const items = local.concat(tm.filter((c) => !seen.has(kidsKey(c.type, c.tmdb))));
  const lib = await library().catch(() => null);
  return { items: lib ? items.map((c) => ({ ...c, ...statusOf(lib, c.type, c) })) : items };
}
// Routes a kids profile cannot use at all (downloads, adding, settings, sync…). Subtitles are allowed: see kidsSubs.
const KIDS_BLOCKED = /^\/api\/(settings|add|releases|grab|episode\/search|season\/search|downloads|torrent|upcoming|sync|parental\/unlock)/;

// ── settings, status, public config ─────────────────────────────────────────
function checkPin(req) {
  const sec = C().security;
  if (sec.pin && req.headers['x-cinema-pin'] !== sec.pin) throw new HttpError(401, 'PIN required', 'pin_required');
}

async function testService(name) {
  const c = C()[name];
  const t0 = Date.now();
  const ok = (extra) => ({ state: 'ok', ms: Date.now() - t0, ...extra });
  try {
    switch (name) {
      case 'jellyfin': { if (!c.url) return { state: 'off' }; const r = await getJSON(c.url + '/System/Info/Public', { timeout: 6000 }); return ok({ version: r.Version, name: r.ServerName }); }
      case 'sonarr': case 'radarr': { if (!c.url || !c.apiKey) return { state: 'off' }; const r = await arr(name, '/api/v3/system/status', { timeout: 6000 }); return ok({ version: r.version }); }
      case 'prowlarr': { if (!c.url || !c.apiKey) return { state: 'off' }; const r = await getJSON(c.url + '/api/v1/system/status', { headers: { 'X-Api-Key': c.apiKey }, timeout: 6000 }); return ok({ version: r.version }); }
      case 'bazarr': { if (!c.url || !c.apiKey) return { state: 'off' }; const r = await getJSON(c.url + '/api/system/status', { headers: { 'X-API-KEY': c.apiKey }, timeout: 6000 }); return ok({ version: r.data && r.data.bazarr_version }); }
      case 'deluge': { if (!c.url || !c.password) return { state: 'off' }; delugeCookie = null; await deluge('web.connected'); return ok(); }
      case 'tmdb': { if (!c.token) return { state: 'off' }; await getJSON('https://api.themoviedb.org/3/configuration', { headers: { Authorization: 'Bearer ' + c.token }, timeout: 6000 }); return ok(); }
      case 'trakt': { if (!c.clientId) return { state: 'off' }; await trakt('/movies/trending?limit=1'); return ok(); }
      case 'omdb': { if (!c.apiKey) return { state: 'off' }; const r = await getJSON(`https://www.omdbapi.com/?i=tt0111161&apikey=${c.apiKey}`, { timeout: 6000 }); if (r.Response !== 'True') throw new Error(r.Error || 'invalid key'); return ok(); }
      default: return { state: 'off' };
    }
  } catch (e) { return { state: 'error', message: e.message.slice(0, 160) }; }
}
const SERVICES = ['jellyfin', 'sonarr', 'radarr', 'prowlarr', 'bazarr', 'deluge', 'tmdb', 'trakt', 'omdb'];
async function status() {
  const results = await Promise.all(SERVICES.map((s) => testService(s)));
  return { services: Object.fromEntries(SERVICES.map((s, i) => [s, results[i]])) };
}

async function options() {
  const prof = async (svc) => (has(svc) ? (await arr(svc, '/api/v3/qualityprofile').catch(() => [])).map((p) => p.name) : []);
  return { sonarrProfiles: await prof('sonarr'), radarrProfiles: await prof('radarr') };
}

function publicConfig() {
  const c = C();
  return { app: 'cinema', version: VERSION, jellyfinUrl: c.jellyfin.url || null, metadataLanguage: lang(), region: region(),
    pinRequired: !!c.security.pin, ready: !!c.tmdb.token };
}

// ── HTTP ────────────────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((res, rej) => {
    let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e5) req.destroy(); });
    req.on('end', () => { try { res(b ? JSON.parse(b) : {}); } catch { rej(new HttpError(400, 'Invalid JSON')); } });
  });
}
const body = (fn) => async (m, u, req) => fn(await readBody(req));
const routes = [
  ['GET', /^\/health$/, () => ({ ok: true, version: VERSION, cache: store.stats(), prefetch: lastWarm, prefetching: !!warming, jellyfinKey: { set: !!C().jellyfin.apiKey, ...keyStatus } })],
  ['GET', /^\/api\/public$/, () => publicConfig()],
  ['GET', /^\/api\/settings$/, (m, u, req) => { checkPin(req); return { settings: config.masked(), pinRequired: !!C().security.pin }; }],
  ['PUT', /^\/api\/settings$/, async (m, u, req) => { const patch = await readBody(req); checkPin(req); config.update(patch); clearCaches(false); delugeCookie = null; warm(false); return { ok: true, settings: config.masked() }; }],
  ['GET', /^\/api\/settings\/status$/, () => status()],
  ['GET', /^\/api\/settings\/options$/, () => options()],
  ['GET', /^\/api\/because\/(show|movie)\/(\d+)$/, (m, u, req) => because(req, m[1], Number(m[2]))],
  ['GET', /^\/api\/home$/, (m, u, req) => (req.kids ? kidsRows(req, ['movie', 'show']) : home())],
  ['GET', /^\/api\/categories$/, (m, u, req) => (req.kids ? kidsTitles(req).then((of) => groupGenres(of, false)) : categories())],
  ['GET', /^\/api\/category\/(show|movie)\/([a-z0-9-]{1,40})$/, (m, u, req) => (req.kids ? kidsCategory(req, m[1], m[2], u.searchParams.get('sort'), u.searchParams.get('page')) : category(m[1], m[2], u.searchParams.get('sort'), u.searchParams.get('page')))],
  ['GET', /^\/api\/browse\/(show|movie)$/, (m, u, req) => (req.kids ? kidsRows(req, [m[1]]) : browse(m[1]))],
  ['GET', /^\/api\/search$/, async (m, u, req) => {
    const q = u.searchParams.get('q');
    if (!req.kids) return search(q);
    return kidsSearch(req, q);
  }],
  ['GET', /^\/api\/item\/(show|movie)\/(\d+)$/, async (m, u, req) => {
    if (!req.kids) return item(m[1], Number(m[2]));
    await kidsGuard(req, m[1], Number(m[2]));
    const d = await item(m[1], Number(m[2]));
    return { ...d, recommendations: await kidsFilter(req, d.recommendations || []) };
  }],
  ['GET', /^\/api\/profiles$/, () => profilesList()],
  ['GET', /^\/api\/kids\/allowed$/, async (m, u, req) => ({ kids: await isKids(req), keys: (await isKids(req)) ? (await kidsCatalog(req)).keys : null })],
  ['GET', /^\/api\/profile\/me$/, (m, u, req) => myProfile(req)],
  ['PUT', /^\/api\/profile\/me$/, async (m, u, req) => updateProfile(req, await readBody(req))],
  ['POST', /^\/api\/profile\/([\w-]{1,64})\/unlock$/, async (m, u, req) => unlockProfile(m[1], await readBody(req))],
  ['POST', /^\/api\/parental\/check$/, async (m, u, req) => parentalCheck(req, await readBody(req))],
  ['POST', /^\/api\/parental\/unlock$/, body(parentalUnlock)],
  ['GET', /^\/api\/person\/(\d+)$/, async (m, u, req) => {
    const p = await person(Number(m[1]));
    if (!req.kids) return p;
    const rows = [];
    for (const r of p.rows) { const items = await kidsFilter(req, r.items); if (items.length) rows.push({ ...r, items }); }
    return { ...p, rows };
  }],
  ['POST', /^\/api\/add$/, body(add)],
  ['GET', /^\/api\/releases\/(show|movie)\/(\d+)$/, (m, u) => releases(m[1], Number(m[2]), u.searchParams.get('season'), u.searchParams.get('episodeId'))],
  ['POST', /^\/api\/grab$/, body(grab)],
  ['GET', /^\/api\/season\/(\d+)\/(\d+)$/, async (m, u, req) => {
    if (req.kids) await kidsGuard(req, 'show', Number(m[1]));
    return season(Number(m[1]), Number(m[2])).catch(async (e) => {
      if (e.code !== 'not_in_library') throw e;
      return jellyfinSeason(req, Number(m[1]), Number(m[2]));   // only in Jellyfin
    });
  }],
  ['POST', /^\/api\/episode\/search$/, body(episodeSearch)],
  ['POST', /^\/api\/season\/search$/, body(seasonSearch)],
  ['POST', /^\/api\/episode\/subtitles$/, async (m, u, req) => episodeSubtitles(await kidsEpisodeSubs(req, await readBody(req)))],
  ['GET', /^\/api\/subs\/state$/, async (m, u, req) => subsState(await kidsSubs(req, Object.fromEntries(u.searchParams)))],
  ['GET', /^\/api\/subs\/candidates$/, async (m, u, req) => subsCandidates(await kidsSubs(req, Object.fromEntries(u.searchParams)))],
  ['POST', /^\/api\/subs\/download$/, async (m, u, req) => subsDownload(await kidsSubs(req, await readBody(req)))],
  ['POST', /^\/api\/subs\/sync$/, async (m, u, req) => subsSync(await kidsSubs(req, await readBody(req)))],
  ['GET', /^\/api\/subs\/peek\/([a-f0-9]{32})$/i, (m, u, req) => subsPeek(req, m[1], u.searchParams.get('source'))],
  ['GET', /^\/api\/downloads$/, () => downloads()],
  ['GET', /^\/api\/torrents$/, () => torrents()],
  ['POST', /^\/api\/torrents\/session$/, body(sessionAction)],
  ['GET', /^\/api\/torrent\/([a-fA-F0-9]{40})$/, (m) => torrentDetail(m[1])],
  ['POST', /^\/api\/torrent\/([a-fA-F0-9]{40})\/(\w+)$/, async (m, u, req) => torrentAction(m[1], m[2], await readBody(req))],
  ['GET', /^\/api\/upcoming$/, () => upcoming()],
  ['GET', /^\/api\/jf\/libraries$/, (m, u, req) => jfLibraries(req)],
  ['POST', /^\/api\/jf\/scan$/, async (m, u, req) => jfScan(req, await readBody(req))],
  ['GET', /^\/api\/jf\/scan\/status$/, (m, u, req) => jfScanStatus(req)],
  ['POST', /^\/api\/jf\/identify$/, async (m, u, req) => jfIdentify(req, await readBody(req))],
  ['POST', /^\/api\/jf\/refresh$/, async (m, u, req) => jfRefresh(req, await readBody(req))],
  ['GET', /^\/api\/jf\/streams\/(movie|show)\/(\d+)$/, (m, u, req) => jfStreams(req, m[1], m[2], u.searchParams.get('q'))],
  ['GET', /^\/api\/progress$/, (m, u, req) => (req.kids ? { items: {} } : progress())],
  ['POST', /^\/api\/sync$/, body((b) => syncNow(b && b.scope))],
  ['GET', /^\/api\/sync\/attention$/, () => attention()],
  ['POST', /^\/api\/sync\/resolve$/, body(resolve)],
  ['POST', /^\/api\/trailer\/youtube$/, async (m, u, req) => trailerOnTv(req, await readBody(req))],
  ['POST', /^\/api\/trailer\/prepare$/, async (m, u, req) => {
    const { id } = await readBody(req);
    const l = lang(), subLangs = [...new Set([l, l.slice(0, 2), 'en'])].join(',');
    return trailers.prepare(id, subLangs);
  }],
  ['GET', /^\/api\/trailer\/status\/([\w-]{6,20})$/, (m) => trailers.status(m[1])],
  ['GET', /^\/api\/trailer\/([\w-]{6,20})\/subs\/([\w-]{2,10})$/, (m) => trailers.subtitles(m[1], m[2])],
];

const WEB = path.join(__dirname, 'web');
// TMDB images through this server: older TVs (Tizen 5.5) can no longer open image.tmdb.org's HTTPS CDN,
// and a LAN copy is faster anyway. Kept in DATA_DIR/img; API responses point at /img/... on this host.
const IMG_DIR = path.join(config.DATA_DIR, 'img');
const IMG_TYPES = { jpg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml' };
const imgLocal = (size, file) => path.join(IMG_DIR, `${size}_${file}`);
const imgFetching = new Map();
// Download one TMDB image into the cache (once, even with concurrent callers); resolves to its local path.
function cacheImage(size, file) {
  const local = imgLocal(size, file);
  if (fs.existsSync(local)) return Promise.resolve(local);
  if (imgFetching.has(local)) return imgFetching.get(local);
  const p = (async () => {
    const r = await fetch(`https://image.tmdb.org/t/p/${size}/${file}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new HttpError(r.status === 404 ? 404 : 502, `TMDB image ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    fs.mkdirSync(IMG_DIR, { recursive: true });
    fs.writeFileSync(local + '.tmp', buf); fs.renameSync(local + '.tmp', local);
    return local;
  })().finally(() => imgFetching.delete(local));
  imgFetching.set(local, p);
  return p;
}
async function serveImage(res, size, file) {
  const headers = { 'Content-Type': IMG_TYPES[file.split('.').pop()], 'Cache-Control': 'public, max-age=31536000, immutable', 'Access-Control-Allow-Origin': '*' };
  try {
    const local = await cacheImage(size, file), st = fs.statSync(local);
    res.writeHead(200, { ...headers, 'Content-Length': st.size }); fs.createReadStream(local).pipe(res);
  } catch (e) { if (e.status !== 404) log('img', size, file, e.message); res.writeHead(e.status || 502); res.end(); }
}
// Every TMDB image URL inside a value (cards, rows, title pages), as [size, file].
function imageRefs(value, out = new Map()) {
  const re = /https:\/\/image\.tmdb\.org\/t\/p\/(w\d{2,4}|h\d{2,4}|original)\/([\w-]{4,80}\.(?:jpg|png|svg))/g;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  let m; while ((m = re.exec(text))) out.set(m[1] + '/' + m[2], [m[1], m[2]]);
  return out;
}
// Pre-download images so the TVs never wait on TMDB: every row on Home/Shows/Movies, the kids rows, and for
// every title in the library its title page (backdrop, logo, cast, seasons).
async function warmImages(snaps) {
  const refs = new Map();
  snaps.forEach((s) => imageRefs(s, refs));
  const lib = await library().catch(() => null);
  if (lib) {
    const owned = [...lib.byTmdbMovie.values()].filter((m) => m.hasFile && m.tmdbId).map((m) => ['movie', m.tmdbId])
      .concat([...lib.seriesById.values()].filter((x) => x.tmdbId && x.statistics && x.statistics.episodeFileCount > 0).map((x) => ['show', x.tmdbId]));
    await mapLimit(owned, 4, async ([type, id]) => {
      const d = await tmdbDetails(type, id);
      imageRefs(await cardFromTmdb(type, id), refs);
      ((d.credits && d.credits.cast) || []).slice(0, 14).forEach((c) => c.profile_path && refs.set('w185' + c.profile_path, ['w185', c.profile_path.slice(1)]));
      (d.seasons || []).forEach((x) => x.poster_path && refs.set('w342' + x.poster_path, ['w342', x.poster_path.slice(1)]));
    });
  }
  const missing = [...refs.values()].filter(([size, file]) => !fs.existsSync(imgLocal(size, file)));
  let ok = 0;
  await mapLimit(missing, 6, async ([size, file]) => { await cacheImage(size, file); ok++; });
  return { images: refs.size, downloaded: ok };
}
function pruneImages() {   // drop images not used for 60 days
  let n = 0;
  try {
    for (const f of fs.readdirSync(IMG_DIR)) {
      const p = path.join(IMG_DIR, f);
      if (Date.now() - fs.statSync(p).atimeMs > 60 * DAY) { fs.unlinkSync(p); n++; }
    }
  } catch { /* no dir yet */ }
  if (n) log(`pruned ${n} cached images`);
}
http.createServer(async (req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Cinema-Pin, X-Jellyfin-Token', 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  const u = new URL(req.url, 'http://x');
  const im = req.method === 'GET' && u.pathname.match(/^\/img\/(w\d{2,4}|h\d{2,4}|original)\/([\w-]{4,80}\.(?:jpg|png|svg))$/);
  if (im) return serveImage(res, im[1], im[2]);
  const tf = req.method === 'GET' && u.pathname.match(/^\/trailers\/([\w-]{6,20})\.mp4$/);
  if (tf) return trailers.serve(req, res, tf[1]);
  const tm = req.method === 'GET' && u.pathname.match(/^\/trailer\/([\w-]{6,20})$/);
  if (tm) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'strict-origin-when-cross-origin' }); return res.end(trailerPage(tm[1])); }
  if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/settings')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(WEB, 'settings.html')));
  }
  for (const [method, re, fn] of routes) {
    const m = u.pathname.match(re);
    if (m && req.method === method) {
      try {
        req.kids = u.pathname.startsWith('/api/') && !u.pathname.startsWith('/api/profile') ? await isKids(req) : false;
        if (req.kids && KIDS_BLOCKED.test(u.pathname)) throw new HttpError(403, 'Not available on a kids profile', 'kids_blocked');
        let result = await fn(m, u, req);
        if (req.method === 'GET' && /^\/api\/(home|browse|category|search|item|person)/.test(u.pathname)) result = markJellyfin(result, await jellyfinOwned(req));
        const out = JSON.stringify(result).replace(/https:\/\/image\.tmdb\.org\/t\/p\//g, `http://${req.headers.host}/img/`);
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' }); return res.end(out);
      } catch (e) {
        if (e.status !== 401) log(req.method, u.pathname, e.message);
        res.writeHead(e.status || 500, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: e.message, code: e.code || null }));
      }
    }
  }
  res.writeHead(404, cors); res.end();
}).listen(PORT, '0.0.0.0', () => {
  log(`Cinema ${VERSION} listening on :${PORT} (data: ${config.DATA_DIR})`);
  store.prune(); pruneImages();
  library().catch(() => {});                    // live library state ready before the first request
  setTimeout(() => warm(false), 3000);          // fill whatever is missing or stale
  scheduleDaily(4, () => warm(true));           // full refresh every day at 04:00
});
