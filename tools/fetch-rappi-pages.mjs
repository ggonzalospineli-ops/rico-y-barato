// Baja la página de cada local de Rappi y guarda lo que el scrapeo de menús no trae:
// foto de cada producto (por product_id), precios del día, envío, demora, logo, portada y calificación.
//
// Uso: node tools/fetch-rappi-pages.mjs <rappi_todos_productos.json> [--out data/rappi-pages.json] [--delay 1000]
//      [--home data/home.json]
// Es reanudable: cada local queda en .cache/pages/<id>.json y no se vuelve a pedir.
// Uso personal y a ritmo de persona (una página por segundo).
//
// Desde el 29/11/2026 Rappi arma el menú solo con cookies (ver importers/rappi-astro.js): se entra como
// invitado con la dirección de data/home.json. Las páginas nuevas no traen ubicación, horarios, dirección
// ni cantidad de reseñas: se conservan los que ya estaban en la caché.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { guestSession } from '../importers/rappi-astro.js';

const args = process.argv.slice(2);
const flag = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : def; };
const out = flag('--out', new URL('../data/rappi-pages.json', import.meta.url));
const delay = +flag('--delay', 1000);
const home = JSON.parse(readFileSync(flag('--home', new URL('../data/home.json', import.meta.url)), 'utf8'));
// --refresh <texto>: vuelve a pedir los locales cuya URL lo contenga aunque estén en caché (p. ej. "mcdonalds").
const refresh = flag('--refresh', null);
// --max-age-hours N: vuelve a pedir las páginas bajadas hace más de N horas (sin borrarlas: se mezclan).
const maxAgeHours = flag('--max-age-hours', null);
const input = args[0];
if (!input) { console.error('Falta el JSON de productos de Rappi.'); process.exit(1); }

const cacheDir = new URL('../.cache/pages/', import.meta.url);
mkdirSync(cacheDir, { recursive: true });
const scrape = JSON.parse(readFileSync(input, 'utf8'));
const urls = [...new Set(scrape.restaurants.map(r => r.url).filter(Boolean))];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let session = await guestSession(home);

function extract(store) {
  const products = {}, prices = {}, names = {};
  for (const p of store.products) {
    const file = p.image?.match(/\/products\/([^?]+)/)?.[1];
    if (file) products[p.id] = file;
    if (p.name) names[p.id] = p.name; // en las cadenas grandes el id de la página no es el del menú: se cruza por nombre
    if (p.price != null) prices[p.id] = [p.price, p.original ?? p.price];
  }
  return {
    v: VERSION, fetchedAt: new Date().toISOString(),
    name: store.name, status: store.status,
    deliveryPrice: store.deliveryPrice, eta: store.eta,
    logo: store.logo, background: store.cover, score: store.score,
    products, prices, names,                         // prices: id → [precio, precio sin descuento]
  };
}

// Subir VERSION cuando extract() guarde campos nuevos: las entradas viejas de la caché se vuelven a pedir.
const VERSION = 4;
const fresh = file => {
  try {
    const p = JSON.parse(readFileSync(file, 'utf8'));
    return p.v === VERSION && (maxAgeHours == null || Date.now() - Date.parse(p.fetchedAt) < maxAgeHours * 3600e3);
  } catch { return false; }
};

let fetched = 0, cached = 0, failed = [];
for (const [i, url] of urls.entries()) {
  const id = url.split('/').pop();
  const file = new URL(`${encodeURIComponent(id)}.json`, cacheDir);
  if (existsSync(file) && fresh(file) && !(refresh && url.includes(refresh))) { cached++; continue; }
  try {
    let store;
    try { store = await session.store(url); }
    catch (e) {
      if (e.message === 'anti-bot') throw e;
      // Un 429/500 o el token de invitado vencido: se espera, se renueva la sesión y se reintenta una vez.
      await sleep(10000); session = await guestSession(home); store = await session.store(url);
    }
    if (!store) throw new Error('sin cobertura en la dirección');
    const page = { url, ...extract(store) };
    // Un local cerrado no muestra su menú, y la página nueva no trae ubicación, horarios ni reseñas:
    // se conserva lo que ya conocíamos.
    try {
      const old = JSON.parse(readFileSync(file, 'utf8'));
      for (const k of ['storeId', 'brandName', 'address', 'location', 'schedule', 'weekSchedules', 'reviews']) page[k] = old[k] ?? null;
      for (const k of ['deliveryPrice', 'eta', 'logo', 'background', 'score']) page[k] ??= old[k] ?? null;
      page.products = { ...(old.products || {}), ...page.products };
      page.names = { ...(old.names || {}), ...page.names };
      if (!Object.keys(page.prices).length) page.prices = old.prices || {};
    } catch {}
    writeFileSync(file, JSON.stringify(page));
    fetched++;
  } catch (e) {
    failed.push(`${url} (${e.message})`);
  }
  if ((i + 1) % 25 === 0) console.log(`${i + 1}/${urls.length} · nuevos ${fetched} · en caché ${cached} · fallidos ${failed.length}`);
  await sleep(delay);
}

const pages = {};
for (const url of urls) {
  const file = new URL(`${encodeURIComponent(url.split('/').pop())}.json`, cacheDir);
  if (existsSync(file)) pages[url] = JSON.parse(readFileSync(file, 'utf8'));
}
writeFileSync(out, JSON.stringify(pages));

// Foto de precios del día para el historial: data/prices/AAAA-MM-DD.json = { url: { productId: precio } }.
const day = new Date().toLocaleDateString('sv'); // AAAA-MM-DD en hora local (Argentina), no UTC
const pricesDir = new URL('../data/prices/', import.meta.url);
mkdirSync(pricesDir, { recursive: true });
// Se mezcla con lo que ya haya del día: correrlo para algunos locales no borra los precios de los demás.
const dayFile = new URL(`${day}.json`, pricesDir);
const snapshot = existsSync(dayFile) ? JSON.parse(readFileSync(dayFile, 'utf8')) : {};
for (const [url, p] of Object.entries(pages)) {
  // Solo lo bajado hoy: un local que falló no repite en el historial su precio de otro día.
  if (!p.prices || new Date(p.fetchedAt).toLocaleDateString('sv') !== day) continue;
  snapshot[url] = Object.fromEntries(Object.entries(p.prices).map(([id, [price]]) => [id, price]));
}
writeFileSync(dayFile, JSON.stringify(snapshot));
console.log(`precios del ${day}: ${Object.values(snapshot).reduce((n, s) => n + Object.keys(s).length, 0)} productos`);
console.log(`listo: ${Object.keys(pages).length}/${urls.length} locales · fallidos ${failed.length}`);
if (failed.length) console.log(failed.slice(0, 20).join('\n'));
// Si falló la mayoría, algo cambió en Rappi (pasó el 29/11/2026): error, para no publicar datos viejos como nuevos.
if (failed.length > (fetched + failed.length) / 2) { console.error(`Fallaron ${failed.length} de ${fetched + failed.length} locales`); process.exit(1); }
