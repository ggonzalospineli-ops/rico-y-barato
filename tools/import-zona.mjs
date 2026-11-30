// Genera el catálogo de una zona (otra dirección de entrega) a partir del relevamiento hecho desde Chrome
// con tools/rappi-receiver.mjs + tools/rappi-scrape.js.
//
//   node tools/import-zona.mjs <zona> [--address "Leopardi 140, Villa Luro, CABA" --lat -34.63923 --lng -58.4976]
//        [--dir F:\UserData\rappi-zonas] [--label "Villa Luro"]
//
// Lee <dir>/<zona>/lista.json y <dir>/<zona>/locales/*.json y escribe data/zonas/<zona>/rappi-catalog.json
// y la entrada de la zona en data/zonas.json (lo que muestra el selector de dirección de la app).
// Horarios y coordenadas: la página nueva de Rappi no los trae; se reusan de .cache/pages/ (relevamiento de
// Billinghurst) cuando el local es el mismo. Para el resto, la distancia sale del listado de Rappi.

import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { convert } from '../importers/rappi.js';

const args = process.argv.slice(2);
const flag = (name, def = null) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : def; };
const base = flag('--dir', 'F:\\UserData\\rappi-zonas');
const flagAddress = flag('--address'), flagLat = flag('--lat'), flagLng = flag('--lng'), flagLabel = flag('--label');
const zona = args[0];
// Sin --address/--lat/--lng se usan los de la zona en data/zonas.json.
const indexFile = new URL('../data/zonas.json', import.meta.url);
const known = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, 'utf8')).zonas.find(z => z.id === zona) : null;
const address = flagAddress ?? known?.address, lat = +(flagLat ?? known?.lat), lng = +(flagLng ?? known?.lng);
const label = flagLabel ?? known?.label;
if (!zona || !address || !Number.isFinite(lat) || !Number.isFinite(lng)) {
  console.error('Uso: node tools/import-zona.mjs <zona> [--address "..." --lat N --lng N] [--label "..."]');
  process.exit(1);
}
const dir = join(base, zona);
const readJson = p => JSON.parse(readFileSync(p, 'utf8'));
const lista = readJson(join(dir, 'lista.json'));
const listing = new Map(lista.items.map(x => [x.url, x]));
const files = readdirSync(join(dir, 'locales')).filter(f => f.endsWith('.json'));
const locales = files.map(f => readJson(join(dir, 'locales', f)));

const oldPages = new URL('../.cache/pages/', import.meta.url);
const oldPage = url => {
  const file = new URL(`${encodeURIComponent(url.split('/').pop())}.json`, oldPages);
  try { return existsSync(file) ? readJson(file) : null; } catch { return null; }
};

const scrapedAt = locales.map(l => l.fetchedAt).sort().pop() || new Date().toISOString();
const scrape = { source: 'Rappi', delivery_address: lista.address || address, scraped_at: scrapedAt, restaurants: [] };
const pages = {}, popular = {};
let reused = 0, sinMenu = 0;
// Rappi a veces lista el mismo local con dos links ("118666-mcdonald-s" y "118666-mcdonalds"): uno por número.
const storeNum = url => url.match(/\/restaurantes\/(\d+)/)?.[1];
const distanceOf = new Map();
for (const it of lista.items) if (it.distanceM != null) distanceOf.set(storeNum(it.url), it.distanceM);
const unique = new Map();
for (const l of locales) {
  const prev = unique.get(storeNum(l.url));
  if (!prev || l.products.length > prev.products.length) unique.set(storeNum(l.url), l);
}
for (const l of unique.values()) {
  if (/sin cobertura/i.test(l.status || '')) continue; // Rappi lo listó pero no entrega en esta dirección
  // De noche Rappi marca el menú de los locales cerrados como no disponible: si no hay nada disponible,
  // se usa el menú entero (la app ya sabe que el local está cerrado).
  const priced = l.products.filter(p => p.price > 0);
  const products = priced.some(p => p.enabled) ? priced.filter(p => p.enabled) : priced;
  if (!products.length) { sinMenu++; continue; }
  const li = listing.get(l.url) || l.listing || {};
  const old = oldPage(l.url);
  if (old) reused++;
  scrape.restaurants.push({
    restaurant: l.name || li.brand || l.url.split('/').pop(), url: l.url, address: old?.address || null,
    rating: l.score ?? li.rating ?? null,
    products: products.map(p => ({
      product_id: p.id, name: p.name, description: p.description || '', category: p.section,
      price_ars: p.price, original_price_ars: p.original ?? p.price, discount: p.offer, image_url: p.image,
    })),
  });
  pages[l.url] = {
    score: l.score ?? li.rating ?? null, reviews: li.reviews ?? null,
    deliveryPrice: l.deliveryPrice, eta: l.eta || li.eta || null,
    logo: l.logo, background: l.cover,
    location: old?.location || null, schedule: old?.schedule || null, weekSchedules: old?.weekSchedules || null,
    // Sin coordenadas del local, la distancia a la dirección es la que informa Rappi en el listado.
    distanceKm: distanceOf.has(storeNum(l.url)) ? +(distanceOf.get(storeNum(l.url)) / 1000).toFixed(2) : null,
  };
  popular[l.url] = Object.fromEntries(products.filter(p => p.popular).map(p => [p.id, p.popular]));
}

// Sucursales con el mismo nombre ("McDonald's" ×3): id propio con el número de local de Rappi (estable, así
// favoritos y pedidos no se mezclan) y la distancia en el nombre para distinguirlas.
const byName = {}, displayName = new Map();
for (const r of scrape.restaurants) (byName[r.restaurant] ||= []).push(r);
for (const list of Object.values(byName)) {
  if (list.length < 2) continue;
  for (const r of list) {
    const storeId = r.url.match(/\/restaurantes\/(\d+)/)?.[1];
    const km = pages[r.url].distanceKm;
    r.id = `${r.restaurant.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${storeId}`;
    if (km != null) displayName.set(r.id, `${r.restaurant} · ${String(km).replace('.', ',')} km`);
  }
}

const home = { address, lat, lng };
const catalog = convert(scrape, { pages, home });
// El nombre con la distancia va después de convertir: la marca (cadenas, fotos) sale del nombre limpio.
for (const r of catalog.restaurants) if (displayName.has(r.id)) r.name = displayName.get(r.id);
// "Populares" de Rappi: la página nueva los repite en su sección real; el orden se guarda aparte.
const byUrl = new Map(catalog.restaurants.map(r => [r.id, r.url]));
for (const it of catalog.items) {
  const rank = popular[byUrl.get(it.restaurantId)]?.[it.id.split(':').pop()];
  if (rank) it.salesRank = rank;
}

const outDir = new URL(`../data/zonas/${zona}/`, import.meta.url);
mkdirSync(outDir, { recursive: true });
writeFileSync(new URL('rappi-catalog.json', outDir), JSON.stringify(catalog));

const index = existsSync(indexFile) ? readJson(indexFile) : { zonas: [] };
const entry = { id: zona, label: label || address.split(',')[0], address, lat, lng,
  catalog: `data/zonas/${zona}/rappi-catalog.json`, updatedAt: new Date(scrapedAt).toLocaleDateString('sv'),
  restaurants: catalog.restaurants.length, items: catalog.items.length };
index.zonas = [...index.zonas.filter(z => z.id !== zona), entry];
writeFileSync(indexFile, JSON.stringify(index, null, 2) + '\n');

const measured = catalog.items.filter(it => Object.keys(it.yields).length);
console.log(`${zona}: ${catalog.restaurants.length} locales, ${catalog.items.length} productos, ${measured.length} medibles`);
console.log(`relevados ${unique.size} · sin menú ${sinMenu} · con horario/coordenadas de la caché ${reused}`
  + ` · con distancia ${catalog.restaurants.filter(r => r.distanceKm != null).length}`
  + ` · con foto ${catalog.items.filter(i => i.imageUrl).length}`);
