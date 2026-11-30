import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStore, islandPath, islandError, locationCookie } from '../importers/rappi-astro.js';
import { convert } from '../importers/rappi.js';

// Props como los serializa Astro: [0, valor] y [1, [lista]], escapados en el atributo.
const ser = v => Array.isArray(v) ? [1, v.map(ser)] : v && typeof v === 'object' ? [0, Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ser(x)]))] : [0, v];
const island = props => `<astro-island uid="x" props="${JSON.stringify(Object.fromEntries(Object.entries(props).map(([k, v]) => [k, ser(v)])))
  .replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></astro-island>`;
const product = (id, title, currentPrice, originalPrice = currentPrice, extra = {}) => ({
  product: { id, title, imageURL: `https://images.rappi.com.ar/products/${id}.png?e=webp`, isEnabled: true,
    pricing: { currentPrice, originalPrice, offerTag: originalPrice > currentPrice ? '-25%' : '' }, ...extra },
});
const carousel = (id, title, items) => island({ component: { id, type: 'rest_products_carousel', title, items } });

const storeHtml = [
  island({ id: 'cover-image', src: 'https://images.rappi.com.ar/restaurants_background/x.jpg' }),
  island({ component: { type: 'rest_store_info', brandName: 'Monti Bar de Pastas', brandImage: 'https://images.rappi.com.ar/restaurants_logo/m.png' } }),
  '<div>Entrega</div><div>15 min</div><div>Envío</div><div>$2.590,00</div><div>Calificación</div><div>4.8</div>',
  '<p>Envío gratis en tu primer pedido</p>',
  carousel(-3, 'Populares', [product('11', 'Rigatoni con salsa rosa', 12750, 17000), product('12', 'Ñoquis', 9000)]),
  carousel(281984, 'Pastas', [product('11', 'Rigatoni con salsa rosa', 12750, 17000), product('12', 'Ñoquis', 9000), product('13', 'Ravioles', 11000)]),
  carousel(-13, 'Para Ti', [product('13', 'Ravioles', 11000)]),
].join('');

test('rappi-astro: lee local, encabezado y menú sin repetir productos de Populares/Para Ti', () => {
  const s = parseStore(storeHtml);
  assert.equal(s.name, 'Monti Bar de Pastas');
  assert.equal(s.eta, '15 min');
  assert.equal(s.deliveryPrice, 2590); // el "Envío gratis" de una promo no pisa el precio del encabezado
  assert.equal(s.score, 4.8);
  assert.equal(s.products.length, 3);
  const rig = s.products.find(p => p.id === '11');
  assert.deepEqual([rig.section, rig.price, rig.original, rig.offer, rig.popular], ['Pastas', 12750, 17000, '-25%', 1]);
  assert.equal(s.products.find(p => p.id === '13').popular, null);
});

test('rappi-astro: link al island, errores y cookie de ubicación', () => {
  assert.equal(islandPath('<script>fetch(`/_server-islands/SingleRestaurantDetail?e=default&amp;p=AB%2FC&amp;s=`)</script>'),
    '/_server-islands/SingleRestaurantDetail?e=default&p=AB%2FC&s=');
  assert.equal(islandPath('<html>sin cobertura</html>'), null);
  assert.match(islandError('&quot;ERROR_CODE&quot;:&quot;500&quot;,&quot;ERROR_MESSAGE&quot;:&quot;Unable to get auth token&quot;'), /^500 Unable/);
  assert.equal(islandError(storeHtml), null);
  const raw = decodeURIComponent(locationCookie({ lat: -34.6, lng: -58.5, address: 'Leopardi 140, Villa Luro' }));
  const loc = JSON.parse(decodeURIComponent(Buffer.from(raw, 'base64').toString()));
  assert.deepEqual([loc.lat, loc.lng, loc.title, loc.cityId], [-34.6, -58.5, 'Leopardi 140', 19]);
});

test('importador: sin coordenadas del local usa la distancia que informa Rappi', () => {
  const scrape = { restaurants: [{ restaurant: 'Monti', url: 'u1', products: [] }, { restaurant: 'Otro', url: 'u2', products: [] }] };
  const { restaurants } = convert(scrape, { home: { lat: -34.6, lng: -58.5 }, pages: { u1: { distanceKm: 2.6 }, u2: {} } });
  assert.equal(restaurants[0].distanceKm, 2.6);
  assert.equal(restaurants[1].distanceKm, null);
});
