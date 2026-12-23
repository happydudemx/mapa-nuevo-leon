# Mapa colaborativo de Nuevo León

Mapa interactivo de los 51 municipios. Cualquier visitante puede consultar y monitorear. Las cuentas registradas pueden contribuir.

| Función | Sin cuenta | Con cuenta | Administración |
|---|---|---|---|
| Ver, buscar, filtrar, compartir enlace (`/#12`), marcar como visto | Sí | Sí | Sí |
| Actividad y cambios en tiempo real | Sí | Sí | Sí |
| Agregar puntos con foto, confirmar, comentar, señalar errores | No | Sí | Sí |
| Editar, eliminar o marcar como resuelto | No | Solo lo propio | Todo |
| Aprobar, rechazar y retirar | No | No | Sí |

Los puntos de una cuenta nueva pasan por revisión. Con 3 puntos publicados, la cuenta publica directamente. Los comentarios se publican sin revisión previa.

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
| `TILE_URL`, `TILE_ATTRIBUTION` | OpenStreetMap | Proveedor del mapa base |

## Producción

- Necesita un servidor con disco persistente y un solo proceso. No funciona en alojamiento estático (GitHub Pages) ni en funciones sin servidor.
- Coloque un proxy con HTTPS delante. El navegador solo permite la geolocalización en HTTPS o `localhost`.
- El servidor de teselas de OpenStreetMap es comunitario y no garantiza servicio. Con tráfico considerable, contrate un proveedor y cambie `TILE_URL`.
- Publique un aviso de privacidad antes de abrir el registro.
- Node marca su módulo SQLite como experimental. Pruebe antes de cambiar de versión mayor.

## Datos

Límites municipales: CONABIO 2023, mediante `PhantomInsights/mexico-geojson`, simplificados para web. En los bordes, el municipio asignado puede variar por decenas o cientos de metros. Licencias de terceros: `public/vendor/LICENCIAS.txt`.
