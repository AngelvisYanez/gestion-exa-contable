#!/bin/sh
# Copia a Gestión los logs de erp.exacontable.com (MISMO servidor que Gestión):
#   - error_log de Apache  -> IP del cliente en "[client IP:puerto]"
#   - Monolog del ERP      -> empresa de la sesión (Emp_Cod, Dat_Dis, Emp_Nom, Ip)
#   - access_ssl_log       -> solo líneas verificar_aviso_sesion con emp_cod (IP <-> empresa en el tiempo)
# No usa red ni SSH. Pensado para cron cada 5 min, junto a sync-exa-error-logs.sh.
#
# Variables (con valores por defecto):
#   EXA_ERP_ERROR_LOG_SRC   /var/www/vhosts/erp.exacontable.com/logs/error_log
#   EXA_ERP_MONOLOG_FILE    LOG_FILE efectivo del .env del ERP (por defecto ../profiles/exa.log)
#   EXA_ERP_ACCESS_LOG_SRC  /var/www/vhosts/system/erp.exacontable.com/logs/access_ssl_log
#   EXA_ERP_REMOTE_DIR      .../gestion.exacontable.com/httpdocs/logs/exa-remote/erp
#   EXA_MONOLOG_DIR         /var/log/gestion-exa-monolog
#   EXA_MONOLOG_OWNER       gestion
set -eu

err_src=${EXA_ERP_ERROR_LOG_SRC:-/var/www/vhosts/erp.exacontable.com/logs/error_log}
mono_src=${EXA_ERP_MONOLOG_FILE:-/var/www/vhosts/erp.exacontable.com/profiles/exa.log}
acc_src=${EXA_ERP_ACCESS_LOG_SRC:-/var/www/vhosts/system/erp.exacontable.com/logs/access_ssl_log}
remote_dir=${EXA_ERP_REMOTE_DIR:-/var/www/vhosts/gestion.exacontable.com/httpdocs/logs/exa-remote/erp}
mono_dir=${EXA_MONOLOG_DIR:-/var/log/gestion-exa-monolog}
owner=${EXA_MONOLOG_OWNER:-gestion}

log_bytes=2097153          # 2 MB + 1 (Gestión descarta la primera línea truncada)
access_bytes=${EXA_ERP_ACCESS_LOG_BYTES:-16777216}   # 16 MB del access log

umask 027

# Copia atómica de los últimos N bytes.
copiar_cola() (
  src=$1; dst=$2; bytes=$3; modo=$4
  [ -r "$src" ] || { echo "No se puede leer $src" >&2; exit 1; }
  dir=$(dirname "$dst")
  mkdir -p "$dir"
  tmp=$(mktemp "$dir/.tmp.XXXXXX")
  trap 'rm -f -- "$tmp"' 0
  tail -c "$bytes" -- "$src" > "$tmp"
  chown "$owner" "$tmp" 2>/dev/null || true
  chmod "$modo" "$tmp"
  mv -f -- "$tmp" "$dst"
)

status=0
copiar_cola "$err_src" "$remote_dir/exa-erp-exacontable-error.log" "$log_bytes" 640 || status=1

if [ -r "$mono_src" ]; then
  mkdir -p "$mono_dir/erp" && chmod 711 "$mono_dir" "$mono_dir/erp" 2>/dev/null || true
  copiar_cola "$mono_src" "$mono_dir/erp/exa-monolog.log" "$log_bytes" 600 || status=1
else
  echo "Monolog del ERP no disponible en $mono_src (LOG_ENABLED=false o LOG_FILE distinto)" >&2
fi

# Access log: se filtra antes de copiar para no llevar a Gestión el log completo
# (cookies, URLs con datos, etc.). Solo quedan IP, fecha y emp_cod del aviso de sesión.
if [ -r "$acc_src" ]; then
  mkdir -p "$remote_dir"
  tmp=$(mktemp "$remote_dir/.tmp.XXXXXX")
  tail -c "$access_bytes" -- "$acc_src" \
    | grep -F 'action=verificar_aviso_sesion' \
    | grep -E 'emp_cod=[0-9]+' > "$tmp" || true
  chown "$owner" "$tmp" 2>/dev/null || true
  chmod 640 "$tmp"
  mv -f -- "$tmp" "$remote_dir/aviso-ip-empresa-erp.log"
else
  echo "Access log del ERP no disponible en $acc_src" >&2
  status=1
fi

exit "$status"
