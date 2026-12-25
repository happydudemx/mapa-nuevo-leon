import { AttributionControl, GeolocateControl, LngLatBounds, Map as Mapa, Marker, NavigationControl, ScaleControl, setWorkerUrl } from './vendor/maplibre-gl.mjs';
import { ICONOS } from './iconos.js';

setWorkerUrl(new URL('./vendor/maplibre-gl-worker.mjs', import.meta.url).href);

const INICIO = { center: [-100.31, 25.655], zoom: 12.2, pitch: 58, bearing: 165 }; // Monterrey hacia el Cerro de la Silla
const VACIO = { type: 'FeatureCollection', features: [] };
const LETRA = ['Noto Sans Bold'];
const quieto = matchMedia('(prefers-reduced-motion: reduce)').matches;
const coleccion = (features) => ({ type: 'FeatureCollection', features });

const cacheGeo = new Map();
/** Capa geográfica del servidor; cada archivo se descarga una sola vez. */
export function geo(ruta) {
  if (!cacheGeo.has(ruta)) {
    const p = fetch(`/geo/${ruta}.json`).then((r) => { if (!r.ok) throw new Error('No se pudo cargar la capa.'); return r.json(); });
    p.catch(() => cacheGeo.delete(ruta));
    cacheGeo.set(ruta, p);
  }
  return cacheGeo.get(ruta);
}
export function limites(geometria) {
  const b = new LngLatBounds();
  const andar = (c) => (typeof c[0] === 'number' ? b.extend(c) : c.forEach(andar));
  andar(geometria.coordinates);
  return b;
}

/** Dibuja el pin de una categoría como imagen para el mapa. */
async function dibujarPin({ color, icono }, { opaco = 1, punteado = false, activo = false }) {
  const k = 2, ancho = 44, alto = 52;
  const c = document.createElement('canvas');
  c.width = ancho * k; c.height = alto * k;
  const x = c.getContext('2d');
  x.scale(k, k); x.globalAlpha = opaco;
  const gota = () => { x.beginPath(); x.arc(22, 20, 15, Math.PI * 0.8, Math.PI * 0.2); x.quadraticCurveTo(29, 35, 22, 46); x.quadraticCurveTo(15, 35, 9.9, 28.8); x.closePath(); };
  if (activo) { gota(); x.lineWidth = 11; x.strokeStyle = '#f2b632'; x.stroke(); }
  gota(); x.shadowColor = '#0007'; x.shadowBlur = 5; x.shadowOffsetY = 2; x.fillStyle = color; x.fill();
  x.shadowColor = 'transparent'; x.lineWidth = 2.5; x.strokeStyle = punteado ? '#15231f' : '#fff';
  if (punteado) x.setLineDash([4, 3]);
  x.stroke();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONOS[icono] ?? ICONOS['map-pin']}</svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  await img.decode();
  x.drawImage(img, 13.5, 11.5, 17, 17);
  return x.getImageData(0, 0, c.width, c.height);
}

async function cargarEstilo(cfg) {
  const r = await fetch(cfg.estilo);
  if (!r.ok) throw new Error('estilo');
  const e = await r.json();
  for (const l of e.layers) {
    // Nombres en español cuando OpenStreetMap los tiene.
    if (l.type === 'symbol' && ['place', 'poi', 'water_name', 'waterway'].includes(l['source-layer']) && l.layout?.['text-field']) {
      l.layout['text-field'] = ['coalesce', ['get', 'name:es'], ['get', 'name:latin'], ['get', 'name']];
    }
  }
  return e;
}

export async function crearMapa(contenedor, cfg, alertar, { alElegir, alTocar }) {
  let estilo;
  try { estilo = await cargarEstilo(cfg); } catch {
    alertar('No se pudo cargar el mapa de calles. Se muestran solo los límites y los puntos.');
    estilo = { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#e6ece9' } }] };
  }
  const guardada = (() => { try { return JSON.parse(sessionStorage.getItem('camara')); } catch { return null; } })();
  const mapa = new Mapa({
    container: contenedor, style: estilo, ...INICIO, ...guardada, minZoom: 3.5, maxZoom: 19.5, maxPitch: 80,
    maxBounds: [[-128, 8], [-78, 39]], attributionControl: false,
    locale: {
      'NavigationControl.ZoomIn': 'Acercar', 'NavigationControl.ZoomOut': 'Alejar', 'NavigationControl.ResetBearing': 'Arrastre para girar. Clic para orientar al norte',
      'GeolocateControl.FindMyLocation': 'Ir a mi ubicación', 'GeolocateControl.LocationNotAvailable': 'Ubicación no disponible', 'AttributionControl.ToggleAttribution': 'Ver fuentes',
    },
  });
  mapa.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
  mapa.addControl(new GeolocateControl({ positionOptions: { enableHighAccuracy: true }, fitBoundsOptions: { maxZoom: 16 } }), 'top-right');
  mapa.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');
  const movil = matchMedia('(max-width: 760px)').matches;
  mapa.addControl(new AttributionControl({ compact: movil,
    customAttribution: 'Límites: INEGI, Correos de México, CONANP | Relieve: Mapzen, USGS, INEGI' }), movil ? 'bottom-left' : 'bottom-right');
  // En móvil los créditos se muestran al inicio y quedan en el botón de información.
  if (movil) setTimeout(() => contenedor.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'), 6000);
  await new Promise((r) => mapa.once('style.load', r));

  const original = mapa.getStyle().layers;
  const primeraEtiqueta = original.find((l) => l.type === 'symbol')?.id;
  const primeraVia = original.find((l) => l['source-layer'] === 'transportation')?.id ?? primeraEtiqueta;
  const edificios = original.filter((l) => l.type === 'fill-extrusion').map((l) => l.id);
  const rellenos = original.filter((l) => ['fill', 'raster', 'background'].includes(l.type) && l.id !== 'background').map((l) => l.id);

  // --- Relieve, cielo y satélite ---
  const dem = { type: 'raster-dem', tiles: [cfg.relieve], tileSize: 256, maxzoom: 14, encoding: 'terrarium' };
  mapa.addSource('relieve', dem);
  mapa.addSource('sombras', dem); // MapLibre recomienda no compartir la fuente entre terreno y sombreado
  mapa.addSource('satelite', { type: 'raster', tiles: [cfg.satelite], tileSize: 256, maxzoom: cfg.sateliteMax, attribution: cfg.sateliteAtribucion });
  mapa.addLayer({ id: 'sombreado', type: 'hillshade', source: 'sombras', paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#3a4f48' } }, primeraVia);
  mapa.addLayer({ id: 'satelite', type: 'raster', source: 'satelite', layout: { visibility: 'none' } }, primeraVia);
  mapa.setSky({ 'sky-color': '#8fc1e3', 'horizon-color': '#eaf1f2', 'fog-color': '#e3ebe9', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.85 });

  // --- Límites ---
  for (const id of ['estados', 'mun', 'cp', 'anp', 'zona']) mapa.addSource(id, { type: 'geojson', data: VACIO });
  mapa.addLayer({ id: 'anp-f', type: 'fill', source: 'anp', layout: { visibility: 'none' }, paint: { 'fill-color': '#2f7d3b', 'fill-opacity': 0.22 } }, primeraEtiqueta);
  mapa.addLayer({ id: 'anp-l', type: 'line', source: 'anp', layout: { visibility: 'none' }, paint: { 'line-color': '#1d5c28', 'line-width': 1.4 } }, primeraEtiqueta);
  mapa.addLayer({ id: 'cp-l', type: 'line', source: 'cp', minzoom: 11, layout: { visibility: 'none' }, paint: { 'line-color': '#8a3d8f', 'line-width': 1.1, 'line-dasharray': [3, 2] } }, primeraEtiqueta);
  mapa.addLayer({ id: 'mun-l', type: 'line', source: 'mun', minzoom: 6.5, paint: { 'line-color': '#24493f', 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.5, 13, 2], 'line-opacity': 0.75 } }, primeraEtiqueta);
  mapa.addLayer({ id: 'estados-l', type: 'line', source: 'estados', maxzoom: 9, paint: { 'line-color': '#17352f', 'line-width': 1.6 } }, primeraEtiqueta);
  mapa.addLayer({ id: 'zona-f', type: 'fill', source: 'zona', paint: { 'fill-color': '#f2b632', 'fill-opacity': 0.16 } }, primeraEtiqueta);
  mapa.addLayer({ id: 'zona-l', type: 'line', source: 'zona', paint: { 'line-color': '#d18f00', 'line-width': 3.5 } }, primeraEtiqueta);
  mapa.addLayer({ id: 'cp-t', type: 'symbol', source: 'cp', minzoom: 12.5, layout: { visibility: 'none', 'text-field': ['get', 'c'], 'text-font': LETRA, 'text-size': 12 }, paint: { 'text-color': '#6d2a72', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });
  mapa.addLayer({ id: 'anp-t', type: 'symbol', source: 'anp', minzoom: 7, layout: { visibility: 'none', 'text-field': ['get', 'n'], 'text-font': LETRA, 'text-size': 12, 'text-max-width': 9 }, paint: { 'text-color': '#174d20', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });

  const cargando = { mun: new Map(), cp: new Map() };
  let contornos = [];
  geo('estados').then((g) => {
    mapa.getSource('estados').setData(g);
    contornos = g.features.map((f) => ({ c: f.properties.c, b: limites(f.geometry) }));
    actualizarLimites();
  }).catch(() => {});
  const visible = (capa) => mapa.getLayoutProperty(capa, 'visibility') !== 'none';
  /** Descarga solo las capas de los estados que se ven en pantalla. */
  function actualizarLimites() {
    const v = mapa.getBounds();
    const cerca = contornos.filter(({ b }) => b.getWest() < v.getEast() && b.getEast() > v.getWest() && b.getSouth() < v.getNorth() && b.getNorth() > v.getSouth());
    for (const [tipo, z, capa] of [['mun', 6.5, 'mun-l'], ['cp', 11, 'cp-l']]) {
      if (mapa.getZoom() < z || !visible(capa)) continue;
      for (const { c } of cerca) {
        if (cargando[tipo].has(c)) continue;
        cargando[tipo].set(c, []);
        geo(`${tipo}/${c}`).then((g) => {
          cargando[tipo].set(c, g.features);
          mapa.getSource(tipo).setData(coleccion([...cargando[tipo].values()].flat()));
        }, () => cargando[tipo].delete(c));
      }
    }
  }
  mapa.on('moveend', () => {
    actualizarLimites();
    const c = mapa.getCenter();
    try { sessionStorage.setItem('camara', JSON.stringify({ center: [c.lng, c.lat], zoom: mapa.getZoom(), pitch: mapa.getPitch(), bearing: mapa.getBearing() })); } catch { /* sin almacenamiento */ }
  });

  // --- Puntos ---
  const variantes = { n: {}, r: { opaco: 0.5 }, p: { punteado: true }, a: { activo: true } };
  await Promise.all(cfg.categorias.flatMap((c) => Object.entries(variantes).map(async ([v, o]) => {
    mapa.addImage(`${c.id}-${v}`, await dibujarPin(c, o), { pixelRatio: 2 });
  })));
  mapa.addSource('puntos', { type: 'geojson', data: VACIO, cluster: true, clusterRadius: 46, clusterMaxZoom: 16 });
  mapa.addSource('activo', { type: 'geojson', data: VACIO });
  const pin = { 'icon-image': ['get', 'img'], 'icon-anchor': 'bottom', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-offset': [0, 6] };
  mapa.addLayer({ id: 'grupos', type: 'circle', source: 'puntos', filter: ['has', 'point_count'], paint: {
    'circle-color': '#17352f', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3, 'circle-radius': ['step', ['get', 'point_count'], 17, 10, 21, 100, 26] } });
  mapa.addLayer({ id: 'grupos-n', type: 'symbol', source: 'puntos', filter: ['has', 'point_count'], layout: {
    'text-field': ['get', 'point_count_abbreviated'], 'text-font': LETRA, 'text-size': 14, 'text-allow-overlap': true }, paint: { 'text-color': '#fff' } });
  mapa.addLayer({ id: 'puntos', type: 'symbol', source: 'puntos', filter: ['!', ['has', 'point_count']], layout: pin });
  mapa.addLayer({ id: 'activo', type: 'symbol', source: 'activo', layout: pin });

  let colocando = false;
  mapa.on('click', async (e) => {
    if (colocando) return alTocar(e.lngLat, zonaEn(e.point));
    const [f] = mapa.queryRenderedFeatures(e.point, { layers: ['activo', 'puntos', 'grupos'] });
    if (!f) return;
    if (f.layer.id !== 'grupos') return alElegir(f.properties.id);
    const zoom = await mapa.getSource('puntos').getClusterExpansionZoom(f.properties.cluster_id);
    mapa.easeTo({ center: f.geometry.coordinates, zoom: zoom + 0.4 });
  });
  mapa.on('mousemove', (e) => {
    if (colocando) return;
    const [f] = mapa.queryRenderedFeatures(e.point, { layers: ['activo', 'puntos', 'grupos'] });
    mapa.getCanvas().style.cursor = f ? 'pointer' : '';
    mapa.getCanvas().title = f?.properties.titulo ?? '';
  });
  /** Nombre del parque o lugar que el mapa base muestra bajo el cursor, como sugerencia de zona. */
  function zonaEn(punto) {
    const capas = ['park', 'poi'];
    const r = 28;
    const f = mapa.queryRenderedFeatures([[punto.x - r, punto.y - r], [punto.x + r, punto.y + r]])
      .find((x) => capas.includes(x.sourceLayer) && (x.sourceLayer === 'park' || x.properties.class === 'park') && x.properties.name);
    return f?.properties['name:es'] ?? f?.properties.name ?? '';
  }

  // --- Modos ---
  let giro = 0;
  const pararGiro = () => { if (giro) { cancelAnimationFrame(giro); giro = 0; contenedor.dispatchEvent(new CustomEvent('giro', { detail: false })); } };
  for (const ev of ['mousedown', 'touchstart', 'wheel', 'keydown']) contenedor.addEventListener(ev, pararGiro, { passive: true });

  const api = {
    mapa,
    en3D: () => Boolean(mapa.getTerrain()),
    modo3D(si, mover = true) {
      mapa.setTerrain(si ? { source: 'relieve', exaggeration: 1.25 } : null);
      for (const id of edificios) mapa.setLayoutProperty(id, 'visibility', si ? 'visible' : 'none');
      if (!si) pararGiro();
      if (mover) mapa.easeTo(si ? { pitch: 60 } : { pitch: 0, bearing: 0 });
    },
    satelite(si) {
      mapa.setLayoutProperty('satelite', 'visibility', si ? 'visible' : 'none');
      mapa.setLayoutProperty('sombreado', 'visibility', si ? 'none' : 'visible');
      for (const id of rellenos) mapa.setLayoutProperty(id, 'visibility', si ? 'none' : 'visible');
      mapa.setPaintProperty('mun-l', 'line-color', si ? '#ffffff' : '#24493f');
    },
    girar(si) {
      pararGiro();
      if (!si) return;
      let antes = performance.now();
      const paso = (t) => { mapa.setBearing(mapa.getBearing() + ((t - antes) / 1000) * 7); antes = t; giro = requestAnimationFrame(paso); };
      if (mapa.getPitch() < 40) mapa.jumpTo({ pitch: 60 });
      giro = requestAnimationFrame(paso);
      contenedor.dispatchEvent(new CustomEvent('giro', { detail: true }));
    },
    async capa(tipo, si) {
      for (const id of [`${tipo}-f`, `${tipo}-l`, `${tipo}-t`]) if (mapa.getLayer(id)) mapa.setLayoutProperty(id, 'visibility', si ? 'visible' : 'none');
      if (tipo === 'anp' && si) mapa.getSource('anp').setData(await geo('anp'));
      if (si) actualizarLimites();
    },
    capaVisible: (tipo) => visible(`${tipo}-l`),
    pintar(puntos, activo, visitados) {
      const f = (p, v) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] }, properties: { id: p.id, titulo: p.titulo, img: `${p.categoria}-${v}` } });
      mapa.getSource('puntos').setData(coleccion(puntos.filter((p) => p.id !== activo?.id)
        .map((p) => f(p, p.publicacion !== 'publicado' ? 'p' : p.resuelto || visitados.has(p.id) ? 'r' : 'n'))));
      mapa.getSource('activo').setData(coleccion(activo ? [f(activo, 'a')] : []));
    },
    irA(p) {
      pararGiro();
      mapa.resize();
      mapa.flyTo({ center: [p.lng, p.lat], zoom: Math.max(mapa.getZoom(), 15.5), essential: true, maxDuration: 2500, ...(quieto && { duration: 0 }) });
    },
    /** Resalta un límite y lo encuadra. */
    zona(geometria, encuadrar = true) {
      mapa.getSource('zona').setData(geometria ? coleccion([{ type: 'Feature', properties: {}, geometry: geometria }]) : VACIO);
      if (geometria && encuadrar) this.encuadrar(limites(geometria));
    },
    encuadrar(b) {
      pararGiro(); mapa.resize();
      mapa.fitBounds(b, { padding: 50, maxZoom: 16, pitch: Math.min(mapa.getPitch(), 40), bearing: 0, ...(quieto && { duration: 0 }) });
    },
    colocar(si) { colocando = si; if (si) pararGiro(); mapa.getCanvas().style.cursor = si ? 'crosshair' : ''; setTimeout(() => mapa.resize()); },
    centro() { const c = mapa.getCenter(); return [c, zonaEn(mapa.project(c))]; },
    marcador(elemento, p, alMover) {
      const m = new Marker({ element: elemento, draggable: true, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(mapa);
      m.on('dragend', () => alMover(m.getLngLat()));
      return m;
    },
    ajustar: () => mapa.resize(),
  };
  api.modo3D(true, false);
  return api;
}
