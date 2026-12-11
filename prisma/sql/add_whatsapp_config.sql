-- Config WhatsApp WAHA de Gestión (una fila JSON).
-- La app también crea la tabla on-the-fly en gestion-wa-store.ts.

CREATE TABLE IF NOT EXISTS aud_dev_whatsapp_config (
  Cfg_Cod INT NOT NULL PRIMARY KEY DEFAULT 1,
  Cfg_Json MEDIUMTEXT NOT NULL,
  Cfg_Actualizado DATETIME NULL DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
