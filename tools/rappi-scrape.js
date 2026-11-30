// Extractor de Rappi que corre en una pestaña de rappi.com.ar con la dirección ya elegida (lo sirve
// tools/rappi-receiver.mjs). Se usa para relevar una zona nueva: la lista de locales que entregan en la
// dirección sale de las categorías de Rappi, que solo se recorren bien con el navegador. Los menús después
// se actualizan sin Chrome con tools/actualizar-zona.mjs (lectura de páginas: importers/rappi-astro.js).
//
// En la consola de la pestaña de Rappi:
//   const m = await import('http://127.0.0.1:4191/scrape.js');
//   m.indexar('leopardi-140')                // solo la lista de locales (lista.json)
//   m.runAll('leopardi-140')                 // lista + menú de cada local (más lento que actualizar-zona)
//   m.estado()                               // progreso
// Ritmo de persona. Si aparece un desafío anti-bot, frena (no se esquiva).

import { islandPath, islandError, parseStore } from './rappi-astro.js';

const R = 'http://127.0.0.1:4191';
const state = { fase: 'quieto', hechos: 0, total: 0, fallidos: [], detenido: null };
export const estado = () => ({ ...state, fallidos: state.fallidos.slice(-10) });
export const detener = () => { state.detenido = 'a pedido'; };

// Chrome frena los setTimeout en pestañas de fondo: la espera la hace el receptor.
const esperar = ms => fetch(`${R}/esperar?ms=${ms}`).catch(() => new Promise(r => setTimeout(r, ms)));
const post = (path, body) => fetch(R + path, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(body) })
  .then(r => { if (!r.ok) throw new Error(`receptor ${r.status}`); return r.json(); });
const antiBot = text => /confirm[aá] que sos (un )?humano|captcha|verify you are human|attention required/i.test(text);

// Índice: la tarjeta de un local dice "Nombre | 4.6 | 15 min | • | $2.390,00 | • | 2.3 km" (o "632 mts").
// Las tarjetas de productos ("/restaurantes/<local>/<producto>") suman el local pero no su texto.
const distancia = s => { const m = String(s).match(/([\d.]+)\s*(km|mts)\b/); return m ? Math.round(+m[1] * (m[2] === 'km' ? 1000 : 1)) : null; };
function leerTarjetas(doc, mapa) {
  for (const a of doc.querySelectorAll('a[href*="/restaurantes/"]')) {
    const m = a.getAttribute('href').split('?')[0].match(/^(\/restaurantes\/\d+-[^/]+)(\/.+)?$/);
    if (!m) continue;
    const local = !m[2];
    const prev = mapa.get(m[1]) || { url: m[1], info: null, distanceM: null };
    const texto = (a.innerText || '').split('\n').map(s => s.trim()).filter(Boolean).join(' | ');
    if (local && !prev.info) prev.info = texto;
    if (local) prev.distanceM ??= distancia(texto);
    mapa.set(m[1], prev);
  }
}

export async function indexar(zona) {
  state.fase = 'índice';
  const mapa = new Map();
  leerTarjetas(document, mapa);
  const cats = [...new Set([...document.querySelectorAll('a[href*="/restaurantes/categoria/"]')].map(a => a.getAttribute('href').split('?')[0]))];
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;left:0;top:0;width:1200px;height:900px;opacity:0.01;pointer-events:none;z-index:-1';
  document.body.appendChild(f);
  for (const [i, c] of ['/restaurantes', ...cats].entries()) {
    if (state.detenido) break;
    state.total = cats.length + 1; state.hechos = i;
    await new Promise(res => { f.onload = res; f.src = c; });
    await esperar(4000);
    const d = f.contentDocument, w = f.contentWindow;
    if (antiBot(d.body.innerText.slice(0, 3000))) { state.detenido = 'anti-bot en ' + c; break; }
    let last = 0, same = 0;
    for (let k = 0; k < 60 && same < 3; k++) {
      leerTarjetas(d, mapa);
      w.scrollTo(0, d.body.scrollHeight);
      await esperar(1500);
      const h = d.body.scrollHeight;
      if (h === last) same++; else { same = 0; last = h; }
    }
    leerTarjetas(d, mapa);
  }
  f.remove();
  const address = document.body.innerText.match(/Enviar a:\s*\n?([^\n]+)/)?.[1]?.trim() || '';
  await post(`/lista?zona=${zona}`, { address, items: [...mapa.values()] });
  return [...mapa.values()];
}

export async function bajarLocal(url) {
  const html = await (await fetch(url)).text();
  if (antiBot(html.slice(0, 5000))) throw new Error('anti-bot');
  const path = islandPath(html);
  if (!path) throw new Error('sin island');
  const t = await (await fetch(path)).text();
  const err = islandError(t);
  if (err) throw new Error('island con error ' + err);
  return { url: 'https://www.rappi.com.ar' + url.split('?')[0], storeId: +(url.match(/\/restaurantes\/(\d+)/)?.[1]) || null, ...parseStore(t) };
}

export async function bajarMenus(zona, lista, { pausa = 2000 } = {}) {
  state.fase = 'menús'; state.total = lista.length; state.hechos = 0;
  for (const it of lista) {
    if (state.detenido) break;
    const id = it.url.split('/').pop();
    try {
      const local = await bajarLocal(it.url);
      await post(`/local?zona=${zona}&id=${id}`, { ...local, listing: it });
    } catch (e) {
      state.fallidos.push(`${id}: ${e.message}`);
      if (e.message === 'anti-bot') { state.detenido = 'anti-bot en ' + id; break; }
    }
    state.hechos++;
    await esperar(pausa);
  }
  state.fase = state.detenido ? 'detenido: ' + state.detenido : 'terminado';
}

// Retoma con la lista ya guardada, salteando los locales bajados hace menos de `horas`.
export async function retomar(zona, { horas = 20, ...opts } = {}) {
  const { items, hechos } = await fetch(`${R}/lista?zona=${zona}&horas=${horas}`).then(r => r.json());
  const lista = items.filter(x => !hechos.includes(x.url.split('/').pop())).map(x => ({ ...x, url: x.url.replace('https://www.rappi.com.ar', '') }));
  return runAll(zona, { ...opts, lista });
}

export async function runAll(zona, opts = {}) {
  state.detenido = null; state.fallidos = [];
  const lista = opts.lista || await indexar(zona);
  if (!state.detenido) await bajarMenus(zona, lista, opts);
  return estado();
}
