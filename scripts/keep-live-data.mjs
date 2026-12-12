#!/usr/bin/env node
// Run by the workflow when fetch.mjs failed on a push. The committed
// site/data/hot.json is only a snapshot and is usually older than what is live, so
// deploying it would roll the page back. This puts the live copy in its place when
// that copy is at least as new; when the live copy cannot be read, it exits non-zero
// so the build stops and the last good deployment stays.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../site/data/hot.json');
const LIVE_URL = 'https://news.hackerfun.org/data/hot.json';
const valid = (d) => d && typeof d.updatedAt === 'string' && Array.isArray(d.sources) && d.sources.length > 0;

let committed = null;
try { committed = JSON.parse(await readFile(OUT, 'utf8')); } catch {}

let live = null;
try {
  const res = await fetch(LIVE_URL, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
  if (res.ok) live = await res.json();
  else console.log(`live data: HTTP ${res.status}`);
} catch (err) { console.log(`live data: ${err.message}`); }

if (!valid(live)) {
  console.log('The fetch failed and the live data could not be read; stopping so the live site keeps its data.');
  process.exit(1);
}
if (valid(committed) && Date.parse(committed.updatedAt) > Date.parse(live.updatedAt)) {
  console.log(`keeping the committed data (${committed.updatedAt}); it is newer than the live copy (${live.updatedAt})`);
} else {
  await writeFile(OUT, JSON.stringify(live, null, 1) + '\n');
  console.log(`using the live data (${live.updatedAt}) instead of the committed snapshot (${committed?.updatedAt ?? 'none'})`);
}
