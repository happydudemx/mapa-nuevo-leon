# Mapa colaborativo de México

Mapa interactivo en 2D y 3D de los 32 estados, con vista inicial en Monterrey. Cualquier visitante puede consultar y monitorear. Las cuentas registradas pueden contribuir.

| Función | Sin cuenta | Con cuenta | Administración |
|---|---|---|---|
| Ver, buscar, filtrar, compartir enlace (`/#12`), marcar como visto | Sí | Sí | Sí |
| Actividad y cambios en tiempo real | Sí | Sí | Sí |
| Girar, inclinar, ver relieve, edificios, satélite y límites | Sí | Sí | Sí |
| Agrupar por estado, municipio, ciudad, código postal, colonia, reserva o zona | Sí | Sí | Sí |
| Agregar puntos con foto, complementar los de otros, confirmar, comentar, señalar errores | No | Sí | Sí |
| Editar, eliminar o marcar como resuelto | No | Solo lo propio | Todo |
| Aprobar, rechazar y retirar | No | No | Sí |

Los puntos de una cuenta nueva pasan por revisión. Con 3 puntos publicados, la cuenta publica directamente. La información complementaria sigue la misma regla. Los comentarios se publican sin revisión previa.

## Ejecutar

Requiere Node.js 22.13 o posterior. No hay dependencias que instalar.

```bash
npm run admin -- su_usuario
npm start
```

El primer comando crea la cuenta administradora y muestra su contraseña una sola vez. También sirve para restablecerla. El mapa queda en `http://localhost:3000`.

Pruebas: `npm test`.

## Configuración

Las categorías se editan en `categorias.js`. Variables de entorno:

| Variable | Valor inicial | Uso |
|---|---|---|
| `PORT` | `3000` | Puerto |
| `DATA_DIR` | `./data` | Base SQLite y fotos. Respalde esta carpeta con el servidor detenido |
| `APROBACIONES_PARA_CONFIANZA` | `3` | Puntos publicados para omitir la revisión. `0` la desactiva |
| `COOKIE_SECURE` | vacío | Use `1` en producción con HTTPS |
| `TRUST_PROXY` | vacío | Use `1` solo detrás de un proxy propio que escriba `X-Forwarded-For` |
| `CLIENT_IP_HEADER` | vacío | Cabecera con la IP del visitante, solo si el proveedor siempre la sobrescribe. Se usa para los límites de intentos |
| `STYLE_URL` | OpenFreeMap | Estilo MapLibre del mapa de calles |
| `TERRAIN_URL` | AWS Terrain Tiles | Relieve en formato Terrarium |
| `SAT_URL`, `SAT_ATTRIBUTION`, `SAT_MAXZOOM` | Sentinel-2 de EOX, 14 | Imagen de satélite (`{z}`, `{x}`, `{y}`). Detalle de 10 m por píxel; para más detalle, use un proveedor con contrato |

## Publicar en Render

[![Publicar en Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/happydudemx/mapa-nuevo-leon)

`render.yaml` define el servicio, el disco y las variables.

1. Abra el botón anterior, inicie sesión, revise el costo y confirme.
2. Cuando el servicio esté activo, abra **Shell** en su panel y cree la cuenta administradora:

   ```bash
   npm run admin -- su_usuario
   ```

3. Entre al sitio con esa cuenta y publique un punto de prueba.

Cada cambio en `main` se publica automáticamente, con unos segundos de interrupción porque el servicio usa disco.

**Respaldos.** El servidor guarda una copia diaria de la base en `/data/respaldos` y conserva 7. Render toma además una instantánea diaria del disco, disponible 7 días. Descargue copias periódicamente fuera de Render. Si restaura una instantánea y la base falla, detenga el servidor, elimine `mapa.db-wal` y `mapa.db-shm`, y reemplace `mapa.db` por la copia más reciente de `respaldos`.

## Actualizar

Detenga el servidor, copie la carpeta `data` a la versión nueva y ejecute `npm start`. La base se adapta al iniciar y los puntos existentes reciben estado, ciudad, código postal y área protegida.

## Producción

- Necesita un servidor con disco persistente y un solo proceso. No funciona en alojamiento estático (GitHub Pages) ni en funciones sin servidor.
- Coloque un proxy con HTTPS delante. El navegador solo permite la geolocalización en HTTPS o `localhost`.
- OpenFreeMap y las imágenes de EOX son servicios gratuitos sin garantía de disponibilidad. Con tráfico considerable, contrate un proveedor y cambie las variables.
- Publique un aviso de privacidad antes de abrir el registro.
- Node marca su módulo SQLite como experimental. Pruebe antes de cambiar de versión mayor.

## Datos

`geo/` contiene límites simplificados para web; las fuentes están en `geo/FUENTES.txt`: INEGI (Marco Geoestadístico 2026), Correos de México y CONANP. Cerca de un límite, la asignación puede variar por decenas de metros. No existe un polígono nacional abierto de colonias, por lo que quien publica elige la colonia entre las del código postal. Algunas ubicaciones no tienen código postal o colonia en los catálogos. Licencias de terceros: `public/vendor/LICENCIAS.txt`.
