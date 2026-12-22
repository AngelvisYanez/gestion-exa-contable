-- Agente configurable de tickets (propuesta IA, Cursor y WhatsApp).
-- Ejecutar en la BD del panel (TASKS_DB_DIS, normalmente `exa`).
-- La app también crea/actualiza las tablas on-the-fly en src/lib/ticket-agente/store.ts.
-- MySQL 5.5: DATETIME no admite DEFAULT CURRENT_TIMESTAMP.

CREATE TABLE IF NOT EXISTS aud_ticket_agente_reglas (
  Reg_Cod INT NOT NULL AUTO_INCREMENT,
  Reg_Nombre VARCHAR(120) NOT NULL,
  Reg_Activa CHAR(1) NOT NULL DEFAULT 'A',
  Reg_Origen VARCHAR(40) NOT NULL DEFAULT 'todos',
  Reg_Modo VARCHAR(20) NOT NULL DEFAULT 'manual',
  Reg_Acciones VARCHAR(120) NOT NULL DEFAULT 'plantear_solucion',
  Reg_Accion_Guia VARCHAR(40) NOT NULL DEFAULT 'plantear_guia',
  Reg_Accion_Codigo VARCHAR(40) NOT NULL DEFAULT 'plantear_solucion',
  Reg_Destino VARCHAR(20) NOT NULL DEFAULT 'equipo',
  Reg_Grupo_ChatId VARCHAR(120) NULL,
  Reg_Notificar_Cliente CHAR(1) NOT NULL DEFAULT 'I',
  Reg_Notificar_Guia CHAR(1) NOT NULL DEFAULT 'A',
  Reg_Destino_Guia VARCHAR(20) NOT NULL DEFAULT 'equipo',
  Reg_Notificar_Cliente_Guia CHAR(1) NOT NULL DEFAULT 'I',
  Reg_Umbral_Codigo INT NOT NULL DEFAULT 70,
  Reg_Contexto_Guia TEXT NULL,
  Reg_Repo_Ref VARCHAR(80) NULL,
  Reg_Prioridad INT NOT NULL DEFAULT 100,
  Reg_Es_Global CHAR(1) NOT NULL DEFAULT 'I',
  Reg_Creado DATETIME NULL DEFAULT NULL,
  Reg_Actualizado DATETIME NULL DEFAULT NULL,
  PRIMARY KEY (Reg_Cod),
  KEY idx_tic_ag_regla_activa (Reg_Activa, Reg_Origen),
  KEY idx_tic_ag_regla_global (Reg_Es_Global, Reg_Activa)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS aud_ticket_agente_ejecuciones (
  Eje_Cod INT NOT NULL AUTO_INCREMENT,
  Reg_Cod INT NULL,
  Tic_Cod INT NOT NULL,
  Tic_Db VARCHAR(40) NOT NULL,
  Eje_Origen VARCHAR(40) NOT NULL,
  Eje_Accion VARCHAR(40) NOT NULL,
  Eje_Modo VARCHAR(20) NOT NULL,
  Eje_Estado VARCHAR(20) NOT NULL DEFAULT 'pendiente',
  Eje_Repo VARCHAR(255) NULL,
  Eje_Ref VARCHAR(80) NULL,
  Eje_Propuesta MEDIUMTEXT NULL,
  Eje_Cursor_Url VARCHAR(500) NULL,
  Eje_Wa_Estado VARCHAR(20) NULL,
  Eje_Wa_Detalle TEXT NULL,
  Eje_Error TEXT NULL,
  Eje_Usu_Cod INT NULL,
  Eje_Categoria VARCHAR(20) NULL,
  Eje_Confianza INT NULL,
  Eje_Motivo VARCHAR(255) NULL,
  Eje_Clasif_Fuente VARCHAR(20) NULL,
  Eje_Reclasificada CHAR(1) NOT NULL DEFAULT 'I',
  Eje_Creado DATETIME NULL DEFAULT NULL,
  Eje_Actualizado DATETIME NULL DEFAULT NULL,
  PRIMARY KEY (Eje_Cod),
  KEY idx_tic_ag_eje_ticket (Tic_Db, Tic_Cod),
  KEY idx_tic_ag_eje_auto (Tic_Db, Tic_Cod, Eje_Accion, Eje_Modo, Eje_Estado),
  KEY idx_tic_ag_eje_regla (Reg_Cod)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Si ya existían tablas de una versión anterior de este agente, la app agrega
-- las columnas nuevas al arrancar (store.ts). En un alta limpia basta este CREATE.

INSERT INTO aud_ticket_agente_reglas (
  Reg_Nombre, Reg_Activa, Reg_Origen, Reg_Modo, Reg_Acciones, Reg_Accion_Guia, Reg_Accion_Codigo,
  Reg_Destino, Reg_Notificar_Cliente, Reg_Notificar_Guia, Reg_Destino_Guia, Reg_Prioridad,
  Reg_Es_Global, Reg_Creado, Reg_Actualizado
)
SELECT
  'Respaldo global', 'A', 'todos', 'manual', 'plantear_solucion', 'plantear_guia', 'plantear_solucion',
  'equipo', 'I', 'A', 'equipo', 1000, 'A', NOW(), NOW()
FROM DUAL
WHERE NOT EXISTS (
  SELECT 1 FROM aud_ticket_agente_reglas WHERE Reg_Es_Global = 'A'
);
