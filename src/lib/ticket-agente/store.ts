import type { PrismaClient } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { tasksDbDis } from "@/lib/empresa";
import { parseAcciones, serializarAcciones } from "./reglas";
import type {
  TicketAgenteAccionCodigo,
  TicketAgenteAccionEjecucion,
  TicketAgenteAccionGuia,
  TicketAgenteCategoria,
  TicketAgenteDestino,
  TicketAgenteEjecucion,
  TicketAgenteEstado,
  TicketAgenteModo,
  TicketAgenteOrigen,
  TicketAgenteOrigenRegla,
  TicketAgenteRegla,
  TicketAgenteReglaInput,
  TicketAgenteWaEstado,
} from "./types";
import {
  DEFAULT_UMBRAL_CODIGO,
  TICKET_AGENTE_ACCIONES,
  TICKET_AGENTE_ACCIONES_GUIA,
  TICKET_AGENTE_DESTINOS,
  TICKET_AGENTE_MODOS,
  TICKET_AGENTE_ORIGENES,
} from "./types";

const CREATE_REGLAS = `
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
`;

const CREATE_EJECUCIONES = `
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
`;

const schemaReady = new Set<string>();
const schemaInflight = new Map<string, Promise<void>>();

function asIso(v: Date | string | null | undefined): string | null {
  if (v == null || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toISOString();
}

function asBool(v: unknown): boolean {
  return v === true || v === 1 || v === "1" || v === "A" || v === "S";
}

async function addColumn(prisma: PrismaClient, sql: string): Promise<void> {
  try {
    await prisma.$executeRawUnsafe(sql);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/duplicate column|already exists/i.test(msg)) throw err;
  }
}

function mapAccionGuia(raw: unknown): TicketAgenteAccionGuia {
  return (TICKET_AGENTE_ACCIONES_GUIA as readonly string[]).includes(String(raw || ""))
    ? (String(raw) as TicketAgenteAccionGuia)
    : "plantear_guia";
}

function mapAccionCodigo(raw: unknown): TicketAgenteAccionCodigo {
  return (TICKET_AGENTE_ACCIONES as readonly string[]).includes(String(raw || ""))
    ? (String(raw) as TicketAgenteAccionCodigo)
    : "plantear_solucion";
}

function panelDb(): string {
  return tasksDbDis();
}

function prismaPanel(): PrismaClient {
  return getPrisma(panelDb());
}

async function ensureSchema(prisma: PrismaClient): Promise<void> {
  const key = `${(prisma as { _exaDbKey?: string })._exaDbKey || "default"}:ticket-agente-v2`;
  if (schemaReady.has(key)) return;
  const pending = schemaInflight.get(key);
  if (pending) return pending;
  const job = (async () => {
    await prisma.$executeRawUnsafe(CREATE_REGLAS);
    await prisma.$executeRawUnsafe(CREATE_EJECUCIONES);
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_reglas ADD COLUMN Reg_Accion_Guia VARCHAR(40) NOT NULL DEFAULT 'plantear_guia'");
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_reglas ADD COLUMN Reg_Accion_Codigo VARCHAR(40) NOT NULL DEFAULT 'plantear_solucion'");
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_reglas ADD COLUMN Reg_Notificar_Guia CHAR(1) NOT NULL DEFAULT 'A'");
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_reglas ADD COLUMN Reg_Destino_Guia VARCHAR(20) NOT NULL DEFAULT 'equipo'");
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_reglas ADD COLUMN Reg_Notificar_Cliente_Guia CHAR(1) NOT NULL DEFAULT 'I'");
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_reglas ADD COLUMN Reg_Umbral_Codigo INT NOT NULL DEFAULT 70");
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_reglas ADD COLUMN Reg_Contexto_Guia TEXT NULL");
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_ejecuciones ADD COLUMN Eje_Categoria VARCHAR(20) NULL");
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_ejecuciones ADD COLUMN Eje_Confianza INT NULL");
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_ejecuciones ADD COLUMN Eje_Motivo VARCHAR(255) NULL");
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_ejecuciones ADD COLUMN Eje_Clasif_Fuente VARCHAR(20) NULL");
    await addColumn(prisma, "ALTER TABLE aud_ticket_agente_ejecuciones ADD COLUMN Eje_Reclasificada CHAR(1) NOT NULL DEFAULT 'I'");
    await prisma.$executeRawUnsafe(
      `INSERT INTO aud_ticket_agente_reglas (
         Reg_Nombre, Reg_Activa, Reg_Origen, Reg_Modo, Reg_Acciones, Reg_Accion_Guia, Reg_Accion_Codigo,
         Reg_Destino, Reg_Notificar_Cliente, Reg_Notificar_Guia, Reg_Destino_Guia, Reg_Prioridad,
         Reg_Es_Global, Reg_Creado, Reg_Actualizado
       )
       SELECT 'Respaldo global', 'A', 'todos', 'manual', 'plantear_solucion', 'plantear_guia', 'plantear_solucion',
              'equipo', 'I', 'A', 'equipo', 1000, 'A', NOW(), NOW()
       FROM DUAL
       WHERE NOT EXISTS (SELECT 1 FROM aud_ticket_agente_reglas WHERE Reg_Es_Global = 'A')`
    );
    schemaReady.add(key);
  })().finally(() => schemaInflight.delete(key));
  schemaInflight.set(key, job);
  return job;
}

type ReglaRow = {
  Reg_Cod: number;
  Reg_Nombre: string;
  Reg_Activa: string;
  Reg_Origen: string;
  Reg_Modo: string;
  Reg_Acciones: string;
  Reg_Accion_Guia: string | null;
  Reg_Accion_Codigo: string | null;
  Reg_Destino: string;
  Reg_Grupo_ChatId: string | null;
  Reg_Notificar_Cliente: string;
  Reg_Notificar_Guia: string | null;
  Reg_Destino_Guia: string | null;
  Reg_Notificar_Cliente_Guia: string | null;
  Reg_Umbral_Codigo: number | null;
  Reg_Contexto_Guia: string | null;
  Reg_Repo_Ref: string | null;
  Reg_Prioridad: number;
  Reg_Es_Global: string;
  Reg_Creado: Date | string | null;
  Reg_Actualizado: Date | string | null;
};

type EjecucionRow = {
  Eje_Cod: number;
  Reg_Cod: number | null;
  Tic_Cod: number;
  Tic_Db: string;
  Eje_Origen: string;
  Eje_Accion: string;
  Eje_Modo: string;
  Eje_Estado: string;
  Eje_Repo: string | null;
  Eje_Ref: string | null;
  Eje_Propuesta: string | null;
  Eje_Cursor_Url: string | null;
  Eje_Wa_Estado: string | null;
  Eje_Wa_Detalle: string | null;
  Eje_Error: string | null;
  Eje_Usu_Cod: number | null;
  Eje_Categoria: string | null;
  Eje_Confianza: number | null;
  Eje_Motivo: string | null;
  Eje_Clasif_Fuente: string | null;
  Eje_Reclasificada: string | null;
  Eje_Creado: Date | string | null;
  Eje_Actualizado: Date | string | null;
};

function mapOrigen(raw: string): TicketAgenteOrigenRegla {
  return (TICKET_AGENTE_ORIGENES as readonly string[]).includes(raw)
    ? (raw as TicketAgenteOrigenRegla)
    : "todos";
}

function mapModo(raw: string): TicketAgenteModo {
  return (TICKET_AGENTE_MODOS as readonly string[]).includes(raw)
    ? (raw as TicketAgenteModo)
    : "manual";
}

function mapDestino(raw: string): TicketAgenteDestino {
  return (TICKET_AGENTE_DESTINOS as readonly string[]).includes(raw)
    ? (raw as TicketAgenteDestino)
    : "equipo";
}

function mapRegla(row: ReglaRow): TicketAgenteRegla {
  return {
    Reg_Cod: Number(row.Reg_Cod),
    Reg_Nombre: String(row.Reg_Nombre || "").trim() || "Regla",
    Reg_Activa: asBool(row.Reg_Activa),
    Reg_Origen: mapOrigen(String(row.Reg_Origen || "todos")),
    Reg_Modo: mapModo(String(row.Reg_Modo || "manual")),
    Reg_Acciones: parseAcciones(row.Reg_Acciones),
    Reg_Accion_Guia: mapAccionGuia(row.Reg_Accion_Guia),
    Reg_Accion_Codigo: mapAccionCodigo(row.Reg_Accion_Codigo || parseAcciones(row.Reg_Acciones)[0]),
    Reg_Destino: mapDestino(String(row.Reg_Destino || "equipo")),
    Reg_Grupo_ChatId: row.Reg_Grupo_ChatId ? String(row.Reg_Grupo_ChatId).trim() : null,
    Reg_Notificar_Cliente: asBool(row.Reg_Notificar_Cliente),
    Reg_Notificar_Guia: row.Reg_Notificar_Guia == null ? true : asBool(row.Reg_Notificar_Guia),
    Reg_Destino_Guia: mapDestino(String(row.Reg_Destino_Guia || row.Reg_Destino || "equipo")),
    Reg_Notificar_Cliente_Guia: asBool(row.Reg_Notificar_Cliente_Guia),
    Reg_Umbral_Codigo: Number.isFinite(Number(row.Reg_Umbral_Codigo))
      ? Math.max(0, Math.min(100, Number(row.Reg_Umbral_Codigo)))
      : DEFAULT_UMBRAL_CODIGO,
    Reg_Contexto_Guia: row.Reg_Contexto_Guia ? String(row.Reg_Contexto_Guia) : null,
    Reg_Repo_Ref: row.Reg_Repo_Ref ? String(row.Reg_Repo_Ref).trim() : null,
    Reg_Prioridad: Number(row.Reg_Prioridad) || 100,
    Reg_Es_Global: asBool(row.Reg_Es_Global),
    Reg_Creado: asIso(row.Reg_Creado),
    Reg_Actualizado: asIso(row.Reg_Actualizado),
  };
}

function mapEjecucion(row: EjecucionRow): TicketAgenteEjecucion {
  const origen = String(row.Eje_Origen) === "exa-relavera" ? "exa-relavera" : "exa-ofsercont";
  return {
    Eje_Cod: Number(row.Eje_Cod),
    Reg_Cod: row.Reg_Cod == null ? null : Number(row.Reg_Cod),
    Tic_Cod: Number(row.Tic_Cod),
    Tic_Db: String(row.Tic_Db),
    Eje_Origen: origen,
    Eje_Accion: row.Eje_Accion as TicketAgenteAccionEjecucion,
    Eje_Modo: row.Eje_Modo === "automatico" ? "automatico" : "manual",
    Eje_Estado: (row.Eje_Estado || "pendiente") as TicketAgenteEstado,
    Eje_Repo: row.Eje_Repo,
    Eje_Ref: row.Eje_Ref,
    Eje_Propuesta: row.Eje_Propuesta,
    Eje_Cursor_Url: row.Eje_Cursor_Url,
    Eje_Wa_Estado: (row.Eje_Wa_Estado as TicketAgenteWaEstado | null) || null,
    Eje_Wa_Detalle: row.Eje_Wa_Detalle,
    Eje_Error: row.Eje_Error,
    Eje_Usu_Cod: row.Eje_Usu_Cod == null ? null : Number(row.Eje_Usu_Cod),
    Eje_Categoria:
      row.Eje_Categoria === "guia_uso" || row.Eje_Categoria === "codigo"
        ? (row.Eje_Categoria as TicketAgenteCategoria)
        : null,
    Eje_Confianza: row.Eje_Confianza == null ? null : Number(row.Eje_Confianza),
    Eje_Motivo: row.Eje_Motivo,
    Eje_Clasif_Fuente: row.Eje_Clasif_Fuente,
    Eje_Reclasificada: asBool(row.Eje_Reclasificada),
    Eje_Creado: asIso(row.Eje_Creado),
    Eje_Actualizado: asIso(row.Eje_Actualizado),
  };
}

export async function listarReglasAgente(): Promise<TicketAgenteRegla[]> {
  const prisma = prismaPanel();
  await ensureSchema(prisma);
  const rows = await prisma.$queryRawUnsafe<ReglaRow[]>(
    `SELECT Reg_Cod, Reg_Nombre, Reg_Activa, Reg_Origen, Reg_Modo, Reg_Acciones, Reg_Accion_Guia,
            Reg_Accion_Codigo, Reg_Destino, Reg_Grupo_ChatId, Reg_Notificar_Cliente, Reg_Notificar_Guia,
            Reg_Destino_Guia, Reg_Notificar_Cliente_Guia, Reg_Umbral_Codigo, Reg_Contexto_Guia,
            Reg_Repo_Ref, Reg_Prioridad, Reg_Es_Global, Reg_Creado, Reg_Actualizado
     FROM aud_ticket_agente_reglas
     ORDER BY Reg_Es_Global DESC, Reg_Prioridad ASC, Reg_Cod DESC`
  );
  return rows.map(mapRegla);
}

export async function obtenerReglaAgente(regCod: number): Promise<TicketAgenteRegla | null> {
  const prisma = prismaPanel();
  await ensureSchema(prisma);
  const rows = await prisma.$queryRawUnsafe<ReglaRow[]>(
    `SELECT Reg_Cod, Reg_Nombre, Reg_Activa, Reg_Origen, Reg_Modo, Reg_Acciones, Reg_Accion_Guia,
            Reg_Accion_Codigo, Reg_Destino, Reg_Grupo_ChatId, Reg_Notificar_Cliente, Reg_Notificar_Guia,
            Reg_Destino_Guia, Reg_Notificar_Cliente_Guia, Reg_Umbral_Codigo, Reg_Contexto_Guia,
            Reg_Repo_Ref, Reg_Prioridad, Reg_Es_Global, Reg_Creado, Reg_Actualizado
     FROM aud_ticket_agente_reglas WHERE Reg_Cod = ? LIMIT 1`,
    regCod
  );
  return rows[0] ? mapRegla(rows[0]) : null;
}

export async function crearReglaAgente(input: TicketAgenteReglaInput): Promise<TicketAgenteRegla> {
  const prisma = prismaPanel();
  await ensureSchema(prisma);
  if (input.esGlobal) {
    throw new Error("El respaldo global ya existe; edítalo en lugar de crear otro.");
  }
  await prisma.$executeRawUnsafe(
    `INSERT INTO aud_ticket_agente_reglas (
       Reg_Nombre, Reg_Activa, Reg_Origen, Reg_Modo, Reg_Acciones, Reg_Accion_Guia, Reg_Accion_Codigo,
       Reg_Destino, Reg_Grupo_ChatId, Reg_Notificar_Cliente, Reg_Notificar_Guia, Reg_Destino_Guia,
       Reg_Notificar_Cliente_Guia, Reg_Umbral_Codigo, Reg_Contexto_Guia, Reg_Repo_Ref, Reg_Prioridad,
       Reg_Es_Global, Reg_Creado, Reg_Actualizado
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'I', NOW(), NOW())`,
    input.nombre.trim().slice(0, 120),
    input.activa ? "A" : "I",
    input.origen,
    input.modo,
    serializarAcciones(input.acciones.length ? input.acciones : [input.accionCodigo]),
    input.accionGuia,
    input.accionCodigo,
    input.destino,
    input.grupoChatId?.trim() || null,
    input.notificarCliente ? "A" : "I",
    input.notificarGuia ? "A" : "I",
    input.destinoGuia,
    input.notificarClienteGuia ? "A" : "I",
    input.umbralCodigo,
    input.contextoGuia?.trim() || null,
    input.repoRef?.trim() || null,
    input.prioridad
  );
  const rows = await prisma.$queryRawUnsafe<Array<{ id: number | bigint }>>(
    `SELECT LAST_INSERT_ID() AS id`
  );
  const created = await obtenerReglaAgente(Number(rows[0]?.id));
  if (!created) throw new Error("No se pudo crear la regla.");
  return created;
}

export async function actualizarReglaAgente(
  regCod: number,
  input: Partial<TicketAgenteReglaInput> & { activa?: boolean }
): Promise<TicketAgenteRegla> {
  const current = await obtenerReglaAgente(regCod);
  if (!current) throw new Error("Regla no encontrada.");
  const next: TicketAgenteReglaInput = {
    nombre: input.nombre ?? current.Reg_Nombre,
    activa: input.activa ?? current.Reg_Activa,
    origen: current.Reg_Es_Global ? "todos" : input.origen ?? current.Reg_Origen,
    modo: input.modo ?? current.Reg_Modo,
    acciones: input.acciones ?? current.Reg_Acciones,
    accionGuia: input.accionGuia ?? current.Reg_Accion_Guia,
    accionCodigo: input.accionCodigo ?? current.Reg_Accion_Codigo,
    destino: input.destino ?? current.Reg_Destino,
    grupoChatId: input.grupoChatId === undefined ? current.Reg_Grupo_ChatId : input.grupoChatId,
    notificarCliente: input.notificarCliente ?? current.Reg_Notificar_Cliente,
    notificarGuia: input.notificarGuia ?? current.Reg_Notificar_Guia,
    destinoGuia: input.destinoGuia ?? current.Reg_Destino_Guia,
    notificarClienteGuia: input.notificarClienteGuia ?? current.Reg_Notificar_Cliente_Guia,
    umbralCodigo: input.umbralCodigo ?? current.Reg_Umbral_Codigo,
    contextoGuia: input.contextoGuia === undefined ? current.Reg_Contexto_Guia : input.contextoGuia,
    repoRef: input.repoRef === undefined ? current.Reg_Repo_Ref : input.repoRef,
    prioridad: current.Reg_Es_Global ? current.Reg_Prioridad : input.prioridad ?? current.Reg_Prioridad,
    esGlobal: current.Reg_Es_Global,
  };
  const prisma = prismaPanel();
  await prisma.$executeRawUnsafe(
    `UPDATE aud_ticket_agente_reglas
     SET Reg_Nombre = ?, Reg_Activa = ?, Reg_Origen = ?, Reg_Modo = ?, Reg_Acciones = ?,
         Reg_Accion_Guia = ?, Reg_Accion_Codigo = ?, Reg_Destino = ?, Reg_Grupo_ChatId = ?,
         Reg_Notificar_Cliente = ?, Reg_Notificar_Guia = ?, Reg_Destino_Guia = ?,
         Reg_Notificar_Cliente_Guia = ?, Reg_Umbral_Codigo = ?, Reg_Contexto_Guia = ?,
         Reg_Repo_Ref = ?, Reg_Prioridad = ?, Reg_Actualizado = NOW()
     WHERE Reg_Cod = ?`,
    next.nombre.trim().slice(0, 120),
    next.activa ? "A" : "I",
    next.origen,
    next.modo,
    serializarAcciones(next.acciones.length ? next.acciones : [next.accionCodigo]),
    next.accionGuia,
    next.accionCodigo,
    next.destino,
    next.grupoChatId?.trim() || null,
    next.notificarCliente ? "A" : "I",
    next.notificarGuia ? "A" : "I",
    next.destinoGuia,
    next.notificarClienteGuia ? "A" : "I",
    next.umbralCodigo,
    next.contextoGuia?.trim() || null,
    next.repoRef?.trim() || null,
    next.prioridad,
    regCod
  );
  const saved = await obtenerReglaAgente(regCod);
  if (!saved) throw new Error("No se pudo actualizar la regla.");
  return saved;
}

export async function eliminarReglaAgente(regCod: number): Promise<void> {
  const current = await obtenerReglaAgente(regCod);
  if (!current) throw new Error("Regla no encontrada.");
  if (current.Reg_Es_Global) throw new Error("El respaldo global no se puede eliminar.");
  const prisma = prismaPanel();
  await prisma.$executeRawUnsafe(`DELETE FROM aud_ticket_agente_reglas WHERE Reg_Cod = ?`, regCod);
}

export async function listarEjecucionesTicket(
  db: string,
  ticCod: number
): Promise<TicketAgenteEjecucion[]> {
  const prisma = prismaPanel();
  await ensureSchema(prisma);
  const rows = await prisma.$queryRawUnsafe<EjecucionRow[]>(
    `SELECT Eje_Cod, Reg_Cod, Tic_Cod, Tic_Db, Eje_Origen, Eje_Accion, Eje_Modo, Eje_Estado,
            Eje_Repo, Eje_Ref, Eje_Propuesta, Eje_Cursor_Url, Eje_Wa_Estado, Eje_Wa_Detalle,
            Eje_Error, Eje_Usu_Cod, Eje_Categoria, Eje_Confianza, Eje_Motivo, Eje_Clasif_Fuente,
            Eje_Reclasificada, Eje_Creado, Eje_Actualizado
     FROM aud_ticket_agente_ejecuciones
     WHERE Tic_Db = ? AND Tic_Cod = ?
     ORDER BY Eje_Cod DESC
     LIMIT 50`,
    db,
    ticCod
  );
  return rows.map(mapEjecucion);
}

export async function crearEjecucionAgente(data: {
  regCod: number | null;
  ticCod: number;
  db: string;
  origen: TicketAgenteOrigen;
  accion: TicketAgenteAccionEjecucion;
  modo: TicketAgenteModo;
  repo?: string | null;
  ref?: string | null;
  usuCod?: number | null;
  categoria?: TicketAgenteCategoria | null;
  confianza?: number | null;
  motivo?: string | null;
  fuente?: string | null;
  reclasificada?: boolean;
}): Promise<TicketAgenteEjecucion> {
  const prisma = prismaPanel();
  await ensureSchema(prisma);
  await prisma.$executeRawUnsafe(
    `INSERT INTO aud_ticket_agente_ejecuciones (
       Reg_Cod, Tic_Cod, Tic_Db, Eje_Origen, Eje_Accion, Eje_Modo, Eje_Estado,
       Eje_Repo, Eje_Ref, Eje_Usu_Cod, Eje_Categoria, Eje_Confianza, Eje_Motivo,
       Eje_Clasif_Fuente, Eje_Reclasificada, Eje_Creado, Eje_Actualizado
     ) VALUES (?, ?, ?, ?, ?, ?, 'en_curso', ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    data.regCod,
    data.ticCod,
    data.db,
    data.origen,
    data.accion,
    data.modo,
    data.repo || null,
    data.ref || null,
    data.usuCod ?? null,
    data.categoria || null,
    data.confianza == null ? null : Math.round(data.confianza),
    data.motivo || null,
    data.fuente || null,
    data.reclasificada ? "A" : "I"
  );
  const rows = await prisma.$queryRawUnsafe<Array<{ id: number | bigint }>>(
    `SELECT LAST_INSERT_ID() AS id`
  );
  const ejeCod = Number(rows[0]?.id);
  const created = await obtenerEjecucionAgente(ejeCod);
  if (!created) throw new Error("No se pudo registrar la ejecución.");
  return created;
}

export async function obtenerEjecucionAgente(ejeCod: number): Promise<TicketAgenteEjecucion | null> {
  const prisma = prismaPanel();
  await ensureSchema(prisma);
  const rows = await prisma.$queryRawUnsafe<EjecucionRow[]>(
    `SELECT Eje_Cod, Reg_Cod, Tic_Cod, Tic_Db, Eje_Origen, Eje_Accion, Eje_Modo, Eje_Estado,
            Eje_Repo, Eje_Ref, Eje_Propuesta, Eje_Cursor_Url, Eje_Wa_Estado, Eje_Wa_Detalle,
            Eje_Error, Eje_Usu_Cod, Eje_Categoria, Eje_Confianza, Eje_Motivo, Eje_Clasif_Fuente,
            Eje_Reclasificada, Eje_Creado, Eje_Actualizado
     FROM aud_ticket_agente_ejecuciones WHERE Eje_Cod = ? LIMIT 1`,
    ejeCod
  );
  return rows[0] ? mapEjecucion(rows[0]) : null;
}

export async function actualizarEjecucionAgente(
  ejeCod: number,
  patch: {
    estado?: TicketAgenteEstado;
    propuesta?: string | null;
    cursorUrl?: string | null;
    waEstado?: TicketAgenteWaEstado | null;
    waDetalle?: string | null;
    error?: string | null;
    repo?: string | null;
    ref?: string | null;
    categoria?: TicketAgenteCategoria | null;
    confianza?: number | null;
    motivo?: string | null;
    fuente?: string | null;
    reclasificada?: boolean;
  }
): Promise<TicketAgenteEjecucion> {
  const current = await obtenerEjecucionAgente(ejeCod);
  if (!current) throw new Error("Ejecución no encontrada.");
  const prisma = prismaPanel();
  await prisma.$executeRawUnsafe(
    `UPDATE aud_ticket_agente_ejecuciones
     SET Eje_Estado = ?, Eje_Propuesta = ?, Eje_Cursor_Url = ?, Eje_Wa_Estado = ?,
         Eje_Wa_Detalle = ?, Eje_Error = ?, Eje_Repo = ?, Eje_Ref = ?,
         Eje_Categoria = ?, Eje_Confianza = ?, Eje_Motivo = ?, Eje_Clasif_Fuente = ?,
         Eje_Reclasificada = ?, Eje_Actualizado = NOW()
     WHERE Eje_Cod = ?`,
    patch.estado ?? current.Eje_Estado,
    patch.propuesta === undefined ? current.Eje_Propuesta : patch.propuesta,
    patch.cursorUrl === undefined ? current.Eje_Cursor_Url : patch.cursorUrl,
    patch.waEstado === undefined ? current.Eje_Wa_Estado : patch.waEstado,
    patch.waDetalle === undefined ? current.Eje_Wa_Detalle : patch.waDetalle,
    patch.error === undefined ? current.Eje_Error : patch.error,
    patch.repo === undefined ? current.Eje_Repo : patch.repo,
    patch.ref === undefined ? current.Eje_Ref : patch.ref,
    patch.categoria === undefined ? current.Eje_Categoria : patch.categoria,
    patch.confianza === undefined ? current.Eje_Confianza : patch.confianza,
    patch.motivo === undefined ? current.Eje_Motivo : patch.motivo,
    patch.fuente === undefined ? current.Eje_Clasif_Fuente : patch.fuente,
    (patch.reclasificada === undefined ? current.Eje_Reclasificada : patch.reclasificada) ? "A" : "I",
    ejeCod
  );
  const saved = await obtenerEjecucionAgente(ejeCod);
  if (!saved) throw new Error("No se pudo actualizar la ejecución.");
  return saved;
}

export async function reservarEjecucionAutomatica(data: {
  regCod: number | null;
  ticCod: number;
  db: string;
  origen: TicketAgenteOrigen;
  accion: TicketAgenteAccionEjecucion;
  repo?: string | null;
  ref?: string | null;
}): Promise<TicketAgenteEjecucion | null> {
  const prisma = prismaPanel();
  await ensureSchema(prisma);
  const existing = await prisma.$queryRawUnsafe<Array<{ Eje_Cod: number }>>(
    `SELECT Eje_Cod FROM aud_ticket_agente_ejecuciones
     WHERE Tic_Db = ? AND Tic_Cod = ? AND Eje_Accion = ?
       AND Eje_Estado IN ('ok', 'en_curso', 'pendiente')
     LIMIT 1`,
    data.db,
    data.ticCod,
    data.accion
  );
  if (existing[0]) return null;
  return crearEjecucionAgente({ ...data, modo: "automatico" });
}
