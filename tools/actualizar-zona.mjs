// Baja (o actualiza) el menú de cada local de una zona como invitado de Rappi, con la dirección de la zona.
// La lista de locales sale del relevamiento hecho una vez desde Chrome (tools/rappi-scrape.js → lista.json).
//
//   node tools/actualizar-zona.mjs <zona> [--dir F:\UserData\rappi-zonas] [--max-age-hours 20] [--delay 1000]
//
// La dirección (lat, lng, address) sale de data/zonas.json. Escribe <dir>/<zona>/locales/<id>.json en el
// mismo formato que el extractor de Chrome; después tools/import-zona.mjs arma el catálogo.

import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { guestSession } from '../importers/rappi-astro.js';

const args = process.argv.slice(2);
const flag = (name, def = null) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : def; };
const base = flag('--dir', 'F:\\UserData\\rappi-zonas');
const maxAge = +flag('--max-age-hours', 20);
const delay = +flag('--delay', 1000);
const zona = args[0];
const z = JSON.parse(readFileSync(new URL('../data/zonas.json', import.meta.url), 'utf8')).zonas.find(x => x.id === zona);
if (!z) { console.error(`La zona "${zona}" no está en data/zonas.json`); process.exit(1); }

const dir = join(base, zona);
// Un local por número: Rappi a veces lo lista con dos links ("118666-mcdonald-s" y "118666-mcdonalds").
const seen = new Set();
const items = JSON.parse(readFileSync(join(dir, 'lista.json'), 'utf8')).items
  .filter(it => { const n = it.url.match(/\/restaurantes\/(\d+)/)?.[1]; return n && !seen.has(n) && seen.add(n); });
mkdirSync(join(dir, 'locales'), { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let session = await guestSession(z);

let fetched = 0, cached = 0, uncovered = 0;
const failed = [];
for (const [i, it] of items.entries()) {
  const id = it.url.split('/').pop();
  const file = join(dir, 'locales', `${id}.json`);
  if (existsSync(file) && Date.now() - statSync(file).mtimeMs < maxAge * 3600e3) { cached++; continue; }
  try {
    let store;
    try { store = await session.store(it.url); }
    catch (e) {
      if (e.message === 'anti-bot') throw e;
      await sleep(10000); session = await guestSession(z); store = await session.store(it.url);
    }
    if (!store) { uncovered++; continue; }
    // De noche Rappi achica el radio y marca "Sin cobertura en tu zona" a locales que de día entregan:
    // si ya teníamos su menú, se conserva.
    if (/sin cobertura/i.test(store.status || '') && existsSync(file)) {
      const old = JSON.parse(readFileSync(file, 'utf8'));
      if (old.products?.length && !/sin cobertura/i.test(old.status || '')) { uncovered++; continue; }
    }
    // Un local cerrado puede venir sin menú: se conserva el que ya teníamos.
    if (!store.products.length && existsSync(file)) {
      const old = JSON.parse(readFileSync(file, 'utf8'));
      store.products = old.products || [];
    }
    writeFileSync(file, JSON.stringify({ url: it.url, storeId: +(id.match(/^\d+/)?.[0]) || null, ...store, listing: it,
      fetchedAt: new Date().toISOString() }));
    fetched++;
  } catch (e) {
    failed.push(`${id} (${e.message})`);
    if (e.message === 'anti-bot') { console.log('Rappi pidió confirmar que sos humano: se frena (no se esquiva).'); break; }
  }
  if ((i + 1) % 25 === 0) console.log(`${i + 1}/${items.length} · nuevos ${fetched} · al día ${cached} · sin cobertura ${uncovered} · fallidos ${failed.length}`);
  await sleep(delay);
}
console.log(`${zona}: ${fetched} bajados · ${cached} al día · ${uncovered} sin cobertura · ${failed.length} fallidos`);
if (failed.length) console.log(failed.slice(0, 20).join('\n'));
