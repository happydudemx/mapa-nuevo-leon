import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ubicar } from './geo.js';

const scrypt = promisify(scryptCb);

export function abrirBase(carpeta) {
  mkdirSync(join(carpeta, 'fotos'), { recursive: true });
  const db = new DatabaseSync(join(carpeta, 'mapa.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY, nombre TEXT NOT NULL UNIQUE COLLATE NOCASE,
      clave TEXT NOT NULL, rol TEXT NOT NULL DEFAULT 'miembro', creado INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sesiones (
      token TEXT PRIMARY KEY, usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      expira INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS puntos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, titulo TEXT NOT NULL, descripcion TEXT NOT NULL,
      categoria TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, municipio TEXT NOT NULL,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      publicacion TEXT NOT NULL CHECK (publicacion IN ('pendiente','publicado','rechazado')),
      resuelto INTEGER NOT NULL DEFAULT 0, foto TEXT, creado INTEGER NOT NULL, actualizado INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS puntos_publicacion ON puntos(publicacion);
    CREATE TABLE IF NOT EXISTS votos (
      punto_id INTEGER NOT NULL REFERENCES puntos(id) ON DELETE CASCADE,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      valor INTEGER NOT NULL CHECK (valor IN (-1, 1)), PRIMARY KEY (punto_id, usuario_id));
    CREATE TABLE IF NOT EXISTS comentarios (
      id INTEGER PRIMARY KEY, punto_id INTEGER NOT NULL REFERENCES puntos(id) ON DELETE CASCADE,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      texto TEXT NOT NULL, creado INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS aportes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, punto_id INTEGER NOT NULL REFERENCES puntos(id) ON DELETE CASCADE,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE, texto TEXT NOT NULL, foto TEXT,
      publicacion TEXT NOT NULL CHECK (publicacion IN ('pendiente','publicado','rechazado')), creado INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS aportes_punto ON aportes(punto_id);
    CREATE TABLE IF NOT EXISTS avisos (
      punto_id INTEGER NOT NULL REFERENCES puntos(id) ON DELETE CASCADE,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      motivo TEXT NOT NULL, creado INTEGER NOT NULL, PRIMARY KEY (punto_id, usuario_id));
    CREATE TABLE IF NOT EXISTS actividad (
      id INTEGER PRIMARY KEY, tipo TEXT NOT NULL,
      punto_id INTEGER NOT NULL REFERENCES puntos(id) ON DELETE CASCADE,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE, fecha INTEGER NOT NULL);
  `);
  ampliarPuntos(db);
  return db;
}

/** Agrega las columnas territoriales a bases creadas con versiones anteriores y ubica sus puntos. */
function ampliarPuntos(db) {
  const hay = new Set(db.prepare('PRAGMA table_info(puntos)').all().map((c) => c.name));
  for (const c of ['cve_ent', 'estado', 'cve_mun', 'cve_loc', 'localidad', 'cp', 'colonia', 'area', 'zona']) {
    if (!hay.has(c)) db.exec(`ALTER TABLE puntos ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`);
  }
  for (const p of db.prepare("SELECT id, lat, lng FROM puntos WHERE cve_ent = ''").all()) {
    const u = ubicar(p.lat, p.lng);
    if (u) {
      db.prepare(`UPDATE puntos SET cve_ent = ?, estado = ?, cve_mun = ?, municipio = ?, cve_loc = ?, localidad = ?, cp = ?, area = ?
        WHERE id = ?`).run(u.cveEnt, u.estado, u.cveMun, u.municipio, u.cveLoc, u.localidad, u.cp, u.area, p.id);
    }
  }
}

/** Copia consistente del día en respaldos/. Conserva las 7 más recientes. No incluye fotos. */
export function respaldar(db, carpeta) {
  const destino = join(carpeta, 'respaldos');
  mkdirSync(destino, { recursive: true });
  const final = join(destino, `mapa-${new Date().toISOString().slice(0, 10)}.db`);
  if (existsSync(final)) return;
  const parcial = `${final}.parcial`;
  rmSync(parcial, { force: true });
  db.prepare('VACUUM INTO ?').run(parcial);
  renameSync(parcial, final);
  const copias = readdirSync(destino).filter((n) => /^mapa-\d{4}-\d\d-\d\d\.db$/.test(n)).sort();
  for (const n of copias.slice(0, -7)) rmSync(join(destino, n));
}

export async function cifrarClave(clave) {
  const sal = randomBytes(16);
  return `${sal.toString('hex')}:${(await scrypt(clave, sal, 64)).toString('hex')}`;
}

export async function verificarClave(clave, guardada) {
  const [sal, hash] = guardada.split(':').map((x) => Buffer.from(x, 'hex'));
  return timingSafeEqual(await scrypt(clave, sal, 64), hash);
}
