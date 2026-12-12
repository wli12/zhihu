// Builds site/movies/data/movies.json: Douban Top 250 + IMDb Top 250, merged so a
// film on both lists is one record (one mark covers both lists).
//
// Douban list: weekly public snapshot from github.com/freez-5/douban-top250-tracker.
// IMDb list:   scripts/movies/imdb-top250.json (snapshot with hand-added Chinese titles).
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const DOUBAN_URL =
  'https://raw.githubusercontent.com/freez-5/douban-top250-tracker/master/data/douban/current.json';
const OUT = new URL('../site/movies/data/movies.json', import.meta.url);
const IMDB = new URL('./movies/imdb-top250.json', import.meta.url);
// The list as last published, to carry each film's earlier ids forward (see below).
const PREVIOUS_URL = 'https://news.hackerfun.org/movies/data/movies.json';

const norm = (s) => (s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

const res = await fetch(DOUBAN_URL, { signal: AbortSignal.timeout(30000) });
if (!res.ok) throw new Error(`Douban snapshot: HTTP ${res.status}`);
const douban = await res.json();
if (!Array.isArray(douban.movies) || douban.movies.length < 200) {
  throw new Error('Douban snapshot looks incomplete');
}
const imdb = JSON.parse(await readFile(IMDB, 'utf8'));

const films = douban.movies.map((m) => {
  const did = (m.douban_url.match(/subject\/(\d+)/) || [])[1];
  return {
    id: 'd' + did,
    zh: m.title,
    orig: m.original_title || '',
    year: parseInt(m.year, 10) || null,
    region: m.region || '',
    genre: m.genre || '',
    dir: (m.director || '').split(/\s{2,}|主演/)[0].trim(),
    db: { rank: m.rank, score: m.rating, id: did },
  };
});

const byTitle = new Map();
for (const f of films) byTitle.set(norm(f.zh), f);

for (const e of imdb) {
  const im = { rank: e.rank, score: e.score, ...(e.tt ? { tt: e.tt } : {}) };
  const key = e.tt || 'i-' + norm(e.title);
  const hit = byTitle.get(norm(e.zh));
  if (hit && hit.year && Math.abs(hit.year - e.year) <= 1) {
    hit.imdb = im;
    hit.alt = key; // marks made before the film joined the Douban list still resolve
    if (!hit.orig) hit.orig = e.title;
  } else {
    films.push({ id: key, zh: e.zh, orig: e.title, year: e.year, imdb: im });
  }
}

// ---- Earlier ids ----
// A film's id is its Douban id while it is on the Douban list and its IMDb key
// otherwise, so it changes when the film joins or leaves the Douban list, or when
// Douban renumbers it. The page keeps marks under the id they were made with; alts
// lists every id the film has had, so those marks still find it.
async function previousFilms() {
  try {
    const r = await fetch(PREVIOUS_URL, { signal: AbortSignal.timeout(20000) });
    if (r.ok) { const d = await r.json(); if (Array.isArray(d.films)) return d.films; }
  } catch {}
  try { const d = JSON.parse(await readFile(OUT, 'utf8')); if (Array.isArray(d.films)) return d.films; } catch {}
  return [];
}
const before = await previousFilms();
const keysOf = (f) => [
  f.id && 'id:' + f.id, f.db?.id && 'db:' + f.db.id, f.imdb?.tt && 'tt:' + f.imdb.tt,
  f.alt && 'id:' + f.alt, ...(f.alts ?? []).map((a) => 'id:' + a),
].filter(Boolean);
const titleKeyOf = (f) => f.zh && f.year ? `zh:${norm(f.zh)}:${f.year}` : null;
const prevByKey = new Map(), prevByTitle = new Map();
for (const p of before) {
  for (const k of keysOf(p)) if (!prevByKey.has(k)) prevByKey.set(k, p);
  const t = titleKeyOf(p);
  if (t) prevByTitle.set(t, prevByTitle.has(t) ? null : p); // ambiguous titles match nothing
}
const currentIds = new Set(films.map((f) => f.id));
for (const f of films) {
  const matches = new Set(keysOf(f).map((k) => prevByKey.get(k)).filter(Boolean));
  if (!matches.size && prevByTitle.get(titleKeyOf(f))) matches.add(prevByTitle.get(titleKeyOf(f)));
  const ids = new Set();
  for (const p of matches) for (const id of [p.id, p.alt, ...(p.alts ?? [])]) if (id) ids.add(id);
  ids.delete(f.id); ids.delete(f.alt);
  for (const id of ids) if (currentIds.has(id)) ids.delete(id); // never claim another film's id
  if (ids.size) f.alts = [...ids].sort();
}
console.log(`${films.filter((f) => f.alts).length} films carry earlier ids`);

await mkdir(new URL('.', OUT), { recursive: true });
const body = films.map((f) => JSON.stringify(f)).join(',\n');
await writeFile(
  OUT,
  `{"doubanAsOf":${JSON.stringify(douban.timestamp.slice(0, 10))},"imdbAsOf":"2026-06-02","films":[\n${body}\n]}\n`,
);
const both = films.filter((f) => f.db && f.imdb).length;
console.log(`${films.length} films (${both} on both lists) → ${OUT.pathname}`);
