import { ICONOS } from './iconos.js';

const $ = (id) => document.getElementById(id);
const estado = {
  yo: null, cats: new Map(), puntos: new Map(), ocultas: new Set(), texto: '', municipio: '', resueltos: true,
  vista: 'mapa', id: null, visitados: new Set(leerLocal('visitados', [])), actividad: [], cola: null,
};
const movil = matchMedia('(max-width: 760px)');
const quieto = matchMedia('(prefers-reduced-motion: reduce)').matches;

// --- Utilidades ---
function leerLocal(k, def) { try { return JSON.parse(localStorage.getItem(k)) ?? def; } catch { return def; } }
function guardarLocal(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* almacenamiento bloqueado */ } }
function icono(n) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'i'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICONOS[n] ?? ICONOS['map-pin'];
  return s;
}
/** Crea elementos; el texto siempre entra como nodo de texto, nunca como HTML. */
function h(etiqueta, props = {}, ...hijos) {
  const [t, ...clases] = etiqueta.split('.');
  const e = document.createElement(t);
  if (clases.length) e.className = clases.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'estilo') for (const [p, x] of Object.entries(v)) e.style.setProperty(p, x);
    else if (k in e && !k.startsWith('aria')) e[k] = v;
    else if (v !== null && v !== undefined) e.setAttribute(k, v);
  }
  e.append(...hijos.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}
const boton = (clase, ic, txt, onclick, extra = {}) =>
  h(`button.boton${clase}`, { type: 'button', onclick, ...extra }, ic && icono(ic), txt);
let temporizador;
function avisar(t) {
  $('aviso').textContent = t; $('aviso').classList.add('ver');
  clearTimeout(temporizador); temporizador = setTimeout(() => $('aviso').classList.remove('ver'), 4500);
}
async function api(metodo, ruta, cuerpo) {
  let r;
  try {
    r = await fetch(ruta, { method: metodo, ...(cuerpo && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) }) });
  } catch { throw new Error('Sin conexión con el servidor.'); }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && estado.yo) { estado.yo = null; pintarCuenta(); }
  if (!r.ok) throw new Error(d.error ?? 'No se pudo completar la acción.');
  return d;
}
/** Ejecuta una acción de botón: evita dobles envíos y muestra el error. */
const accion = (fn) => async (ev) => {
  const b = ev.currentTarget; b.disabled = true;
  try { await fn(ev); } catch (e) { avisar(e.message); } finally { b.disabled = false; }
};
const rtf = new Intl.RelativeTimeFormat('es-MX', { numeric: 'auto' });
function hace(ms) {
  const s = (ms - Date.now()) / 1000;
  for (const [u, n] of [['day', 86400], ['hour', 3600], ['minute', 60]]) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u);
  return 'ahora';
}
const plano = (t) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const cat = (id) => estado.cats.get(id) ?? { nombre: id, color: '#555', icono: 'map-pin', tipo: 'lugar' };
const ficha = (c) => h('span.ficha', { estilo: { '--c': c.color } }, icono(c.icono));
const admin = () => estado.yo?.rol === 'admin';

// --- Mapa ---
const mapa = L.map('mapa', { zoomControl: false, minZoom: 6, maxZoom: 19, zoomAnimation: !quieto, fadeAnimation: !quieto })
  .setView([25.68, -100.31], 11);
L.control.zoom({ position: 'topright', zoomInTitle: 'Acercar', zoomOutTitle: 'Alejar' }).addTo(mapa);
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(mapa);
const Ubicar = L.Control.extend({
  options: { position: 'topright' },
  onAdd() {
    const a = h('a', { href: '#', role: 'button', title: 'Ir a mi ubicación', 'aria-label': 'Ir a mi ubicación' }, icono('locate-fixed'));
    L.DomEvent.on(a, 'click', (e) => { L.DomEvent.stop(e); mapa.locate({ setView: true, maxZoom: 15 }); });
    return h('div.leaflet-bar', {}, a);
  },
});
mapa.addControl(new Ubicar());
let yoAqui;
mapa.on('locationfound', (e) => {
  yoAqui?.remove();
  yoAqui = L.circleMarker(e.latlng, { radius: 8, color: '#fff', weight: 3, fillColor: '#1c7ed6', fillOpacity: 1 }).addTo(mapa);
});
mapa.on('locationerror', () => avisar('No se pudo obtener su ubicación. Revise el permiso del navegador.'));

const grupo = L.markerClusterGroup({
  maxClusterRadius: 46, showCoverageOnHover: false, animate: !quieto,
  iconCreateFunction: (c) => {
    const n = c.getChildCount(), t = n < 10 ? 36 : n < 100 ? 44 : 52;
    return L.divIcon({ html: `<div class="grupo" style="width:${t}px;height:${t}px">${n}</div>`, className: '', iconSize: [t, t] });
  },
}).addTo(mapa);
const marcadores = new Map();
let capaMunicipios;

function pin(p) {
  const c = cat(p.categoria);
  const el = h('div.pin', { estilo: { '--c': c.color, width: '34px', height: '34px' } }, icono(c.icono));
  if (p.resuelto) el.classList.add('resuelto');
  if (estado.visitados.has(p.id)) el.classList.add('visitado');
  if (p.publicacion !== 'publicado') el.classList.add('pendiente');
  if (p.id === estado.id) el.classList.add('activo');
  return L.divIcon({ html: el, className: '', iconSize: [34, 34], iconAnchor: [17, 41] });
}
function visibles() {
  const t = plano(estado.texto.trim());
  return [...estado.puntos.values()].filter((p) => !estado.ocultas.has(p.categoria)
    && (!estado.municipio || p.municipio === estado.municipio) && (estado.resueltos || !p.resuelto)
    && (!t || plano(`${p.titulo} ${p.descripcion} ${p.municipio}`).includes(t)));
}
function pintarMarcadores() {
  const ver = new Map(visibles().map((p) => [p.id, p]));
  const activo = estado.puntos.get(estado.id);
  if (activo) ver.set(activo.id, activo); // el punto abierto se muestra aunque un filtro lo oculte
  for (const [id, m] of marcadores) if (!ver.has(id)) { grupo.removeLayer(m); marcadores.delete(id); }
  const nuevos = [];
  for (const [id, p] of ver) {
    let m = marcadores.get(id);
    const firma = [p.lat, p.lng, p.categoria, p.resuelto, p.publicacion, p.titulo, estado.visitados.has(id), id === estado.id].join('|');
    if (m?.firma === firma) continue;
    if (m) grupo.removeLayer(m);
    m = L.marker([p.lat, p.lng], { icon: pin(p), title: p.titulo, alt: `${cat(p.categoria).nombre}: ${p.titulo}` });
    m.firma = firma;
    m.on('click', () => { location.hash = id; });
    marcadores.set(id, m); nuevos.push(m);
  }
  grupo.addLayers(nuevos);
}
function acercar(p) {
  const m = marcadores.get(p.id);
  mapa.invalidateSize();
  mapa.setView([p.lat, p.lng], Math.max(mapa.getZoom(), 15), { animate: false });
  if (m && !m._icon) grupo.zoomToShowLayer(m);
}

// --- Panel ---
function pintarCuenta() {
  const c = $('cuenta');
  if (estado.yo) {
    c.replaceChildren(h('span', { title: estado.yo.nombre }, estado.yo.nombre), boton('.enlace-claro', null, 'Salir', accion(async () => {
      await api('POST', '/api/salir', {});
      location.reload();
    })));
  } else c.replaceChildren(boton('.enlace-claro', 'user', 'Entrar', () => dialogoCuenta()));
  const pest = [['mapa', 'Explorar'], ['actividad', 'Actividad'], ...(estado.yo ? [['mios', 'Mis puntos']] : []),
    ...(admin() ? [['revision', 'Revisión']] : [])];
  $('pestanas').replaceChildren(...pest.map(([v, t]) => h('button', {
    type: 'button', 'aria-current': String(estado.vista === v && !estado.id), onclick: () => ir(v),
  }, t, v === 'revision' && estado.cola ? ` (${estado.cola.pendientes.length + estado.cola.avisados.length})` : null)));
}
function ir(v) {
  estado.vista = v;
  document.body.classList.remove('plegado');
  if (estado.id) { estado.id = null; history.replaceState(null, '', location.pathname); pintarMarcadores(); }
  pintar();
}
function pintar() {
  pintarCuenta();
  if (estado.id) return pintarDetalle();
  $('cuerpo').scrollTop = 0;
  ({ mapa: pintarExplorar, actividad: pintarActividad, mios: pintarMios, revision: pintarRevision })[estado.vista]();
}
const vacio = (t, d) => h('div.vacio', {}, h('strong', {}, t), d);
function fila(p, extra) {
  const c = cat(p.categoria);
  return h('li', {}, h('button', { type: 'button', onclick: () => { location.hash = p.id; } }, ficha(c),
    h('span', {}, h('strong', {}, p.titulo), h('span.menor', {}, extra ?? `${p.municipio}, ${hace(p.creado)}${p.resuelto ? '. Resuelto' : ''}`))));
}
function insignia(p) {
  if (p.publicacion === 'pendiente') return h('span.estado', {}, 'En revisión');
  if (p.publicacion === 'rechazado') return h('span.estado.mal', {}, 'No aprobado');
  if (cat(p.categoria).tipo === 'reporte') return p.resuelto ? h('span.estado.ok', {}, 'Resuelto') : h('span.estado', {}, 'Abierto');
  return null;
}

function pintarExplorar() {
  const resultados = h('div'), cajas = h('div');
  const actualizar = () => { pintarMarcadores(); pintarResultados(resultados); };
  const muni = h('select', { 'aria-label': 'Municipio', onchange: (e) => {
    estado.municipio = e.target.value; actualizar();
    const capa = capaMunicipios?.getLayers().find((l) => l.feature.properties.nombre === estado.municipio);
    capaMunicipios?.setStyle(estiloMunicipio);
    if (capa) mapa.fitBounds(capa.getBounds());
  } }, h('option', { value: '' }, 'Los 51 municipios'), municipios.map((m) => h('option', { value: m }, m)));
  muni.value = estado.municipio;
  const pintarCajas = () => cajas.replaceChildren(...[['lugar', 'Lugares'], ['reporte', 'Reportes ciudadanos']].map(([tipo, nombre]) => {
    const lista = [...estado.cats.values()].filter((c) => c.tipo === tipo);
    const todas = lista.every((c) => !estado.ocultas.has(c.id));
    return h('div.seccion.cats', {}, h('div.fila.entre', {}, h('h2', {}, nombre), h('button.enlace', { type: 'button', onclick: () => {
      for (const c of lista) todas ? estado.ocultas.add(c.id) : estado.ocultas.delete(c.id);
      pintarCajas(); actualizar();
    } }, todas ? 'Ocultar todo' : 'Mostrar todo')),
    lista.map((c) => h('label.cat', {}, h('input', { type: 'checkbox', checked: !estado.ocultas.has(c.id), onchange: (e) => {
      e.target.checked ? estado.ocultas.delete(c.id) : estado.ocultas.add(c.id);
      pintarCajas(); actualizar();
    } }), ficha(c), h('span.nombre', {}, c.nombre), h('span.n', {}, String([...estado.puntos.values()].filter((p) => p.categoria === c.id).length)))),
    tipo === 'reporte' && h('label.cat', {}, h('input', { type: 'checkbox', checked: estado.resueltos, onchange: (e) => {
      estado.resueltos = e.target.checked; actualizar();
    } }), 'Incluir reportes resueltos'));
  }));
  pintarCajas();
  $('cuerpo').replaceChildren(
    h('div.seccion.filtros', {}, h('input', { type: 'search', placeholder: 'Buscar por nombre o descripción', 'aria-label': 'Buscar puntos', value: estado.texto,
      oninput: (e) => { estado.texto = e.target.value; actualizar(); } }), muni),
    cajas, resultados);
  pintarExplorar.refrescar = () => { pintarCajas(); pintarResultados(resultados); };
  pintarResultados(resultados);
}
function pintarResultados(el) {
  const v = visibles();
  if (!estado.puntos.size) return el.replaceChildren(vacio('El mapa aún no tiene puntos', 'Agregue el primero con el botón «Agregar punto».'));
  if (!v.length) return el.replaceChildren(vacio('Sin resultados', 'Cambie la búsqueda, el municipio o las categorías.'));
  const vistos = v.filter((p) => estado.visitados.has(p.id)).length;
  el.replaceChildren(h('div.seccion.fila.entre', {}, h('strong', {}, `${v.length} ${v.length === 1 ? 'punto' : 'puntos'}`),
    h('span.menor', {}, `${vistos} marcados como vistos`)),
  h('ul.lista', {}, v.slice(0, 100).map((p) => fila(p))), v.length > 100 && h('p.vacio', {}, 'Se muestran los 100 más recientes. Use la búsqueda para acotar.'));
}
const VERBOS = { nuevo: 'publicó', editado: 'editó', resuelto: 'marcó como resuelto', reabierto: 'reabrió', comentario: 'comentó en' };
function pintarActividad() {
  const abiertos = [...estado.puntos.values()].filter((p) => p.publicacion === 'publicado' && cat(p.categoria).tipo === 'reporte' && !p.resuelto);
  const porMun = Object.entries(abiertos.reduce((a, p) => ({ ...a, [p.municipio]: (a[p.municipio] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]).slice(0, 5);
  $('cuerpo').replaceChildren(
    h('div.seccion.cats', {}, h('h2', {}, `Reportes abiertos: ${abiertos.length}`),
      porMun.map(([m, n]) => h('div.fila.entre', { estilo: { 'margin-top': '6px' } }, m, h('strong', {}, String(n))))),
    estado.actividad.length ? h('ul.lista', {}, estado.actividad.map((a) => fila({ id: a.puntoId, titulo: a.titulo, categoria: a.categoria },
      `${a.usuario} ${VERBOS[a.tipo]} este punto en ${a.municipio}, ${hace(a.fecha)}`)))
      : vacio('Sin actividad', 'Las publicaciones y los cambios aparecerán aquí en tiempo real.'));
}
function pintarMios() {
  const mios = [...estado.puntos.values()].filter((p) => p.autorId === estado.yo?.id);
  $('cuerpo').replaceChildren(mios.length ? h('ul.lista', {}, mios.map((p) => fila(p,
    `${p.municipio}. ${{ pendiente: 'En revisión', rechazado: 'No aprobado', publicado: 'Publicado' }[p.publicacion]}`)))
    : vacio('No ha agregado puntos', 'Use «Agregar punto» para hacer su primera contribución.'));
}
function pintarRevision() {
  const { pendientes, avisados } = estado.cola ?? { pendientes: [], avisados: [] };
  const abrir = (p) => { estado.puntos.set(p.id, p); return p; };
  $('cuerpo').replaceChildren(...[['Pendientes de publicar', pendientes], ['Señalados por usuarios', avisados]].flatMap(([t, l]) => [
    h('div.seccion.cats', {}, h('h2', {}, `${t}: ${l.length}`)),
    h('ul.lista', {}, l.map((p) => fila(abrir(p), p.motivos ? p.motivos.join('. ') : `${p.autor}, ${p.municipio}`))),
  ]));
}

let turno = 0;
async function pintarDetalle() {
  const id = estado.id, mio = ++turno;
  let d;
  try { d = await api('GET', `/api/puntos/${id}`); } catch (e) {
    if (mio !== turno || estado.id !== id) return;
    avisar(e.message); return ir(estado.vista);
  }
  if (mio !== turno || estado.id !== id) return;
  const { punto: p, miVoto, comentarios } = d;
  const nuevo = !estado.puntos.has(id);
  estado.puntos.set(id, p); pintarMarcadores();
  if (nuevo) acercar(p);
  const c = cat(p.categoria), esMio = p.autorId === estado.yo?.id, publicado = p.publicacion === 'publicado';
  const borrador = $('cuerpo').querySelector('textarea[data-punto]');
  const previo = borrador?.dataset.punto === String(id) ? borrador.value : '';
  const mismo = $('cuerpo').firstElementChild?.dataset.id === String(id), altura = $('cuerpo').scrollTop;
  const enviar = (ruta, cuerpo) => accion(async () => {
    if (!(await conCuenta())) return;
    actualizarPunto((await api('POST', `/api/puntos/${id}/${ruta}`, cuerpo)).punto);
    pintar();
  });
  const visto = estado.visitados.has(id);
  const area = h('textarea', { maxLength: 500, 'data-punto': id, 'aria-label': 'Comentario', placeholder: 'Escriba un comentario', value: previo });

  $('cuerpo').replaceChildren(h('article.detalle', { 'data-id': id },
    h('div.fila.entre', { estilo: { padding: '4px 8px' } }, boton('', 'arrow-left', 'Volver', () => ir(estado.vista), { estilo: { border: '0' } }),
      boton('', 'share-2', 'Compartir', accion(async () => {
        const url = `${location.origin}${location.pathname}#${id}`;
        if (navigator.share && movil.matches) return navigator.share({ title: p.titulo, url }).catch(() => {});
        await navigator.clipboard.writeText(url).then(() => avisar('Enlace copiado.'), () => avisar(url));
      }), { estilo: { border: '0' } })),
    p.conFoto ? h('img', { src: `/api/puntos/${id}/foto?v=${p.actualizado}`, alt: `Foto de ${p.titulo}` }) : null,
    h('div.seccion', {},
      h('div.fila', {}, ficha(c), h('span', {}, c.nombre), insignia(p)),
      h('h2', {}, p.titulo),
      h('p.menor', {}, `${p.municipio}. Agregado por ${p.autor}, ${hace(p.creado)}. Punto ${id}`),
      p.descripcion && h('p.texto', {}, p.descripcion)),
    admin() && h('div.seccion.fila', {},
      p.publicacion !== 'publicado' && boton('.principal', 'check', 'Aprobar', enviar('moderar', { publicacion: 'publicado' })),
      publicado && estado.cola?.avisados.some((a) => a.id === id) && boton('.principal', 'check', 'Descartar señalamientos', enviar('moderar', { publicacion: 'publicado' })),
      p.publicacion !== 'rechazado' && boton('.peligro', 'x', publicado ? 'Retirar' : 'Rechazar', enviar('moderar', { publicacion: 'rechazado' }))),
    h('div.seccion.fila', {},
      publicado && !esMio && [
        boton('', 'thumbs-up', `Confirmo ${p.aFavor}`, enviar('voto', { valor: miVoto === 1 ? 0 : 1 }), { 'aria-pressed': String(miVoto === 1) }),
        boton('', 'thumbs-down', `Ya no está ${p.enContra}`, enviar('voto', { valor: miVoto === -1 ? 0 : -1 }), { 'aria-pressed': String(miVoto === -1) })],
      publicado && esMio && h('p.menor', {}, `${p.aFavor} lo confirman, ${p.enContra} indican que ya no está.`),
      boton('', 'check', 'Visto', () => {
        visto ? estado.visitados.delete(id) : estado.visitados.add(id);
        guardarLocal('visitados', [...estado.visitados]); pintarMarcadores(); pintarDetalle();
      }, { 'aria-pressed': String(visto) }),
      publicado && c.tipo === 'reporte' && (esMio || admin()) && boton('', 'check', p.resuelto ? 'Reabrir' : 'Marcar resuelto', enviar('estado', { resuelto: !p.resuelto }))),
    (esMio || admin()) && h('div.seccion.fila', {},
      boton('', 'pencil', 'Editar', () => formulario(p)),
      boton('.peligro', 'trash-2', 'Eliminar', () => confirmarBorrado(p))),
    publicado && h('div.seccion', {},
      h('h3', { estilo: { 'margin-bottom': '8px' } }, `Comentarios (${comentarios.length})`),
      comentarios.map((x) => h('div.comentario', {}, h('div.fila.entre', {}, h('strong', {}, x.autor), h('span.menor', {}, hace(x.creado))), x.texto,
        (x.autorId === estado.yo?.id || admin()) && h('div', {}, h('button.enlace', { type: 'button', onclick: accion(async () => {
          actualizarPunto((await api('DELETE', `/api/comentarios/${x.id}`)).punto); pintarDetalle();
        }) }, 'Eliminar')))),
      estado.yo ? h('form', { onsubmit: async (e) => {
        e.preventDefault();
        const b = e.submitter; if (b) b.disabled = true;
        try {
          const r = await api('POST', `/api/puntos/${id}/comentarios`, { texto: area.value });
          area.value = ''; actualizarPunto(r.punto); pintarDetalle();
        } catch (er) { avisar(er.message); } finally { if (b) b.disabled = false; }
      } }, area, h('button.boton', { estilo: { 'margin-top': '8px' } }, 'Comentar'))
        : h('button.enlace', { type: 'button', onclick: () => dialogoCuenta() }, 'Entre para comentar')),
    publicado && !esMio && h('div', { estilo: { padding: '8px 16px 24px' } }, h('button.enlace', { type: 'button', onclick: () => senalar(p) }, 'Señalar contenido incorrecto o inapropiado'))));
  $('cuerpo').scrollTop = mismo ? altura : 0;
}
function actualizarPunto(p) {
  if (p.publicacion === 'publicado' || p.autorId === estado.yo?.id || p.id === estado.id) estado.puntos.set(p.id, p);
  else estado.puntos.delete(p.id);
  pintarMarcadores();
}

// --- Diálogos ---
function abrirDialogo(...hijos) { $('dialogo').replaceChildren(...hijos); $('dialogo').showModal(); }
const cerrarDialogo = () => $('dialogo').close();
$('dialogo').addEventListener('click', (e) => { if (e.target === $('dialogo') && !$('dialogo').querySelector('form')) cerrarDialogo(); });

let alEntrar = null;
$('dialogo').addEventListener('close', () => { alEntrar?.(Boolean(estado.yo)); alEntrar = null; });
/** Devuelve true si hay sesión; si no, la solicita y espera el resultado. */
function conCuenta() {
  if (estado.yo) return Promise.resolve(true);
  dialogoCuenta();
  return new Promise((r) => { alEntrar = r; });
}
function dialogoCuenta(registro = false) {
  const error = h('p.error', { role: 'alert' });
  const nombre = h('input', { name: 'username', autocomplete: 'username', required: true, minLength: 3, maxLength: 24, autocapitalize: 'none' });
  const clave = h('input', { type: 'password', autocomplete: registro ? 'new-password' : 'current-password', required: true, minLength: registro ? 10 : 1, maxLength: 200 });
  const enviar = h('button.boton.principal', {}, registro ? 'Crear cuenta' : 'Entrar');
  const contenido = [
    h('h2', {}, registro ? 'Crear cuenta' : 'Entrar'),
    h('p.menor', {}, 'Para ver el mapa no necesita cuenta. Para agregar puntos, confirmar y comentar, sí.'),
    h('form', { onsubmit: async (e) => {
      e.preventDefault(); enviar.disabled = true; error.textContent = '';
      try {
        estado.yo = (await api('POST', registro ? '/api/registro' : '/api/entrar', { nombre: nombre.value, clave: clave.value })).usuario;
        await cargarPuntos(); await cargarCola(); conectar();
        cerrarDialogo(); pintar(); avisar(`Sesión iniciada como ${estado.yo.nombre}.`);
      } catch (er) { error.textContent = er.message; } finally { enviar.disabled = false; }
    } },
    h('label.campo', {}, 'Usuario', registro && h('small', {}, 'Será visible en sus contribuciones.'), nombre),
    h('label.campo', {}, 'Contraseña', registro && h('small', {}, 'Mínimo 10 caracteres. Guárdela: la cuenta no usa correo de recuperación.'), clave),
    error, h('div.fila', {}, enviar, boton('', null, 'Cancelar', cerrarDialogo))),
    h('button.enlace', { type: 'button', estilo: { 'margin-top': '12px' }, onclick: () => dialogoCuenta(!registro) }, registro ? 'Ya tengo cuenta' : 'Crear una cuenta'),
  ];
  if ($('dialogo').open) $('dialogo').replaceChildren(...contenido); else abrirDialogo(...contenido);
  nombre.focus();
}
async function senalar(p) {
  if (!(await conCuenta())) return;
  const motivo = h('textarea', { required: true, minLength: 5, maxLength: 300 });
  abrirDialogo(h('h2', {}, 'Señalar este punto'), h('form', { onsubmit: async (e) => {
    e.preventDefault();
    try { await api('POST', `/api/puntos/${p.id}/aviso`, { motivo: motivo.value }); cerrarDialogo(); avisar('Señalamiento enviado a revisión.'); } catch (er) { avisar(er.message); }
  } }, h('label.campo', {}, '¿Qué es incorrecto?', motivo), h('div.fila', {}, h('button.boton.principal', {}, 'Enviar'), boton('', null, 'Cancelar', cerrarDialogo))));
}
function confirmarBorrado(p) {
  abrirDialogo(h('h2', {}, `Eliminar «${p.titulo}»`), h('p', {}, 'Se borrarán también su foto, votos y comentarios. No se puede deshacer.'),
    h('div.fila', {}, boton('.peligro', 'trash-2', 'Eliminar', accion(async () => {
      await api('DELETE', `/api/puntos/${p.id}`);
      estado.puntos.delete(p.id); cerrarDialogo(); ir(estado.vista); avisar('Punto eliminado.');
    })), boton('', null, 'Cancelar', cerrarDialogo)));
}

// --- Agregar y editar ---
let provisional = null;
function colocar(activo) {
  document.body.classList.toggle('colocando', activo);
  $('colocar').hidden = !activo;
  if (activo) document.body.classList.add('plegado');
  setTimeout(() => mapa.invalidateSize());
}
function terminarFormulario() { provisional?.remove(); provisional = null; }
$('agregar').addEventListener('click', async () => { if (await conCuenta()) { terminarFormulario(); colocar(true); } });
$('cancelar').addEventListener('click', () => { colocar(false); document.body.classList.remove('plegado'); });
$('centro').addEventListener('click', () => elegir(mapa.getCenter()));
mapa.on('click', (e) => { if (document.body.classList.contains('colocando')) elegir(e.latlng); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('colocando')) $('cancelar').click(); });
function elegir(ll) {
  colocar(false); document.body.classList.remove('plegado');
  estado.id = null; history.replaceState(null, '', location.pathname); pintarMarcadores();
  formulario({ lat: ll.lat, lng: ll.lng, titulo: '', descripcion: '', categoria: '' });
  mapa.invalidateSize(); mapa.panTo(ll);
}
/** Reduce la foto en el navegador; al volver a codificarla se descartan los metadatos EXIF, incluida la ubicación. */
async function prepararFoto(archivo) {
  const bmp = await createImageBitmap(archivo).catch(() => { throw new Error('No se pudo leer la foto. Use JPEG, PNG o WebP.'); });
  const k = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
  const lienzo = h('canvas', { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
  const ctx = lienzo.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, lienzo.width, lienzo.height);
  ctx.drawImage(bmp, 0, 0, lienzo.width, lienzo.height);
  return lienzo.toDataURL('image/jpeg', 0.8);
}
function formulario(p) {
  terminarFormulario(); turno++;
  const editar = Boolean(p.id);
  provisional = L.marker([p.lat, p.lng], { draggable: true, zIndexOffset: 1000, title: 'Arrastre para ajustar',
    icon: L.divIcon({ html: h('div.pin.activo', { estilo: { '--c': '#15231f', width: '38px', height: '38px' } }, icono('map-pin')), className: '', iconSize: [38, 38], iconAnchor: [19, 46] }) }).addTo(mapa);
  const titulo = h('input', { required: true, minLength: 3, maxLength: 80, value: p.titulo });
  const desc = h('textarea', { maxLength: 1000, value: p.descripcion });
  const sel = h('select', { required: true }, h('option', { value: '' }, 'Elija una categoría'),
    ['lugar', 'reporte'].map((t) => h('optgroup', { label: t === 'lugar' ? 'Lugares' : 'Reportes ciudadanos' },
      [...estado.cats.values()].filter((c) => c.tipo === t).map((c) => h('option', { value: c.id }, c.nombre)))));
  sel.value = p.categoria;
  const foto = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
  const quitar = h('input', { type: 'checkbox' });
  const error = h('p.error', { role: 'alert' });
  const guardar = h('button.boton.principal', {}, editar ? 'Guardar cambios' : 'Publicar punto');
  const salir = () => { terminarFormulario(); pintar(); };
  $('cuerpo').replaceChildren(h('form.seccion', { onsubmit: async (e) => {
    e.preventDefault(); guardar.disabled = true; error.textContent = '';
    try {
      const { lat, lng } = provisional.getLatLng();
      const cuerpo = { titulo: titulo.value, descripcion: desc.value, categoria: sel.value, lat, lng };
      if (foto.files[0]) cuerpo.foto = await prepararFoto(foto.files[0]); else if (quitar.checked) cuerpo.foto = null;
      const r = await api(editar ? 'PUT' : 'POST', editar ? `/api/puntos/${p.id}` : '/api/puntos', cuerpo);
      terminarFormulario(); actualizarPunto(r.punto);
      avisar(r.punto.publicacion === 'publicado' ? 'Punto publicado.' : 'Punto enviado. Será visible para todos cuando se apruebe.');
      if (location.hash === `#${r.punto.id}`) { estado.id = r.punto.id; pintar(); } else location.hash = r.punto.id;
    } catch (er) { error.textContent = er.message; } finally { guardar.disabled = false; }
  } },
  h('h2', { estilo: { 'margin-bottom': '4px' } }, editar ? 'Editar punto' : 'Nuevo punto'),
  h('p.menor', { estilo: { 'margin-bottom': '14px' } }, 'Arrastre el marcador para ajustar la ubicación.'),
  h('label.campo', {}, 'Título', titulo), h('label.campo', {}, 'Categoría', sel),
  h('label.campo', {}, 'Descripción', h('small', {}, 'Opcional. No incluya datos personales de terceros.'), desc),
  h('label.campo', {}, 'Foto', h('small', {}, 'Opcional. Se eliminan los metadatos de ubicación.'), foto),
  p.conFoto ? h('label.cat', {}, quitar, 'Quitar la foto actual') : null,
  error, h('div.fila', {}, guardar, boton('', null, 'Cancelar', salir))));
  $('cuerpo').scrollTop = 0;
  if (!movil.matches) titulo.focus();
}

// --- Carga y tiempo real ---
async function cargarPuntos() {
  const { puntos } = await api('GET', '/api/puntos');
  estado.puntos = new Map(puntos.map((p) => [p.id, p]));
  pintarMarcadores();
}
const cargarActividad = async () => { estado.actividad = (await api('GET', '/api/actividad')).actividad; };
async function cargarCola() { if (admin()) estado.cola = await api('GET', '/api/moderacion'); }
let fuente, espera;
const cambiados = new Set();
function refrescar(id) {
  cambiados.add(id);
  clearTimeout(espera);
  espera = setTimeout(async () => {
    const cambio = cambiados.has(estado.id);
    cambiados.clear();
    try { await Promise.all([cargarActividad(), cargarCola()]); } catch { return; }
    pintarCuenta();
    if (provisional) return; // no interrumpe un formulario abierto
    if (estado.id) { if (cambio) pintarDetalle(); } else if (estado.vista === 'mapa') pintarExplorar.refrescar?.(); else pintar();
  }, 300);
}
function conectar() {
  fuente?.close();
  let caida = false;
  fuente = new EventSource('/api/eventos');
  fuente.onerror = () => { caida = true; };
  fuente.onopen = () => { if (caida) { caida = false; cargarPuntos().then(() => refrescar(estado.id), () => {}); } };
  fuente.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.tipo === 'punto') { estado.puntos.set(m.punto.id, m.punto); pintarMarcadores(); }
    if (m.tipo === 'baja' && estado.puntos.get(m.id)?.autorId !== estado.yo?.id && m.id !== estado.id) { estado.puntos.delete(m.id); pintarMarcadores(); }
    refrescar(m.punto?.id ?? m.id);
  };
}
function leerHash() {
  const id = Number(/^#(\d{1,12})$/.exec(location.hash)?.[1]) || null;
  if (id === estado.id) return;
  if (provisional) terminarFormulario();
  estado.id = id;
  if (id) document.body.classList.remove('plegado');
  pintarMarcadores();
  if (estado.puntos.has(id)) acercar(estado.puntos.get(id));
  pintar();
}
addEventListener('hashchange', leerHash);
$('plegar').append(icono('chevron-up'));
$('plegar').addEventListener('click', () => {
  const p = document.body.classList.toggle('plegado');
  $('plegar').setAttribute('aria-expanded', String(!p)); mapa.invalidateSize();
});
$('agregar').append(icono('plus'), 'Agregar punto');
movil.addEventListener('change', () => mapa.invalidateSize());

let municipios = [];
const estiloMunicipio = (f) => {
  const sel = f.properties.nombre === estado.municipio;
  return { color: sel ? '#17352f' : '#3b6558', weight: sel ? 3 : 1, fillColor: '#f2b632', fillOpacity: sel ? .12 : 0, interactive: false };
};
try {
  const [cfg, yo, geo] = await Promise.all([api('GET', '/api/config'), api('GET', '/api/yo'), fetch('/municipios.geojson').then((r) => r.json())]);
  estado.cats = new Map(cfg.categorias.map((c) => [c.id, c]));
  estado.yo = yo.usuario;
  municipios = geo.features.map((f) => f.properties.nombre).sort((a, b) => a.localeCompare(b, 'es'));
  L.tileLayer(cfg.teselas, { maxZoom: 19, attribution: cfg.atribucion.includes('OpenStreetMap')
    ? '© <a href="https://www.openstreetmap.org/copyright">colaboradores de OpenStreetMap</a> | Municipios: CONABIO' : cfg.atribucion }).addTo(mapa);
  capaMunicipios = L.geoJSON(geo, { style: estiloMunicipio }).addTo(mapa);
  mapa.setMaxBounds(capaMunicipios.getBounds().pad(.6));
  await Promise.all([cargarPuntos(), cargarActividad(), cargarCola()]);
  if (movil.matches && !location.hash) document.body.classList.add('plegado');
  mapa.invalidateSize();
  pintar(); leerHash(); conectar();
} catch (e) {
  $('cuerpo').replaceChildren(vacio('No se pudo cargar el mapa', e.message));
}
