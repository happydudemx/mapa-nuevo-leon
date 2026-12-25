import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORIAS } from './categorias.js';
import { abrirBase, cifrarClave, respaldar, verificarClave } from './db.js';
import { archivoGeo, ubicar } from './geo.js';

const RAIZ = fileURLToPath(new URL('.', import.meta.url));
const PUBLICO = join(RAIZ, 'public');
const DIA = 86_400_000;
const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
};

class ErrorHttp extends Error {
  constructor(codigo, mensaje) { super(mensaje); this.codigo = codigo; }
}
const exigir = (cond, codigo, mensaje) => { if (!cond) throw new ErrorHttp(codigo, mensaje); };
const huella = (t) => createHash('sha256').update(t).digest('hex');

export function crearServidor({
  datos = process.env.DATA_DIR ?? join(RAIZ, 'data'),
  // Publicaciones aprobadas que necesita una cuenta para publicar sin revisión. 0 desactiva la revisión previa.
  confianza = Number(process.env.APROBACIONES_PARA_CONFIANZA ?? 3),
  // Active TRUST_PROXY=1 solo detrás de un proxy propio que escriba X-Forwarded-For.
  proxy = process.env.TRUST_PROXY === '1',
  // Cabecera con la IP del visitante que el proveedor siempre sobrescribe (p. ej. cf-connecting-ip). Tiene prioridad.
  cabeceraIp = process.env.CLIENT_IP_HEADER?.toLowerCase(),
  cookieSegura = process.env.COOKIE_SECURE === '1',
  estilo = process.env.STYLE_URL ?? 'https://tiles.openfreemap.org/styles/liberty',
  relieve = process.env.TERRAIN_URL ?? 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
  satelite = process.env.SAT_URL ?? 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg',
  sateliteMax = Number(process.env.SAT_MAXZOOM ?? 14),
  sateliteAtribucion = process.env.SAT_ATTRIBUTION ??
    'Sentinel-2 cloudless, https://s2maps.eu, por EOX IT Services GmbH (contiene datos Copernicus Sentinel modificados de 2016 y 2017)',
  limites = true,
} = {}) {
  const db = abrirBase(datos);
  const q = (sql) => db.prepare(sql);
  const clientes = new Set();
  const origenes = [...new Set([estilo, relieve, satelite].map((x) => new URL(x.replace(/[{}]/g, '')).origin))].join(' ');
  const CSP = `default-src 'self'; img-src 'self' data: blob: ${origenes}; connect-src 'self' ${origenes}; ` +
    `worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; ` +
    `object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;

  // --- Límite de frecuencia en memoria ---
  const contadores = new Map();
  function limitar(clave, maximo, ventana) {
    if (!limites) return;
    const ahora = Date.now();
    let c = contadores.get(clave);
    if (!c || c.fin < ahora) contadores.set(clave, (c = { n: 0, fin: ahora + ventana }));
    exigir(++c.n <= maximo, 429, 'Demasiados intentos. Espere unos minutos.');
  }
  const limpieza = setInterval(() => {
    const ahora = Date.now();
    for (const [k, c] of contadores) if (c.fin < ahora) contadores.delete(k);
    q('DELETE FROM sesiones WHERE expira < ?').run(ahora);
  }, 600_000).unref();
  const copiar = () => { try { respaldar(db, datos); } catch (e) { console.error('No se pudo respaldar:', e); } };
  copiar();
  const copias = setInterval(copiar, 3_600_000).unref();
  const latido = setInterval(() => { for (const c of clientes) c.res.write(': \n\n'); }, 25_000).unref();

  function emitir(evento, soloAdmin = false) {
    for (const c of clientes) if (!soloAdmin || c.admin) c.res.write(`data: ${JSON.stringify(evento)}\n\n`);
  }

  // --- Consultas de puntos ---
  const SELECT = `SELECT p.id, p.titulo, p.descripcion, p.categoria, p.lat, p.lng, p.publicacion,
    p.cve_ent AS cveEnt, p.estado, p.cve_mun AS cveMun, p.municipio, p.cve_loc AS cveLoc, p.localidad, p.cp, p.colonia, p.area, p.zona,
    p.resuelto, p.foto IS NOT NULL AS conFoto, p.creado, p.actualizado, p.usuario_id AS autorId, u.nombre AS autor,
    (SELECT COUNT(*) FROM votos v WHERE v.punto_id = p.id AND v.valor = 1) AS aFavor,
    (SELECT COUNT(*) FROM votos v WHERE v.punto_id = p.id AND v.valor = -1) AS enContra,
    (SELECT COUNT(*) FROM comentarios c WHERE c.punto_id = p.id) AS comentarios,
    (SELECT COUNT(*) FROM aportes a WHERE a.punto_id = p.id AND a.publicacion = 'publicado') AS aportes,
    (SELECT COUNT(DISTINCT x) FROM (SELECT p.usuario_id AS x UNION SELECT a.usuario_id FROM aportes a
      WHERE a.punto_id = p.id AND a.publicacion = 'publicado')) AS colaboradores
    FROM puntos p JOIN usuarios u ON u.id = p.usuario_id`;
  const APORTE = `SELECT a.id, a.texto, a.foto IS NOT NULL AS conFoto, a.publicacion, a.creado, a.usuario_id AS autorId, u.nombre AS autor
    FROM aportes a JOIN usuarios u ON u.id = a.usuario_id`;
  const leerPunto = (id) => q(`${SELECT} WHERE p.id = ?`).get(id);
  const esAdmin = (u) => u?.rol === 'admin';
  const esSuyo = (p, u) => Boolean(u) && p.autorId === u.id;

  function puntoVisible(id, u) {
    const p = leerPunto(id);
    exigir(p && (p.publicacion === 'publicado' || esSuyo(p, u) || esAdmin(u)), 404, 'Este punto no existe o fue retirado.');
    return p;
  }
  function puntoPublicado(id, u) {
    const p = puntoVisible(id, u);
    exigir(p.publicacion === 'publicado', 409, 'El punto todavía no está publicado.');
    return p;
  }
  function anunciar(id) {
    const p = leerPunto(id);
    if (p.publicacion === 'publicado') emitir({ tipo: 'punto', punto: p });
    else emitir({ tipo: 'baja', id });
    emitir({ tipo: 'cola' }, true);
    return p;
  }
  const registrar = (tipo, punto, usuario) =>
    q('INSERT INTO actividad (tipo, punto_id, usuario_id, fecha) VALUES (?, ?, ?, ?)').run(tipo, punto, usuario, Date.now());
  const publicaDirecto = (u) => esAdmin(u) ||
    q("SELECT COUNT(*) AS n FROM puntos WHERE usuario_id = ? AND publicacion = 'publicado'").get(u.id).n >= confianza;

  // --- Validación ---
  function texto(v, min, max, campo) {
    exigir(typeof v === 'string', 400, `Falta: ${campo}.`);
    const t = v.trim();
    exigir(t.length >= min && t.length <= max, 400, `${campo}: entre ${min} y ${max} caracteres.`);
    return t;
  }
  function validarPunto(b) {
    const titulo = texto(b.titulo, 3, 80, 'Título');
    const descripcion = texto(b.descripcion ?? '', 0, 1000, 'Descripción');
    exigir(CATEGORIAS.some((c) => c.id === b.categoria), 400, 'Elija una categoría.');
    exigir(Number.isFinite(b.lat) && Number.isFinite(b.lng), 400, 'Falta la ubicación.');
    const { colonias, tipoArea, ...lugar } = ubicar(b.lat, b.lng) ?? {};
    exigir(lugar.cveMun, 400, 'La ubicación está fuera de México.');
    const colonia = b.colonia || '';
    exigir(!colonia || colonias.includes(colonia), 400, 'La colonia no corresponde al código postal de la ubicación.');
    return { titulo, descripcion, categoria: b.categoria, lat: b.lat, lng: b.lng, ...lugar, colonia, zona: texto(b.zona ?? '', 0, 80, 'Zona') };
  }
  async function guardarFoto(dato) {
    const m = typeof dato === 'string' && /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dato);
    const bytes = m && Buffer.from(m[1], 'base64');
    exigir(bytes && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff, 400, 'La foto debe ser JPEG.');
    const nombre = `${randomUUID()}.jpg`;
    await writeFile(join(datos, 'fotos', nombre), bytes);
    return nombre;
  }
  const borrarFoto = (nombre) => nombre && unlink(join(datos, 'fotos', nombre)).catch(() => {});
  const LUGAR = ['cve_ent', 'estado', 'cve_mun', 'municipio', 'cve_loc', 'localidad', 'cp', 'colonia', 'area', 'zona'];
  const lugarDe = (p) => [p.cveEnt, p.estado, p.cveMun, p.municipio, p.cveLoc, p.localidad, p.cp, p.colonia, p.area, p.zona];
  const nombreFoto = (id) => q('SELECT foto FROM puntos WHERE id = ?').get(id)?.foto;

  // --- Sesiones ---
  function usuarioDe(req) {
    const token = /(?:^|;\s*)sesion=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!token) return null;
    return q(`SELECT u.id, u.nombre, u.rol FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
      WHERE s.token = ? AND s.expira > ?`).get(huella(token), Date.now()) ?? null;
  }
  const galleta = (valor, segundos) =>
    `sesion=${valor}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${segundos}${cookieSegura ? '; Secure' : ''}`;
  function abrirSesion(res, id) {
    const token = randomBytes(32).toString('base64url');
    q('INSERT INTO sesiones (token, usuario_id, expira) VALUES (?, ?, ?)').run(huella(token), id, Date.now() + 30 * DIA);
    res.setHeader('Set-Cookie', galleta(token, 30 * 86_400));
  }
  const perfil = (u) => u && { id: u.id, nombre: u.nombre, rol: u.rol, publicaDirecto: publicaDirecto(u) };

  // --- Rutas: [método, patrón, nivel de acceso, función] ---
  const rutas = [
    ['GET', '/api/config', 'todos', () => ({ categorias: CATEGORIAS, estilo, relieve, satelite, sateliteMax, sateliteAtribucion })],
    ['GET', '/api/salud', 'todos', () => ({ ok: Boolean(q('SELECT COUNT(*) AS n FROM usuarios').get()) })],
    ['GET', '/api/yo', 'todos', ({ u }) => ({ usuario: perfil(u) })],

    ['POST', '/api/registro', 'todos', async ({ b, ip, res }) => {
      const nombre = typeof b.nombre === 'string' ? b.nombre.trim().normalize('NFC') : '';
      exigir(/^[\p{L}\p{N}_.-]{3,24}$/u.test(nombre), 400, 'Usuario: 3 a 24 letras, números, punto, guion o guion bajo.');
      exigir(typeof b.clave === 'string' && b.clave.length >= 10 && b.clave.length <= 200, 400, 'La contraseña necesita al menos 10 caracteres.');
      limitar(`registro:${ip}`, 10, 3_600_000);
      const clave = await cifrarClave(b.clave);
      const r = q('INSERT INTO usuarios (nombre, clave, creado) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(nombre, clave, Date.now());
      exigir(r.changes, 409, 'Ese nombre de usuario ya está ocupado.');
      abrirSesion(res, r.lastInsertRowid);
      return { usuario: perfil({ id: Number(r.lastInsertRowid), nombre, rol: 'miembro' }) };
    }],
    ['POST', '/api/entrar', 'todos', async ({ b, ip, res }) => {
      limitar(`entrar:${ip}`, 15, 900_000);
      const u = q('SELECT * FROM usuarios WHERE nombre = ?').get(String(b.nombre ?? '').trim().normalize('NFC'));
      const vale = u && typeof b.clave === 'string' && b.clave.length <= 200 && (await verificarClave(b.clave, u.clave));
      exigir(vale, 401, 'Usuario o contraseña incorrectos.');
      abrirSesion(res, u.id);
      return { usuario: perfil(u) };
    }],
    ['POST', '/api/salir', 'todos', ({ req, res }) => {
      const token = /(?:^|;\s*)sesion=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
      if (token) q('DELETE FROM sesiones WHERE token = ?').run(huella(token));
      res.setHeader('Set-Cookie', galleta('', 0));
      return { ok: true };
    }],

    ['GET', '/api/puntos', 'todos', ({ u }) => ({
      puntos: q(`${SELECT} WHERE p.publicacion = 'publicado' OR p.usuario_id = ? ORDER BY p.creado DESC`).all(u?.id ?? 0),
    })],
    ['GET', '/api/puntos/:id', 'todos', ({ id, u }) => ({
      punto: puntoVisible(id, u),
      miVoto: u ? q('SELECT valor FROM votos WHERE punto_id = ? AND usuario_id = ?').get(id, u.id)?.valor ?? 0 : 0,
      comentarios: q(`SELECT c.id, c.texto, c.creado, c.usuario_id AS autorId, u.nombre AS autor FROM comentarios c
        JOIN usuarios u ON u.id = c.usuario_id WHERE c.punto_id = ? ORDER BY c.creado`).all(id),
      aportes: q(`${APORTE} WHERE a.punto_id = ? AND (a.publicacion = 'publicado' OR a.usuario_id = ? OR ?) ORDER BY a.creado`)
        .all(id, u?.id ?? 0, esAdmin(u) ? 1 : 0),
    })],
    ['GET', '/api/ubicar', 'todos', ({ url, ip }) => {
      limitar(`ubicar:${ip}`, 300, 900_000);
      const lat = Number(url.searchParams.get('lat') || NaN), lng = Number(url.searchParams.get('lng') || NaN);
      const lugar = Number.isFinite(lat) && Number.isFinite(lng) && ubicar(lat, lng);
      exigir(lugar, 404, 'La ubicación está fuera de México.');
      // Puntos publicados a menos de 60 m, para complementar en lugar de duplicar.
      const g = 60 / 111_320, k = Math.cos((lat * Math.PI) / 180);
      const cercanos = q(`${SELECT} WHERE p.publicacion = 'publicado' AND p.lat BETWEEN ? AND ? AND p.lng BETWEEN ? AND ?`)
        .all(lat - g, lat + g, lng - g / k, lng + g / k).map((p) => ({ ...p, metros: Math.round(Math.hypot(p.lat - lat, (p.lng - lng) * k) * 111_320) }))
        .filter((p) => p.metros <= 60).sort((a, b) => a.metros - b.metros).slice(0, 5);
      return { lugar, cercanos };
    }],
    ['POST', '/api/puntos', 'cuenta', async ({ b, u }) => {
      const p = validarPunto(b);
      limitar(`punto:${u.id}`, 20, 3_600_000);
      const foto = b.foto ? await guardarFoto(b.foto) : null;
      const publicacion = publicaDirecto(u) ? 'publicado' : 'pendiente';
      const ahora = Date.now();
      const id = Number(q(`INSERT INTO puntos (titulo, descripcion, categoria, lat, lng, ${LUGAR}, usuario_id, publicacion, foto, creado, actualizado)
        VALUES (?, ?, ?, ?, ?, ${LUGAR.map(() => '?')}, ?, ?, ?, ?, ?)`).run(p.titulo, p.descripcion, p.categoria, p.lat, p.lng, ...lugarDe(p),
        u.id, publicacion, foto, ahora, ahora).lastInsertRowid);
      if (publicacion === 'publicado') registrar('nuevo', id, u.id);
      return { punto: anunciar(id) };
    }],
    ['PUT', '/api/puntos/:id', 'cuenta', async ({ id, b, u }) => {
      const actual = puntoVisible(id, u);
      exigir(esSuyo(actual, u) || esAdmin(u), 403, 'Solo puede editar sus propios puntos.');
      const p = validarPunto(b);
      limitar(`editar:${u.id}`, 40, 3_600_000);
      const previa = nombreFoto(id);
      const foto = b.foto === undefined ? previa : b.foto === null ? null : await guardarFoto(b.foto);
      // Una edición de una cuenta sin confianza vuelve a revisión: evita cambiar el contenido ya aprobado.
      const publicacion = esAdmin(u) ? actual.publicacion
        : publicaDirecto(u) && actual.publicacion !== 'rechazado' ? 'publicado' : 'pendiente';
      q(`UPDATE puntos SET titulo = ?, descripcion = ?, categoria = ?, lat = ?, lng = ?, ${LUGAR.map((c) => `${c} = ?`)}, foto = ?,
        publicacion = ?, actualizado = ? WHERE id = ?`).run(p.titulo, p.descripcion, p.categoria, p.lat, p.lng,
        ...lugarDe(p), foto ?? null, publicacion, Date.now(), id);
      if (previa !== foto) await borrarFoto(previa);
      if (publicacion === 'publicado') registrar('editado', id, u.id);
      return { punto: anunciar(id) };
    }],
    ['DELETE', '/api/puntos/:id', 'cuenta', async ({ id, u }) => {
      const p = puntoVisible(id, u);
      exigir(esSuyo(p, u) || esAdmin(u), 403, 'Solo puede eliminar sus propios puntos.');
      const fotos = [nombreFoto(id), ...q('SELECT foto FROM aportes WHERE punto_id = ?').all(id).map((a) => a.foto)];
      q('DELETE FROM puntos WHERE id = ?').run(id);
      await Promise.all(fotos.map(borrarFoto));
      emitir({ tipo: 'baja', id });
      emitir({ tipo: 'cola' }, true);
      return { ok: true };
    }],
    ['POST', '/api/puntos/:id/voto', 'cuenta', ({ id, b, u }) => {
      const p = puntoPublicado(id, u);
      exigir(!esSuyo(p, u), 403, 'No puede valorar su propio punto.');
      exigir([-1, 0, 1].includes(b.valor), 400, 'Voto no válido.');
      limitar(`voto:${u.id}`, 120, 3_600_000);
      if (b.valor === 0) q('DELETE FROM votos WHERE punto_id = ? AND usuario_id = ?').run(id, u.id);
      else q(`INSERT INTO votos VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET valor = excluded.valor`).run(id, u.id, b.valor);
      return { punto: anunciar(id) };
    }],
    ['POST', '/api/puntos/:id/estado', 'cuenta', ({ id, b, u }) => {
      const p = puntoPublicado(id, u);
      exigir(esSuyo(p, u) || esAdmin(u), 403, 'Solo quien reportó puede cambiar el estado.');
      exigir(CATEGORIAS.find((c) => c.id === p.categoria)?.tipo === 'reporte', 400, 'Este punto no es un reporte.');
      exigir(typeof b.resuelto === 'boolean', 400, 'Estado no válido.');
      limitar(`editar:${u.id}`, 40, 3_600_000);
      q('UPDATE puntos SET resuelto = ?, actualizado = ? WHERE id = ?').run(b.resuelto ? 1 : 0, Date.now(), id);
      registrar(b.resuelto ? 'resuelto' : 'reabierto', id, u.id);
      return { punto: anunciar(id) };
    }],
    ['POST', '/api/puntos/:id/comentarios', 'cuenta', ({ id, b, u }) => {
      puntoPublicado(id, u);
      const t = texto(b.texto, 2, 500, 'Comentario');
      limitar(`comentario:${u.id}`, 30, 3_600_000);
      q('INSERT INTO comentarios (punto_id, usuario_id, texto, creado) VALUES (?, ?, ?, ?)').run(id, u.id, t, Date.now());
      registrar('comentario', id, u.id);
      return { punto: anunciar(id) };
    }],
    ['DELETE', '/api/comentarios/:id', 'cuenta', ({ id, u }) => {
      const c = q('SELECT * FROM comentarios WHERE id = ?').get(id);
      exigir(c, 404, 'El comentario ya no existe.');
      exigir(c.usuario_id === u.id || esAdmin(u), 403, 'Solo puede eliminar sus propios comentarios.');
      q('DELETE FROM comentarios WHERE id = ?').run(id);
      return { punto: anunciar(c.punto_id) };
    }],
    ['POST', '/api/puntos/:id/aportes', 'cuenta', async ({ id, b, u }) => {
      puntoPublicado(id, u);
      const t = texto(b.texto, 5, 1000, 'Información');
      limitar(`aporte:${u.id}`, 20, 3_600_000);
      const foto = b.foto ? await guardarFoto(b.foto) : null;
      const publicacion = publicaDirecto(u) ? 'publicado' : 'pendiente';
      q('INSERT INTO aportes (punto_id, usuario_id, texto, foto, publicacion, creado) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, u.id, t, foto, publicacion, Date.now());
      if (publicacion === 'publicado') registrar('aporte', id, u.id);
      return { punto: anunciar(id), publicacion };
    }],
    ['DELETE', '/api/aportes/:id', 'cuenta', async ({ id, u }) => {
      const a = q('SELECT * FROM aportes WHERE id = ?').get(id);
      exigir(a && (a.usuario_id === u.id || a.publicacion === 'publicado' || esAdmin(u)), 404, 'La aportación ya no existe.');
      exigir(a.usuario_id === u.id || esAdmin(u), 403, 'Solo puede eliminar sus propias aportaciones.');
      q('DELETE FROM aportes WHERE id = ?').run(id);
      await borrarFoto(a.foto);
      return { punto: anunciar(a.punto_id) };
    }],
    ['POST', '/api/aportes/:id/moderar', 'admin', ({ id, b }) => {
      const a = q('SELECT * FROM aportes WHERE id = ?').get(id);
      exigir(a, 404, 'La aportación ya no existe.');
      exigir(['publicado', 'rechazado'].includes(b.publicacion), 400, 'Decisión no válida.');
      q('UPDATE aportes SET publicacion = ? WHERE id = ?').run(b.publicacion, id);
      if (b.publicacion === 'publicado' && a.publicacion !== 'publicado') registrar('aporte', a.punto_id, a.usuario_id);
      return { punto: anunciar(a.punto_id) };
    }],
    ['POST', '/api/puntos/:id/aviso', 'cuenta', ({ id, b, u }) => {
      puntoPublicado(id, u);
      const motivo = texto(b.motivo, 5, 300, 'Motivo');
      limitar(`aviso:${u.id}`, 20, 3_600_000);
      q('INSERT INTO avisos VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET motivo = excluded.motivo').run(id, u.id, motivo, Date.now());
      emitir({ tipo: 'cola' }, true);
      return { ok: true };
    }],

    ['GET', '/api/moderacion', 'admin', () => ({
      pendientes: q(`${SELECT} WHERE p.publicacion = 'pendiente' ORDER BY p.actualizado`).all(),
      aportes: q(`${SELECT} WHERE EXISTS (SELECT 1 FROM aportes a WHERE a.punto_id = p.id AND a.publicacion = 'pendiente')`).all(),
      avisados: q(`${SELECT} WHERE p.publicacion = 'publicado' AND EXISTS (SELECT 1 FROM avisos a WHERE a.punto_id = p.id)`).all()
        .map((p) => ({ ...p, motivos: q('SELECT motivo FROM avisos WHERE punto_id = ?').all(p.id).map((a) => a.motivo) })),
    })],
    ['POST', '/api/puntos/:id/moderar', 'admin', ({ id, b, u }) => {
      const p = puntoVisible(id, u);
      exigir(['publicado', 'rechazado'].includes(b.publicacion), 400, 'Decisión no válida.');
      q('UPDATE puntos SET publicacion = ? WHERE id = ?').run(b.publicacion, id);
      q('DELETE FROM avisos WHERE punto_id = ?').run(id);
      if (b.publicacion === 'publicado' && p.publicacion !== 'publicado') registrar('nuevo', id, p.autorId);
      return { punto: anunciar(id) };
    }],

    ['GET', '/api/actividad', 'todos', () => ({
      actividad: q(`SELECT a.id, a.tipo, a.fecha, a.punto_id AS puntoId, p.titulo, p.municipio, p.categoria, u.nombre AS usuario
        FROM actividad a JOIN puntos p ON p.id = a.punto_id JOIN usuarios u ON u.id = a.usuario_id
        WHERE p.publicacion = 'publicado' ORDER BY a.id DESC LIMIT 60`).all(),
    })],
  ].map(([metodo, patron, acceso, fn]) => ({
    metodo, acceso, fn, re: new RegExp(`^${patron.replace(':id', '(\\d{1,12})')}$`),
  }));

  async function leerCuerpo(req) {
    exigir(/^application\/json\b/.test(req.headers['content-type'] ?? ''), 415, 'Se esperaba JSON.');
    const partes = [];
    let total = 0;
    for await (const parte of req) {
      total += parte.length;
      exigir(total <= 3_000_000, 413, 'La foto es demasiado grande.');
      partes.push(parte);
    }
    try {
      const b = JSON.parse(Buffer.concat(partes).toString('utf8'));
      if (b && typeof b === 'object') return b;
    } catch { /* se responde abajo */ }
    throw new ErrorHttp(400, 'Solicitud no válida.');
  }
  function mismoOrigen(req) {
    const o = req.headers.origin;
    if (!o) return true;
    try { return new URL(o).host === req.headers.host; } catch { return false; }
  }
  function json(res, codigo, cuerpo) {
    res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(cuerpo));
  }

  async function atender(req, res) {
    const url = new URL(req.url, 'http://x');
    const ruta = decodeURIComponent(url.pathname);
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    if (ruta === '/api/eventos' && req.method === 'GET') {
      exigir(clientes.size < 5000, 503, 'Servicio saturado.');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
      res.write('retry: 5000\n\n');
      const c = { res, admin: esAdmin(usuarioDe(req)) };
      clientes.add(c);
      res.on('close', () => clientes.delete(c));
      return;
    }
    const foto = /^\/api\/(puntos|aportes)\/(\d{1,12})\/foto$/.exec(ruta);
    if (foto && req.method === 'GET') {
      const id = Number(foto[2]), u = usuarioDe(req);
      const a = foto[1] === 'aportes' && q('SELECT * FROM aportes WHERE id = ?').get(id);
      exigir(foto[1] === 'puntos' || (a && (a.publicacion === 'publicado' || a.usuario_id === u?.id || esAdmin(u))), 404, 'Sin foto.');
      puntoVisible(a ? a.punto_id : id, u);
      const nombre = a ? a.foto : nombreFoto(id);
      exigir(nombre, 404, 'Sin foto.');
      const bytes = await readFile(join(datos, 'fotos', nombre));
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-cache' });
      return res.end(bytes);
    }
    if (ruta.startsWith('/api/')) {
      const r = rutas.find((x) => x.metodo === req.method && x.re.test(ruta));
      exigir(r, 404, 'Ruta desconocida.');
      if (req.method !== 'GET') exigir(mismoOrigen(req), 403, 'Origen no permitido.');
      const u = usuarioDe(req);
      if (r.acceso !== 'todos') exigir(u, 401, 'Inicie sesión para contribuir.');
      if (r.acceso === 'admin') exigir(esAdmin(u), 403, 'Solo para administración.');
      const b = ['POST', 'PUT'].includes(req.method) ? await leerCuerpo(req) : null;
      const reenviada = proxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim();
      const ip = (cabeceraIp && req.headers[cabeceraIp]) || reenviada || req.socket.remoteAddress;
      return json(res, 200, await r.fn({ req, res, url, u, b, ip, id: Number(r.re.exec(ruta)[1]) }));
    }

    exigir(['GET', 'HEAD'].includes(req.method), 405, 'Método no permitido.');
    if (ruta.startsWith('/geo/')) {
      const datosGeo = archivoGeo(ruta.slice(5).replace(/\.json$/, ''));
      exigir(datosGeo, 404, 'No encontrado.');
      res.writeHead(200, { 'Content-Type': 'application/geo+json', 'Content-Encoding': 'gzip', 'Cache-Control': 'public, max-age=86400' });
      return res.end(datosGeo);
    }
    const archivo = normalize(join(PUBLICO, ruta === '/' ? 'index.html' : ruta));
    exigir(archivo.startsWith(PUBLICO + sep) && TIPOS[extname(archivo)], 404, 'No encontrado.');
    const bytes = await readFile(archivo).catch(() => { throw new ErrorHttp(404, 'No encontrado.'); });
    res.writeHead(200, {
      'Content-Type': TIPOS[extname(archivo)],
      'Cache-Control': ruta.startsWith('/vendor/') ? 'public, max-age=604800' : 'no-cache',
    });
    res.end(bytes);
  }

  const servidor = createServer((req, res) => {
    atender(req, res).catch((e) => {
      const codigo = e.codigo ?? (e instanceof URIError ? 400 : 500);
      if (codigo === 500) console.error(e);
      if (res.headersSent) return res.destroy();
      if (codigo === 413) res.setHeader('Connection', 'close');
      json(res, codigo, { error: codigo === 500 ? 'Error interno. Intente de nuevo.' : e.message });
    });
  });
  servidor.on('close', () => { clearInterval(limpieza); clearInterval(latido); clearInterval(copias); db.close(); });
  servidor.cerrar = () => { for (const c of clientes) c.res.end(); servidor.closeAllConnections(); return new Promise((r) => servidor.close(r)); };
  return servidor;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const puerto = Number(process.env.PORT ?? 3000);
  const s = crearServidor();
  s.listen(puerto, () => console.log(`Mapa de México en http://localhost:${puerto}`));
  for (const señal of ['SIGINT', 'SIGTERM']) process.on(señal, () => s.cerrar().then(() => process.exit(0)));
}
