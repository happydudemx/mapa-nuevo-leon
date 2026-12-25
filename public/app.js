import { ICONOS } from './iconos.js';
import { crearMapa, geo, limites } from './mapa3d.js';

const $ = (id) => document.getElementById(id);
const estado = {
  yo: null, cats: new Map(), puntos: new Map(), ocultas: new Set(), texto: '', ruta: new Map(), nivel: 'estado', resueltos: true,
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

// --- Territorio ---
// Cada nivel: [id, singular, clave del punto, nombre del punto]
const NIVELES = [
  ['estado', 'Estado', (p) => p.cveEnt, (p) => p.estado],
  ['municipio', 'Municipio o alcaldía', (p) => p.cveMun, (p) => p.municipio],
  ['ciudad', 'Ciudad o localidad', (p) => p.cveLoc, (p) => p.localidad],
  ['cp', 'Código postal', (p) => p.cp, (p) => p.cp],
  ['colonia', 'Colonia', (p) => p.colonia && `${p.cp}|${p.colonia}`, (p) => p.colonia],
  ['area', 'Reserva o área protegida', (p) => p.area, (p) => p.area],
  ['zona', 'Zona, parque o lugar', (p) => p.zona && plano(`${p.cveMun}|${p.zona}`), (p) => p.zona],
];
const nivel = (id) => NIVELES.find((n) => n[0] === id);
const enRuta = (p) => [...estado.ruta].every(([n, { clave }]) => nivel(n)[2](p) === clave);

/** Fija o quita un nivel del territorio elegido y muestra su límite. */
async function fijarZona(id, valor) {
  if (valor) estado.ruta.set(id, valor); else estado.ruta.delete(id);
  // Al cambiar un nivel superior, los inferiores dejan de ser válidos.
  const i = NIVELES.findIndex((n) => n[0] === id);
  for (const [n] of NIVELES.slice(i + 1)) estado.ruta.delete(n);
  pintarMarcadores();
  await resaltarZona();
}
async function resaltarZona() {
  if (!vista) return;
  const ultimo = [...estado.ruta].at(-1);
  if (!ultimo) return vista.zona(null);
  const [id, { clave, ent }] = ultimo;
  const archivo = { estado: 'estados', municipio: `mun/${ent}`, ciudad: `loc/${ent}`, cp: `cp/${ent}`, area: 'anp' }[id];
  if (archivo) {
    const f = (await geo(archivo).catch(() => null))?.features.find((x) => (id === 'area' ? x.properties.n : x.properties.c) === clave);
    if (estado.ruta.get(id)?.clave !== clave) return;
    if (f) return vista.zona(f.geometry);
  }
  vista.zona(null);
  const pts = visibles();
  if (pts.length) vista.encuadrar(limites({ coordinates: pts.map((p) => [p.lng, p.lat]) }));
}

// --- Mapa ---
let vista = null;
function visibles() {
  const t = plano(estado.texto.trim());
  return [...estado.puntos.values()].filter((p) => !estado.ocultas.has(p.categoria) && enRuta(p) && (estado.resueltos || !p.resuelto)
    && (!t || plano([p.titulo, p.descripcion, p.estado, p.municipio, p.localidad, p.colonia, p.cp, p.area, p.zona].join(' ')).includes(t)));
}
// El punto abierto se muestra aunque un filtro lo oculte.
const pintarMarcadores = () => vista?.pintar(visibles(), estado.puntos.get(estado.id), estado.visitados);
const acercar = (p) => vista?.irA(p);

function pintarModos() {
  const conmutador = (nombre, opciones, actual, alCambiar) => h('div.conmutador', { role: 'group', 'aria-label': nombre },
    opciones.map(([v, ic, t]) => h('button', { type: 'button', 'aria-pressed': String(v === actual), onclick: () => { alCambiar(v); pintarModos(); } }, icono(ic), t)));
  const abierto = $('modos').querySelector('details')?.open ?? false;
  $('modos').replaceChildren(
    conmutador('Mapa base', [['calles', 'map', 'Calles'], ['satelite', 'satellite', 'Satélite']], estado.base ?? 'calles', (v) => { estado.base = v; vista.satelite(v === 'satelite'); }),
    conmutador('Dimensión', [[false, 'map', '2D'], [true, 'box', '3D']], vista.en3D(), (v) => vista.modo3D(v)),
    h('button.suelto', { type: 'button', 'aria-pressed': String(Boolean(estado.giro)), onclick: () => { if (!estado.giro && !vista.en3D()) vista.modo3D(true); vista.girar(!estado.giro); } }, icono('rotate-3d'), 'Girar'),
    h('details.suelto', { open: abierto }, h('summary', {}, icono('layers'), 'Capas'), h('div', {},
      [['mun', 'Municipios'], ['cp', 'Códigos postales'], ['anp', 'Reservas y áreas protegidas']].map(([t, n]) => h('label.cat', {},
        h('input', { type: 'checkbox', checked: vista.capaVisible(t), onchange: accion((e) => vista.capa(t, e.target.checked)) }), n)),
      h('p.menor', {}, 'Los códigos postales aparecen al acercarse.'))));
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
  const pest = [['mapa', 'Explorar'], ['zonas', 'Zonas'], ['actividad', 'Actividad'], ...(estado.yo ? [['mios', 'Míos']] : []),
    ...(admin() ? [['revision', 'Revisión']] : [])];
  $('pestanas').replaceChildren(...pest.map(([v, t]) => h('button', {
    type: 'button', 'aria-current': String(estado.vista === v && !estado.id), onclick: () => ir(v),
  }, t, v === 'revision' && estado.cola ? ` (${estado.cola.pendientes.length + estado.cola.aportes.length + estado.cola.avisados.length})` : null)));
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
  ({ mapa: pintarExplorar, zonas: pintarZonas, actividad: pintarActividad, mios: pintarMios, revision: pintarRevision })[estado.vista]();
}
const vacio = (t, d) => h('div.vacio', {}, h('strong', {}, t), d);
function fila(p, extra) {
  const c = cat(p.categoria);
  return h('li', {}, h('button', { type: 'button', onclick: () => { location.hash = p.id; } }, ficha(c),
    h('span', {}, h('strong', {}, p.titulo), h('span.menor', {}, extra ?? `${p.municipio}, ${hace(p.creado)}${p.resuelto ? '. Resuelto' : ''}${p.aportes ? `. ${p.colaboradores} colaboradores` : ''}`))));
}
function insignia(p) {
  if (p.publicacion === 'pendiente') return h('span.estado', {}, 'En revisión');
  if (p.publicacion === 'rechazado') return h('span.estado.mal', {}, 'No aprobado');
  if (cat(p.categoria).tipo === 'reporte') return p.resuelto ? h('span.estado.ok', {}, 'Resuelto') : h('span.estado', {}, 'Abierto');
  return null;
}

function pintarExplorar() {
  const resultados = h('div'), cajas = h('div');
  const actualizar = () => { pintarMarcadores(); pintarCajas(); pintarResultados(resultados); };
  const territorio = h('div.filtros');
  const pintarTerritorio = async () => {
    const elegir = (id, vacio, lista, ent) => {
      const s = h('select', { 'aria-label': nivel(id)[1], onchange: async (e) => {
        const c = e.target.value;
        const f = lista.find((x) => x.c === c);
        fijarZona(id, f && { clave: c, nombre: f.n, ent: ent ?? c });
        actualizar(); pintarTerritorio();
      } }, h('option', { value: '' }, vacio), lista.map((x) => h('option', { value: x.c }, x.n)));
      s.value = estado.ruta.get(id)?.clave ?? '';
      return s;
    };
    const lista = async (r) => (await geo(r)).features.map((f) => f.properties).sort((a, b) => a.n.localeCompare(b.n, 'es'));
    const ent = estado.ruta.get('estado')?.clave;
    const [ests, muns] = await Promise.all([lista('estados'), ent ? lista(`mun/${ent}`) : null]).catch(() => [[], null]);
    if (ent !== estado.ruta.get('estado')?.clave) return;
    const otros = [...estado.ruta].filter(([n]) => !['estado', 'municipio'].includes(n));
    territorio.replaceChildren(...[elegir('estado', 'Todo México', ests), muns && elegir('municipio', 'Todos los municipios', muns, ent),
      otros.length ? h('div.fila', {}, otros.map(([n, z]) => h('button.ficha-zona', { type: 'button', 'aria-label': `Quitar ${z.nombre}`, onclick: () => {
        fijarZona(n, null); actualizar(); pintarTerritorio();
      } }, z.nombre, icono('x')))) : null].filter(Boolean));
  };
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
    } }), ficha(c), h('span.nombre', {}, c.nombre), h('span.n', {}, String([...estado.puntos.values()].filter((p) => p.categoria === c.id && enRuta(p)).length)))),
    tipo === 'reporte' && h('label.cat', {}, h('input', { type: 'checkbox', checked: estado.resueltos, onchange: (e) => {
      estado.resueltos = e.target.checked; actualizar();
    } }), 'Incluir reportes resueltos'));
  }));
  pintarCajas();
  $('cuerpo').replaceChildren(
    h('div.seccion.filtros', {}, h('input', { type: 'search', placeholder: 'Buscar punto, colonia, CP o municipio', 'aria-label': 'Buscar puntos', value: estado.texto,
      oninput: (e) => { estado.texto = e.target.value; actualizar(); } }), territorio),
    cajas, resultados);
  pintarExplorar.refrescar = () => { pintarCajas(); pintarResultados(resultados); };
  pintarResultados(resultados);
  pintarTerritorio();
}
function pintarResultados(el) {
  const v = visibles();
  if (!estado.puntos.size) return el.replaceChildren(vacio('El mapa aún no tiene puntos', 'Agregue el primero con el botón «Agregar punto».'));
  if (!v.length) return el.replaceChildren(vacio('Sin resultados', 'Cambie la búsqueda, el territorio o las categorías.'));
  const vistos = v.filter((p) => estado.visitados.has(p.id)).length;
  el.replaceChildren(h('div.seccion.fila.entre', {}, h('strong', {}, `${v.length} ${v.length === 1 ? 'punto' : 'puntos'}`),
    h('span.menor', {}, `${vistos} marcados como vistos`)),
  h('ul.lista', {}, v.slice(0, 100).map((p) => fila(p))), v.length > 100 && h('p.vacio', {}, 'Se muestran los 100 más recientes. Use la búsqueda para acotar.'));
}
const VERBOS = { nuevo: 'publicó', editado: 'editó', resuelto: 'marcó como resuelto', reabierto: 'reabrió', comentario: 'comentó', aporte: 'complementó' };
function pintarZonas() {
  const [id, titulo, clave, nombre] = nivel(estado.nivel);
  const grupos = new Map();
  let sin = 0;
  for (const p of [...estado.puntos.values()].filter((x) => x.publicacion === 'publicado' && enRuta(x))) {
    const c = clave(p);
    if (!c) { sin++; continue; }
    const g = grupos.get(c) ?? { clave: c, nombre: nombre(p), ent: p.cveEnt, de: p, n: 0, abiertos: 0 };
    g.n++;
    if (cat(p.categoria).tipo === 'reporte' && !p.resuelto) g.abiertos++;
    grupos.set(c, g);
  }
  const i = NIVELES.findIndex((n) => n[0] === id);
  const dentro = (g) => (id === 'estado' || id === 'area' ? '' : id === 'municipio' ? `${g.de.estado}. ` : `${g.de.municipio}, ${g.de.estado}. `);
  const sel = h('select', { onchange: (e) => { estado.nivel = e.target.value; pintarZonas(); } }, NIVELES.map(([v, t]) => h('option', { value: v }, t)));
  sel.value = id;
  const lista = [...grupos.values()].sort((a, b) => b.n - a.n || a.nombre.localeCompare(b.nombre, 'es'));
  $('cuerpo').replaceChildren(
    h('div.seccion', {},
      h('div.migas', {}, h('button.enlace', { type: 'button', onclick: () => { estado.ruta.clear(); estado.nivel = 'estado'; pintarMarcadores(); vista?.zona(null); pintarZonas(); } }, 'México'),
        [...estado.ruta].flatMap(([n, z]) => [icono('chevron-right'), h('button.enlace', { type: 'button', onclick: () => {
          fijarZona(n, z); estado.nivel = NIVELES[Math.min(NIVELES.findIndex((x) => x[0] === n) + 1, NIVELES.length - 1)][0]; pintarZonas();
        } }, z.nombre)])),
      h('label.campo', { estilo: { margin: '8px 0 0' } }, 'Agrupar por', sel)),
    lista.length ? h('ul.lista', {}, lista.map((g) => h('li', {}, h('button', { type: 'button', 'aria-current': String(estado.ruta.get(id)?.clave === g.clave), onclick: () => {
      fijarZona(id, { clave: g.clave, nombre: g.nombre, ent: g.ent });
      if (i < 4) estado.nivel = NIVELES[i + 1][0];
      pintarZonas();
    } }, h('span.crece', {}, h('strong', {}, g.nombre), h('span.menor', {}, `${dentro(g)}${g.abiertos ? `${g.abiertos} ${g.abiertos === 1 ? 'reporte abierto' : 'reportes abiertos'}` : 'Sin reportes abiertos'}`)),
      h('span.cuenta', {}, String(g.n)))))) : vacio(`Sin puntos con ${titulo.toLowerCase()}`, 'Elija otro nivel o regrese a un territorio más amplio.'),
    sin && lista.length ? h('p.vacio', {}, `${sin} ${sin === 1 ? 'punto no tiene' : 'puntos no tienen'} este dato.`) : '',
    estado.ruta.size ? h('div.seccion', {}, boton('', 'list', 'Ver los puntos de esta zona', () => ir('mapa'))) : '');
}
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
  const { pendientes, aportes, avisados } = estado.cola ?? { pendientes: [], aportes: [], avisados: [] };
  const abrir = (p) => { estado.puntos.set(p.id, p); return p; };
  $('cuerpo').replaceChildren(...[['Puntos por publicar', pendientes], ['Con aportaciones por revisar', aportes], ['Señalados por usuarios', avisados]].flatMap(([t, l]) => [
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
  const { punto: p, miVoto, comentarios, aportes } = d;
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
      h('p.menor', {}, `Agregado por ${p.autor}, ${hace(p.creado)}. Punto ${id}`),
      h('div.lugar', {}, NIVELES.slice().reverse().map(([n, t, clave, nombre]) => clave(p) && !(n === 'ciudad' && p.localidad === p.municipio) && h('button.ficha-zona', { type: 'button', title: `Ver ${t.toLowerCase()}`, onclick: () => {
        estado.ruta.clear();
        fijarZona(n, { clave: clave(p), nombre: nombre(p), ent: p.cveEnt }); ir('mapa');
      } }, n === 'cp' ? `CP ${p.cp}` : nombre(p)))),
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
      h('div.fila.entre', {}, h('h3', {}, 'Información complementaria'), p.colaboradores > 1 && h('span.menor', {}, icono('users'), ` ${p.colaboradores} colaboradores`)),
      !aportes.length && h('p.menor', { estilo: { margin: '4px 0 10px' } }, 'Cualquier usuario registrado puede agregar datos o fotos a este punto.'),
      aportes.map((a) => h('div.comentario', {}, a.conFoto ? h('img', { src: `/api/aportes/${a.id}/foto`, alt: `Foto aportada por ${a.autor}`, loading: 'lazy' }) : null,
        h('p.texto', {}, a.texto), h('div.fila.entre', {}, h('span.menor', {}, `${a.autor}, ${hace(a.creado)}`), insignia({ ...a, categoria: '' })),
        (a.autorId === estado.yo?.id || admin()) && h('div.fila', {},
          admin() && a.publicacion !== 'publicado' && boton('.principal', 'check', 'Aprobar', moderarAporte(a.id, 'publicado')),
          admin() && a.publicacion === 'pendiente' && boton('.peligro', 'x', 'Rechazar', moderarAporte(a.id, 'rechazado')),
          h('button.enlace', { type: 'button', onclick: accion(async () => { actualizarPunto((await api('DELETE', `/api/aportes/${a.id}`)).punto); pintarDetalle(); }) }, 'Eliminar')))),
      boton('', 'plus', 'Complementar este punto', () => complementar(p))),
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
const moderarAporte = (id, publicacion) => accion(async () => {
  actualizarPunto((await api('POST', `/api/aportes/${id}/moderar`, { publicacion })).punto);
  pintarDetalle();
});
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
async function complementar(p) {
  if (!(await conCuenta())) return;
  const texto = h('textarea', { required: true, minLength: 5, maxLength: 1000 });
  const foto = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
  const error = h('p.error', { role: 'alert' });
  const enviar = h('button.boton.principal', {}, 'Enviar');
  abrirDialogo(h('h2', {}, `Complementar «${p.titulo}»`), h('form', { onsubmit: async (e) => {
    e.preventDefault(); enviar.disabled = true; error.textContent = '';
    try {
      const r = await api('POST', `/api/puntos/${p.id}/aportes`, { texto: texto.value, ...(foto.files[0] && { foto: await prepararFoto(foto.files[0]) }) });
      cerrarDialogo(); actualizarPunto(r.punto);
      if (location.hash === `#${p.id}`) { estado.id = p.id; pintar(); } else location.hash = p.id;
      avisar(r.publicacion === 'publicado' ? 'Información agregada.' : 'Información enviada. Será visible para todos cuando se apruebe.');
    } catch (er) { error.textContent = er.message; } finally { enviar.disabled = false; }
  } }, h('label.campo', {}, 'Información', h('small', {}, 'Datos nuevos, correcciones, horarios, historia o estado actual.'), texto),
  h('label.campo', {}, 'Foto', h('small', {}, 'Opcional.'), foto), error,
  h('div.fila', {}, enviar, boton('', null, 'Cancelar', cerrarDialogo))));
}
function confirmarBorrado(p) {
  abrirDialogo(h('h2', {}, `Eliminar «${p.titulo}»`), h('p', {}, 'Se borrarán también sus fotos, votos, comentarios y la información de otros usuarios. No se puede deshacer.'),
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
  vista?.colocar(activo);
}
function terminarFormulario() { provisional?.remove(); provisional = null; }
$('agregar').addEventListener('click', async () => { if (!vista) return avisar('Este navegador no puede mostrar el mapa. Active la aceleración gráfica (WebGL).'); if (await conCuenta()) { terminarFormulario(); colocar(true); } });
$('cancelar').addEventListener('click', () => { colocar(false); document.body.classList.remove('plegado'); });
$('centro').addEventListener('click', () => elegir(...vista.centro()));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('colocando')) $('cancelar').click(); });
function elegir(ll, zona) {
  colocar(false); document.body.classList.remove('plegado');
  estado.id = null; history.replaceState(null, '', location.pathname); pintarMarcadores();
  formulario({ lat: ll.lat, lng: ll.lng, titulo: '', descripcion: '', categoria: '', zona });
  vista.ajustar(); vista.mapa.easeTo({ center: ll });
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
  const lugar = h('div.lugar-nuevo', { 'aria-live': 'polite' });
  const colonia = h('select');
  const zona = h('input', { maxLength: 80, value: p.zona ?? '', placeholder: 'Por ejemplo: Parque Fundidora' });
  let consulta = 0;
  const ubicar = async ({ lat, lng }, previa = '') => {
    const mio = ++consulta;
    lugar.replaceChildren(h('p.menor', {}, 'Identificando el lugar...'));
    try {
      const { lugar: u, cercanos } = await api('GET', `/api/ubicar?lat=${lat}&lng=${lng}`);
      if (mio !== consulta) return;
      lugar.replaceChildren(...[h('p', {}, h('strong', {}, [u.localidad, u.localidad === u.municipio ? '' : u.municipio, u.estado].filter(Boolean).join(', ')), u.cp && ` CP ${u.cp}`),
        u.area && h('p.menor', {}, `${u.area} (${u.tipoArea})`),
        !editar && cercanos.length && h('div.cercanos', {}, h('strong', {}, 'Ya hay puntos aquí. ¿Es alguno de estos?'), cercanos.map((c) => h('div.fila.entre', {},
          h('span', {}, `${c.titulo}, a ${c.metros} m`), boton('', 'plus', 'Complementar', () => { terminarFormulario(); pintar(); complementar(c); }))))].filter(Boolean));
      colonia.replaceChildren(h('option', { value: '' }, u.colonias.length ? 'Sin especificar' : 'Sin datos para esta ubicación'), ...u.colonias.map((c) => h('option', { value: c }, c)));
      colonia.value = u.colonias.includes(previa) ? previa : u.colonias.length === 1 ? u.colonias[0] : '';
      colonia.disabled = !u.colonias.length;
    } catch (er) {
      if (mio !== consulta) return;
      lugar.replaceChildren(h('p.error', {}, er.message));
      colonia.replaceChildren(h('option', { value: '' }, 'Sin datos')); colonia.disabled = true;
    }
  };
  const pinNuevo = h('div.pin-nuevo', { title: 'Arrastre para ajustar' }, icono('map-pin'));
  provisional = vista.marcador(pinNuevo, p, (ll) => ubicar(ll, colonia.value));
  ubicar(p, p.colonia);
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
      const { lat, lng } = provisional.getLngLat();
      const cuerpo = { titulo: titulo.value, descripcion: desc.value, categoria: sel.value, lat, lng, colonia: colonia.value, zona: zona.value };
      if (foto.files[0]) cuerpo.foto = await prepararFoto(foto.files[0]); else if (quitar.checked) cuerpo.foto = null;
      const r = await api(editar ? 'PUT' : 'POST', editar ? `/api/puntos/${p.id}` : '/api/puntos', cuerpo);
      terminarFormulario(); actualizarPunto(r.punto);
      avisar(r.punto.publicacion === 'publicado' ? 'Punto publicado.' : 'Punto enviado. Será visible para todos cuando se apruebe.');
      if (location.hash === `#${r.punto.id}`) { estado.id = r.punto.id; pintar(); } else location.hash = r.punto.id;
    } catch (er) { error.textContent = er.message; } finally { guardar.disabled = false; }
  } },
  h('h2', { estilo: { 'margin-bottom': '4px' } }, editar ? 'Editar punto' : 'Nuevo punto'),
  h('p.menor', { estilo: { 'margin-bottom': '14px' } }, 'Arrastre el marcador para ajustar la ubicación.'), lugar,
  h('label.campo', {}, 'Título', titulo), h('label.campo', {}, 'Categoría', sel),
  h('label.campo', {}, 'Colonia', h('small', {}, 'Según el código postal de la ubicación.'), colonia),
  h('label.campo', {}, 'Zona, parque o lugar', h('small', {}, 'Opcional. Sirve para agrupar puntos cercanos.'), zona),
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
  $('plegar').setAttribute('aria-expanded', String(!p)); vista?.ajustar();
});
$('agregar').append(icono('plus'), 'Agregar punto');
movil.addEventListener('change', () => vista?.ajustar());
$('mapa').addEventListener('giro', (e) => { estado.giro = e.detail; pintarModos(); });

try {
  const [cfg, yo] = await Promise.all([api('GET', '/api/config'), api('GET', '/api/yo')]);
  estado.cats = new Map(cfg.categorias.map((c) => [c.id, c]));
  estado.yo = yo.usuario;
  if (movil.matches && !location.hash) document.body.classList.add('plegado');
  await Promise.all([cargarPuntos(), cargarActividad(), cargarCola()]);
  pintar();
  try {
    vista = await crearMapa($('mapa'), cfg, avisar, { alElegir: (id) => { location.hash = id; }, alTocar: elegir });
    pintarModos();
  } catch (e) {
    console.error(e);
    $('mapa').replaceChildren(vacio('No se pudo mostrar el mapa', 'Active la aceleración gráfica (WebGL) del navegador. Las listas del panel siguen disponibles.'));
  }
  pintarMarcadores(); leerHash(); conectar();
} catch (e) {
  $('cuerpo').replaceChildren(vacio('No se pudo cargar el mapa', e.message));
}
