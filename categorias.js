// Edite esta lista para adaptar el mapa. `id` se guarda en la base de datos:
// no lo cambie después de publicar. `icono` debe existir en public/iconos.js.
// tipo "lugar": sitio permanente. tipo "reporte": situación que puede resolverse.
export const CATEGORIAS = [
  { id: 'naturaleza', nombre: 'Parques y naturaleza', tipo: 'lugar', color: '#2f7d3b', icono: 'trees' },
  { id: 'cultura', nombre: 'Cultura y patrimonio', tipo: 'lugar', color: '#7a4a9e', icono: 'landmark' },
  { id: 'mirador', nombre: 'Miradores y senderos', tipo: 'lugar', color: '#0f6f86', icono: 'mountain' },
  { id: 'comida', nombre: 'Comida', tipo: 'lugar', color: '#a84c12', icono: 'utensils' },
  { id: 'salud', nombre: 'Salud y servicios', tipo: 'lugar', color: '#b3305a', icono: 'heart-pulse' },
  { id: 'transporte', nombre: 'Transporte', tipo: 'lugar', color: '#35579f', icono: 'bus' },
  { id: 'vialidad', nombre: 'Baches y vialidad', tipo: 'reporte', color: '#8a5a00', icono: 'construction' },
  { id: 'accidente', nombre: 'Accidentes y riesgos', tipo: 'reporte', color: '#c02b22', icono: 'triangle-alert' },
  { id: 'agua', nombre: 'Agua y fugas', tipo: 'reporte', color: '#1769aa', icono: 'droplets' },
  { id: 'inundacion', nombre: 'Inundaciones', tipo: 'reporte', color: '#3f4fa8', icono: 'cloud-rain-wind' },
  { id: 'alumbrado', nombre: 'Alumbrado', tipo: 'reporte', color: '#766300', icono: 'lightbulb' },
  { id: 'basura', nombre: 'Basura', tipo: 'reporte', color: '#5d6660', icono: 'trash-2' },
];
