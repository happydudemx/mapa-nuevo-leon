#!/bin/sh
# Los discos persistentes suelen montarse como root. Ajusta el dueño y ejecuta la aplicación sin privilegios.
set -e
if [ "$(id -u)" = 0 ]; then
  mkdir -p "$DATA_DIR"
  chown -R node:node "$DATA_DIR"
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
