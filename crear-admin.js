// Uso: npm run admin -- nombre_de_usuario
// Crea la cuenta como administradora. Si ya existe, le da ese rol y le asigna una contraseña nueva.
import { randomBytes } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { abrirBase, cifrarClave } from './db.js';

const nombre = process.argv[2];
if (!/^[\p{L}\p{N}_.-]{3,24}$/u.test(nombre ?? '')) {
  console.error('Uso: npm run admin -- nombre_de_usuario   (3 a 24 letras, números, punto, guion o guion bajo)');
  process.exit(1);
}
const datos = process.env.DATA_DIR ?? fileURLToPath(new URL('./data', import.meta.url));
// Si se ejecuta como root (consola del contenedor), adopta el dueño de la carpeta
// para no crear archivos que el servidor después no pueda escribir.
if (process.getuid?.() === 0 && existsSync(datos)) {
  const { uid, gid } = statSync(datos);
  process.setgroups([gid]);
  process.setgid(gid);
  process.setuid(uid);
}
const db = abrirBase(datos);
const clave = randomBytes(12).toString('base64url');
db.prepare(`INSERT INTO usuarios (nombre, clave, rol, creado) VALUES (?, ?, 'admin', ?)
  ON CONFLICT(nombre) DO UPDATE SET clave = excluded.clave, rol = 'admin'`).run(nombre, await cifrarClave(clave), Date.now());
db.prepare('DELETE FROM sesiones WHERE usuario_id = (SELECT id FROM usuarios WHERE nombre = ?)').run(nombre);
console.log(`Cuenta administradora: ${nombre}\nContraseña: ${clave}\nGuárdela ahora; no se volverá a mostrar.`);
