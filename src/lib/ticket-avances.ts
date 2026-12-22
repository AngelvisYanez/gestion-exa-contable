import type { PrismaClient } from "@prisma/client";
import {
  buildAvanceDescripcion,
  isImagePath,
  isSafeUrl,
  parseAvanceDescripcion,
} from "./avance-format";
import { toPublicCaptureUrl } from "./captures";
import { getPrisma, sanitizeDbDis } from "./db";
import { copiarEvidenciaTicketExa, rutaEvidenciaTicket } from "./ticket-adjuntos";
import {
  ensureTicketAsignados,
  insertarAsignadoTicket,
  ticketAsignadosEnabled,
  type DestinoAsignacion,
} from "./ticket-assign";
import { tareaVinculadaDeTicket } from "./ticket-tarea";

const ready = new Set<string>();

/** MySQL 5.5: la fecha va en el INSERT, sin DEFAULT CURRENT_TIMESTAMP. */
export async function ensureTicketAvances(prisma: PrismaClient) {
  const key = (prisma as PrismaClient & { _exaDbKey?: string })._exaDbKey || "default";
  if (ready.has(key)) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS aud_ticket_avances (
      Ava_Cod INT NOT NULL AUTO_INCREMENT,
      Tic_Cod BIGINT NOT NULL,
      Usu_Cod INT NULL,
      Per_Cod INT NULL,
      Ava_Descripcion TEXT NULL,
      Ava_Porcentaje INT NOT NULL,
      Ava_Fecha DATETIME NULL,
      Ava_Est CHAR(1) NOT NULL DEFAULT 'A',
      PRIMARY KEY (Ava_Cod),
      KEY idx_tav_tic (Tic_Cod, Ava_Est)
    )
  `);
  ready.add(key);
}

/** 100% cierra. Un porcentaje menor deja el ticket en proceso. 0% no cambia el estado. */
export function estadoTrasAvance(porcentaje: number): "Cerrado" | "En Proceso" | null {
  const pct = Number(porcentaje);
  if (!Number.isFinite(pct)) return null;
  if (pct >= 100) return "Cerrado";
  if (pct > 0) return "En Proceso";
  return null;
}

export class TicketAvanceError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409) {
    super(message);
    this.name = "TicketAvanceError";
  }
}

export type TicketAvanceItem = {
  Ava_Cod: number;
  Tic_Cod: number;
  Ava_Porcentaje: number;
  Ava_Fecha: string | null;
  Usu_Cod: number | null;
  Autor: string | null;
  realizado: string;
  adjuntos: Array<{ ruta: string; url: string; nombre: string; esImagen: boolean }>;
};

function toIso(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
}

export function descripcionTicketAvance(
  body: Record<string, unknown>,
  ticCod: number
): string {
  const str = (v: unknown, max: number) => String(v ?? "").slice(0, max);
  const list = (v: unknown) =>
    Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean) : [];
  const realizado = str(body.realizado ?? body.descripcion, 8000);
  const adjuntos = list(body.adjuntos).filter((ruta) => rutaEvidenciaTicket(ruta, ticCod)).slice(0, 10);
  const enlaces = list(body.enlaces)
    .filter(isSafeUrl)
    .map((u) => u.slice(0, 500))
    .slice(0, 10);
  return buildAvanceDescripcion({ realizado, enlaces, adjuntos });
}

function mapAvance(r: {
  Ava_Cod: number | bigint;
  Tic_Cod: number | bigint;
  Ava_Porcentaje: number | null;
  Ava_Fecha: Date | string | null;
  Usu_Cod: number | bigint | null;
  Ava_Descripcion: string | null;
  Autor: string | null;
}): TicketAvanceItem {
  const parsed = parseAvanceDescripcion(r.Ava_Descripcion);
  return {
    Ava_Cod: Number(r.Ava_Cod),
    Tic_Cod: Number(r.Tic_Cod),
    Ava_Porcentaje: Number(r.Ava_Porcentaje || 0),
    Ava_Fecha: toIso(r.Ava_Fecha),
    Usu_Cod: r.Usu_Cod != null ? Number(r.Usu_Cod) : null,
    Autor: (r.Autor || "").trim() || null,
    realizado: parsed.realizado,
    adjuntos: parsed.adjuntos.map((ruta) => {
      const nombre = ruta.split("/").pop() || ruta;
      return { ruta, url: toPublicCaptureUrl(ruta), nombre, esImagen: isImagePath(ruta) };
    }),
  };
}

export async function listAvancesTicket(dbDis: string, ticCod: number): Promise<TicketAvanceItem[]> {
  const prisma = getPrisma(sanitizeDbDis(dbDis));
  await ensureTicketAvances(prisma);
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      Ava_Cod: number | bigint;
      Tic_Cod: number | bigint;
      Ava_Porcentaje: number | null;
      Ava_Fecha: Date | string | null;
      Usu_Cod: number | bigint | null;
      Ava_Descripcion: string | null;
      Autor: string | null;
    }>
  >(
    `SELECT av.Ava_Cod, av.Tic_Cod, av.Ava_Porcentaje, av.Ava_Fecha, av.Usu_Cod,
            CONVERT(av.Ava_Descripcion USING utf8mb4) AS Ava_Descripcion,
            CONVERT(TRIM(CONCAT(IFNULL(p.Prs_Ape,''), ' ', IFNULL(p.Prs_Nom,''))) USING utf8mb4) AS Autor
     FROM aud_ticket_avances av
     LEFT JOIN usuarios u ON u.Usu_Cod = av.Usu_Cod
     LEFT JOIN persona p ON p.Prs_Cod = u.Prs_Cod
     WHERE av.Ava_Est = 'A' AND av.Tic_Cod = ?
     ORDER BY av.Ava_Fecha DESC, av.Ava_Cod DESC
     LIMIT 40`,
    ticCod
  );
  return rows.map(mapAvance);
}

export async function attachAvancePorcentaje<T extends { Tic_Cod: number; Ava_Porcentaje?: number | null }>(
  prisma: PrismaClient,
  tickets: T[]
) {
  if (!tickets.length) return;
  try {
    await ensureTicketAvances(prisma);
  } catch {
    return;
  }
  const ids = tickets.map((t) => t.Tic_Cod).filter((n) => n > 0);
  if (!ids.length) return;
  const marks = ids.map(() => "?").join(",");
  const rows = await prisma.$queryRawUnsafe<
    Array<{ Tic_Cod: number | bigint; Ava_Porcentaje: number | null }>
  >(
    `SELECT a.Tic_Cod, a.Ava_Porcentaje
     FROM aud_ticket_avances a
     INNER JOIN (
       SELECT Tic_Cod, MAX(Ava_Cod) AS mx
       FROM aud_ticket_avances
       WHERE Ava_Est = 'A' AND Tic_Cod IN (${marks})
       GROUP BY Tic_Cod
     ) z ON z.mx = a.Ava_Cod`,
    ...ids
  );
  const byId = new Map(rows.map((r) => [Number(r.Tic_Cod), Number(r.Ava_Porcentaje || 0)]));
  for (const t of tickets) {
    if (byId.has(t.Tic_Cod)) t.Ava_Porcentaje = byId.get(t.Tic_Cod) ?? 0;
  }
}

type RegistrarAvanceTicketOptions = {
  ticCod: number;
  usuCod?: number;
  perCod?: number;
  porcentaje: number;
  descripcion: string;
  asignarAlCerrar?: DestinoAsignacion;
};

export async function registrarAvanceTicketConPrisma(
  prisma: PrismaClient,
  opts: RegistrarAvanceTicketOptions,
  db?: string
) {
  if (!Number.isInteger(opts.porcentaje) || opts.porcentaje < 0 || opts.porcentaje > 100) {
    throw new TicketAvanceError("Porcentaje debe ser un entero entre 0 y 100.", 400);
  }
  const pct = opts.porcentaje;
  const estado = estadoTrasAvance(pct);
  const destino = opts.asignarAlCerrar;
  if (destino && (pct !== 100 || !Number.isSafeInteger(destino.usuCod) || destino.usuCod <= 0)) {
    throw new TicketAvanceError("La asignación automática requiere un usuario válido y un avance al 100%.", 400);
  }
  return prisma.$transaction(async (tx) => {
    // Bloquea el ticket antes de insertar el avance: dos solicitudes simultáneas
    // no pueden registrar dos cierres ni reemplazar la fecha de resolución.
    const rows = await tx.$queryRawUnsafe<Array<{ Tic_Est: string | null; Emp_Cod: number; Ase_Cod: number | null }>>(
      `SELECT Tic_Est, Emp_Cod, Ase_Cod FROM tickets WHERE Tic_Cod = ? FOR UPDATE`,
      opts.ticCod
    );
    if (!rows.length) throw new TicketAvanceError("Ticket no encontrado.", 404);
    if (String(rows[0].Tic_Est) === "3") {
      throw new TicketAvanceError("El ticket ya está resuelto; no se puede registrar otro avance.", 409);
    }
    if (destino) {
      const asignados = await tx.$queryRawUnsafe<Array<{ Tia_Cod: number }>>(
        `SELECT Tia_Cod FROM aud_ticket_asignados
         WHERE Tic_Cod = ? AND Tia_Est = 'A' LIMIT 1 FOR UPDATE`,
        opts.ticCod
      );
      if (Number(rows[0].Ase_Cod) > 0 || asignados.length) {
        throw new TicketAvanceError("El ticket ya está asignado. Actualiza la bandeja antes de continuar.", 409);
      }
      await insertarAsignadoTicket(tx, opts.ticCod, destino.usuCod, destino.perCod || null);
    }

    const evidencia = db && await copiarEvidenciaTicketExa(
      db, opts.ticCod, rows[0].Emp_Cod, parseAvanceDescripcion(opts.descripcion).adjuntos, "solucion"
    );
    if (evidencia) {
      await tx.$executeRawUnsafe(
        `UPDATE tickets SET Tic_Evi_Sol = ? WHERE Tic_Cod = ?`, evidencia, opts.ticCod
      );
    }

    await tx.$executeRawUnsafe(
      `INSERT INTO aud_ticket_avances
        (Tic_Cod, Usu_Cod, Per_Cod, Ava_Descripcion, Ava_Porcentaje, Ava_Fecha, Ava_Est)
       VALUES (?, ?, ?, ?, ?, NOW(), 'A')`,
      opts.ticCod,
      opts.usuCod && opts.usuCod > 0 ? opts.usuCod : null,
      opts.perCod && opts.perCod > 0 ? opts.perCod : null,
      opts.descripcion || null,
      pct
    );
    if (estado === "Cerrado") {
      const updated = await tx.$executeRawUnsafe(
        `UPDATE tickets SET Tic_Est = '3', Tic_Fec_Ter = NOW(), Ase_Cod = COALESCE(?, Ase_Cod)
         WHERE Tic_Cod = ? AND IFNULL(Tic_Est, '0') <> '3'`,
        destino?.usuCod ?? null,
        opts.ticCod
      );
      if (updated !== 1) {
        throw new TicketAvanceError("El ticket ya está resuelto; no se puede registrar otro avance.", 409);
      }
    } else if (estado === "En Proceso") {
      await tx.$executeRawUnsafe(
        `UPDATE tickets SET Tic_Est = '1' WHERE Tic_Cod = ? AND IFNULL(Tic_Est, '0') <> '3'`,
        opts.ticCod
      );
    }
    return { ok: true as const, porcentaje: pct, estado, resueltoAhora: estado === "Cerrado" };
  });
}

export async function registrarAvanceTicket(dbDis: string, opts: RegistrarAvanceTicketOptions) {
  const db = sanitizeDbDis(dbDis);
  const prisma = getPrisma(db);
  await ensureTicketAvances(prisma);
  if (opts.porcentaje >= 100) {
    // Un ticket convertido en tarea solo se resuelve cuando la tarea llega al 100%.
    const tarCod = await tareaVinculadaDeTicket(opts.ticCod, db);
    if (tarCod) {
      throw new TicketAvanceError(
        `Este ticket está convertido en la tarea #${tarCod}. Regístralo al 100% en la tarea para resolverlo.`,
        409
      );
    }
  }
  if (opts.asignarAlCerrar) {
    await ensureTicketAsignados(prisma);
    if (!ticketAsignadosEnabled(prisma)) {
      throw new TicketAvanceError("No se pudo comprobar la asignación del ticket. Intenta de nuevo más tarde.", 409);
    }
  }
  return registrarAvanceTicketConPrisma(prisma, opts, db);
}

export async function reabrirTicket(db: string, ticCod: number, usuCod: number) {
  const prisma = getPrisma(db);
  await ensureTicketAvances(prisma);
  await prisma.$transaction(async (tx) => {
    const updated = await tx.$executeRawUnsafe(
      `UPDATE tickets SET Tic_Est = '1' WHERE Tic_Cod = ? AND Tic_Est = '3'`,
      ticCod
    );
    if (updated !== 1) {
      throw new TicketAvanceError("El ticket ya no está cerrado o no existe.", 409);
    }
    await tx.$executeRawUnsafe(
      `INSERT INTO aud_ticket_avances
        (Tic_Cod, Usu_Cod, Ava_Descripcion, Ava_Porcentaje, Ava_Fecha, Ava_Est)
       VALUES (?, ?, ?, 0, NOW(), 'A')`,
      ticCod,
      usuCod || null,
      "Ticket reabierto por el encargado."
    );
  });
}
