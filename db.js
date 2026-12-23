import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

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
    CREATE TABLE IF NOT EXISTS avisos (
      punto_id INTEGER NOT NULL REFERENCES puntos(id) ON DELETE CASCADE,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      motivo TEXT NOT NULL, creado INTEGER NOT NULL, PRIMARY KEY (punto_id, usuario_id));
    CREATE TABLE IF NOT EXISTS actividad (
      id INTEGER PRIMARY KEY, tipo TEXT NOT NULL,
      punto_id INTEGER NOT NULL REFERENCES puntos(id) ON DELETE CASCADE,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE, fecha INTEGER NOT NULL);
  `);
  return db;
}

export async function cifrarClave(clave) {
  const sal = randomBytes(16);
  return `${sal.toString('hex')}:${(await scrypt(clave, sal, 64)).toString('hex')}`;
}

export async function verificarClave(clave, guardada) {
  const [sal, hash] = guardada.split(':').map((x) => Buffer.from(x, 'hex'));
  return timingSafeEqual(await scrypt(clave, sal, 64), hash);
}
