import { readFileSync } from 'node:fs';

const { features } = JSON.parse(readFileSync(new URL('./public/municipios.geojson', import.meta.url), 'utf8'));

function enAnillo(lng, lat, anillo) {
  let dentro = false;
  for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
    const [xi, yi] = anillo[i];
    const [xj, yj] = anillo[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) dentro = !dentro;
  }
  return dentro;
}

/** Nombre del municipio que contiene la coordenada, o null si está fuera de Nuevo León. */
export function municipioDe(lat, lng) {
  for (const { geometry, properties } of features) {
    const poligonos = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    if (poligonos.some(([ext, ...huecos]) => enAnillo(lng, lat, ext) && !huecos.some((h) => enAnillo(lng, lat, h)))) {
      return properties.nombre;
    }
  }
  return null;
}
