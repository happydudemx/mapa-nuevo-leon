import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { abrirBase, respaldar } from '../db.js';
import { crearServidor } from '../server.js';
import { ubicar } from '../geo.js';

let s, base, dir;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mapa-'));
  s = crearServidor({ datos: dir, confianza: 2, limites: false });
  await new Promise((r) => s.listen(0, r));
  base = `http://localhost:${s.address().port}`;
});
after(async () => { await s.cerrar(); rmSync(dir, { recursive: true }); });

function cliente() {
  let cookie = '';
  return async (metodo, ruta, cuerpo, extra = {}) => {
    const r = await fetch(base + ruta, {
      method: metodo, body: cuerpo && JSON.stringify(cuerpo),
      headers: { cookie, ...(cuerpo && { 'content-type': 'application/json' }), ...extra },
    });
    const c = r.headers.get('set-cookie');
    if (c) cookie = c.split(';')[0];
    const tipo = r.headers.get('content-type') ?? '';
    return { estado: r.status, ...(tipo.includes('json') ? await r.json() : {}) };
  };
}
const PUNTO = { titulo: 'Bache grande', descripcion: '', categoria: 'vialidad', lat: 25.67, lng: -100.31 };
async function cuenta(nombre) {
  const c = cliente();
  assert.equal((await c('POST', '/api/registro', { nombre, clave: 'clave-larga-1' })).estado, 200);
  return c;
}
async function admin(nombre) {
  const c = await cuenta(nombre);
  const db = new DatabaseSync(join(dir, 'mapa.db'));
  db.prepare("UPDATE usuarios SET rol = 'admin' WHERE nombre = ?").run(nombre);
  db.close();
  return c;
}

test('ubica en todo el país y descarta puntos fuera de México', () => {
  const m = ubicar(25.6692, -100.3099);
  assert.deepEqual([m.estado, m.municipio, m.localidad, m.cp], ['Nuevo León', 'Monterrey', 'Monterrey', '64000']);
  assert.ok(m.colonias.includes('Monterrey Centro'));
  for (const [lat, lng, est, mun] of [[19.4326, -99.1332, 'Ciudad de México', 'Cuauhtémoc'], [20.6767, -103.3475, 'Jalisco', 'Guadalajara'],
    [20.9674, -89.6237, 'Yucatán', 'Mérida'], [32.5149, -117.0382, 'Baja California', 'Tijuana'], [24.86, -99.565, 'Nuevo León', 'Linares']]) {
    const u = ubicar(lat, lng);
    assert.deepEqual([u?.estado, u?.municipio], [est, mun]);
  }
  assert.match(ubicar(25.60, -100.42).area, /Cumbres de Monterrey/);
  assert.equal(ubicar(27.6, -99.45), null); // Laredo, Texas
  assert.equal(ubicar(40.4, -3.7), null);
});

test('una visita sin cuenta puede ver y no puede contribuir', async () => {
  const v = cliente();
  assert.equal((await v('GET', '/api/puntos')).estado, 200);
  assert.equal((await v('GET', '/api/actividad')).estado, 200);
  for (const [m, r] of [['POST', '/api/puntos'], ['PUT', '/api/puntos/1'], ['DELETE', '/api/puntos/1'],
    ['POST', '/api/puntos/1/voto'], ['POST', '/api/puntos/1/estado'], ['POST', '/api/puntos/1/comentarios'],
    ['POST', '/api/puntos/1/aviso'], ['POST', '/api/puntos/1/moderar'], ['GET', '/api/moderacion'], ['DELETE', '/api/comentarios/1'],
    ['POST', '/api/puntos/1/aportes'], ['DELETE', '/api/aportes/1'], ['POST', '/api/aportes/1/moderar']]) {
    assert.equal((await v(m, r, m === 'GET' || m === 'DELETE' ? undefined : PUNTO)).estado, 401, `${m} ${r}`);
  }
});

test('revisión previa, confianza y permisos', async () => {
  const ana = await cuenta('ana'), beto = await cuenta('beto'), jefa = await admin('jefa'), v = cliente();
  const { punto } = await ana('POST', '/api/puntos', PUNTO);
  assert.equal(punto.publicacion, 'pendiente');
  assert.equal(punto.municipio, 'Monterrey');
  assert.equal((await v('GET', `/api/puntos/${punto.id}`)).estado, 404);
  assert.equal((await beto('GET', `/api/puntos/${punto.id}`)).estado, 404);
  assert.equal((await ana('GET', `/api/puntos/${punto.id}`)).estado, 200);
  assert.equal((await ana('POST', `/api/puntos/${punto.id}/moderar`, { publicacion: 'publicado' })).estado, 403);
  assert.equal((await jefa('GET', '/api/moderacion')).pendientes.length, 1);
  await jefa('POST', `/api/puntos/${punto.id}/moderar`, { publicacion: 'publicado' });
  assert.equal((await v('GET', '/api/puntos')).puntos.length, 1);

  assert.equal((await beto('PUT', `/api/puntos/${punto.id}`, PUNTO)).estado, 403);
  assert.equal((await beto('DELETE', `/api/puntos/${punto.id}`)).estado, 403);
  assert.equal((await beto('POST', `/api/puntos/${punto.id}/estado`, { resuelto: true })).estado, 403);
  assert.equal((await ana('POST', `/api/puntos/${punto.id}/voto`, { valor: 1 })).estado, 403);
  assert.equal((await beto('POST', `/api/puntos/${punto.id}/voto`, { valor: 1 })).punto.aFavor, 1);
  assert.equal((await beto('POST', `/api/puntos/${punto.id}/voto`, { valor: -1 })).punto.aFavor, 0);
  assert.equal((await ana('POST', `/api/puntos/${punto.id}/estado`, { resuelto: true })).punto.resuelto, 1);

  assert.equal((await beto('POST', `/api/puntos/${punto.id}/comentarios`, { texto: 'Lo vi hoy' })).punto.comentarios, 1);
  const c = (await v('GET', `/api/puntos/${punto.id}`)).comentarios[0];
  assert.equal((await ana('DELETE', `/api/comentarios/${c.id}`)).estado, 403);
  assert.equal((await beto('DELETE', `/api/comentarios/${c.id}`)).punto.comentarios, 0);

  await beto('POST', `/api/puntos/${punto.id}/aviso`, { motivo: 'Dato falso' });
  assert.deepEqual((await jefa('GET', '/api/moderacion')).avisados[0].motivos, ['Dato falso']);

  assert.equal((await ana('PUT', `/api/puntos/${punto.id}`, { ...PUNTO, titulo: 'Otro título' })).punto.publicacion, 'pendiente');
  await jefa('POST', `/api/puntos/${punto.id}/moderar`, { publicacion: 'publicado' });
  const dos = (await ana('POST', '/api/puntos', PUNTO)).punto;
  await jefa('POST', `/api/puntos/${dos.id}/moderar`, { publicacion: 'publicado' });
  assert.equal((await ana('POST', '/api/puntos', PUNTO)).punto.publicacion, 'publicado');
  assert.equal((await ana('DELETE', `/api/puntos/${dos.id}`)).estado, 200);
});

test('validación, fotos, origen y sesión', async () => {
  const c = await cuenta('carla');
  assert.equal((await c('POST', '/api/puntos', { ...PUNTO, lat: 29.76, lng: -95.37 })).estado, 400);
  assert.equal((await c('POST', '/api/puntos', { ...PUNTO, categoria: 'x' })).estado, 400);
  assert.equal((await c('POST', '/api/puntos', { ...PUNTO, foto: 'data:image/jpeg;base64,PHN2Zz4=' })).estado, 400);
  assert.equal((await c('POST', '/api/puntos', PUNTO, { origin: 'https://otro.example' })).estado, 403);
  const foto = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]).toString('base64')}`;
  const { punto } = await c('POST', '/api/puntos', { ...PUNTO, foto });
  assert.equal(punto.conFoto, 1);
  assert.equal((await c('GET', `/api/puntos/${punto.id}/foto`)).estado, 200);
  assert.equal((await cliente()('GET', `/api/puntos/${punto.id}/foto`)).estado, 404);
  assert.equal((await cliente()('POST', '/api/registro', { nombre: 'CARLA', clave: 'clave-larga-1' })).estado, 409);
  assert.equal((await cliente()('POST', '/api/entrar', { nombre: 'carla', clave: 'incorrecta' })).estado, 401);
  await c('POST', '/api/salir', {});
  assert.equal((await c('GET', '/api/yo')).usuario, null);
});

test('los eventos en vivo solo muestran contenido publicado', async () => {
  const r = await fetch(`${base}/api/eventos`);
  const lector = r.body.pipeThrough(new TextDecoderStream()).getReader();
  const d = await cuenta('dora'), jefa = await admin('jefa2');
  const { punto } = await d('POST', '/api/puntos', { ...PUNTO, titulo: 'Título reservado' });
  let t = '';
  while (!t.includes('"baja"')) t += (await lector.read()).value;
  assert.ok(!t.includes('Título reservado'));
  assert.ok(!t.includes('"cola"'));
  await jefa('POST', `/api/puntos/${punto.id}/moderar`, { publicacion: 'publicado' });
  while (!t.includes('Título reservado')) t += (await lector.read()).value;
  await lector.cancel();
});

test('no sirve archivos fuera de public', async () => {
  for (const r of ['/..%2fserver.js', '/..%2fdata%2fmapa.db', '/%', '/no-existe.js']) {
    assert.ok([400, 404].includes((await fetch(base + r)).status), r);
  }
});

test('salud y límite de intentos por visitante', async () => {
  assert.equal((await cliente()('GET', '/api/salud')).ok, true);
  const d = mkdtempSync(join(tmpdir(), 'mapa-'));
  const s2 = crearServidor({ datos: d, cabeceraIp: 'cf-connecting-ip' });
  await new Promise((r) => s2.listen(0, r));
  const entrar = async (ip) => (await fetch(`http://localhost:${s2.address().port}/api/entrar`, {
    method: 'POST', body: JSON.stringify({ nombre: 'nadie', clave: 'x' }),
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
  })).status;
  for (let i = 0; i < 15; i++) assert.equal(await entrar('192.0.2.1'), 401);
  assert.equal(await entrar('192.0.2.1'), 429);
  assert.equal(await entrar('192.0.2.2'), 401);
  await s2.cerrar();
  rmSync(d, { recursive: true });
});

test('respaldo diario legible y con un máximo de 7 copias', () => {
  const d = mkdtempSync(join(tmpdir(), 'mapa-'));
  const db = abrirBase(d);
  db.prepare("INSERT INTO usuarios (nombre, clave, creado) VALUES ('ana', 'x', 1)").run();
  mkdirSync(join(d, 'respaldos'));
  for (let i = 1; i <= 9; i++) writeFileSync(join(d, 'respaldos', `mapa-2020-01-0${i}.db`), '');
  respaldar(db, d);
  respaldar(db, d);
  const copias = readdirSync(join(d, 'respaldos')).sort();
  assert.equal(copias.length, 7);
  const copia = new DatabaseSync(join(d, 'respaldos', copias.at(-1)));
  assert.equal(copia.prepare('SELECT COUNT(*) AS n FROM usuarios').get().n, 1);
  copia.close(); db.close();
  rmSync(d, { recursive: true });
});

test('varias cuentas complementan un punto con revisión previa', async () => {
  const jefa = await admin('jefa3'), eva = await cuenta('eva'), fer = await cuenta('fer'), v = cliente();
  const base1 = { ...PUNTO, titulo: 'Mural', categoria: 'cultura', lat: 25.6700, lng: -100.3200 };
  const { punto } = await jefa('POST', '/api/puntos', { ...base1, zona: 'Barrio Antiguo' });
  assert.equal(punto.zona, 'Barrio Antiguo');
  const foto = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]).toString('base64')}`;
  const r = await eva('POST', `/api/puntos/${punto.id}/aportes`, { texto: 'Lo pintaron en 2019', foto });
  assert.equal(r.publicacion, 'pendiente');
  assert.equal((await v('GET', `/api/puntos/${punto.id}`)).aportes.length, 0);
  assert.equal((await fer('GET', `/api/puntos/${punto.id}`)).aportes.length, 0);
  const [a] = (await eva('GET', `/api/puntos/${punto.id}`)).aportes;
  assert.equal((await v('GET', `/api/aportes/${a.id}/foto`)).estado, 404);
  assert.equal((await eva('POST', `/api/aportes/${a.id}/moderar`, { publicacion: 'publicado' })).estado, 403);
  assert.equal((await jefa('GET', '/api/moderacion')).aportes.length, 1);
  await jefa('POST', `/api/aportes/${a.id}/moderar`, { publicacion: 'publicado' });
  const visto = await v('GET', `/api/puntos/${punto.id}`);
  assert.deepEqual([visto.aportes[0].autor, visto.punto.aportes, visto.punto.colaboradores], ['eva', 1, 2]);
  assert.equal((await v('GET', `/api/aportes/${a.id}/foto`)).estado, 200);
  assert.equal((await fer('DELETE', `/api/aportes/${a.id}`)).estado, 403);

  const cerca = await v('GET', '/api/ubicar?lat=25.6702&lng=-100.3200');
  assert.ok(cerca.cercanos.some((p) => p.id === punto.id));
  assert.ok(!(await v('GET', '/api/ubicar?lat=25.6720&lng=-100.3200')).cercanos.some((p) => p.id === punto.id));
  assert.equal((await v('GET', '/api/ubicar')).estado, 404);
  assert.equal((await jefa('POST', '/api/puntos', { ...base1, colonia: 'Inventada' })).estado, 400);
  assert.equal((await jefa('POST', '/api/puntos', { ...base1, colonia: cerca.lugar.colonias[0] })).punto.colonia, cerca.lugar.colonias[0]);
  assert.equal((await eva('DELETE', `/api/aportes/${a.id}`)).punto.aportes, 0);
});

test('capas geográficas públicas', async () => {
  const r = await fetch(`${base}/geo/mun/19.json`);
  assert.equal((await r.json()).features.length, 51);
  for (const x of ['col/19', 'mun/33', '../server', 'mun/1']) assert.equal((await fetch(`${base}/geo/${x}.json`)).status, 404, x);
});

test('actualiza una base de la versión anterior sin perder puntos', () => {
  const d = mkdtempSync(join(tmpdir(), 'mapa-'));
  const vieja = new DatabaseSync(join(d, 'mapa.db'));
  vieja.exec(`CREATE TABLE usuarios (id INTEGER PRIMARY KEY, nombre TEXT, clave TEXT, rol TEXT, creado INTEGER);
    CREATE TABLE puntos (id INTEGER PRIMARY KEY AUTOINCREMENT, titulo TEXT NOT NULL, descripcion TEXT NOT NULL, categoria TEXT NOT NULL,
      lat REAL NOT NULL, lng REAL NOT NULL, municipio TEXT NOT NULL, usuario_id INTEGER NOT NULL, publicacion TEXT NOT NULL,
      resuelto INTEGER NOT NULL DEFAULT 0, foto TEXT, creado INTEGER NOT NULL, actualizado INTEGER NOT NULL);
    INSERT INTO usuarios VALUES (1, 'ana', 'x', 'admin', 1);
    INSERT INTO puntos VALUES (7, 'Viejo', '', 'cultura', 25.6692, -100.3099, 'Monterrey', 1, 'publicado', 0, NULL, 1, 1);`);
  vieja.close();
  for (let i = 0; i < 2; i++) {
    const db = abrirBase(d);
    const p = db.prepare('SELECT * FROM puntos').get();
    assert.deepEqual([p.id, p.titulo, p.estado, p.cve_mun, p.cp], [7, 'Viejo', 'Nuevo León', '19039', '64000']);
    db.close();
  }
  rmSync(d, { recursive: true });
});
