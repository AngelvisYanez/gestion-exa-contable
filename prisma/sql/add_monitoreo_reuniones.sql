-- Reuniones: pausan el monitoreo de la persona mientras están abiertas (Reu_Fin NULL).
-- La app crea la tabla al usarla (ensureReuniones). Se cierran solas a los 180 minutos.
-- MySQL 5.5: sin DEFAULT CURRENT_TIMESTAMP; las fechas van en cada INSERT/UPDATE.

CREATE TABLE IF NOT EXISTS aud_monitoreo_reuniones (
  Reu_Cod INT NOT NULL AUTO_INCREMENT,
  Per_Cod INT NOT NULL,
  Reu_Inicio DATETIME NOT NULL,
  Reu_Fin DATETIME NULL,
  Reu_Origen VARCHAR(20) NOT NULL,
  Reu_Cierre VARCHAR(20) NULL,
  PRIMARY KEY (Reu_Cod),
  KEY idx_reu_per_fin (Per_Cod, Reu_Fin)
);
