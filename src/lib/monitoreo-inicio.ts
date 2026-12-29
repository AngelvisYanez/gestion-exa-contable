import type { PrismaClient } from "@prisma/client";
import { parseAvanceDescripcion } from "./avance-format";
import { getPrisma, resolveTicketDatabaseIds } from "./db";
import { ensureTicketAvances } from "./ticket-avances";
import { fechaEnZona, startOfDayZona } from "./timezone";

/** Pestaña Inicio de ExaMonitor: rendimiento, últimas acciones y avisos de una persona. */

export type AccionReciente = {
  tipo: "avance" | "avance_ticket";
  cod: number;
  db?: string;
  titulo: string;
  detalle: string;
  porcentaje: number | null;
  fecha: string;
};
export type AvisoInicio = {
  id: string;
  tipo: "asignacion" | "avance_equipo" | "atrasada" | "vence_hoy";
  cod: number;
  titulo: string;
  detalle: string;
  fecha: string | null;
};

const DIA_MS = 86_400_000;
const ABIERTA = "t.Tar_Est = 'A' AND t.Tar_Estado <> 'Finalizada'";

export function diasHasta(ahora: Date, n: number): string[] {
  return Array.from({ length: n }, (_, i) => fechaEnZona(new Date(ahora.getTime() - (n - 1 - i) * DIA_MS)));
}

/** Últimos 7 días frente a los 7 anteriores, a partir de la fecha de cada registro. */
export function resumirPeriodos(fechas: string[], ahora: Date) {
  const dias = diasHasta(ahora, 14);
  const porDia = new Map(dias.map((d) => [d, 0]));
  for (const f of fechas) if (porDia.has(f)) porDia.set(f, porDia.get(f)! + 1);
  const suma = (lista: string[]) => lista.reduce((n, d) => n + porDia.get(d)!, 0);
  return {
    hoy: porDia.get(dias[13])!,
    semana: suma(dias.slice(7)),
    semana_anterior: suma(dias.slice(0, 7)),
    dias: dias.slice(7).map((fecha) => ({ fecha, n: porDia.get(fecha)! })),
  };
}

const texto = (raw: string | null) => parseAvanceDescripcion(raw).realizado.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
const marcas = (xs: unknown[]) => xs.map(() => "?").join(",");
const iso = (d: Date | string) => new Date(d).toISOString();

type FilaAvance = { Ava_Cod: number; cod: number | bigint; titulo: string | null; Ava_Descripcion: string | null; Ava_Porcentaje: number; Ava_Fecha: Date };

/** Estos avances se guardan con NOW() de la base: se usa su antigüedad, no la hora escrita. */
async function avancesTickets(perCod: number, ahora: Date): Promise<Array<FilaAvance & { db: string }>> {
  const out: Array<FilaAvance & { db: string }> = [];
  for (const db of await resolveTicketDatabaseIds()) {
    try {
      const prisma = getPrisma(db);
      await ensureTicketAvances(prisma);
      const rows = await prisma.$queryRawUnsafe<Array<Omit<FilaAvance, "Ava_Fecha"> & { segundos: number | bigint }>>(
        `SELECT av.Ava_Cod, av.Tic_Cod AS cod, NULL AS titulo,
                CONVERT(av.Ava_Descripcion USING utf8mb4) AS Ava_Descripcion, av.Ava_Porcentaje,
                TIMESTAMPDIFF(SECOND, av.Ava_Fecha, NOW()) AS segundos
         FROM aud_ticket_avances av
         WHERE av.Ava_Est = 'A' AND av.Per_Cod = ? AND av.Ava_Fecha >= DATE_SUB(NOW(), INTERVAL 14 DAY)
         ORDER BY av.Ava_Fecha DESC LIMIT 300`,
        perCod
      );
      out.push(...rows.map(({ segundos, ...r }) => ({
        ...r, db, Ava_Fecha: new Date(ahora.getTime() - Math.max(0, Number(segundos)) * 1000),
      })));
    } catch (err) {
      console.error(`[inicio] avances de tickets ${db}:`, err instanceof Error ? err.message : err);
    }
  }
  return out;
}

export async function inicioPersona(
  prisma: PrismaClient,
  opts: { perCod: number; usuCods: number[] },
  ahora = new Date()
) {
  const { perCod } = opts;
  const usuCods = opts.usuCods.length ? opts.usuCods : [0];
  const hoy = fechaEnZona(ahora);
  const desdeDia = diasHasta(ahora, 14)[0];
  const desde = startOfDayZona(desdeDia);

  const avances = await prisma.$queryRawUnsafe<FilaAvance[]>(
    `SELECT av.Ava_Cod, av.Tar_Cod AS cod, CONVERT(t.Tar_Titulo USING utf8mb4) AS titulo,
            CONVERT(av.Ava_Descripcion USING utf8mb4) AS Ava_Descripcion, av.Ava_Porcentaje, av.Ava_Fecha
     FROM aud_tareas_avances av
     INNER JOIN aud_tareas t ON t.Tar_Cod = av.Tar_Cod AND t.Tar_Est = 'A'
     WHERE av.Ava_Est = 'A' AND av.Usu_Cod IN (${marcas(usuCods)}) AND av.Ava_Fecha >= ?
     ORDER BY av.Ava_Fecha DESC LIMIT 500`,
    ...usuCods,
    desde
  );
  const deTickets = await avancesTickets(perCod, ahora);

  // Tar_Fecha_Culminacion es una fecha de calendario: se compara como texto, sin zona horaria.
  const finalizadas = await prisma.$queryRawUnsafe<Array<{ Tar_Cod: number; titulo: string | null; fecha: string }>>(
    `SELECT DISTINCT t.Tar_Cod, CONVERT(t.Tar_Titulo USING utf8mb4) AS titulo,
            DATE_FORMAT(t.Tar_Fecha_Culminacion, '%Y-%m-%d') AS fecha
     FROM aud_tareas t
     INNER JOIN aud_tareas_asignadas a ON a.Tar_Cod = t.Tar_Cod AND a.Tas_Est = 'A' AND a.Per_Cod = ?
     WHERE t.Tar_Est = 'A' AND t.Tar_Estado = 'Finalizada' AND t.Tar_Fecha_Culminacion >= ?
     ORDER BY t.Tar_Fecha_Culminacion DESC LIMIT 300`,
    perCod,
    desdeDia
  );

  const abiertas = await prisma.$queryRawUnsafe<
    Array<{ Tar_Cod: number; titulo: string | null; fin: string | null; segundos: number | bigint | null }>
  >(
    `SELECT t.Tar_Cod, CONVERT(t.Tar_Titulo USING utf8mb4) AS titulo,
            DATE_FORMAT(t.Tar_Fecha_Fin, '%Y-%m-%d') AS fin,
            MIN(TIMESTAMPDIFF(SECOND, a.Tas_Fecha_Asignacion, NOW())) AS segundos
     FROM aud_tareas t
     INNER JOIN aud_tareas_asignadas a ON a.Tar_Cod = t.Tar_Cod AND a.Tas_Est = 'A' AND a.Per_Cod = ?
     WHERE ${ABIERTA}
     GROUP BY t.Tar_Cod, t.Tar_Titulo, t.Tar_Fecha_Fin
     LIMIT 500`,
    perCod
  );

  const ajenos = await prisma.$queryRawUnsafe<Array<FilaAvance & { autor: string | null }>>(
    `SELECT av.Ava_Cod, av.Tar_Cod AS cod, CONVERT(t.Tar_Titulo USING utf8mb4) AS titulo,
            CONVERT(av.Ava_Descripcion USING utf8mb4) AS Ava_Descripcion, av.Ava_Porcentaje, av.Ava_Fecha,
            CONVERT(TRIM(CONCAT(IFNULL(p.Prs_Ape,''), ' ', IFNULL(p.Prs_Nom,''))) USING utf8mb4) AS autor
     FROM aud_tareas_avances av
     INNER JOIN aud_tareas t ON t.Tar_Cod = av.Tar_Cod AND t.Tar_Est = 'A'
     INNER JOIN aud_tareas_asignadas a ON a.Tar_Cod = t.Tar_Cod AND a.Tas_Est = 'A' AND a.Per_Cod = ?
     LEFT JOIN usuarios u ON u.Usu_Cod = av.Usu_Cod
     LEFT JOIN persona p ON p.Prs_Cod = u.Prs_Cod
     WHERE av.Ava_Est = 'A' AND av.Usu_Cod NOT IN (${marcas(usuCods)}) AND av.Ava_Fecha >= ?
     ORDER BY av.Ava_Fecha DESC LIMIT 10`,
    perCod,
    ...usuCods,
    startOfDayZona(diasHasta(ahora, 7)[0])
  );

  const [actividad] = await prisma.$queryRawUnsafe<Array<{ hoy: unknown; semana: unknown }>>(
    `SELECT AVG(CASE WHEN Tel_Fecha_Hora >= ? THEN Tel_Porc_Actividad END) AS hoy,
            AVG(Tel_Porc_Actividad) AS semana
     FROM aud_dev_telemetria WHERE Per_Cod = ? AND Tel_Fecha_Hora >= ?`,
    startOfDayZona(hoy),
    perCod,
    startOfDayZona(diasHasta(ahora, 7)[0])
  );
  const pct = (v: unknown) => (v == null ? null : Math.round(Number(v)));

  const recientes: AccionReciente[] = [
    ...avances.map((a) => ({
      tipo: "avance" as const, cod: Number(a.cod), titulo: a.titulo || `Tarea #${a.cod}`,
      detalle: texto(a.Ava_Descripcion), porcentaje: Number(a.Ava_Porcentaje), fecha: iso(a.Ava_Fecha),
    })),
    ...deTickets.map((a) => ({
      tipo: "avance_ticket" as const, cod: Number(a.cod), db: a.db, titulo: `Ticket #${a.cod}`,
      detalle: texto(a.Ava_Descripcion), porcentaje: Number(a.Ava_Porcentaje), fecha: iso(a.Ava_Fecha),
    })),
  ].sort((a, b) => b.fecha.localeCompare(a.fecha)).slice(0, 12);

  const avisos: AvisoInicio[] = [];
  for (const t of abiertas) {
    if (!t.fin || t.fin > hoy) continue;
    const atrasada = t.fin < hoy;
    avisos.push({
      id: `${atrasada ? "atrasada" : "hoy"}:${t.Tar_Cod}:${t.fin}`,
      tipo: atrasada ? "atrasada" : "vence_hoy", cod: Number(t.Tar_Cod), titulo: t.titulo || `Tarea #${t.Tar_Cod}`,
      detalle: atrasada ? `Venció el ${t.fin}` : "Vence hoy", fecha: null,
    });
  }
  avisos.sort((a, b) => a.detalle.localeCompare(b.detalle));
  const novedades: AvisoInicio[] = [
    // La base escribe NOW() en su propia zona: se usa la antigüedad, no la hora guardada.
    ...abiertas.filter((t) => t.segundos != null && Number(t.segundos) <= 7 * 86_400).map((t) => {
      const fecha = new Date(ahora.getTime() - Math.max(0, Number(t.segundos)) * 1000).toISOString();
      return {
        id: `asignacion:${t.Tar_Cod}:${fecha.slice(0, 10)}`, tipo: "asignacion" as const, cod: Number(t.Tar_Cod),
        titulo: t.titulo || `Tarea #${t.Tar_Cod}`, detalle: "Se te asignó esta tarea", fecha,
      };
    }),
    ...ajenos.map((a) => ({
      id: `avance:${a.Ava_Cod}`, tipo: "avance_equipo" as const, cod: Number(a.cod), titulo: a.titulo || `Tarea #${a.cod}`,
      detalle: `${(a.autor || "").trim() || "Otra persona"} registró ${Number(a.Ava_Porcentaje)}%`, fecha: iso(a.Ava_Fecha),
    })),
  ].sort((a, b) => (b.fecha || "").localeCompare(a.fecha || ""));

  return {
    rendimiento: {
      avances: resumirPeriodos([...avances, ...deTickets].map((a) => fechaEnZona(a.Ava_Fecha)), ahora),
      finalizadas: resumirPeriodos(finalizadas.map((f) => f.fecha), ahora),
      abiertas: abiertas.length,
      atrasadas: avisos.filter((a) => a.tipo === "atrasada").length,
      actividad_hoy: pct(actividad?.hoy),
      actividad_semana: pct(actividad?.semana),
    },
    recientes,
    avisos: [...avisos.slice(0, 8), ...novedades.slice(0, 12)],
  };
}
