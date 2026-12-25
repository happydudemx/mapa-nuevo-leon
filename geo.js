import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const CARPETA = new URL('./geo/', import.meta.url);
const leer = (ruta) => JSON.parse(gunzipSync(readFileSync(new URL(`${ruta}.json.gz`, CARPETA))));

function caja(geometria) {
  const c = [Infinity, Infinity, -Infinity, -Infinity];
  const andar = (x) => {
    if (typeof x[0] !== 'number') return x.forEach(andar);
    c[0] = Math.min(c[0], x[0]); c[1] = Math.min(c[1], x[1]);
    c[2] = Math.max(c[2], x[0]); c[3] = Math.max(c[3], x[1]);
  };
  andar(geometria.coordinates);
  return c;
}
const preparar = (g) => g.features.map((f) => ({ ...f.properties, geometria: f.geometry, caja: caja(f.geometry) }));
const enCaja = (c, lng, lat, m = 0) => lng >= c[0] - m && lng <= c[2] + m && lat >= c[1] - m && lat <= c[3] + m;

function enAnillo(lng, lat, anillo) {
  let dentro = false;
  for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
    const [xi, yi] = anillo[i];
    const [xj, yj] = anillo[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) dentro = !dentro;
  }
  return dentro;
}
function contiene({ geometria: g, caja: c }, lng, lat) {
  if (!enCaja(c, lng, lat)) return false;
  const poligonos = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  return poligonos.some(([ext, ...huecos]) => enAnillo(lng, lat, ext) && !huecos.some((h) => enAnillo(lng, lat, h)));
}

// Los archivos se cargan por estado cuando se necesitan; se conservan los usados más recientemente.
const memoria = new Map();
function capa(ruta, procesar = preparar) {
  let v = memoria.get(ruta);
  if (v) memoria.delete(ruta); else v = procesar(leer(ruta));
  memoria.set(ruta, v);
  if (memoria.size > 16) memoria.delete(memoria.keys().next().value);
  return v;
}
const estados = preparar(leer('estados'));
const areas = preparar(leer('anp'));

/** Ubicación administrativa de una coordenada, o null si está fuera de México. */
export function ubicar(lat, lng) {
  for (const e of estados) {
    if (!enCaja(e.caja, lng, lat, 0.03)) continue; // margen: el contorno estatal está simplificado
    const m = capa(`mun/${e.c}`).find((x) => contiene(x, lng, lat));
    if (!m) continue;
    const loc = capa(`loc/${e.c}`).find((x) => contiene(x, lng, lat));
    const cp = capa(`cp/${e.c}`).find((x) => contiene(x, lng, lat))?.c ?? '';
    const area = areas.find((x) => contiene(x, lng, lat));
    return {
      cveEnt: e.c, estado: e.n, cveMun: m.c, municipio: m.n, cveLoc: loc?.c ?? '', localidad: loc?.n ?? '',
      cp, colonias: (cp && capa(`col/${e.c}`, (x) => x)[cp]?.col) || [], area: area?.n ?? '', tipoArea: area?.t ?? '',
    };
  }
  return null;
}

/** Contenido comprimido de una capa pública, o null si no existe. */
export function archivoGeo(ruta) {
  if (!/^(estados|anp|(mun|loc|cp)\/(0[1-9]|[12]\d|3[0-2]))$/.test(ruta)) return null;
  return readFileSync(new URL(`${ruta}.json.gz`, CARPETA));
}
