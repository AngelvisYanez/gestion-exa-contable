#!/bin/sh
# Copia a Gestión la salida de los servicios Node que Gestión no puede leer directamente:
#   - Despacho: node3011.log en un directorio privado de su suscripción.
#   - ATI (exa-ati.service): escribe en el journal de systemd. Se exporta con -o cat para
#     conservar la fecha que antepone log-timestamps.cjs y mantener cada pila en un bloque.
# Gestión lee su propio log (../logs/node3010.log) sin copia.
#
# Instalación (root): /usr/local/bin/sync-exa-node-logs.sh, cron cada 5 minutos.
# Variables (con valores por defecto):
#   EXA_DESPACHO_LOG_SRC  /var/www/vhosts/despacho.exacontable.com/logs/node3011.log
#   EXA_ATI_UNIT          exa-ati.service
#   EXA_NODE_REMOTE_DIR   /var/www/vhosts/gestion.exacontable.com/httpdocs/logs/exa-remote
#   EXA_NODE_LOG_OWNER    gestion
set -eu

despacho_src=${EXA_DESPACHO_LOG_SRC:-/var/www/vhosts/despacho.exacontable.com/logs/node3011.log}
ati_unit=${EXA_ATI_UNIT:-exa-ati.service}
remote=${EXA_NODE_REMOTE_DIR:-/var/www/vhosts/gestion.exacontable.com/httpdocs/logs/exa-remote}
owner=${EXA_NODE_LOG_OWNER:-gestion}
bytes=2097153   # 2 MB + 1 (Gestión descarta la primera línea truncada)

umask 027
exec 9>/run/lock/gestion-exa-node-logs.lock
flock -n 9 || exit 0

# publicar <directorio> <archivo> <comando...>: escribe la salida del comando de forma atómica.
publicar() (
  dir=$1; nombre=$2; shift 2
  mkdir -p "$dir"
  chown "$owner" "$dir" 2>/dev/null || true
  chmod 750 "$dir"
  tmp=$(mktemp "$dir/.tmp.XXXXXX")
  trap 'rm -f -- "$tmp"' 0
  "$@" | tail -c "$bytes" > "$tmp"
  chown "$owner" "$tmp" 2>/dev/null || true
  chmod 640 "$tmp"
  mv -f -- "$tmp" "$dir/$nombre"
)

status=0
if [ -r "$despacho_src" ]; then
  publicar "$remote/despacho" node3011.log cat -- "$despacho_src" || status=1
else
  echo "No se puede leer $despacho_src" >&2
  status=1
fi
publicar "$remote/ati" exa-ati.log journalctl -u "$ati_unit" -o cat --no-pager -n 20000 || status=1
exit "$status"
