import type { PrismaClient } from "@prisma/client";
import { hasRolePermission } from "./auth/role-permissions";

export function puedeAutoasignarAlCerrar(actor: Parameters<typeof hasRolePermission>[0]) {
  return actor?.role === "manager"
    && hasRolePermission(actor, "tickets.avance")
    && hasRolePermission(actor, "tickets.asignar");
}

const asignadosReady = new Set<string>();
const asignadosMissing = new Set<string>();

/** MySQL 5.5: la fecha va en el INSERT. */
export async function ensureTicketAsignados(prisma: PrismaClient) {
  const key = (prisma as PrismaClient & { _exaDbKey?: string })._exaDbKey || "default";
  if (asignadosReady.has(key) || asignadosMissing.has(key)) return;
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS aud_ticket_asignados (
        Tia_Cod INT NOT NULL AUTO_INCREMENT,
        Tic_Cod BIGINT NOT NULL,
        Usu_Cod INT NOT NULL,
        Per_Cod INT NULL,
        Tia_Est CHAR(1) NOT NULL DEFAULT 'A',
        Tia_Fecha DATETIME NULL,
        PRIMARY KEY (Tia_Cod),
        KEY idx_tia_tic (Tic_Cod, Tia_Est),
        KEY idx_tia_usu (Usu_Cod, Tia_Est)
      )
    `);
    asignadosReady.add(key);
  } catch {
    try {
      await prisma.$queryRawUnsafe(`SELECT 1 FROM aud_ticket_asignados LIMIT 1`);
      asignadosReady.add(key);
    } catch {
      asignadosMissing.add(key);
    }
  }
}

export function ticketAsignadosEnabled(prisma: PrismaClient): boolean {
  const key = (prisma as PrismaClient & { _exaDbKey?: string })._exaDbKey || "default";
  return !asignadosMissing.has(key);
}

export async function insertarAsignadoTicket(
  tx: Pick<PrismaClient, "$executeRawUnsafe">,
  ticCod: number,
  usuCod: number,
  perCod: number | null
) {
  await tx.$executeRawUnsafe(
    `INSERT INTO aud_ticket_asignados (Tic_Cod, Usu_Cod, Per_Cod, Tia_Est, Tia_Fecha)
     VALUES (?, ?, ?, 'A', NOW())`,
    ticCod,
    usuCod,
    perCod
  );
}

/**
 * Asignacion de tickets por parte del desarrollador: solo puede elegir sus
 * propios usuarios EXA (multi-sucursal) y su ficha de personal.
 */
export type DestinoAsignacion = {
  usuCod: number;
  perCod?: number;
};

export type AlcancePropio = {
  aseCodes: number[];
  perCodes: number[];
};

/**
 * Devuelve los destinos normalizados (con el Per_Cod propio) o `null` cuando
 * la lista incluye a otra persona o viene vacia.
 */
export function asignacionSoloPropia(
  destinos: DestinoAsignacion[],
  alcance: AlcancePropio
): DestinoAsignacion[] | null {
  const propios = new Set(alcance.aseCodes.filter((n) => Number.isFinite(n) && n > 0));
  const fichas = alcance.perCodes.filter((n) => Number.isFinite(n) && n > 0);
  if (!destinos.length) return null;
  if (destinos.some((d) => !propios.has(d.usuCod))) return null;
  return destinos.map((d) => ({
    usuCod: d.usuCod,
    perCod: d.perCod && fichas.includes(d.perCod) ? d.perCod : fichas[0],
  }));
}
