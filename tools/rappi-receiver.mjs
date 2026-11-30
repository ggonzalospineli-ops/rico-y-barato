// Receptor local para relevar Rappi desde Chrome: desde fines de noviembre de 2026 el menú de cada local
// llega en un "server island" que Rappi solo arma con la dirección cargada (sin sesión responde 404), así
// que ya no alcanza con pedir la página por HTTP. La pestaña de Rappi (con la dirección elegida) baja cada
// local y le manda acá lo extraído. Solo escucha en 127.0.0.1 y solo acepta pedidos de rappi.com.ar.
//
//   node tools/rappi-receiver.mjs [--dir F:\UserData\rappi-zonas]      (puerto 4191)
//
// POST /lista?zona=<zona>         { address, items: [{ url, info, distanceM, ... }] } → <dir>/<zona>/lista.json
// POST /local?zona=<zona>&id=<id> { ...local extraído }                → <dir>/<zona>/locales/<id>.json
// POST /crudo?zona=<zona>&id=<id> texto (HTML del island, para estudiar el formato) → <dir>/<zona>/crudo/<id>.html
// GET  /lista?zona=<zona>&horas=N lista guardada + ids de locales bajados hace menos de N horas
// GET  /esperar?ms=N             espera del lado del servidor (Chrome frena los setTimeout en segundo plano)
// GET  /scrape.js, /rappi-astro.js el extractor (tools/rappi-scrape.js) y el lector de páginas que importa

import { createServer } from 'node:http';
import { writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const i = args.indexOf('--dir');
// Los datos crudos van a F: (C: está casi lleno); lo que lee la app se genera después en data/.
const base = i >= 0 ? args[i + 1] : 'F:\\UserData\\rappi-zonas';
const ORIGIN = /^https:\/\/www\.rappi\.com\.ar$/;
const clean = s => String(s || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 80);

createServer((req, res) => {
  const origin = req.headers.origin || '';
  const url = new URL(req.url, 'http://x');
  // El extractor y el módulo que lee las páginas de Rappi (lo importa el extractor).
  const scripts = { '/scrape.js': 'rappi-scrape.js', '/rappi-astro.js': '../importers/rappi-astro.js' };
  if (req.method === 'GET' && scripts[url.pathname]) {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store',
      'access-control-allow-origin': 'https://www.rappi.com.ar', 'access-control-allow-private-network': 'true' })
      .end(readFileSync(new URL(scripts[url.pathname], import.meta.url)));
    return;
  }
  if (!ORIGIN.test(origin)) { res.writeHead(403).end(); return; }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
  if (req.method === 'GET' && url.pathname === '/esperar') {
    const ms = Math.min(30000, Math.max(0, +url.searchParams.get('ms') || 0));
    setTimeout(() => res.writeHead(204).end(), ms);
    return;
  }
  const zona = clean(url.searchParams.get('zona'));
  const id = clean(url.searchParams.get('id'));
  // Lista guardada + locales ya bajados hace menos de N horas (para retomar sin repetir).
  if (req.method === 'GET' && url.pathname === '/lista' && zona) {
    try {
      const dir = join(base, zona);
      const horas = +url.searchParams.get('horas') || 20;
      const localesDir = join(dir, 'locales');
      const hechos = existsSync(localesDir) ? readdirSync(localesDir).filter(f => f.endsWith('.json')
        && Date.now() - statSync(join(localesDir, f)).mtimeMs < horas * 3600e3).map(f => f.slice(0, -5)) : [];
      const { items } = JSON.parse(readFileSync(join(dir, 'lista.json'), 'utf8'));
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ items, hechos }));
    } catch (e) { res.writeHead(404).end(String(e.message)); }
    return;
  }
  if (req.method !== 'POST' || !zona) { res.writeHead(404).end(); return; }
  let body = '';
  req.on('data', c => { body += c; if (body.length > 8e6) req.destroy(); });
  req.on('end', () => {
    try {
      const dir = join(base, zona);
      if (url.pathname === '/lista') {
        const d = JSON.parse(body);
        const items = d.items.filter(x => /^\/restaurantes\/\d+-/.test(x.url))
          .map(x => ({ ...x, url: 'https://www.rappi.com.ar' + x.url.split('?')[0], info: String(x.info || '').slice(0, 300) }));
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'lista.json'), JSON.stringify({ address: String(d.address || '').slice(0, 200),
          fetchedAt: new Date().toISOString(), items }, null, 1));
        console.log(`${zona}: lista con ${items.length} locales`);
        res.writeHead(200).end(JSON.stringify({ ok: true, n: items.length }));
      } else if (url.pathname === '/local' && id) {
        const d = JSON.parse(body);
        mkdirSync(join(dir, 'locales'), { recursive: true });
        writeFileSync(join(dir, 'locales', `${id}.json`), JSON.stringify({ ...d, fetchedAt: new Date().toISOString() }));
        console.log(`${zona}: ${id} · ${d.products?.length ?? 0} productos`);
        res.writeHead(200).end(JSON.stringify({ ok: true }));
      } else if (url.pathname === '/crudo' && id) {
        mkdirSync(join(dir, 'crudo'), { recursive: true });
        writeFileSync(join(dir, 'crudo', `${id}.html`), body);
        res.writeHead(200).end(JSON.stringify({ ok: true }));
      } else res.writeHead(404).end();
    } catch (e) { res.writeHead(400).end(String(e.message)); }
  });
}).listen(4191, '127.0.0.1', () => console.log(`receptor Rappi en http://127.0.0.1:4191 → ${base}`));
