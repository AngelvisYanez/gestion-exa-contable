import type { PrismaClient } from "@prisma/client";

/** Una reunión olvidada no puede dejar el monitoreo apagado más de este tiempo. */
export const REUNION_MAX_MINUTOS = 180;

export type OrigenReunion = "examonitor" | "gestion";

export type ReunionActiva = {
  Reu_Cod: number;
  Per_Cod: number;
  Reu_Inicio: Date;
  Reu_Origen: string;
};

export type EstadoReunion = {
  Mon_En_Reunion: 0 | 1;
  Reu_Inicio: string | null;
  Reu_Vence: string | null;
  Reu_Max_Minutos: number;
};

const ready = new Set<string>();

/** MySQL 5.5: las fechas van en cada INSERT/UPDATE, sin DEFAULT CURRENT_TIMESTAMP. */
export async function ensureReuniones(prisma: PrismaClient) {
  const key = (prisma as PrismaClient & { _exaDbKey?: string })._exaDbKey || "default";
  if (ready.has(key)) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS aud_monitoreo_reuniones (
      Reu_Cod INT NOT NULL AUTO_INCREMENT,
      Per_Cod INT NOT NULL,
      Reu_Inicio DATETIME NOT NULL,
      Reu_Fin DATETIME NULL,
      Reu_Origen VARCHAR(20) NOT NULL,
      Reu_Cierre VARCHAR(20) NULL,
      PRIMARY KEY (Reu_Cod),
      KEY idx_reu_per_fin (Per_Cod, Reu_Fin)
    )
  `);
  ready.add(key);
}

export function venceReunion(inicio: Date): Date {
  return new Date(inicio.getTime() + REUNION_MAX_MINUTOS * 60_000);
}

export function reunionVencida(inicio: Date, now: Date = new Date()): boolean {
  return now.getTime() >= venceReunion(inicio).getTime();
}

export function estadoReunion(reunion: Pick<ReunionActiva, "Reu_Inicio"> | null): EstadoReunion {
  return {
    Mon_En_Reunion: reunion ? 1 : 0,
    Reu_Inicio: reunion ? reunion.Reu_Inicio.toISOString() : null,
    Reu_Vence: reunion ? venceReunion(reunion.Reu_Inicio).toISOString() : null,
    Reu_Max_Minutos: REUNION_MAX_MINUTOS,
  };
}

/** En reunión solo se conserva la conexión: ni ventana ni programa. */
export function presenciaVisible<T extends { ventana: string; proceso: string; esIde: number }>(presencia: T, enReunion: boolean): T {
  return enReunion ? { ...presencia, ventana: "", proceso: "", esIde: 0 } : presencia;
}

/** Cierra en su límite las reuniones que pasaron de REUNION_MAX_MINUTOS. */
export async function cerrarReunionesVencidas(prisma: PrismaClient, now: Date = new Date()) {
  const corte = new Date(now.getTime() - REUNION_MAX_MINUTOS * 60_000);
  return prisma.$executeRawUnsafe(
    `UPDATE aud_monitoreo_reuniones
     SET Reu_Fin = DATE_ADD(Reu_Inicio, INTERVAL ${REUNION_MAX_MINUTOS} MINUTE), Reu_Cierre = 'auto'
     WHERE Reu_Fin IS NULL AND Reu_Inicio <= ?`,
    corte
  );
}

function mapFila(r: { Reu_Cod: number | bigint; Per_Cod: number | bigint; Reu_Inicio: Date; Reu_Origen: string }) {
  return {
    Reu_Cod: Number(r.Reu_Cod),
    Per_Cod: Number(r.Per_Cod),
    Reu_Inicio: new Date(r.Reu_Inicio),
    Reu_Origen: String(r.Reu_Origen || ""),
  };
}

/** Reuniones en curso por persona. Sin lista, todas. */
export async function reunionesActivas(
  prisma: PrismaClient,
  perCods?: number[],
  now: Date = new Date()
): Promise<Map<number, ReunionActiva>> {
  await ensureReuniones(prisma);
  await cerrarReunionesVencidas(prisma, now);
  const ids = (perCods || []).filter((n) => Number.isSafeInteger(n) && n > 0);
  if (perCods && !ids.length) return new Map();
  const filtro = ids.length ? `AND Per_Cod IN (${ids.map(() => "?").join(",")})` : "";
  const rows = await prisma.$queryRawUnsafe<
    Array<{ Reu_Cod: number | bigint; Per_Cod: number | bigint; Reu_Inicio: Date; Reu_Origen: string }>
  >(
    `SELECT Reu_Cod, Per_Cod, Reu_Inicio, Reu_Origen FROM aud_monitoreo_reuniones
     WHERE Reu_Fin IS NULL ${filtro}
     ORDER BY Reu_Inicio ASC`,
    ...ids
  );
  const out = new Map<number, ReunionActiva>();
  for (const r of rows) {
    const fila = mapFila(r);
    if (!out.has(fila.Per_Cod)) out.set(fila.Per_Cod, fila);
  }
  return out;
}

export async function reunionActiva(prisma: PrismaClient, perCod: number, now: Date = new Date()) {
  return (await reunionesActivas(prisma, [perCod], now)).get(perCod) || null;
}

/** Si ya hay una reunión en curso, la devuelve sin abrir otra. */
export async function iniciarReunion(
  prisma: PrismaClient,
  perCod: number,
  origen: OrigenReunion,
  now: Date = new Date()
): Promise<ReunionActiva> {
  const actual = await reunionActiva(prisma, perCod, now);
  if (actual) return actual;
  await prisma.$executeRawUnsafe(
    `INSERT INTO aud_monitoreo_reuniones (Per_Cod, Reu_Inicio, Reu_Origen) VALUES (?, ?, ?)`,
    perCod,
    now,
    origen
  );
  return (await reunionActiva(prisma, perCod, now)) || { Reu_Cod: 0, Per_Cod: perCod, Reu_Inicio: now, Reu_Origen: origen };
}

/** Cierra toda reunión abierta de la persona. Devuelve cuántas cerró. */
export async function terminarReunion(
  prisma: PrismaClient,
  perCod: number,
  origen: OrigenReunion,
  now: Date = new Date()
): Promise<number> {
  await ensureReuniones(prisma);
  await cerrarReunionesVencidas(prisma, now);
  return prisma.$executeRawUnsafe(
    `UPDATE aud_monitoreo_reuniones SET Reu_Fin = ?, Reu_Cierre = ?
     WHERE Per_Cod = ? AND Reu_Fin IS NULL`,
    now,
    origen,
    perCod
  );
}
