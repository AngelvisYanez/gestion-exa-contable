#!/bin/sh
# Copia el log de aplicación al directorio privado leído por EXA_MONOLOG_DIR.
# Se puede ejecutar junto al sincronizador PHP/Apache existente.
set -eu

dest=${EXA_MONOLOG_DIR:-/var/log/gestion-exa-monolog}
owner=${EXA_MONOLOG_OWNER:-gestion}
# El byte extra permite al lector de Gestión descartar el comienzo truncado.
snapshot_bytes=2097153
umask 027

sync_log() (
  project=$1
  shift
  dir="$dest/$project"
  mkdir -p "$dir" || exit 1
  chmod 711 "$dest" "$dir" || exit 1
  tmp=$(mktemp "$dir/.exa-monolog.XXXXXX") || exit 1
  trap 'rm -f -- "$tmp"' 0
  "$@" > "$tmp" || exit 1
  chown "$owner" "$tmp" || exit 1
  chmod 600 "$tmp" || exit 1
  mv -f -- "$tmp" "$dir/exa-monolog.log"
)

status=0
if [ -n "${EXA_OFSERCONT_MONOLOG_FILE:-}" ]; then
  sync_log ofsercont tail -c "$snapshot_bytes" -- "$EXA_OFSERCONT_MONOLOG_FILE" || status=1
fi

if [ -n "${EXA_RELAVERA_MONOLOG_FILE:-}" ]; then
  # La ruta configurada viaja en un comando del servidor remoto.
  case "$EXA_RELAVERA_MONOLOG_FILE" in
    /*)
      case "$EXA_RELAVERA_MONOLOG_FILE" in
        *[!a-zA-Z0-9_./-]*) echo "Ruta de Monolog de Relavera inválida" >&2; status=1 ;;
        *)
          sync_log relavera ssh -o BatchMode=yes -o ConnectTimeout=20 erpexa.com@auditoria.erpexa.com \
            "tail -c $snapshot_bytes -- '$EXA_RELAVERA_MONOLOG_FILE'" || status=1 ;;
      esac ;;
    *) echo "La ruta de Monolog de Relavera debe ser absoluta" >&2; status=1 ;;
  esac
fi

exit "$status"
