// Lectura de las páginas de Rappi desde fines de noviembre de 2026 (Astro). Sirve en Node y en el navegador
// (tools/rappi-scrape.js lo importa desde el receptor local).
//
// - La página del local ya no trae el menú: trae el link a un "server island" (SingleRestaurantDetail)
//   que Rappi arma para la dirección de la cookie currentLocation.
// - Sin cookies devuelve error ("Unable to get auth token"). Como invitado alcanza: la primera visita a
//   /restaurantes da deviceid, rappi.id (token de invitado), rappi.type y currentLocation. Las cookies que
//   llegan vacías (rappi.data, etc.) hay que descartarlas: con ellas Rappi responde 400 (auth_user vacío).
// - Los datos van serializados en el atributo props de cada <astro-island>: [0, valor] o [1, [lista]].

const unesc = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const de = v => {
  if (!Array.isArray(v)) return v;
  const [t, x] = v;
  if (t === 1) return x.map(de);
  if (t === 0 && x && typeof x === 'object' && !Array.isArray(x)) return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, de(y)]));
  return x;
};

export function islands(html) {
  return [...html.matchAll(/<astro-island[^>]*?\sprops="([^"]*)"/g)].map(m => {
    try { return Object.fromEntries(Object.entries(JSON.parse(unesc(m[1]))).map(([k, v]) => [k, de(v)])); } catch { return {}; }
  });
}

// Link (relativo a la raíz) al island con el menú, o null si la página no lo tiene (local sin cobertura).
export function islandPath(pageHtml) {
  const m = pageHtml.match(/_server-islands\/SingleRestaurantDetail[^'"`\s]*/);
  return m ? '/' + unesc(m[0]) : null;
}

export function islandError(html) {
  const code = html.match(/ERROR_CODE&quot;:&quot;(\d+)/)?.[1];
  return code ? `${code} ${unesc(html.match(/ERROR_MESSAGE&quot;:&quot;([^&]{0,120})/)?.[1] || '')}`.trim() : null;
}

const pageText = html => unesc(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
const money = s => { const m = String(s || '').match(/\$\s*([\d.]+)(?:,(\d+))?/); return m ? +m[1].replace(/\./g, '') + (m[2] ? +`0.${m[2]}` : 0) : null; };

// Local y menú desde el HTML del island.
export function parseStore(html) {
  const comps = islands(html);
  const text = pageText(html);
  const info = comps.find(c => c.component?.type === 'rest_store_info')?.component || {};
  const products = new Map();
  for (const c of comps) {
    const k = c.component;
    if (k?.type !== 'rest_products_carousel') continue;
    const aggregate = !(k.id > 0); // Populares (-3), Promociones (0), Para Ti (-13): repiten productos de otras secciones
    for (const [n, it] of (k.items || []).entries()) {
      const p = it.product;
      if (!p?.id || !p.pricing) continue;
      const prev = products.get(String(p.id));
      if (prev && aggregate) { if (k.id === -3) prev.popular ??= n + 1; continue; }
      products.set(String(p.id), {
        id: String(p.id), name: p.title, section: k.title,
        price: p.pricing.currentPrice, original: p.pricing.originalPrice ?? p.pricing.currentPrice,
        offer: p.pricing.offerTag || null, image: p.imageURL || null, enabled: p.isEnabled !== false,
        description: it.description || p.description || '',
        popular: k.id === -3 ? n + 1 : prev?.popular ?? null,
      });
    }
  }
  return {
    name: info.brandName || null, logo: info.brandImage || null,
    cover: comps.find(c => c.id === 'cover-image')?.src || null,
    status: comps.find(c => c.component?.type === 'rest_status_tag')?.component?.text || null,
    eta: text.match(/Entrega\s*(\d+\s*min)/i)?.[1] || null,
    // El precio del encabezado ("Envío $2.590,00") manda: las promos dicen "Envío gratis en tu primer pedido".
    deliveryPrice: money(text.match(/Envío\s*(\$\s*[\d.,]+)/i)?.[1]) ?? (/Envío\s*gratis/i.test(text) ? 0 : null),
    score: +(text.match(/Calificación\s*([\d.]+)/i)?.[1]) || null,
    products: [...products.values()],
  };
}

// Valor de la cookie currentLocation: JSON → URI → base64 → URI.
export function locationCookie({ lat, lng, address, title, subtitle }) {
  const loc = { id: 0, lat, lng, address, country: 'AR', title: title || address.split(',')[0], subtitle: subtitle || '',
    city: 'Ciudad de Buenos Aires', cityId: 19 };
  const json = encodeURIComponent(JSON.stringify(loc));
  const b64 = typeof Buffer !== 'undefined' ? Buffer.from(json).toString('base64') : btoa(json);
  return encodeURIComponent(b64);
}

// Sesión de invitado para Node: fetch con las cookies de Rappi y la dirección elegida.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const GUEST_COOKIES = ['deviceid', 'rappi.id', 'rappi.type', '__cf_bm'];
export async function guestSession(home) {
  const jar = new Map();
  const get = async url => {
    const res = await fetch(new URL(url, 'https://www.rappi.com.ar'), {
      headers: { 'user-agent': UA, 'accept-language': 'es-AR,es;q=0.9', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    for (const c of res.headers.getSetCookie?.() || []) {
      const kv = c.split(';')[0], i = kv.indexOf('='), k = kv.slice(0, i), v = kv.slice(i + 1);
      if (GUEST_COOKIES.includes(k) && v) jar.set(k, v);
    }
    return res;
  };
  await get('/restaurantes');
  if (!jar.has('rappi.id')) throw new Error('Rappi no dio el token de invitado');
  jar.set('currentLocation', locationCookie(home));
  // Menú de un local: { ...parseStore } o null si Rappi no lo entrega en esa dirección.
  const store = async url => {
    const res = await get(url);
    if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
    const page = await res.text();
    if (/confirm[aá] que sos (un )?humano|captcha|attention required/i.test(page.slice(0, 5000))) throw new Error('anti-bot');
    const path = islandPath(page);
    if (!path) return null;
    const html = await (await get(path)).text();
    const err = islandError(html);
    if (err) throw new Error(`island ${err}`);
    return parseStore(html);
  };
  return { get, store };
}
