-- IP <-> empresa en Incidencias (Gestión)
-- Compatible con MySQL 5.5. Ejecutar en la BD de tareas (TASKS_DB_DIS, normalmente "exa").
-- La aplicación también crea esta columna en caliente (ensureCortes), así que es opcional.

-- Permitir reiniciar la bandeja del proyecto "erp".
-- Si la columna ya existe, MySQL devuelve error 1060: ignorarlo.
ALTER TABLE aud_incidencias_cortes ADD COLUMN erp BIGINT NULL;

-- No se agregan columnas a aud_incidencias: las empresas y las IPs se calculan al leer
-- la bandeja desde los logs disponibles, igual que "Empresas afectadas" (commit 374d064a).
