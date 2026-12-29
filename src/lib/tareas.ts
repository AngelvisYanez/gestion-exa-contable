import type { Prisma } from "@prisma/client";
import { getPrisma, sanitizeDbDis } from "./db";
import { toPublicCaptureUrl } from "./captures";
import { tasksDbDis, tasksEmpCod } from "./empresa";
import {
  buildAvanceDescripcion,
  isImagePath,
  isSafeUrl,
  parseAvanceDescripcion,
} from "./avance-format";
import { endOfDayZona, fechaEnZona, fmtFechaHoraZona, hoyFecha, startOfDayZona, toCalendarYmd } from "./timezone";
import { ensureMonitoreoSchema } from "./monitoreo-global";
import { conexionesDiarias } from "./monitoreo-conexiones";
import { reunionesActivas, type ReunionActiva } from "./monitoreo-reuniones";
import { ticketTareaKey, ticketsDeTarea, ticketsDeTareas, resolverTicketsDeTarea } from "./ticket-tarea";
import { resumenTickets, type TicketVinculoResumen } from "./tickets";
import { CATEGORIAS_PLAZO, type CategoriaPlazo } from "./plazo-tarea";
import { esStandby, estadoParaPersistir, etiquetaEstado, ESTADO_STANDBY, ETIQUETA_STANDBY } from "./standby";
import {
  ensureHorarioSchema,
  estaEnAlmuerzo,
  estaEnHorarioLaboral,
  HORARIO_DEFAULT,
  mapHorarioRow,
  monActivoSegunHorario,
  normalizeDias,
  normalizeHora,
  syncAllHorarios,
} from "./monitoreo-horario";
import { esTareaProyecto, type TareaProyecto } from "./tarea-proyectos";
import { agregarLectoresMencion, asegurarLectoresMencion, reemplazarLectoresDescripcion } from "./tarea-lectores-mencion";

const COMPLEJIDADES = new Set(["Baja", "Media", "Alta", "Muy alta"]);

export function normalizeComplejidad(v?: string | null) {
  const c = String(v || "Media").trim();
  return COMPLEJIDADES.has(c) ? c : "Media";
}

/** Por base (exa / servicios). Una bandera global hacía fallar la otra BD con 1054. */
const tareaColumns = {
  Tar_Complejidad: "VARCHAR(20) NULL DEFAULT 'Media' AFTER Tar_Prioridad",
  Tar_Proyecto: "VARCHAR(20) NULL",
} as const;
type TareaColumn = keyof typeof tareaColumns;

const tareaColumnsReady = new Set<string>();
const tareaColumnsInflight = new Map<string, Promise<boolean>>();

async function detectTareaColumn(dbKey: string, column: TareaColumn): Promise<boolean> {
  const prisma = getPrisma(dbKey);
  try {
    const cols = await prisma.$queryRawUnsafe<Array<{ Field: string }>>(
      `SHOW COLUMNS FROM aud_tareas WHERE Field = '${column}'`
    );
    if (!cols.length) {
      try {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE aud_tareas
           ADD COLUMN ${column} ${tareaColumns[column]}`
        );
      } catch {
        const again = await prisma.$queryRawUnsafe<Array<{ Field: string }>>(
          `SHOW COLUMNS FROM aud_tareas WHERE Field = '${column}'`
        );
        if (!again.length) return false;
      }
    }
    return true;
  } catch {
    // Sin cachear el fallo: la próxima petición reintenta (permisos o corte breve).
    return false;
  }
}

/** Por base (exa / servicios). El apoyo se crea con ALTER bajo demanda, igual que complejidad. */
const apoyoReadyByDb = new Map<string, boolean>();
const apoyoEnsureInflight = new Map<string, Promise<boolean>>();

async function detectApoyoColumn(dbKey: string): Promise<boolean> {
  const prisma = getPrisma(dbKey);
  try {
    const cols = await prisma.$queryRawUnsafe<Array<{ Field: string }>>(
      `SHOW COLUMNS FROM aud_tareas LIKE 'Tar_Apoyo_Per_Cod'`
    );
    if (!cols.length) {
      try {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE aud_tareas
           ADD COLUMN Tar_Apoyo_Per_Cod INT NULL DEFAULT NULL`
        );
      } catch {
        const again = await prisma.$queryRawUnsafe<Array<{ Field: string }>>(
          `SHOW COLUMNS FROM aud_tareas LIKE 'Tar_Apoyo_Per_Cod'`
        );
        if (!again.length) return false;
      }
    }
    apoyoReadyByDb.set(dbKey, true);
    return true;
  } catch {
    // Sin cachear el fallo: la próxima petición reintenta (permisos o corte breve).
    return false;
  }
}

/** Asegura la columna Tar_Apoyo_Per_Cod (desarrollador/compañero que apoyó la tarea). */
export async function ensureTareaApoyoColumn(dbDis: string): Promise<boolean> {
  const key = sanitizeDbDis(dbDis);
  const cached = apoyoReadyByDb.get(key);
  if (cached === true) return true;

  const pending = apoyoEnsureInflight.get(key);
  if (pending) return pending;

  const job = detectApoyoColumn(key).finally(() => {
    apoyoEnsureInflight.delete(key);
  });
  apoyoEnsureInflight.set(key, job);
  return job;
}

/** Per_Cod → "Apellido Nombre" de los apoyos indicados. */
async function mapApoyoNombres(
  prisma: ReturnType<typeof getPrisma>,
  perCods: Array<number | bigint | null | undefined>
) {
  const ids = Array.from(
    new Set(
      perCods
        .map((n) => Number(n || 0))
        .filter((n) => Number.isFinite(n) && n > 0)
    )
  );
  const out = new Map<number, string>();
  if (!ids.length) return out;
  const rows = await prisma.$queryRawUnsafe<Array<{ Per_Cod: number; Nombre: string | null }>>(
    `SELECT per.Per_Cod,
            CONVERT(TRIM(CONCAT(IFNULL(p.Prs_Ape,''), ' ', IFNULL(p.Prs_Nom,''))) USING utf8mb4) AS Nombre
     FROM personal per
     LEFT JOIN persona p ON p.Prs_Cod = per.Prs_Cod
     WHERE per.Per_Cod IN (${ids.map(() => "?").join(",")})`,
    ...ids
  );
  for (const r of rows) out.set(Number(r.Per_Cod), (r.Nombre || "").trim());
  return out;
}

/** Asegura columna Tar_Complejidad en aud_tareas de esta base (EXA legacy). */
export async function ensureTareaComplejidadColumn(dbDis: string): Promise<boolean> {
  return ensureTareaColumn(dbDis, "Tar_Complejidad");
}

async function ensureTareaColumn(dbDis: string, column: TareaColumn): Promise<boolean> {
  const dbKey = sanitizeDbDis(dbDis);
  const key = `${dbKey}:${column}`;
  if (tareaColumnsReady.has(key)) return true;

  const pending = tareaColumnsInflight.get(key);
  if (pending) return pending;

  const job = detectTareaColumn(dbKey, column)
    .then((ready) => {
      if (ready) tareaColumnsReady.add(key);
      return ready;
    })
    .finally(() => tareaColumnsInflight.delete(key));
  tareaColumnsInflight.set(key, job);
  return job;
}

function mapAdjunto(ruta: string) {
  return {
    ruta,
    url: toPublicCaptureUrl(ruta),
    nombre: ruta.split("/").pop() || ruta,
    esImagen: isImagePath(ruta),
  };
}

/** Une texto libre + rutas de evidencia (mismo formato que avances). */
export function buildTareaDescripcion(texto: string, adjuntos: string[] = []) {
  return buildAvanceDescripcion({ realizado: texto, adjuntos });
}

export function parseTareaDescripcion(raw: string | null | undefined) {
  const p = parseAvanceDescripcion(raw);
  return {
    texto: p.realizado,
    adjuntos: p.adjuntos.map(mapAdjunto),
  };
}

function ymdCalendario(v: Date | string): string {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const y = v.getUTCFullYear();
    const m = String(v.getUTCMonth() + 1).padStart(2, "0");
    const d = String(v.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const s = String(v || "");
  const m = s.match(/\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : s.slice(0, 10);
}

function startOfDay(fecha: string) {
  return startOfDayZona(fecha);
}
function endOfDay(fecha: string) {
  return endOfDayZona(fecha);
}

export async function getTareasDateBounds(dbDis: string, empCod?: number) {
  const prisma = getPrisma(dbDis);
  const emp = empCod && empCod > 0 ? empCod : tasksEmpCod();
  const rows = await prisma.$queryRawUnsafe<
    Array<{ min_fecha: Date | string | null; max_fecha: Date | string | null }>
  >(
    `SELECT
       DATE_FORMAT(MIN(t.Tar_Fecha_Inicio), '%Y-%m-%d') AS min_fecha,
       DATE_FORMAT(MAX(COALESCE(t.Tar_Fecha_Culminacion, t.Tar_Fecha_Fin, t.Tar_Fecha_Inicio)), '%Y-%m-%d') AS max_fecha
     FROM aud_tareas t
     WHERE t.Tar_Est = 'A' AND t.Emp_Cod = ?`,
    emp
  );
  const hoy = hoyFecha();
  const minParsed = toCalendarYmd(rows[0]?.min_fecha) || hoy;
  const maxParsed = toCalendarYmd(rows[0]?.max_fecha) || hoy;
  const max = maxParsed > hoy ? maxParsed : hoy;
  const min = minParsed > max ? max : minParsed;
  return { min, max };
}

/**
 * Afiliación de las tareas a tickets ("Convertir a tarea"): rellena
 * `Tickets_Vinculados` con el ticket, su base y su estado actual.
 */
async function attachTicketsVinculados(
  tareas: Array<{ Tar_Cod: number; Tickets_Vinculados: TicketVinculoResumen[] }>
): Promise<void> {
  if (!tareas.length) return;
  const links = await ticketsDeTareas(tareas.map((t) => t.Tar_Cod));
  if (!links.length) return;
  const resumenes = await resumenTickets(links);
  const byTar = new Map<number, TicketVinculoResumen[]>();
  for (const l of links) {
    const resumen =
      resumenes.get(ticketTareaKey(l.Tic_Cod, l.Tic_Db)) ??
      ({
        Tic_Cod: l.Tic_Cod,
        Tic_Db: sanitizeDbDis(l.Tic_Db || tasksDbDis()),
        Titulo: null,
        Estado: null,
      } satisfies TicketVinculoResumen);
    const list = byTar.get(l.Tar_Cod) || [];
    list.push(resumen);
    byTar.set(l.Tar_Cod, list);
  }
  for (const t of tareas) {
    const list = byTar.get(t.Tar_Cod);
    if (list?.length) t.Tickets_Vinculados = list;
  }
}

export async function listTareas(dbDis: string, opts: {
  empCod?: number;
  perCod?: number;
  usuCreador?: number;
  estado?: string;
  q?: string;
  desde?: string;
  hasta?: string;
  plazo?: string;
  /** Clave de TAREA_PROYECTOS, "sin" (sin proyecto) o "todos". */
  proyecto?: string;
  sinLimite?: boolean;
  periodoDashboard?: { desde: string; corte: string; hoy: string };
}) {
  const hasComplejidad = await ensureTareaComplejidadColumn(dbDis);
  const hasApoyo = await ensureTareaApoyoColumn(dbDis);
  const hasProyecto = await ensureTareaColumn(dbDis, "Tar_Proyecto");
  const prisma = getPrisma(dbDis);

  // Raw SQL: Prisma falla con Bytes/charset raros en TEXT de EXA
  const params: Array<string | number | Date> = [];
  const where: string[] = ["t.Tar_Est = 'A'"];

  if (opts.empCod && opts.empCod > 0) {
    where.push("t.Emp_Cod = ?");
    params.push(opts.empCod);
  }
  if (opts.usuCreador && opts.usuCreador > 0) {
    where.push("t.Usu_Creador = ?");
    params.push(opts.usuCreador);
  }
  if (opts.estado && opts.estado !== "todos") {
    if (esStandby(opts.estado)) {
      where.push("t.Tar_Estado IN (?, ?)");
      params.push(ESTADO_STANDBY, ETIQUETA_STANDBY);
    } else {
      where.push("t.Tar_Estado = ?");
      params.push(opts.estado);
    }
  }
  if (opts.q) {
    where.push("(t.Tar_Titulo LIKE ? OR CONVERT(t.Tar_Descripcion USING utf8mb4) LIKE ?)");
    const like = `%${opts.q}%`;
    params.push(like, like);
  }
  if (opts.perCod && opts.perCod > 0) {
    where.push(
      "EXISTS (SELECT 1 FROM aud_tareas_asignadas a WHERE a.Tar_Cod = t.Tar_Cod AND a.Tas_Est = 'A' AND a.Per_Cod = ?)"
    );
    params.push(opts.perCod);
  }
  if (opts.proyecto === "sin") {
    if (hasProyecto) where.push("(t.Tar_Proyecto IS NULL OR t.Tar_Proyecto = '')");
  } else if (esTareaProyecto(opts.proyecto)) {
    if (hasProyecto) {
      where.push("t.Tar_Proyecto = ?");
      params.push(opts.proyecto);
    } else {
      where.push("1 = 0");
    }
  }
  // Filtro por plazo (duración inicio -> fin): mismo criterio que plazoDesdeFechas()
  if (opts.plazo === "Standby") {
    // Standby: la tarea esta en pausa (espera feedback) y no tiene fecha de fin.
    where.push(`t.Tar_Estado IN ('${ESTADO_STANDBY}', '${ETIQUETA_STANDBY}')`);
  } else if (
    opts.plazo &&
    opts.plazo !== "todos" &&
    CATEGORIAS_PLAZO.includes(opts.plazo as CategoriaPlazo)
  ) {
    const diff = "DATEDIFF(DATE(t.Tar_Fecha_Fin), DATE(t.Tar_Fecha_Inicio))";
    const conFechas = "t.Tar_Fecha_Inicio IS NOT NULL AND t.Tar_Fecha_Fin IS NOT NULL";
    if (opts.plazo === "Sin fechas") {
      // Sin fechas = nunca planificada. Las tareas en standby se filtran aparte.
      where.push(
        `NOT (t.Tar_Fecha_Inicio IS NOT NULL AND t.Tar_Fecha_Fin IS NOT NULL) AND t.Tar_Estado NOT IN ('${ESTADO_STANDBY}', '${ETIQUETA_STANDBY}')`
      );
    } else if (opts.plazo === "Diaria") {
      where.push(`(${conFechas} AND t.Tar_Estado NOT IN ('${ESTADO_STANDBY}', '${ETIQUETA_STANDBY}') AND ${diff} <= 0)`);
    } else if (opts.plazo === "Semanal") {
      where.push(`(${conFechas} AND t.Tar_Estado NOT IN ('${ESTADO_STANDBY}', '${ETIQUETA_STANDBY}') AND ${diff} BETWEEN 1 AND 6)`);
    } else if (opts.plazo === "Mensual") {
      where.push(`(${conFechas} AND t.Tar_Estado NOT IN ('${ESTADO_STANDBY}', '${ETIQUETA_STANDBY}') AND ${diff} > 6)`);
    }
  }
  const periodo = opts.periodoDashboard;
  const antesDelCorte = periodo ? "AND av.Ava_Fecha <= ?" : "";
  const corteDt = periodo ? endOfDayZona(periodo.corte) : null;
  const selectParams = corteDt ? [corteDt, corteDt, corteDt] : [];
  if (periodo && corteDt) {
    const { desde, corte, hoy } = periodo;
    where.push(`(
      t.Tar_Fecha_Culminacion BETWEEN ? AND ?
      OR EXISTS (
        SELECT 1 FROM aud_tareas_avances av
        WHERE av.Tar_Cod = t.Tar_Cod AND av.Ava_Est = 'A' AND av.Ava_Fecha BETWEEN ? AND ?
      )
      OR (
        (t.Tar_Fecha_Culminacion IS NULL OR t.Tar_Fecha_Culminacion >= ?)
        AND (
          t.Tar_Fecha_Inicio <= ?
          OR (t.Tar_Fecha_Inicio IS NULL AND (
            ? = ? OR EXISTS (
              SELECT 1 FROM aud_tareas_avances av
              WHERE av.Tar_Cod = t.Tar_Cod AND av.Ava_Est = 'A' AND av.Ava_Fecha <= ?
            )
          ))
        )
      )
    )`);
    params.push(desde, corte, startOfDayZona(desde), corteDt, desde, corte, corte, hoy, corteDt);
  }
  // Operativa en rango para el listado de tareas.
  if (!periodo && opts.desde && /^\d{4}-\d{2}-\d{2}$/.test(opts.desde)) {
    where.push(
      "(t.Tar_Fecha_Fin IS NULL OR DATE(t.Tar_Fecha_Fin) >= ? OR (t.Tar_Fecha_Culminacion IS NOT NULL AND DATE(t.Tar_Fecha_Culminacion) >= ?))"
    );
    params.push(opts.desde, opts.desde);
  }
  if (!periodo && opts.hasta && /^\d{4}-\d{2}-\d{2}$/.test(opts.hasta)) {
    where.push("(t.Tar_Fecha_Inicio IS NULL OR DATE(t.Tar_Fecha_Inicio) <= ?)");
    params.push(opts.hasta);
  }

  type Row = {
    Tar_Cod: number;
    Tar_Titulo: string | null;
    Tar_Prioridad: string | null;
    Tar_Complejidad: string | null;
    Tar_Proyecto: string | null;
    Tar_Estado: string | null;
    Tar_Fecha_Inicio: Date | string | null;
    Tar_Fecha_Fin: Date | string | null;
    Tar_Fecha_Culminacion: Date | string | null;
    Usu_Creador: number | null;
    Tar_Apoyo_Per_Cod: number | bigint | null;
    Emp_Cod: number | null;
    Ava_Porcentaje: number | null;
    Tar_Descripcion: string | null;
    Ava_Ultima_Fecha: Date | string | null;
    Ava_Total: bigint | number | null;
  };

  const proyectoSelect = hasProyecto
    ? "CONVERT(t.Tar_Proyecto USING utf8mb4) AS Tar_Proyecto,"
    : "NULL AS Tar_Proyecto,";
  const complejidadSelect = hasComplejidad
    ? `CONVERT(t.Tar_Complejidad USING utf8mb4) AS Tar_Complejidad,`
    : `'Media' AS Tar_Complejidad,`;
  const apoyoSelect = hasApoyo ? `t.Tar_Apoyo_Per_Cod,` : `NULL AS Tar_Apoyo_Per_Cod,`;

  const sql = `
    SELECT
      t.Tar_Cod,
      CONVERT(t.Tar_Titulo USING utf8mb4) AS Tar_Titulo,
      CONVERT(t.Tar_Descripcion USING utf8mb4) AS Tar_Descripcion,
      CONVERT(t.Tar_Prioridad USING utf8mb4) AS Tar_Prioridad,
      ${complejidadSelect}
      ${proyectoSelect}
      ${apoyoSelect}
      CONVERT(t.Tar_Estado USING utf8mb4) AS Tar_Estado,
      t.Tar_Fecha_Inicio,
      t.Tar_Fecha_Fin,
      t.Tar_Fecha_Culminacion,
      t.Usu_Creador,
      t.Emp_Cod,
      (
        SELECT av.Ava_Porcentaje
        FROM aud_tareas_avances av
        WHERE av.Tar_Cod = t.Tar_Cod AND av.Ava_Est = 'A' ${antesDelCorte}
        ORDER BY av.Ava_Fecha DESC, av.Ava_Cod DESC
        LIMIT 1
      ) AS Ava_Porcentaje,
      (
        SELECT MAX(av.Ava_Fecha)
        FROM aud_tareas_avances av
        WHERE av.Tar_Cod = t.Tar_Cod AND av.Ava_Est = 'A' ${antesDelCorte}
      ) AS Ava_Ultima_Fecha,
      (
        SELECT COUNT(*)
        FROM aud_tareas_avances av
        WHERE av.Tar_Cod = t.Tar_Cod AND av.Ava_Est = 'A' ${antesDelCorte}
      ) AS Ava_Total
    FROM aud_tareas t
    WHERE ${where.join(" AND ")}
    ORDER BY COALESCE(t.Tar_Fecha_Culminacion, t.Tar_Fecha_Inicio) DESC, t.Tar_Cod DESC
    ${opts.sinLimite ? "" : "LIMIT 300"}
  `;

  const rows = await prisma.$queryRawUnsafe<Row[]>(sql, ...selectParams, ...params);

  const tarCodes = rows.map((r) => r.Tar_Cod);
  type AsigRow = { Tar_Cod: number; Per_Cod: number; Tas_Cod: number; Nombre: string | null };
  let asignaciones: AsigRow[] = [];
  if (tarCodes.length) {
    asignaciones = await prisma.$queryRawUnsafe<AsigRow[]>(
      `SELECT a.Tar_Cod, a.Per_Cod, a.Tas_Cod,
              CONVERT(CONCAT(IFNULL(p.Prs_Ape,''), ' ', IFNULL(p.Prs_Nom,'')) USING utf8mb4) AS Nombre
       FROM aud_tareas_asignadas a
       LEFT JOIN personal per ON per.Per_Cod = a.Per_Cod
       LEFT JOIN persona p ON p.Prs_Cod = per.Prs_Cod
       WHERE a.Tas_Est = 'A' AND a.Tar_Cod IN (${tarCodes.map(() => "?").join(",")})`,
      ...tarCodes
    );
  }

  const byTar = new Map<number, AsigRow[]>();
  for (const a of asignaciones) {
    const list = byTar.get(a.Tar_Cod) || [];
    list.push(a);
    byTar.set(a.Tar_Cod, list);
  }

  const apoyos = hasApoyo
    ? await mapApoyoNombres(
        prisma,
        rows.map((r) => r.Tar_Apoyo_Per_Cod)
      )
    : new Map<number, string>();

  const list = rows.map((t) => {
    const asigs = byTar.get(t.Tar_Cod) || [];
    const parsed = parseTareaDescripcion(t.Tar_Descripcion);
    const apoyoPerCod = t.Tar_Apoyo_Per_Cod != null ? Number(t.Tar_Apoyo_Per_Cod) : null;
    return {
      Tar_Cod: Number(t.Tar_Cod),
      Tar_Titulo: t.Tar_Titulo || "",
      Tar_Descripcion: parsed.texto || (t.Tar_Descripcion ? String(t.Tar_Descripcion) : null),
      Tar_Prioridad: t.Tar_Prioridad || "Media",
      Tar_Complejidad: normalizeComplejidad(t.Tar_Complejidad),
      Tar_Proyecto: esTareaProyecto(t.Tar_Proyecto) ? t.Tar_Proyecto : null,
      Tar_Estado: etiquetaEstado(t.Tar_Estado),
      Tar_Fecha_Inicio: t.Tar_Fecha_Inicio,
      Tar_Fecha_Fin: t.Tar_Fecha_Fin,
      Tar_Fecha_Culminacion: t.Tar_Fecha_Culminacion,
      Usu_Creador: t.Usu_Creador != null ? Number(t.Usu_Creador) : null,
      Tar_Apoyo_Per_Cod: apoyoPerCod,
      Apoyo: (apoyoPerCod != null ? apoyos.get(apoyoPerCod) : null) || null,
      Emp_Cod: t.Emp_Cod ? Number(t.Emp_Cod) : 0,
      Ava_Porcentaje: t.Ava_Porcentaje != null ? Number(t.Ava_Porcentaje) : 0,
      Ava_Ultima_Fecha: t.Ava_Ultima_Fecha,
      Ava_Total: Number(t.Ava_Total || 0),
      Evidencias_Count: parsed.adjuntos.length,
      /** Tickets de los que esta tarea deriva ("Convertir a tarea"). */
      Tickets_Vinculados: [] as TicketVinculoResumen[],
      Asignados: asigs.map((a) => ({
        Per_Cod: Number(a.Per_Cod),
        Nombre: (a.Nombre || "").trim() || "Sin nombre en ficha",
        Tas_Cod: Number(a.Tas_Cod),
      })),
    };
  });
  if (!periodo) await attachTicketsVinculados(list);
  return list;
}
export async function kpisTareas(
  dbDis: string,
  empCod?: number,
  rango?: { desde?: string; hasta?: string; perCod?: number; usuCreador?: number }
) {
  const rows = await listTareas(dbDis, {
    empCod,
    desde: rango?.desde,
    hasta: rango?.hasta,
    perCod: rango?.perCod,
    usuCreador: rango?.usuCreador,
    sinLimite: true,
  });
  return resumirTareas(rows);
}

export function resumirTareas(
  rows: Pick<Awaited<ReturnType<typeof listTareas>>[number], "Ava_Porcentaje" | "Tar_Estado" | "Tar_Fecha_Fin">[],
  corte = hoyFecha()
) {
  let completadas = 0;
  let proceso = 0;
  let pendientes = 0;
  let atrasadas = 0;
  let sumaPct = 0;

  for (const t of rows) {
    const pct = t.Ava_Porcentaje || 0;
    sumaPct += pct;
    if (t.Tar_Estado === "Finalizada" || pct >= 100) completadas++;
    else if (pct > 0 || t.Tar_Estado === "En Proceso") proceso++;
    else pendientes++;

    const fin = toCalendarYmd(t.Tar_Fecha_Fin);
    if (t.Tar_Estado !== "Finalizada" && pct < 100 && fin && fin < corte) atrasadas++;
  }

  const total = rows.length;
  return {
    total,
    completadas,
    proceso,
    pendientes,
    atrasadas,
    avance_promedio: total ? Math.round(sumaPct / total) : 0,
    tasa_cumplimiento: total ? Math.round((completadas / total) * 1000) / 10 : 0,
  };
}

/** Permisos de una tarea activa, calculados sobre la base solicitada. */
export async function getTareaAccess(dbDis: string, tarCod: number, usuCod: number, perCod = 0) {
  const prisma = getPrisma(dbDis);
  const [row] = await prisma.$queryRawUnsafe<Array<{
    Usu_Creador: number | null;
    assignedToUser: number | bigint;
    assigneeCount: number | bigint;
  }>>(
    `SELECT t.Usu_Creador,
            (SELECT COUNT(*) FROM aud_tareas_asignadas a
             WHERE a.Tar_Cod = t.Tar_Cod AND a.Tas_Est = 'A' AND a.Per_Cod = ?) AS assignedToUser,
            (SELECT COUNT(*) FROM aud_tareas_asignadas a
             WHERE a.Tar_Cod = t.Tar_Cod AND a.Tas_Est = 'A') AS assigneeCount
     FROM aud_tareas t
     WHERE t.Tar_Cod = ? AND t.Emp_Cod = ? AND t.Tar_Est = 'A' LIMIT 1`,
    perCod,
    tarCod,
    tasksEmpCod()
  );
  if (!row) return null;
  return {
    isCreator: usuCod > 0 && Number(row.Usu_Creador) === usuCod,
    isAssigned: perCod > 0 && Number(row.assignedToUser) > 0,
    hasAssignees: Number(row.assigneeCount) > 0,
  };
}

export class AsignacionInvalidaError extends Error {
  constructor(message = "Solo se puede asignar a miembros del equipo autorizado") {
    super(message);
    this.name = "AsignacionInvalidaError";
  }
}

export async function createTarea(
  dbDis: string,
  data: {
    titulo: string;
    descripcion?: string;
    prioridad?: string;
    complejidad?: string;
    proyecto?: TareaProyecto;
    fechaInicio?: string;
    fechaFin?: string | null;
    estado?: string;
    empCod?: number;
    usuCreador?: number;
    perCodAsignar?: number;
    adjuntos?: string[];
    prepararAdjuntos?: (tarCod: number) => { descripcion: string; adjuntos: string[] };
    lectoresMencion?: number[];
  }
) {
  const hasComplejidad = await ensureTareaComplejidadColumn(dbDis);
  const prisma = getPrisma(dbDis);
  const empCod = data.empCod && data.empCod > 0 ? data.empCod : tasksEmpCod();
  const titulo = data.titulo.slice(0, 255);
  const complejidad = normalizeComplejidad(data.complejidad);
  const proyecto = data.proyecto ?? null;
  if (proyecto && !(await ensureTareaColumn(dbDis, "Tar_Proyecto"))) {
    throw new Error("No se pudo habilitar el campo Proyecto en la base de datos.");
  }
  const adjuntos = (data.adjuntos || [])
    .map((r) => String(r || "").trim())
    .filter((r) => r.startsWith("gestion/adjuntos/monitoreo/evidencias/"));
  const descripcionRaw = data.descripcion?.trim() ? data.descripcion.trim() : "";
  let descripcion = buildTareaDescripcion(descripcionRaw, adjuntos) || null;
  const prioridad = data.prioridad || "Media";
  const fechaInicio = data.fechaInicio ? new Date(data.fechaInicio) : new Date();
  const estado = estadoParaPersistir(data.estado || "Pendiente");
  const fechaFin = esStandby(estado) ? null : data.fechaFin ? new Date(data.fechaFin) : null;
  // BD EXA: Usu_Creador NOT NULL en la practica (schema Prisma lo marca opcional)
  const usuCreador = data.usuCreador && data.usuCreador > 0 ? data.usuCreador : 0;

  if (data.perCodAsignar && data.perCodAsignar > 0) {
    const ok = await isAsignableTeamMember(dbDis, data.perCodAsignar);
    if (!ok) throw new AsignacionInvalidaError();
  }
  if (data.lectoresMencion?.length) await asegurarLectoresMencion(dbDis);

  // LAST_INSERT_ID() pertenece a la conexion MySQL: insertar y leerlo en la misma transaccion.
  // Raw SQL evita fallos de Prisma create con el charset latin1 legado de EXA.
  const { tarCod, estadoFinal } = await prisma.$transaction(async (tx) => {
    if (hasComplejidad) {
      await tx.$executeRawUnsafe(
        `INSERT INTO aud_tareas
          (Tar_Titulo, Tar_Descripcion, Tar_Prioridad, Tar_Complejidad, Tar_Fecha_Inicio, Tar_Fecha_Fin, Tar_Estado, Emp_Cod, Usu_Creador, Tar_Est)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'A')`,
        titulo,
        descripcion,
        prioridad,
        complejidad,
        fechaInicio,
        fechaFin,
        estado,
        empCod,
        usuCreador
      );
    } else {
      await tx.$executeRawUnsafe(
        `INSERT INTO aud_tareas
          (Tar_Titulo, Tar_Descripcion, Tar_Prioridad, Tar_Fecha_Inicio, Tar_Fecha_Fin, Tar_Estado, Emp_Cod, Usu_Creador, Tar_Est)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'A')`,
        titulo,
        descripcion,
        prioridad,
        fechaInicio,
        fechaFin,
        estado,
        empCod,
        usuCreador
      );
    }

    const inserted = await tx.$queryRawUnsafe<Array<{ id: bigint | number }>>(
      `SELECT LAST_INSERT_ID() AS id`
    );
    const tarCod = Number(inserted?.[0]?.id || 0);
    if (!tarCod) throw new Error("No se pudo obtener Tar_Cod de la tarea creada");

    if (data.prepararAdjuntos) {
      const preparados = data.prepararAdjuntos(tarCod);
      descripcion = buildTareaDescripcion(preparados.descripcion, [...new Set([...adjuntos, ...preparados.adjuntos])]) || null;
      await tx.$executeRawUnsafe("UPDATE aud_tareas SET Tar_Descripcion = ? WHERE Tar_Cod = ?", descripcion, tarCod);
    }
    if (data.lectoresMencion?.length) await agregarLectoresMencion(tx, tarCod, data.lectoresMencion);

    if (proyecto) {
      await tx.$executeRawUnsafe(
        `UPDATE aud_tareas SET Tar_Proyecto = ? WHERE Tar_Cod = ?`,
        proyecto,
        tarCod
      );
    }

    let estadoFinal = estado;
    if (data.perCodAsignar && data.perCodAsignar > 0) {
      await tx.$executeRawUnsafe(
        `INSERT INTO aud_tareas_asignadas (Tar_Cod, Per_Cod, Tas_Fecha_Asignacion, Tas_Est)
         VALUES (?, ?, NOW(), 'A')`,
        tarCod,
        data.perCodAsignar
      );
      if (!esStandby(estado)) {
        await tx.$executeRawUnsafe(
          `UPDATE aud_tareas SET Tar_Estado = 'Asignado' WHERE Tar_Cod = ? AND Tar_Est = 'A'`,
          tarCod
        );
        estadoFinal = "Asignado";
      }
    } else if (estado === "Asignado") {
      await tx.$executeRawUnsafe(
        `UPDATE aud_tareas SET Tar_Estado = 'Pendiente' WHERE Tar_Cod = ? AND Tar_Est = 'A'`,
        tarCod
      );
      estadoFinal = "Pendiente";
    }

    return { tarCod, estadoFinal };
  });

  return {
    Tar_Cod: tarCod,
    Tar_Titulo: titulo,
    Tar_Descripcion: parseTareaDescripcion(descripcion).texto || descripcion,
    Tar_Prioridad: prioridad,
    Tar_Complejidad: complejidad,
    Tar_Proyecto: proyecto,
    Tar_Fecha_Inicio: fechaInicio,
    Tar_Fecha_Fin: fechaFin,
    Tar_Estado: etiquetaEstado(estadoFinal),
    Emp_Cod: empCod,
    Usu_Creador: usuCreador,
    Tar_Est: "A",
  };
}

/**
 * Reemplaza los asignados activos de una tarea.
 * - perCods vacío: desasigna y, si estaba Asignado, pasa a Pendiente.
 * - con personas: marca Asignado si estaba Pendiente.
 */
export async function setTareaAsignados(dbDis: string, tarCod: number, perCods: number[]) {
  const prisma = getPrisma(dbDis);
  const unique = Array.from(
    new Set(perCods.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0))
  );

  for (const perCod of unique) {
    const ok = await isAsignableTeamMember(dbDis, perCod);
    if (!ok) throw new AsignacionInvalidaError();
  }

  const [exists] = await prisma.$queryRawUnsafe<Array<{ Tar_Cod: number; Tar_Estado: string | null }>>(
    `SELECT Tar_Cod, CONVERT(Tar_Estado USING utf8mb4) AS Tar_Estado
     FROM aud_tareas WHERE Tar_Cod = ? AND Tar_Est = 'A' LIMIT 1`,
    tarCod
  );
  if (!exists) throw new Error("Tarea no encontrada");

  await prisma.$executeRawUnsafe(
    `UPDATE aud_tareas_asignadas SET Tas_Est = 'I' WHERE Tar_Cod = ? AND Tas_Est = 'A'`,
    tarCod
  );

  for (const perCod of unique) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO aud_tareas_asignadas (Tar_Cod, Per_Cod, Tas_Fecha_Asignacion, Tas_Est)
       VALUES (?, ?, NOW(), 'A')`,
      tarCod,
      perCod
    );
  }

  const estadoActual = String(exists.Tar_Estado || "Pendiente");
  let estadoFinal = estadoActual;
  if (unique.length > 0 && (estadoActual === "Pendiente" || estadoActual === "Asignado")) {
    await prisma.$executeRawUnsafe(
      `UPDATE aud_tareas SET Tar_Estado = 'Asignado' WHERE Tar_Cod = ? AND Tar_Est = 'A'`,
      tarCod
    );
    estadoFinal = "Asignado";
  } else if (unique.length === 0 && estadoActual === "Asignado") {
    await prisma.$executeRawUnsafe(
      `UPDATE aud_tareas SET Tar_Estado = 'Pendiente' WHERE Tar_Cod = ? AND Tar_Est = 'A'`,
      tarCod
    );
    estadoFinal = "Pendiente";
  }

  return { Tar_Cod: tarCod, Tar_Estado: etiquetaEstado(estadoFinal), Per_Cods: unique };
}

/** Adjunta evidencias a la descripción de una tarea ya creada. */
export async function attachEvidenciasTarea(dbDis: string, tarCod: number, rutas: string[]) {
  const prisma = getPrisma(dbDis);
  const adjPrefix = `gestion/adjuntos/monitoreo/evidencias/`;
  const nuevos = rutas
    .map((r) => String(r || "").trim())
    .filter((r) => r.startsWith(adjPrefix) && r.includes(`tar_${tarCod}_`));
  if (!nuevos.length) return { ok: true, adjuntos: [] as string[] };

  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRawUnsafe<Array<{ Tar_Descripcion: string | null }>>(
      `SELECT CONVERT(Tar_Descripcion USING utf8mb4) AS Tar_Descripcion
       FROM aud_tareas WHERE Tar_Cod = ? AND Tar_Est = 'A' FOR UPDATE`,
      tarCod
    );
    if (!row) throw new Error("Tarea no encontrada");
    const parsed = parseAvanceDescripcion(row.Tar_Descripcion);
    const adjuntos = [...new Set([...parsed.adjuntos, ...nuevos])];
    await tx.$executeRawUnsafe(
      `UPDATE aud_tareas SET Tar_Descripcion = ? WHERE Tar_Cod = ? AND Tar_Est = 'A'`,
      buildTareaDescripcion(parsed.realizado, adjuntos),
      tarCod
    );
    return { ok: true, adjuntos };
  });
}

export async function updateTarea(
  dbDis: string,
  tarCod: number,
  data: Partial<{
    titulo: string;
    descripcion: string;
    prioridad: string;
    complejidad: string;
    proyecto: TareaProyecto | null;
    fechaInicio: string;
    fechaFin: string | null;
    estado: string;
    /** Per_Cod del apoyo en la tarea (null lo limpia). */
    apoyoPerCod?: number | null;
    /** Si se envía, reemplaza las evidencias de la descripción (lista completa de rutas). */
    adjuntos: string[];
  }>,
  opciones: { descripcionAnterior?: string | null; lectoresMencion?: number[] } = {}
) {
  const hasComplejidad = await ensureTareaComplejidadColumn(dbDis);
  const hasApoyo = await ensureTareaApoyoColumn(dbDis);
  const prisma = getPrisma(dbDis);

  const patch = Object.fromEntries(
    Object.entries(data).filter(([, v]) => v !== undefined)
  ) as typeof data;
  if (patch.estado != null) patch.estado = estadoParaPersistir(patch.estado);

  // Solo estado → SQL corto
  if (patch.estado != null && Object.keys(patch).length === 1) {
    if (patch.estado === "Finalizada") {
      await prisma.$executeRawUnsafe(
        `UPDATE aud_tareas
         SET Tar_Estado = ?, Tar_Fecha_Culminacion = ?
         WHERE Tar_Cod = ? AND Tar_Est = 'A'`,
        patch.estado,
        hoyFecha(),
        tarCod
      );
      // Tarea finalizada al 100%: resuelve el ticket vinculado, si lo hay.
      await resolverTicketsDeTarea(tarCod);
    } else if (patch.estado === ESTADO_STANDBY) {
      // Standby: la tarea queda en pausa y sin fecha de fin (invariante).
      await prisma.$executeRawUnsafe(
        `UPDATE aud_tareas
         SET Tar_Estado = ?, Tar_Fecha_Fin = NULL, Tar_Fecha_Culminacion = NULL
         WHERE Tar_Cod = ? AND Tar_Est = 'A'`,
        patch.estado,
        tarCod
      );
    } else {
      await prisma.$executeRawUnsafe(
        `UPDATE aud_tareas
         SET Tar_Estado = ?, Tar_Fecha_Culminacion = NULL
         WHERE Tar_Cod = ? AND Tar_Est = 'A'`,
        patch.estado,
        tarCod
      );
    }
    return { Tar_Cod: tarCod, Tar_Estado: etiquetaEstado(patch.estado) };
  }

  const [current] = await prisma.$queryRawUnsafe<
    Array<{ Tar_Descripcion: string | null; Tar_Estado: string | null }>
  >(
    `SELECT CONVERT(Tar_Descripcion USING utf8mb4) AS Tar_Descripcion,
            CONVERT(Tar_Estado USING utf8mb4) AS Tar_Estado
     FROM aud_tareas WHERE Tar_Cod = ? AND Tar_Est = 'A' LIMIT 1`,
    tarCod
  );
  if (!current) throw new Error("Tarea no encontrada");

  const existing = parseAvanceDescripcion(current.Tar_Descripcion);
  let nextDescripcion: string | null | undefined;

  if (patch.descripcion != null || patch.adjuntos != null) {
    const texto =
      patch.descripcion != null ? String(patch.descripcion).trim() : existing.realizado;
    const adjPrefix = `gestion/adjuntos/monitoreo/evidencias/`;
    const adjuntos =
      patch.adjuntos != null
        ? patch.adjuntos
            .map((r) => String(r || "").trim())
            .filter((r) => r.startsWith(adjPrefix))
        : existing.adjuntos;
    nextDescripcion = buildTareaDescripcion(texto, adjuntos) || null;
  }

  const sets: string[] = [];
  const params: Array<string | number | Date | null> = [];

  if (patch.titulo != null) {
    sets.push("Tar_Titulo = ?");
    params.push(String(patch.titulo).slice(0, 255));
  }
  if (nextDescripcion !== undefined) {
    sets.push("Tar_Descripcion = ?");
    params.push(nextDescripcion);
  }
  if (patch.prioridad != null) {
    sets.push("Tar_Prioridad = ?");
    params.push(String(patch.prioridad));
  }
  if (patch.complejidad != null && hasComplejidad) {
    sets.push("Tar_Complejidad = ?");
    params.push(normalizeComplejidad(patch.complejidad));
  }
  if (patch.proyecto !== undefined) {
    if (!(await ensureTareaColumn(dbDis, "Tar_Proyecto"))) {
      throw new Error("No se pudo habilitar el campo Proyecto en la base de datos.");
    }
    sets.push("Tar_Proyecto = ?");
    params.push(patch.proyecto);
  }
  if (patch.apoyoPerCod !== undefined && hasApoyo) {
    sets.push("Tar_Apoyo_Per_Cod = ?");
    params.push(patch.apoyoPerCod && patch.apoyoPerCod > 0 ? patch.apoyoPerCod : null);
  }
  if (patch.fechaInicio != null) {
    sets.push("Tar_Fecha_Inicio = ?");
    params.push(new Date(patch.fechaInicio));
  }
  if (patch.estado === ESTADO_STANDBY) {
    // Una pausa siempre elimina la fecha, aunque el formulario envie una.
    sets.push("Tar_Fecha_Fin = NULL");
  } else if (patch.fechaFin !== undefined) {
    sets.push("Tar_Fecha_Fin = ?");
    params.push(patch.fechaFin ? new Date(patch.fechaFin) : null);
  }
  if (patch.estado != null) {
    sets.push("Tar_Estado = ?");
    params.push(patch.estado);
    if (patch.estado === "Finalizada") {
      sets.push("Tar_Fecha_Culminacion = ?");
      params.push(hoyFecha());
    } else {
      sets.push("Tar_Fecha_Culminacion = NULL");
    }
  } else if (patch.fechaFin && esStandby(current.Tar_Estado)) {
    // Al fijar un plazo la tarea reanuda su trabajo: sale de standby.
    sets.push("Tar_Estado = 'En Proceso'");
  }

  if (!sets.length) {
    return { Tar_Cod: tarCod };
  }

  params.push(tarCod);
  const sql = `UPDATE aud_tareas SET ${sets.join(", ")} WHERE Tar_Cod = ? AND Tar_Est = 'A'`;
  if (opciones.descripcionAnterior !== undefined) {
    if (opciones.lectoresMencion) await asegurarLectoresMencion(dbDis);
    await prisma.$transaction(async (tx) => {
      const [tarea] = await tx.$queryRawUnsafe<Array<{ descripcion: string | null }>>(
        `SELECT CONVERT(Tar_Descripcion USING utf8mb4) AS descripcion
         FROM aud_tareas WHERE Tar_Cod = ? AND Tar_Est = 'A' FOR UPDATE`,
        tarCod
      );
      if (!tarea || tarea.descripcion !== opciones.descripcionAnterior) throw new TareaDescripcionEnConflictoError();
      await tx.$executeRawUnsafe(sql, ...params);
      if (opciones.lectoresMencion) await reemplazarLectoresDescripcion(tx, tarCod, opciones.lectoresMencion);
    });
  } else {
    await prisma.$executeRawUnsafe(sql, ...params);
  }
  if (patch.estado === "Finalizada") {
    // Tarea finalizada al 100%: resuelve el ticket vinculado, si lo hay.
    await resolverTicketsDeTarea(tarCod);
  }

  return {
    Tar_Cod: tarCod,
    ...(patch.titulo != null ? { Tar_Titulo: patch.titulo } : {}),
    ...(patch.estado != null ? { Tar_Estado: etiquetaEstado(patch.estado) } : {}),
    ...(patch.complejidad != null ? { Tar_Complejidad: normalizeComplejidad(patch.complejidad) } : {}),
    ...(patch.proyecto !== undefined ? { Tar_Proyecto: patch.proyecto } : {}),
    ...(patch.apoyoPerCod !== undefined ? { Tar_Apoyo_Per_Cod: patch.apoyoPerCod } : {}),
  };
}

export class TareaDescripcionEnConflictoError extends Error {
  constructor() {
    super("La descripción cambió mientras guardabas. Recarga la tarea antes de volver a guardar.");
  }
}

/** Baja lógica: la tarea deja de listarse (Tar_Est = I) y se desasignan los responsables activos. */
export async function deleteTarea(dbDis: string, tarCod: number) {
  const prisma = getPrisma(dbDis);
  const [exists] = await prisma.$queryRawUnsafe<Array<{ Tar_Cod: number; Tar_Titulo: string | null }>>(
    `SELECT Tar_Cod, CONVERT(Tar_Titulo USING utf8mb4) AS Tar_Titulo
     FROM aud_tareas WHERE Tar_Cod = ? AND Tar_Est = 'A' LIMIT 1`,
    tarCod
  );
  if (!exists) throw new Error("Tarea no encontrada");

  await prisma.$executeRawUnsafe(
    `UPDATE aud_tareas_asignadas SET Tas_Est = 'I' WHERE Tar_Cod = ? AND Tas_Est = 'A'`,
    tarCod
  );
  const updated = await prisma.$executeRawUnsafe(
    `UPDATE aud_tareas SET Tar_Est = 'I' WHERE Tar_Cod = ? AND Tar_Est = 'A'`,
    tarCod
  );
  if (!updated) throw new Error("No se pudo borrar la tarea");

  return { Tar_Cod: tarCod, Tar_Titulo: exists.Tar_Titulo || "" };
}

export async function registrarAvance(
  dbDis: string,
  opts: { tarCod: number; usuCod?: number; descripcion?: string; porcentaje: number; lectoresMencion?: number[] }
) {
  const prisma = getPrisma(dbDis);
  const pct = Math.max(0, Math.min(100, opts.porcentaje));
  const ahora = new Date();
  // Raw SQL: en EXA Ava_Descripcion vuelve como bytes y Prisma falla al mapear el registro creado
  const guardarAvance = (tx: Prisma.TransactionClient) => tx.$executeRawUnsafe(
    `INSERT INTO aud_tareas_avances (Tar_Cod, Usu_Cod, Ava_Descripcion, Ava_Porcentaje, Ava_Fecha, Ava_Est)
     VALUES (?, ?, ?, ?, ?, 'A')`,
    opts.tarCod,
    opts.usuCod || null,
    opts.descripcion || null,
    pct,
    ahora
  );
  if (opts.lectoresMencion?.length) {
    const lectores = opts.lectoresMencion;
    await asegurarLectoresMencion(dbDis);
    await prisma.$transaction(async (tx) => {
      await guardarAvance(tx);
      const [avance] = await tx.$queryRawUnsafe<Array<{ id: bigint | number }>>("SELECT LAST_INSERT_ID() AS id");
      const avaCod = Number(avance?.id || 0);
      if (!avaCod) throw new Error("No se pudo obtener el identificador del avance.");
      await agregarLectoresMencion(tx, opts.tarCod, lectores, avaCod);
    });
  } else {
    await guardarAvance(prisma);
  }

  let tickets_resueltos: Array<{ Tic_Cod: number; Db: string }> = [];
  if (pct >= 100) {
    await prisma.$executeRawUnsafe(
      `UPDATE aud_tareas SET Tar_Estado = 'Finalizada', Tar_Fecha_Culminacion = ? WHERE Tar_Cod = ?`,
      fechaEnZona(ahora),
      opts.tarCod
    );
    // 100% de la tarea: el ticket vinculado (si existe) pasa a resuelto.
    tickets_resueltos = await resolverTicketsDeTarea(opts.tarCod);
  } else if (pct > 0) {
    await prisma.$executeRawUnsafe(
      `UPDATE aud_tareas SET Tar_Estado = 'En Proceso', Tar_Fecha_Culminacion = NULL WHERE Tar_Cod = ?`,
      opts.tarCod
    );
  }

  return { ok: true, porcentaje: pct, tickets_resueltos };
}

/**
 * Arma Ava_Descripcion desde el body (campos estructurados o texto libre legacy).
 * `opciones` lleva los datos que dependen de la base de datos (plazo anterior)
 * y por eso no viajan del cliente.
 */
export function descripcionAvanceDesdeBody(
  body: Record<string, unknown>,
  tarCod: number,
  apoyo: string | null = null,
  opciones: { plazoAnterior?: string | null; realizadoValidado?: string } = {}
): string {
  const str = (v: unknown, max: number) => String(v ?? "").slice(0, max);
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean) : []);
  const realizado = opciones.realizadoValidado ?? str(body.realizado ?? body.descripcion, 4000);
  const adjPrefix = `gestion/adjuntos/monitoreo/evidencias/`;
  const adjuntos = list(body.adjuntos)
    .filter((r) => r.startsWith(adjPrefix) && !r.includes("..") && r.split("/").pop()?.startsWith(`tar_${tarCod}_`))
    .slice(0, 10);
  const enlaces = list(body.enlaces).filter(isSafeUrl).map((u) => u.slice(0, 500)).slice(0, 10);
  const horasNum = Number(body.horas);
  return buildAvanceDescripcion({
    realizado,
    apoyo,
    siguiente: str(body.siguiente, 1000),
    bloqueos: str(body.bloqueos, 1000),
    standby: str(body.standby, 1000),
    plazoAnterior: opciones.plazoAnterior ?? null,
    horas: Number.isFinite(horasNum) && horasNum > 0 ? Math.min(horasNum, 24) : null,
    enlaces,
    adjuntos,
  });
}

/** Plazo vigente de la tarea (YYYY-MM-DD) o null si no tiene fecha de fin. */
export async function leerPlazoTarea(dbDis: string, tarCod: number): Promise<string | null> {
  const prisma = getPrisma(dbDis);
  const [row] = await prisma.$queryRawUnsafe<Array<{ Tar_Fecha_Fin: Date | string | null }>>(
    `SELECT Tar_Fecha_Fin FROM aud_tareas WHERE Tar_Cod = ? AND Tar_Est = 'A' LIMIT 1`,
    tarCod
  );
  if (!row || !row.Tar_Fecha_Fin) return null;
  return ymdCalendario(row.Tar_Fecha_Fin);
}

/**
 * Pasa la tarea a standby: queda en pausa esperando feedback/validacion.
 * Invariante: una tarea en standby nunca tiene fecha de fin (ni fecha de culminacion).
 */
export async function ponerTareaEnStandby(dbDis: string, tarCod: number): Promise<void> {
  const prisma = getPrisma(dbDis);
  await prisma.$executeRawUnsafe(
    `UPDATE aud_tareas
     SET Tar_Estado = ?, Tar_Fecha_Fin = NULL, Tar_Fecha_Culminacion = NULL
     WHERE Tar_Cod = ? AND Tar_Est = 'A'`,
    ESTADO_STANDBY,
    tarCod
  );
}

/**
 * Saca la tarea de standby (se reanudo): vuelve a "En Proceso".
 * Solo toca tareas que estaban en standby; no pisa estados finales.
 */
export async function salirDeStandby(dbDis: string, tarCod: number): Promise<void> {
  const prisma = getPrisma(dbDis);
  await prisma.$executeRawUnsafe(
    `UPDATE aud_tareas SET Tar_Estado = 'En Proceso'
     WHERE Tar_Cod = ? AND Tar_Est = 'A' AND Tar_Estado = ?`,
    tarCod,
    ESTADO_STANDBY
  );
}

function toIso(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
}

type AvanceRow = {
  Ava_Cod: number;
  Tar_Cod: number;
  Ava_Porcentaje: number | null;
  Ava_Fecha: Date | string | null;
  Usu_Cod: number | null;
  Ava_Descripcion: string | null;
  Autor: string | null;
};

/** Avances de varias tareas con delta respecto al avance anterior de la misma tarea. */
async function loadAvances(
  prisma: ReturnType<typeof getPrisma>,
  tarCodes: number[],
  desde?: Date,
  hasta?: Date
) {
  if (!tarCodes.length) return [];
  const rows = await prisma.$queryRawUnsafe<AvanceRow[]>(
    `SELECT av.Ava_Cod, av.Tar_Cod, av.Ava_Porcentaje, av.Ava_Fecha, av.Usu_Cod,
            CONVERT(av.Ava_Descripcion USING utf8mb4) AS Ava_Descripcion,
            CONVERT(TRIM(CONCAT(IFNULL(p.Prs_Ape,''), ' ', IFNULL(p.Prs_Nom,''))) USING utf8mb4) AS Autor
     FROM aud_tareas_avances av
     LEFT JOIN usuarios u ON u.Usu_Cod = av.Usu_Cod
     LEFT JOIN persona p ON p.Prs_Cod = u.Prs_Cod
     WHERE av.Ava_Est = 'A' AND av.Tar_Cod IN (${tarCodes.map(() => "?").join(",")})
       ${hasta ? "AND av.Ava_Fecha <= ?" : ""}
     ORDER BY av.Tar_Cod ASC, av.Ava_Fecha ASC, av.Ava_Cod ASC
     ${desde || hasta ? "" : "LIMIT 5000"}`,
    ...tarCodes,
    ...(hasta ? [hasta] : [])
  );

  const prevByTar = new Map<number, number>();
  const out = [];
  for (const r of rows) {
    const tarCod = Number(r.Tar_Cod);
    const pct = Number(r.Ava_Porcentaje || 0);
    const prev = prevByTar.get(tarCod) ?? 0;
    prevByTar.set(tarCod, pct);
    const fecha = r.Ava_Fecha ? new Date(r.Ava_Fecha) : null;
    if (desde && (!fecha || fecha < desde)) continue;
    if (hasta && fecha && fecha > hasta) continue;
    const parsed = parseAvanceDescripcion(r.Ava_Descripcion);
    out.push({
      Ava_Cod: Number(r.Ava_Cod),
      Tar_Cod: tarCod,
      Ava_Porcentaje: pct,
      Ava_Delta: pct - prev,
      Ava_Fecha: toIso(r.Ava_Fecha),
      Usu_Cod: r.Usu_Cod ? Number(r.Usu_Cod) : null,
      Autor: (r.Autor || "").trim() || null,
      ...parsed,
      adjuntos: parsed.adjuntos.map(mapAdjunto),
    });
  }
  return out;
}

export type AvanceDetalle = Awaited<ReturnType<typeof loadAvances>>[number];

export async function getTareaDetalle(
  dbDis: string,
  tarCod: number,
  opts?: {
    capturasDias?: number;
    capturasDesde?: string | null;
    capturasHasta?: string | null;
    includeCapturas?: boolean;
    capturasLimit?: number;
  }
) {
  const hasComplejidad = await ensureTareaComplejidadColumn(dbDis);
  const hasApoyo = await ensureTareaApoyoColumn(dbDis);
  const prisma = getPrisma(dbDis);
  await ensureMonitoreoSchema(prisma);
  const includeCapturas = opts?.includeCapturas !== false;
  const diasSolicitados = opts?.capturasDias ?? 7;
  const limiteSolicitado = opts?.capturasLimit ?? 80;
  const capturasDias = Number.isFinite(diasSolicitados) ? Math.max(1, Math.min(365, Math.trunc(diasSolicitados))) : 7;
  const capturasLimit = Number.isFinite(limiteSolicitado) ? Math.max(1, Math.min(200, Math.trunc(limiteSolicitado))) : 80;
  const fechaCapturaValida = (value?: string | null): string | null => {
    const fecha = value?.slice(0, 10);
    if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return null;
    const parsed = new Date(`${fecha}T00:00:00Z`);
    return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== fecha ? null : fecha;
  };
  const desdeCustom = fechaCapturaValida(opts?.capturasDesde);
  const hastaCustom = fechaCapturaValida(opts?.capturasHasta);

  type TarRow = {
    Tar_Cod: number;
    Tar_Titulo: string | null;
    Tar_Descripcion: string | null;
    Tar_Prioridad: string | null;
    Tar_Complejidad: string | null;
    Tar_Proyecto: string | null;
    Tar_Estado: string | null;
    Tar_Fecha_Inicio: Date | string | null;
    Tar_Fecha_Fin: Date | string | null;
    Tar_Fecha_Culminacion: Date | string | null;
    Usu_Creador: number | null;
    Tar_Apoyo_Per_Cod: number | bigint | null;
    Creador: string | null;
    Tar_Proceso: string | null;
    Tar_Modulo: string | null;
    Tar_Directorio: string | null;
    Tar_Brief_Tipo: string | null;
    Tar_Brief_Md: string | null;
    Tar_Brief_Pdf: string | null;
    Tar_Brief_Fecha: Date | string | null;
  };
  const proyectoSelect = await ensureTareaColumn(dbDis, "Tar_Proyecto")
    ? "CONVERT(t.Tar_Proyecto USING utf8mb4) AS Tar_Proyecto,"
    : "NULL AS Tar_Proyecto,";
  const complejidadSelect = hasComplejidad
    ? `CONVERT(t.Tar_Complejidad USING utf8mb4) AS Tar_Complejidad,`
    : `'Media' AS Tar_Complejidad,`;
  const apoyoSelect = hasApoyo ? `t.Tar_Apoyo_Per_Cod,` : `NULL AS Tar_Apoyo_Per_Cod,`;
  // Columnas de brief: tolerar esquemas sin migrar (SELECT con IFNULL via subquery no; usamos try)
  let briefSelect = `NULL AS Tar_Proceso, NULL AS Tar_Modulo, NULL AS Tar_Directorio,
            NULL AS Tar_Brief_Tipo, NULL AS Tar_Brief_Md, NULL AS Tar_Brief_Pdf, NULL AS Tar_Brief_Fecha,`;
  try {
    const { ensureTareaBriefColumns } = await import("@/lib/brief/generate");
    if (await ensureTareaBriefColumns(dbDis)) {
      briefSelect = `CONVERT(t.Tar_Proceso USING utf8mb4) AS Tar_Proceso,
            CONVERT(t.Tar_Modulo USING utf8mb4) AS Tar_Modulo,
            CONVERT(t.Tar_Directorio USING utf8mb4) AS Tar_Directorio,
            CONVERT(t.Tar_Brief_Tipo USING utf8mb4) AS Tar_Brief_Tipo,
            CONVERT(t.Tar_Brief_Md USING utf8mb4) AS Tar_Brief_Md,
            CONVERT(t.Tar_Brief_Pdf USING utf8mb4) AS Tar_Brief_Pdf,
            t.Tar_Brief_Fecha,`;
    }
  } catch {
    /* keep nulls */
  }
  const [t] = await prisma.$queryRawUnsafe<TarRow[]>(
    `SELECT t.Tar_Cod,
            CONVERT(t.Tar_Titulo USING utf8mb4) AS Tar_Titulo,
            CONVERT(t.Tar_Descripcion USING utf8mb4) AS Tar_Descripcion,
            CONVERT(t.Tar_Prioridad USING utf8mb4) AS Tar_Prioridad,
            ${complejidadSelect}
            ${proyectoSelect}
            ${apoyoSelect}
            ${briefSelect}
            CONVERT(t.Tar_Estado USING utf8mb4) AS Tar_Estado,
            t.Tar_Fecha_Inicio, t.Tar_Fecha_Fin, t.Tar_Fecha_Culminacion, t.Usu_Creador,
            CONVERT(TRIM(CONCAT(IFNULL(p.Prs_Ape,''), ' ', IFNULL(p.Prs_Nom,''))) USING utf8mb4) AS Creador
     FROM aud_tareas t
     LEFT JOIN usuarios u ON u.Usu_Cod = t.Usu_Creador
     LEFT JOIN persona p ON p.Prs_Cod = u.Prs_Cod
     WHERE t.Tar_Cod = ? AND t.Tar_Est = 'A'
     LIMIT 1`,
    tarCod
  );
  if (!t) return null;

  const apoyoPerCod = t.Tar_Apoyo_Per_Cod != null ? Number(t.Tar_Apoyo_Per_Cod) : null;
  const apoyoNombre =
    apoyoPerCod != null
      ? ((await mapApoyoNombres(prisma, [apoyoPerCod])).get(apoyoPerCod) || null)
      : null;

  const asignados = await prisma.$queryRawUnsafe<
    Array<{ Per_Cod: number; Tas_Cod: number; Tas_Fecha_Asignacion: Date | null; Nombre: string | null }>
  >(
    `SELECT a.Per_Cod, a.Tas_Cod, a.Tas_Fecha_Asignacion,
            CONVERT(CONCAT(IFNULL(p.Prs_Ape,''), ' ', IFNULL(p.Prs_Nom,'')) USING utf8mb4) AS Nombre
     FROM aud_tareas_asignadas a
     LEFT JOIN personal per ON per.Per_Cod = a.Per_Cod
     LEFT JOIN persona p ON p.Prs_Cod = per.Prs_Cod
     WHERE a.Tas_Est = 'A' AND a.Tar_Cod = ?`,
    tarCod
  );

  const avances = (await loadAvances(prisma, [tarCod])).reverse();

  type TelRow = {
    registros: bigint | number;
    segundos: bigint | number | null;
    clicks: bigint | number | null;
    teclas: bigint | number | null;
    lineas: bigint | number | null;
    capturas: bigint | number | null;
    primera: Date | null;
    ultima: Date | null;
  };
  const [tel] = await prisma.$queryRawUnsafe<TelRow[]>(
    `SELECT COUNT(*) AS registros,
            SUM(Tel_Segundos_Activos) AS segundos,
            SUM(Tel_Clicks) AS clicks,
            SUM(Tel_Teclas) AS teclas,
            SUM(Tel_Lineas_Estimadas) AS lineas,
            SUM(CASE WHEN Tel_Captura_Ruta IS NOT NULL AND Tel_Captura_Ruta <> '' THEN 1 ELSE 0 END) AS capturas,
            MIN(Tel_Fecha_Hora) AS primera,
            MAX(Tel_Fecha_Hora) AS ultima
     FROM aud_dev_telemetria
     WHERE Tar_Cod = ?`,
    tarCod
  );

  const desdeCapturas = desdeCustom
    ? startOfDayZona(desdeCustom)
    : new Date(Date.now() - capturasDias * 24 * 3600 * 1000);
  const hastaCapturas = hastaCustom ? endOfDayZona(hastaCustom) : null;

  const capturas = includeCapturas
    ? await prisma.$queryRawUnsafe<
        Array<{ Tel_Cod: number; Per_Cod: number; Tel_Fecha_Hora: Date; Tel_Captura_Ruta: string }>
      >(
        hastaCapturas
          ? `SELECT Tel_Cod, Per_Cod, Tel_Fecha_Hora, Tel_Captura_Ruta
             FROM aud_dev_telemetria
             WHERE Tar_Cod = ?
               AND Tel_Captura_Ruta IS NOT NULL AND Tel_Captura_Ruta <> ''
               AND Tel_Fecha_Hora >= ? AND Tel_Fecha_Hora <= ?
             ORDER BY Tel_Cod DESC
             LIMIT ${capturasLimit}`
          : `SELECT Tel_Cod, Per_Cod, Tel_Fecha_Hora, Tel_Captura_Ruta
             FROM aud_dev_telemetria
             WHERE Tar_Cod = ?
               AND Tel_Captura_Ruta IS NOT NULL AND Tel_Captura_Ruta <> ''
               AND Tel_Fecha_Hora >= ?
             ORDER BY Tel_Cod DESC
             LIMIT ${capturasLimit}`,
        ...(hastaCapturas
          ? [tarCod, desdeCapturas, hastaCapturas]
          : [tarCod, desdeCapturas])
      )
    : [];

  // Afiliación ticket ↔ tarea: el ticket del que deriva esta tarea y su estado actual.
  const linksVinculados = await ticketsDeTarea(tarCod);
  const resumenesVinculados = linksVinculados.length
    ? await resumenTickets(linksVinculados)
    : new Map<string, TicketVinculoResumen>();
  const tickets_vinculados: TicketVinculoResumen[] = linksVinculados.map((l) => {
    const hit = resumenesVinculados.get(ticketTareaKey(l.Tic_Cod, l.Tic_Db));
    if (hit) return hit;
    return {
      Tic_Cod: l.Tic_Cod,
      Tic_Db: sanitizeDbDis(l.Tic_Db || tasksDbDis()),
      Titulo: null,
      Estado: null,
    };
  });

  const horasReportadas = avances.reduce((s, a) => s + (a.horas || 0), 0);
  const evidencias = avances.reduce((s, a) => s + a.enlaces.length + a.adjuntos.length, 0);
  const descParsed = parseTareaDescripcion(t.Tar_Descripcion);

  return {
    tarea: {
      Tar_Cod: Number(t.Tar_Cod),
      Tar_Titulo: t.Tar_Titulo || "",
      Tar_Descripcion: descParsed.texto || null,
      Tar_Prioridad: t.Tar_Prioridad || "Media",
      Tar_Complejidad: normalizeComplejidad(t.Tar_Complejidad),
      Tar_Proyecto: esTareaProyecto(t.Tar_Proyecto) ? t.Tar_Proyecto : null,
      Tar_Estado: etiquetaEstado(t.Tar_Estado),
      Tar_Fecha_Inicio: toIso(t.Tar_Fecha_Inicio),
      Tar_Fecha_Fin: toIso(t.Tar_Fecha_Fin),
      Tar_Fecha_Culminacion: toIso(t.Tar_Fecha_Culminacion),
      Usu_Creador: t.Usu_Creador != null ? Number(t.Usu_Creador) : null,
      Tar_Apoyo_Per_Cod: apoyoPerCod,
      Apoyo: apoyoNombre,
      Creador: (t.Creador || "").trim() || null,
      Ava_Porcentaje: avances[0]?.Ava_Porcentaje ?? 0,
      Tar_Proceso: t.Tar_Proceso || null,
      Tar_Modulo: t.Tar_Modulo || null,
      Tar_Directorio: t.Tar_Directorio || null,
      Tar_Brief_Tipo: t.Tar_Brief_Tipo || null,
      Tar_Brief_Md: t.Tar_Brief_Md || null,
      Tar_Brief_Pdf: t.Tar_Brief_Pdf || null,
      Tar_Brief_Fecha: toIso(t.Tar_Brief_Fecha),
    },
    evidencias_iniciales: descParsed.adjuntos,
    asignados: asignados.map((a) => ({
      Per_Cod: Number(a.Per_Cod),
      Tas_Cod: Number(a.Tas_Cod),
      Nombre: (a.Nombre || "").trim() || "Sin nombre en ficha",
      Fecha_Asignacion: toIso(a.Tas_Fecha_Asignacion),
    })),
    avances,
    tickets_vinculados,
    resumen: {
      total_avances: avances.length,
      horas_reportadas: Math.round(horasReportadas * 100) / 100,
      evidencias: evidencias + descParsed.adjuntos.length,
      minutos_activos: Math.round(Number(tel?.segundos || 0) / 60),
      clicks: Number(tel?.clicks || 0),
      teclas: Number(tel?.teclas || 0),
      lineas: Number(tel?.lineas || 0),
      capturas: Number(tel?.capturas || 0),
      registros_telemetria: Number(tel?.registros || 0),
      primera_actividad: toIso(tel?.primera),
      ultima_actividad: toIso(tel?.ultima),
    },
    capturas: capturas.map((c) => ({
      Tel_Cod: Number(c.Tel_Cod),
      Per_Cod: Number(c.Per_Cod),
      Fecha: toIso(c.Tel_Fecha_Hora),
      Url: toPublicCaptureUrl(c.Tel_Captura_Ruta),
    })),
    capturas_meta: {
      dias: capturasDias,
      desde: desdeCustom || fechaEnZona(desdeCapturas),
      hasta: hastaCustom || null,
      limit: capturasLimit,
      incluidas: includeCapturas,
      total_periodo: capturas.length,
    },
  };
}

export type TareaDetalle = NonNullable<Awaited<ReturnType<typeof getTareaDetalle>>>;

/** Actividad reciente (avances + tiempo activo por tarea) para métricas y reportes de evidencia. */
export async function actividadPersonal(
  dbDis: string,
  opts: { perCod: number; tarCodes: number[]; dias?: number; desde?: string; hasta?: string }
) {
  const prisma = getPrisma(dbDis);
  await ensureMonitoreoSchema(prisma);
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  const hoy = hoyFecha();
  let desdeDia: string;
  let hastaDia: string;
  if (opts.desde && opts.hasta && ymd.test(opts.desde) && ymd.test(opts.hasta)) {
    desdeDia = opts.desde <= opts.hasta ? opts.desde : opts.hasta;
    hastaDia = opts.desde <= opts.hasta ? opts.hasta : opts.desde;
    if (hastaDia > hoy) hastaDia = hoy;
    if (desdeDia > hastaDia) desdeDia = hastaDia;
  } else {
    const dias = Math.max(1, Math.min(366, opts.dias ?? 30));
    hastaDia = hoy;
    desdeDia = fechaEnZona(new Date(startOfDayZona(hoy).getTime() - (dias - 1) * 24 * 3600 * 1000));
  }
  const inicio = startOfDayZona(desdeDia);
  const tope = new Date(inicio.getTime() + 365 * 24 * 3600 * 1000);
  const fin = endOfDayZona(hastaDia);
  if (fin > tope) hastaDia = fechaEnZona(tope);
  const desde = startOfDayZona(desdeDia);
  const hasta = endOfDayZona(hastaDia);
  const dias = Math.max(1, Math.round((startOfDayZona(hastaDia).getTime() - desde.getTime()) / (24 * 3600 * 1000)) + 1);

  const avances = await loadAvances(prisma, opts.tarCodes, desde, hasta);

  const tiempo = opts.perCod > 0
    ? await prisma.$queryRawUnsafe<Array<{ Tar_Cod: number | null; Dia: Date | string; segundos: bigint | number | null }>>(
        `SELECT Tar_Cod, DATE_FORMAT(DATE_SUB(Tel_Fecha_Hora, INTERVAL 5 HOUR), '%Y-%m-%d') AS Dia, SUM(Tel_Segundos_Activos) AS segundos
         FROM aud_dev_telemetria
         WHERE Per_Cod = ? AND Tel_Fecha_Hora >= ? AND Tel_Fecha_Hora <= ?
         GROUP BY Tar_Cod, Dia`,
        opts.perCod,
        desde,
        hasta
      )
    : [];

  return {
    desde: desde.toISOString(),
    desdeDia,
    hastaDia,
    dias,
    avances,
    tiempo: tiempo.map((r) => ({
      Tar_Cod: r.Tar_Cod ? Number(r.Tar_Cod) : null,
      Dia: String(r.Dia instanceof Date ? fechaEnZona(r.Dia) : r.Dia).slice(0, 10),
      Minutos: Math.round(Number(r.segundos || 0) / 60),
    })),
  };
}

export type TelemetriaPersonal = {
  desde: string;
  hasta: string;
  /** Horas activas medidas por ExaMonitor en el periodo. */
  horasActivas: number;
  /** Indice de actividad promedio (Tel_Porc_Actividad). */
  actividad: number;
  clicks: number;
  teclas: number;
  lineas: number;
  registros: number;
  /** Horas por tarea (top N). */
  porTarea: Array<{ Tar_Cod: number; minutos: number; horas: number }>;
  /** Procesos/ventanas mas frecuentes. */
  procesos: Array<{ nombre: string; registros: number; porcentaje: number; es_ide: boolean }>;
  /** Adherencia al horario laboral configurado. */
  horario: {
    activo: boolean;
    hora_inicio: string | null;
    hora_fin: string | null;
    registros: number;
    dentro: number;
    pct: number;
  };
};

/** Telemetria medida por ExaMonitor, cuando esta disponible. */
export async function telemetriaPersonal(
  dbDis: string,
  perCod: number,
  desdeDia: string,
  hastaDia: string
): Promise<TelemetriaPersonal | null> {
  if (!perCod || perCod <= 0) return null;
  const prisma = getPrisma(sanitizeDbDis(dbDis));
  try {
    await ensureMonitoreoSchema(prisma);
    const desde = startOfDayZona(desdeDia);
    const hasta = endOfDayZona(hastaDia);

    type Agg = {
      segundos: bigint | number | null;
      actividad: number | string | null;
      clicks: bigint | number | null;
      teclas: bigint | number | null;
      lineas: bigint | number | null;
      registros: bigint | number | null;
    };
    const [agg] = await prisma.$queryRawUnsafe<Agg[]>(
      `SELECT SUM(Tel_Segundos_Activos) AS segundos,
              AVG(Tel_Porc_Actividad) AS actividad,
              SUM(Tel_Clicks) AS clicks,
              SUM(Tel_Teclas) AS teclas,
              SUM(Tel_Lineas_Estimadas) AS lineas,
              COUNT(*) AS registros
       FROM aud_dev_telemetria
       WHERE Per_Cod = ? AND Tel_Fecha_Hora >= ? AND Tel_Fecha_Hora <= ?`,
      perCod,
      desde,
      hasta
    );

    type TarAgg = { Tar_Cod: number; segundos: bigint | number | null };
    const tarRows = await prisma.$queryRawUnsafe<TarAgg[]>(
      `SELECT Tar_Cod AS Tar_Cod, SUM(Tel_Segundos_Activos) AS segundos
       FROM aud_dev_telemetria
       WHERE Per_Cod = ? AND Tar_Cod IS NOT NULL
         AND Tel_Fecha_Hora >= ? AND Tel_Fecha_Hora <= ?
       GROUP BY Tar_Cod
       ORDER BY segundos DESC
       LIMIT 8`,
      perCod,
      desde,
      hasta
    );
    const porTarea = tarRows
      .map((r) => {
        const minutos = Math.round(Number(r.segundos || 0) / 60);
        return { Tar_Cod: Number(r.Tar_Cod), minutos, horas: Math.round((minutos / 60) * 10) / 10 };
      })
      .filter((r) => r.minutos > 0 && r.Tar_Cod > 0);

    type ProcAgg = { proceso: string | null; registros: bigint | number; ides: bigint | number | null };
    const procRows = await prisma.$queryRawUnsafe<ProcAgg[]>(
      `SELECT COALESCE(NULLIF(Tel_Proceso_Activo,''), NULLIF(Tel_Ventana_Activa,''), 'Sin datos') AS proceso,
              COUNT(*) AS registros,
              SUM(CASE WHEN Tel_Es_IDE = 1 THEN 1 ELSE 0 END) AS ides
       FROM aud_dev_telemetria
       WHERE Per_Cod = ? AND Tel_Fecha_Hora >= ? AND Tel_Fecha_Hora <= ?
       GROUP BY proceso
       ORDER BY registros DESC
       LIMIT 6`,
      perCod,
      desde,
      hasta
    );
    const totalProc = Number(agg?.registros || 0);
    const procesos = procRows.map((r) => ({
      nombre: String(r.proceso || "Sin datos"),
      registros: Number(r.registros || 0),
      porcentaje: totalProc ? Math.round((Number(r.registros || 0) / totalProc) * 100) : 0,
      es_ide: Number(r.ides || 0) > 0,
    }));

    // Adherencia al horario laboral configurado (hora local del servidor MySQL).
    const config = await prisma.aud_dev_monitoreo_config
      .findUnique({ where: { Per_Cod: perCod } })
      .catch(() => null);
    const horarioActivo = !!config?.Mon_Horario_Activo;
    const horaInicio = config?.Mon_Hora_Inicio ?? null;
    const horaFin = config?.Mon_Hora_Fin ?? null;

    let registrosHorario = 0;
    let dentro = 0;
    if (horarioActivo && horaInicio && horaFin) {
      type TelHora = { hora: string | null };
      const horasRows = await prisma.$queryRawUnsafe<TelHora[]>(
        `SELECT DATE_FORMAT(Tel_Fecha_Hora, '%H:%i') AS hora
         FROM aud_dev_telemetria
         WHERE Per_Cod = ? AND Tel_Fecha_Hora >= ? AND Tel_Fecha_Hora <= ?`,
        perCod,
        desde,
        hasta
      );
      registrosHorario = horasRows.length;
      for (const r of horasRows) {
        const h = String(r.hora || "");
        if (!h) continue;
        const ok = horaInicio <= horaFin ? h >= horaInicio && h <= horaFin : h >= horaInicio || h <= horaFin;
        if (ok) dentro++;
      }
    }

    return {
      desde: desdeDia,
      hasta: hastaDia,
      horasActivas: Math.round((Number(agg?.segundos || 0) / 3600) * 10) / 10,
      actividad: Math.round(Number(agg?.actividad || 0)),
      clicks: Number(agg?.clicks || 0),
      teclas: Number(agg?.teclas || 0),
      lineas: Number(agg?.lineas || 0),
      registros: Number(agg?.registros || 0),
      porTarea,
      procesos,
      horario: {
        activo: horarioActivo,
        hora_inicio: horarioActivo ? horaInicio : null,
        hora_fin: horarioActivo ? horaFin : null,
        registros: registrosHorario,
        dentro,
        pct: horarioActivo && registrosHorario ? Math.round((dentro / registrosHorario) * 100) : 0,
      },
    };
  } catch {
    return null;
  }
}

export async function listDevsMonitoreo(
  dbDis: string,
  soloActivos = false,
  opts: { desde?: string; hasta?: string } = {}
) {
  const prisma = getPrisma(dbDis);
  await ensureMonitoreoSchema(prisma);
  await ensureHorarioSchema(prisma);
  await syncAllHorarios(prisma);

  // Solo se monitorea a quienes estan activos en la gestion con rol asignado.
  const { listPerCodAsignables } = await import("./panel-usuarios");
  const perCodes = (await listPerCodAsignables(dbDis)).map((m) => m.perCod);

  const recentTel = soloActivos && perCodes.length
    ? await prisma.aud_dev_telemetria.findMany({
        where: {
          Tel_Fecha_Hora: { gte: new Date(Date.now() - 7 * 24 * 3600 * 1000) },
          Per_Cod: { in: perCodes },
        },
        select: { Per_Cod: true },
        distinct: ["Per_Cod"],
      })
    : [];

  type DevRow = {
    Per_Cod: number;
    Per_Car: string | null;
    persona: { Prs_Nom: string | null; Prs_Ape: string | null; Prs_Ced: string | null } | null;
    config: {
      Mon_Activo: number;
      Mon_Intervalo_Minutos: number;
      Mon_Captura_Pantalla: number;
      Mon_Mac_Address: string | null;
      Mon_Ultima_Conexion: Date | null;
      Mon_Ventana_Activa: string | null;
      Mon_Proceso_Activo: string | null;
      Mon_Es_IDE: number | null;
    } | null;
  };

  let personal: DevRow[];

  if (perCodes.length === 0) {
    personal = [];
  } else {
    personal = await prisma.personal.findMany({
      where: {
        Per_Est: "A",
        Per_Cod: { in: perCodes },
        ...(soloActivos
          ? {
              OR: [
                { config: { Mon_Activo: 1 } },
                { Per_Cod: { in: recentTel.map((r) => r.Per_Cod) } },
              ],
            }
          : {}),
      },
      include: { persona: true, config: true },
    });
  }

  const hoy = hoyFecha();
  let desde = (opts.desde || hoy).slice(0, 10);
  let hasta = (opts.hasta || hoy).slice(0, 10);
  if (desde > hasta) {
    const tmp = desde;
    desde = hasta;
    hasta = tmp;
  }

  return {
    desarrolladores: await mapDevs(personal, prisma, { desde, hasta }),
    rango: { desde, hasta },
  };
}

/** Reuniones en curso; si la tabla falla, el panel sigue mostrando el resto. */
async function reunionesDe(perCods: number[]): Promise<Map<number, ReunionActiva>> {
  try {
    return await reunionesActivas(getPrisma(tasksDbDis()), perCods);
  } catch (e) {
    console.error("reuniones de monitoreo", e);
    return new Map();
  }
}

function camposReunion(reunion: ReunionActiva | undefined) {
  return {
    Mon_En_Reunion: reunion ? 1 : 0,
    Reu_Inicio: reunion ? reunion.Reu_Inicio.toISOString() : null,
  };
}

async function mapDevs(
  personal: Array<{
    Per_Cod: number;
    Per_Car: string | null;
    persona: { Prs_Nom: string | null; Prs_Ape: string | null; Prs_Ced: string | null } | null;
    config: {
      Mon_Activo: number;
      Mon_Intervalo_Minutos: number;
      Mon_Captura_Pantalla: number;
      Mon_Mac_Address: string | null;
      Mon_Ultima_Conexion: Date | null;
      Mon_Ventana_Activa: string | null;
      Mon_Proceso_Activo: string | null;
      Mon_Es_IDE: number | null;
    } | null;
  }>,
  prisma: ReturnType<typeof getPrisma>,
  rango: { desde: string; hasta: string }
) {
  const now = Date.now();
  const result = [];
  const desdeDt = startOfDay(rango.desde);
  const hastaDt = endOfDay(rango.hasta);
  const reuniones = await reunionesDe(personal.map((p) => p.Per_Cod));

  for (const p of personal) {
    const conexiones = await conexionesDiarias(prisma, p.Per_Cod, rango.desde, rango.hasta);
    const conexionHoy = rango.desde <= hoyFecha() && rango.hasta >= hoyFecha()
      ? conexiones.find((c) => c.Fecha === hoyFecha())?.Primera_Conexion || null
      : null;
    const lastTel = await prisma.aud_dev_telemetria.findFirst({
      where: { Per_Cod: p.Per_Cod },
      orderBy: { Tel_Cod: "desc" },
    });
    const lastCap = await prisma.aud_dev_telemetria.findFirst({
      where: { Per_Cod: p.Per_Cod, Tel_Captura_Ruta: { not: null } },
      orderBy: { Tel_Cod: "desc" },
    });

    const ultima =
      p.config?.Mon_Ultima_Conexion || lastTel?.Tel_Fecha_Hora || null;
    const age = ultima ? now - new Date(ultima).getTime() : Infinity;
    const estado =
      age <= 90_000 ? "Online" : age <= 600_000 ? "Ausente" : "Desconectado";

    const periodoAgg = await prisma.aud_dev_telemetria.aggregate({
      where: {
        Per_Cod: p.Per_Cod,
        Tel_Fecha_Hora: { gte: desdeDt, lte: hastaDt },
      },
      _sum: {
        Tel_Clicks: true,
        Tel_Teclas: true,
        Tel_Lineas_Estimadas: true,
        Tel_Segundos_Activos: true,
      },
      _avg: { Tel_Porc_Actividad: true },
    });

    let monForzarBandeja = 1;
    let monPermitirSalir = 0;
    let horario = mapHorarioRow(null);
    let monActivo = p.config?.Mon_Activo ?? 0;
    try {
      const extra = await prisma.$queryRawUnsafe<
        Array<{
          Mon_Activo: number | null;
          Mon_Forzar_Bandeja: number | null;
          Mon_Permitir_Salir: number | null;
          Mon_Horario_Activo: number | null;
          Mon_Hora_Inicio: string | null;
          Mon_Hora_Fin: string | null;
          Mon_Dias_Laborales: string | null;
          Mon_Almuerzo_Activo: number | null;
          Mon_Almuerzo_Inicio: string | null;
          Mon_Almuerzo_Fin: string | null;
        }>
      >(
        `SELECT Mon_Activo, Mon_Forzar_Bandeja, Mon_Permitir_Salir,
                Mon_Horario_Activo, Mon_Hora_Inicio, Mon_Hora_Fin, Mon_Dias_Laborales,
                Mon_Almuerzo_Activo, Mon_Almuerzo_Inicio, Mon_Almuerzo_Fin
         FROM aud_dev_monitoreo_config WHERE Per_Cod = ? LIMIT 1`,
        p.Per_Cod
      );
      monForzarBandeja = Number(extra[0]?.Mon_Forzar_Bandeja ?? 1) ? 1 : 0;
      monPermitirSalir = Number(extra[0]?.Mon_Permitir_Salir ?? 0) ? 1 : 0;
      monActivo = Number(extra[0]?.Mon_Activo ?? monActivo) ? 1 : 0;
      horario = mapHorarioRow({
        Mon_Horario_Activo: extra[0]?.Mon_Horario_Activo ?? 0,
        Mon_Hora_Inicio: extra[0]?.Mon_Hora_Inicio ?? undefined,
        Mon_Hora_Fin: extra[0]?.Mon_Hora_Fin ?? undefined,
        Mon_Dias_Laborales: extra[0]?.Mon_Dias_Laborales ?? undefined,
        Mon_Almuerzo_Activo: extra[0]?.Mon_Almuerzo_Activo ?? 0,
        Mon_Almuerzo_Inicio: extra[0]?.Mon_Almuerzo_Inicio ?? undefined,
        Mon_Almuerzo_Fin: extra[0]?.Mon_Almuerzo_Fin ?? undefined,
      });
    } catch {
      /* columnas ausentes o client desactualizado */
    }

    result.push({
      Per_Cod: p.Per_Cod,
      Nombre: `${p.persona?.Prs_Ape || ""} ${p.persona?.Prs_Nom || ""}`.trim(),
      Cedula: p.persona?.Prs_Ced || "",
      Cargo: p.Per_Car || "",
      Mon_Activo: monActivo,
      Mon_Intervalo_Minutos: p.config?.Mon_Intervalo_Minutos ?? 5,
      Mon_Captura_Pantalla: p.config?.Mon_Captura_Pantalla ?? 1,
      Mon_Forzar_Bandeja: monForzarBandeja,
      Mon_Permitir_Salir: monPermitirSalir,
      ...horario,
      Mon_En_Horario: horario.Mon_Horario_Activo
        ? estaEnHorarioLaboral(horario)
          ? 1
          : 0
        : null,
      Mon_En_Almuerzo: horario.Mon_Horario_Activo
        ? estaEnAlmuerzo(horario)
          ? 1
          : 0
        : null,
      ...camposReunion(reuniones.get(p.Per_Cod)),
      Mon_Mac_Address: p.config?.Mon_Mac_Address || "",
      Ultima_Conexion: ultima,
      Primera_Conexion_Hoy: conexionHoy,
      Conexiones_Diarias: conexiones,
      Ultima_Ventana: reuniones.has(p.Per_Cod) ? "" : p.config?.Mon_Ventana_Activa || lastTel?.Tel_Ventana_Activa || "",
      Ultimo_Proceso: reuniones.has(p.Per_Cod) ? "" : p.config?.Mon_Proceso_Activo || lastTel?.Tel_Proceso_Activo || "",
      Ultimo_Porcentaje: Number(lastTel?.Tel_Porc_Actividad || 0),
      Ultima_Captura: lastCap?.Tel_Captura_Ruta || "",
      Ultima_Captura_Url: toPublicCaptureUrl(lastCap?.Tel_Captura_Ruta),
      Estado_Conexion: estado,
      Total_Clicks_Hoy: periodoAgg._sum.Tel_Clicks || 0,
      Total_Teclas_Hoy: periodoAgg._sum.Tel_Teclas || 0,
      Total_Lineas_Hoy: periodoAgg._sum.Tel_Lineas_Estimadas || 0,
      Promedio_Actividad_Hoy: Math.round(Number(periodoAgg._avg.Tel_Porc_Actividad || 0) * 10) / 10,
      Minutos_Activos_Hoy: Math.round((periodoAgg._sum.Tel_Segundos_Activos || 0) / 60),
    });
  }

  result.sort((a, b) => {
    if (a.Mon_Activo !== b.Mon_Activo) return b.Mon_Activo - a.Mon_Activo;
    const rank = (e: string) => (e === "Online" ? 0 : e === "Ausente" ? 1 : 2);
    return rank(a.Estado_Conexion) - rank(b.Estado_Conexion) || a.Nombre.localeCompare(b.Nombre);
  });

  return result;
}

export async function setMonitoreoConfig(
  dbDis: string,
  perCod: number,
  data: {
    activo?: number;
    intervalo?: number;
    captura?: number;
    forzarBandeja?: number;
    permitirSalir?: number;
    horarioActivo?: number;
    horaInicio?: string;
    horaFin?: string;
    diasLaborales?: string;
    almuerzoActivo?: number;
    almuerzoInicio?: string;
    almuerzoFin?: string;
  }
) {
  const prisma = getPrisma(dbDis);
  await ensureMonitoreoSchema(prisma);
  await ensureHorarioSchema(prisma);

  const intervalo = Math.max(1, Math.min(120, data.intervalo ?? 5));
  const cfg = await prisma.aud_dev_monitoreo_config.upsert({
    where: { Per_Cod: perCod },
    create: {
      Per_Cod: perCod,
      Mon_Activo: data.activo ?? 0,
      Mon_Intervalo_Minutos: intervalo,
      Mon_Captura_Pantalla: data.captura ?? 1,
    },
    update: {
      ...(data.activo != null ? { Mon_Activo: data.activo } : {}),
      ...(data.intervalo != null ? { Mon_Intervalo_Minutos: intervalo } : {}),
      ...(data.captura != null ? { Mon_Captura_Pantalla: data.captura } : {}),
    },
  });

  // Columnas de bandeja (pueden no estar aún en el client Prisma generado)
  if (data.forzarBandeja != null || data.permitirSalir != null) {
    const fb = data.forzarBandeja != null ? (data.forzarBandeja ? 1 : 0) : null;
    const ps = data.permitirSalir != null ? (data.permitirSalir ? 1 : 0) : null;
    await prisma.$executeRawUnsafe(
      `UPDATE aud_dev_monitoreo_config
       SET Mon_Forzar_Bandeja = COALESCE(?, Mon_Forzar_Bandeja),
           Mon_Permitir_Salir = COALESCE(?, Mon_Permitir_Salir)
       WHERE Per_Cod = ?`,
      fb,
      ps,
      perCod
    );
  }

  if (
    data.horarioActivo != null ||
    data.horaInicio != null ||
    data.horaFin != null ||
    data.diasLaborales != null ||
    data.almuerzoActivo != null ||
    data.almuerzoInicio != null ||
    data.almuerzoFin != null
  ) {
    const ha =
      data.horarioActivo != null ? (data.horarioActivo ? 1 : 0) : null;
    const hi =
      data.horaInicio != null
        ? normalizeHora(data.horaInicio, HORARIO_DEFAULT.Mon_Hora_Inicio)
        : null;
    const hf =
      data.horaFin != null
        ? normalizeHora(data.horaFin, HORARIO_DEFAULT.Mon_Hora_Fin)
        : null;
    const dias =
      data.diasLaborales != null ? normalizeDias(data.diasLaborales) : null;
    const aa =
      data.almuerzoActivo != null ? (data.almuerzoActivo ? 1 : 0) : null;
    const ai =
      data.almuerzoInicio != null
        ? normalizeHora(data.almuerzoInicio, HORARIO_DEFAULT.Mon_Almuerzo_Inicio)
        : null;
    const af =
      data.almuerzoFin != null
        ? normalizeHora(data.almuerzoFin, HORARIO_DEFAULT.Mon_Almuerzo_Fin)
        : null;
    await prisma.$executeRawUnsafe(
      `UPDATE aud_dev_monitoreo_config
       SET Mon_Horario_Activo = COALESCE(?, Mon_Horario_Activo),
           Mon_Hora_Inicio = COALESCE(?, Mon_Hora_Inicio),
           Mon_Hora_Fin = COALESCE(?, Mon_Hora_Fin),
           Mon_Dias_Laborales = COALESCE(?, Mon_Dias_Laborales),
           Mon_Almuerzo_Activo = COALESCE(?, Mon_Almuerzo_Activo),
           Mon_Almuerzo_Inicio = COALESCE(?, Mon_Almuerzo_Inicio),
           Mon_Almuerzo_Fin = COALESCE(?, Mon_Almuerzo_Fin)
       WHERE Per_Cod = ?`,
      ha,
      hi,
      hf,
      dias,
      aa,
      ai,
      af,
      perCod
    );
  }

  const extra = await prisma.$queryRawUnsafe<
    Array<{
      Mon_Forzar_Bandeja: number;
      Mon_Permitir_Salir: number;
      Mon_Activo: number;
      Mon_Horario_Activo: number;
      Mon_Hora_Inicio: string;
      Mon_Hora_Fin: string;
      Mon_Dias_Laborales: string;
      Mon_Almuerzo_Activo: number;
      Mon_Almuerzo_Inicio: string;
      Mon_Almuerzo_Fin: string;
    }>
  >(
    `SELECT Mon_Activo, Mon_Forzar_Bandeja, Mon_Permitir_Salir,
            Mon_Horario_Activo, Mon_Hora_Inicio, Mon_Hora_Fin, Mon_Dias_Laborales,
            Mon_Almuerzo_Activo, Mon_Almuerzo_Inicio, Mon_Almuerzo_Fin
     FROM aud_dev_monitoreo_config WHERE Per_Cod = ? LIMIT 1`,
    perCod
  );
  const row = extra[0];
  const horario = mapHorarioRow(row);
  const desired = monActivoSegunHorario(horario);
  let monActivo = Number(row?.Mon_Activo ?? cfg.Mon_Activo ?? 0) ? 1 : 0;
  if (desired != null && monActivo !== desired) {
    await prisma.$executeRawUnsafe(
      `UPDATE aud_dev_monitoreo_config SET Mon_Activo = ? WHERE Per_Cod = ?`,
      desired,
      perCod
    );
    monActivo = desired;
  }

  return {
    ...cfg,
    Mon_Activo: monActivo,
    Mon_Forzar_Bandeja: row?.Mon_Forzar_Bandeja ?? 1,
    Mon_Permitir_Salir: row?.Mon_Permitir_Salir ?? 0,
    ...horario,
  };
}

export async function historialCapturas(
  dbDis: string,
  perCod: number,
  fecha: string,
  autoFecha = false,
  rango?: { desde?: string; hasta?: string; maximo?: boolean }
) {
  const prisma = getPrisma(dbDis);
  await ensureMonitoreoSchema(prisma);
  const fechasRaw = await prisma.$queryRawUnsafe<
    Array<{ Fecha: Date | string; Total_Registros: bigint | number; Total_Capturas: bigint | number }>
  >(
    `SELECT DATE(Tel_Fecha_Hora) AS Fecha,
            COUNT(*) AS Total_Registros,
            SUM(CASE WHEN Tel_Captura_Ruta IS NOT NULL AND Tel_Captura_Ruta <> '' THEN 1 ELSE 0 END) AS Total_Capturas
     FROM aud_dev_telemetria
     WHERE Per_Cod = ?
     GROUP BY DATE(Tel_Fecha_Hora)
     ORDER BY Fecha DESC
     LIMIT 365`,
    perCod
  );

  const fechas_disponibles = fechasRaw.map((f) => ({
    Fecha: ymdCalendario(f.Fecha),
    Total_Registros: Number(f.Total_Registros),
    Total_Capturas: Number(f.Total_Capturas),
  }));

  const conexionBounds = await prisma.$queryRawUnsafe<Array<{ minFecha: Date | null; maxFecha: Date | null }>>(
    `SELECT MIN(Fecha) AS minFecha, MAX(Fecha) AS maxFecha
     FROM aud_dev_conexion_diaria WHERE Per_Cod = ?`, perCod
  );
  const fechasConDatos = [
    ...fechas_disponibles.map((f) => f.Fecha),
    conexionBounds[0]?.minFecha ? ymdCalendario(conexionBounds[0].minFecha) : "",
    conexionBounds[0]?.maxFecha ? ymdCalendario(conexionBounds[0].maxFecha) : "",
  ].filter(Boolean).sort();

  const minDisponible = fechasConDatos[0] || fecha;
  const maxDisponible = fechasConDatos[fechasConDatos.length - 1] || fecha;

  const usaRango =
    !!rango?.maximo ||
    !!(rango?.desde && /^\d{4}-\d{2}-\d{2}$/.test(rango.desde)) ||
    !!(rango?.hasta && /^\d{4}-\d{2}-\d{2}$/.test(rango.hasta));

  let desdeUsado = rango?.desde && /^\d{4}-\d{2}-\d{2}$/.test(rango.desde) ? rango.desde : "";
  let hastaUsado = rango?.hasta && /^\d{4}-\d{2}-\d{2}$/.test(rango.hasta) ? rango.hasta : "";

  if (usaRango) {
    if (rango?.maximo || !desdeUsado) desdeUsado = minDisponible;
    if (rango?.maximo || !hastaUsado) hastaUsado = maxDisponible;
    if (desdeUsado > hastaUsado) {
      const tmp = desdeUsado;
      desdeUsado = hastaUsado;
      hastaUsado = tmp;
    }
    const items = await loadHistorialRango(prisma, perCod, desdeUsado, hastaUsado);
    return {
      fecha: hastaUsado,
      desde: desdeUsado,
      hasta: hastaUsado,
      fecha_solicitada: fecha,
      fecha_ajustada: false,
      fechas_disponibles,
      rango_disponible: { min: minDisponible, max: maxDisponible },
      historial: items,
      total_registros: items.length,
    };
  }

  let fechaUsada = fecha;
  let items = await loadHistorialDia(prisma, perCod, fechaUsada);

  if (items.length === 0 && autoFecha && fechas_disponibles.length > 0) {
    fechaUsada = fechas_disponibles[0].Fecha;
    items = await loadHistorialDia(prisma, perCod, fechaUsada);
  }

  return {
    fecha: fechaUsada,
    desde: fechaUsada,
    hasta: fechaUsada,
    fecha_solicitada: fecha,
    fecha_ajustada: fechaUsada !== fecha,
    fechas_disponibles,
    rango_disponible: { min: minDisponible, max: maxDisponible },
    historial: items,
    total_registros: items.length,
  };
}

async function loadHistorialRango(
  prisma: ReturnType<typeof getPrisma>,
  perCod: number,
  desde: string,
  hasta: string
) {
  const rows = await prisma.aud_dev_telemetria.findMany({
    where: {
      Per_Cod: perCod,
      Tel_Fecha_Hora: { gte: startOfDay(desde), lte: endOfDay(hasta) },
    },
    include: { tarea: { select: { Tar_Titulo: true } } },
    orderBy: { Tel_Fecha_Hora: "desc" },
    take: 500,
  });

  return rows.map((t) => ({
    Tel_Cod: t.Tel_Cod,
    Per_Cod: t.Per_Cod,
    Tar_Cod: t.Tar_Cod,
    Tar_Titulo: t.tarea?.Tar_Titulo || null,
    Tel_Fecha_Hora: t.Tel_Fecha_Hora,
    /** Hora de Guayaquil, lista para el dashboard (no UTC crudo). */
    Tel_Hora_Local: fmtFechaHoraZona(t.Tel_Fecha_Hora, {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }),
    Tel_Clicks: t.Tel_Clicks,
    Tel_Teclas: t.Tel_Teclas,
    Tel_Segundos_Activos: t.Tel_Segundos_Activos,
    Tel_Porc_Actividad: Number(t.Tel_Porc_Actividad),
    Tel_Ventana_Activa: t.Tel_Ventana_Activa,
    Tel_Proceso_Activo: t.Tel_Proceso_Activo,
    Tel_Es_IDE: t.Tel_Es_IDE,
    Tel_Lineas_Estimadas: t.Tel_Lineas_Estimadas,
    Tel_Captura_Ruta: t.Tel_Captura_Ruta,
    Tel_Captura_Url: toPublicCaptureUrl(t.Tel_Captura_Ruta),
    Tel_Estado: t.Tel_Estado,
    Tel_Mac_Address: t.Tel_Mac_Address || "",
  }));
}

async function loadHistorialDia(
  prisma: ReturnType<typeof getPrisma>,
  perCod: number,
  fecha: string
) {
  return loadHistorialRango(prisma, perCod, fecha, fecha);
}

function mapColaborador(p: {
  Per_Cod: number;
  Per_Car: string | null;
  persona: { Prs_Ape: string | null; Prs_Nom: string | null; Prs_Ced: string | null } | null;
  config: {
    Mon_Activo: number | null;
    Mon_Intervalo_Minutos: number | null;
    Mon_Captura_Pantalla: number | null;
  } | null;
}) {
  return {
    Per_Cod: p.Per_Cod,
    Nombre: `${p.persona?.Prs_Ape || ""} ${p.persona?.Prs_Nom || ""}`.trim(),
    Cedula: p.persona?.Prs_Ced || "",
    Cargo: p.Per_Car || "",
    Mon_Activo: p.config?.Mon_Activo ?? 0,
    Mon_Intervalo_Minutos: p.config?.Mon_Intervalo_Minutos ?? 5,
    Mon_Captura_Pantalla: p.config?.Mon_Captura_Pantalla ?? 1,
  };
}

/** Personal activo de la gestion (aud_panel_usuarios). Usado por la configuracion de ExaMonitor. */
export async function listColaboradores(dbDis: string, filtro = "") {
  const prisma = getPrisma(sanitizeDbDis(dbDis));
  await ensureHorarioSchema(prisma);
  await syncAllHorarios(prisma);

  const { listPerCodAsignables } = await import("./panel-usuarios");
  const gestion = (await listPerCodAsignables(dbDis)).map((m) => m.perCod);
  if (!gestion.length) return [];
  const rows = await prisma.personal.findMany({
    where: {
      Per_Est: "A",
      Per_Cod: { in: gestion },
      ...(filtro
        ? {
            OR: [
              { persona: { Prs_Nom: { contains: filtro } } },
              { persona: { Prs_Ape: { contains: filtro } } },
              { persona: { Prs_Ced: { contains: filtro } } },
            ],
          }
        : {}),
    },
    include: { persona: true, config: true },
    take: 80,
    orderBy: { Per_Cod: "asc" },
  });

  const reuniones = await reunionesDe(rows.map((p) => p.Per_Cod));
  const out = [];
  for (const p of rows) {
    let horario = mapHorarioRow(null);
    let monActivo = p.config?.Mon_Activo ?? 0;
    try {
      const extra = await prisma.$queryRawUnsafe<
        Array<{
          Mon_Activo: number | null;
          Mon_Horario_Activo: number | null;
          Mon_Hora_Inicio: string | null;
          Mon_Hora_Fin: string | null;
          Mon_Dias_Laborales: string | null;
          Mon_Almuerzo_Activo: number | null;
          Mon_Almuerzo_Inicio: string | null;
          Mon_Almuerzo_Fin: string | null;
        }>
      >(
        `SELECT Mon_Activo, Mon_Horario_Activo, Mon_Hora_Inicio, Mon_Hora_Fin, Mon_Dias_Laborales,
                Mon_Almuerzo_Activo, Mon_Almuerzo_Inicio, Mon_Almuerzo_Fin
         FROM aud_dev_monitoreo_config WHERE Per_Cod = ? LIMIT 1`,
        p.Per_Cod
      );
      if (extra[0]) {
        horario = mapHorarioRow({
          Mon_Horario_Activo: extra[0].Mon_Horario_Activo ?? 0,
          Mon_Hora_Inicio: extra[0].Mon_Hora_Inicio ?? undefined,
          Mon_Hora_Fin: extra[0].Mon_Hora_Fin ?? undefined,
          Mon_Dias_Laborales: extra[0].Mon_Dias_Laborales ?? undefined,
          Mon_Almuerzo_Activo: extra[0].Mon_Almuerzo_Activo ?? 0,
          Mon_Almuerzo_Inicio: extra[0].Mon_Almuerzo_Inicio ?? undefined,
          Mon_Almuerzo_Fin: extra[0].Mon_Almuerzo_Fin ?? undefined,
        });
        monActivo = Number(extra[0].Mon_Activo ?? monActivo) ? 1 : 0;
      }
    } catch {
      /* ok */
    }
    out.push({
      ...mapColaborador({ ...p, config: p.config ? { ...p.config, Mon_Activo: monActivo } : null }),
      ...horario,
      Mon_En_Horario: horario.Mon_Horario_Activo
        ? estaEnHorarioLaboral(horario)
          ? 1
          : 0
        : null,
      Mon_En_Almuerzo: horario.Mon_Horario_Activo
        ? estaEnAlmuerzo(horario)
          ? 1
          : 0
        : null,
      ...camposReunion(reuniones.get(p.Per_Cod)),
    });
  }
  return out;
}

/**
 * Quienes pueden recibir tareas: encargados, desarrolladores y atencion al cliente.
 */
export async function listAsignables(dbDis: string) {
  const { listPerCodAsignables } = await import("./panel-usuarios");
  const prisma = getPrisma(sanitizeDbDis(dbDis));
  const members = await listPerCodAsignables(dbDis);
  if (!members.length) return [];
  const perCodes = members.map((m) => m.perCod);
  const rolByPer = new Map(members.map((m) => [m.perCod, m.rol]));
  const rows = await prisma.personal.findMany({
    where: { Per_Cod: { in: perCodes }, Per_Est: "A" },
    include: { persona: true, config: true },
  });
  const order = new Map(perCodes.map((id, i) => [id, i]));
  return rows
    .map((p) => ({ ...mapColaborador(p), Rol: rolByPer.get(p.Per_Cod) || "developer" }))
    .sort((a, b) => (order.get(a.Per_Cod) ?? 99) - (order.get(b.Per_Cod) ?? 99));
}

export async function isAsignableTeamMember(dbDis: string, perCod: number): Promise<boolean> {
  if (!perCod || perCod <= 0) return false;
  const asignables = await listAsignables(dbDis);
  return asignables.some((a) => a.Per_Cod === perCod);
}
