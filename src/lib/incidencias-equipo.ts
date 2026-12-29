import type { PrismaClient } from "@prisma/client";
import { redactarDatosIncidencia } from "./codex-fallback";
import { getPrisma, sanitizeDbDis } from "./db";
import {
  addIncidenciaEvento,
  crearTareaDesdeIncidencia,
  enFila,
  IncidenciaTomadaError,
  listIncidenciaEventos,
  listIncidencias,
  verificarProyectoActivo,
  type IncidenciaView,
} from "./incidencias";
import { setTareaAsignados } from "./tareas";

/** Incidencias para ExaMonitor: sin IPs, con los datos sensibles ocultos y con su responsable. */

export type SituacionIncidencia = "libre" | "mia" | "tomada" | "cerrada";
type TareaIncidencia = { Tar_Cod: number; estado: string; responsables: Array<{ perCod: number; nombre: string }> };

const CACHE_MS = 45_000;
const SYNC_MS = 3 * 60_000;
type Datos = Awaited<ReturnType<typeof listIncidencias>>;
const cache = new Map<string, { at: number; sync: number; datos: Promise<Datos> }>();

/** Leer los logs es costoso: se comparte entre personas y se sincroniza cada pocos minutos. */
function cargar(db: string, ahora = Date.now()): Promise<Datos> {
  const previo = cache.get(db);
  if (previo && ahora - previo.at < CACHE_MS) return previo.datos;
  const sync = !previo || ahora - previo.sync >= SYNC_MS;
  const datos = listIncidencias(db, { sync, tomadasPrimero: true });
  cache.set(db, { at: ahora, sync: sync ? ahora : previo!.sync, datos });
  datos.catch(() => cache.delete(db));
  return datos;
}

export function olvidarIncidencias(db: string) {
  const previo = cache.get(sanitizeDbDis(db));
  if (previo) previo.at = 0;
}

async function tareasDe(prisma: PrismaClient, codigos: number[]) {
  const out = new Map<number, TareaIncidencia>();
  if (!codigos.length) return out;
  const rows = await prisma.$queryRawUnsafe<
    Array<{ Tar_Cod: number | bigint; Estado: string | null; Per_Cod: number | bigint | null; Nombre: string | null }>
  >(
    `SELECT t.Tar_Cod, CONVERT(t.Tar_Estado USING utf8mb4) AS Estado, a.Per_Cod,
            CONVERT(TRIM(CONCAT(IFNULL(p.Prs_Ape,''), ' ', IFNULL(p.Prs_Nom,''))) USING utf8mb4) AS Nombre
     FROM aud_tareas t
     LEFT JOIN aud_tareas_asignadas a ON a.Tar_Cod = t.Tar_Cod AND a.Tas_Est = 'A'
     LEFT JOIN personal per ON per.Per_Cod = a.Per_Cod
     LEFT JOIN persona p ON p.Prs_Cod = per.Prs_Cod
     WHERE t.Tar_Est = 'A' AND t.Tar_Cod IN (${codigos.map(() => "?").join(",")})`,
    ...codigos
  );
  for (const r of rows) {
    const cod = Number(r.Tar_Cod);
    const tarea = out.get(cod) || { Tar_Cod: cod, estado: r.Estado || "", responsables: [] };
    if (r.Per_Cod) tarea.responsables.push({ perCod: Number(r.Per_Cod), nombre: (r.Nombre || "").trim() || "Sin nombre" });
    out.set(cod, tarea);
  }
  return out;
}

export function situacionDe(
  inc: Pick<IncidenciaView, "Inc_Estado">,
  tarea: TareaIncidencia | undefined,
  perCod: number
): SituacionIncidencia {
  if (inc.Inc_Estado === "Resuelta" || inc.Inc_Estado === "Ignorada" || tarea?.estado === "Finalizada") return "cerrada";
  if (!tarea?.responsables.length) return "libre";
  return tarea.responsables.some((r) => r.perCod === perCod) ? "mia" : "tomada";
}

function resumen(inc: IncidenciaView, tarea: TareaIncidencia | undefined, perCod: number) {
  return {
    Inc_Cod: inc.Inc_Cod,
    Nivel: inc.Inc_Nivel,
    Titulo: redactarDatosIncidencia(inc.Inc_Titulo),
    Archivo: inc.Inc_Archivo,
    Linea: inc.Inc_Linea,
    Primera_Vez: inc.Inc_Primera_Vez,
    Ultima_Vez: inc.Inc_Ultima_Vez,
    Ocurrencias: inc.Inc_Ocurrencias,
    Estado: inc.Inc_Estado,
    Proyecto: inc.Inc_Proyecto || "",
    Proyecto_Nombre: inc.Inc_Proyecto_Label,
    Tar_Cod: tarea?.Tar_Cod ?? null,
    Tar_Estado: tarea?.estado ?? null,
    Responsable: tarea?.responsables.map((r) => r.nombre).join(", ") || "",
    Empresas: inc.empresasAfectadas.length,
    situacion: situacionDe(inc, tarea, perCod),
  };
}

export async function incidenciasEquipo(dbDis: string, perCod: number) {
  const db = sanitizeDbDis(dbDis);
  const { incidencias, kpis } = await cargar(db);
  const tareas = await tareasDe(getPrisma(db), [...new Set(incidencias.flatMap((i) => (i.Tar_Cod ? [Number(i.Tar_Cod)] : [])))]);
  return {
    incidencias: incidencias.map((i) => resumen(i, tareas.get(Number(i.Tar_Cod)), perCod)),
    total: kpis.total,
  };
}

export async function detalleIncidenciaEquipo(dbDis: string, incCod: number, perCod: number) {
  const db = sanitizeDbDis(dbDis);
  const inc = (await cargar(db)).incidencias.find((i) => i.Inc_Cod === incCod);
  if (!inc) return null;
  const tareas = await tareasDe(getPrisma(db), inc.Tar_Cod ? [Number(inc.Tar_Cod)] : []);
  const eventos = await listIncidenciaEventos(db, incCod);
  return {
    ...resumen(inc, tareas.get(Number(inc.Tar_Cod)), perCod),
    Mensaje: redactarDatosIncidencia(inc.Inc_Mensaje).slice(0, 6000),
    Solucion: inc.Inc_Solucion ? redactarDatosIncidencia(inc.Inc_Solucion).slice(0, 6000) : "",
    Empresas_Detalle: inc.empresasAfectadas.slice(0, 20).map((e) => ({
      nombre: e.nombre || `Empresa ${e.codigo}`,
      registros: e.registros,
    })),
    Eventos: eventos.slice(0, 15).map((e) => ({
      tipo: e.Eve_Tipo,
      detalle: redactarDatosIncidencia(e.Eve_Detalle || "").slice(0, 3000),
      fecha: e.Eve_Fecha,
    })),
  };
}

/** Asigna la incidencia a quien la pide: crea su tarea, o toma la que ya existe sin responsable. */
export async function tomarIncidencia(
  dbDis: string,
  opts: { incCod: number; perCod: number; usuCod: number; nombre: string }
): Promise<{ Tar_Cod: number; nueva: boolean }> {
  try {
    return await enFila(`tomar:${opts.incCod}`, () => tomar(sanitizeDbDis(dbDis), opts));
  } finally {
    olvidarIncidencias(dbDis);
  }
}

async function tomar(db: string, opts: { incCod: number; perCod: number; usuCod: number; nombre: string }) {
  await verificarProyectoActivo(db, opts.incCod);
  const prisma = getPrisma(db);
  const [inc] = await prisma.$queryRawUnsafe<Array<{ Inc_Estado: string; Tar_Cod: number | null }>>(
    `SELECT Inc_Estado, Tar_Cod FROM aud_incidencias WHERE Inc_Cod = ? AND Inc_Est = 'A' LIMIT 1`,
    opts.incCod
  );
  if (!inc) throw new IncidenciaTomadaError("La incidencia ya no está en la bandeja.");
  if (inc.Inc_Estado === "Resuelta" || inc.Inc_Estado === "Ignorada") {
    throw new IncidenciaTomadaError(`La incidencia está ${inc.Inc_Estado.toLowerCase()}; no se puede tomar.`);
  }

  const cod = Number(inc.Tar_Cod || 0);
  if (cod) {
    const tarea = (await tareasDe(prisma, [cod])).get(cod);
    if (tarea) {
      if (tarea.responsables.some((r) => r.perCod === opts.perCod)) return { Tar_Cod: cod, nueva: false };
      if (tarea.responsables.length) {
        throw new IncidenciaTomadaError(`Ya la tiene ${tarea.responsables.map((r) => r.nombre).join(", ")}.`);
      }
      if (tarea.estado === "Finalizada") throw new IncidenciaTomadaError("La tarea de esta incidencia ya está finalizada.");
      await setTareaAsignados(db, cod, [opts.perCod]);
      await addIncidenciaEvento(db, opts.incCod, "tomada", `${opts.nombre} tomó la incidencia desde ExaMonitor.`);
      return { Tar_Cod: cod, nueva: false };
    }
    // La tarea se eliminó: la incidencia vuelve a estar libre.
    await prisma.$executeRawUnsafe(
      `UPDATE aud_incidencias SET Tar_Cod = NULL, Inc_Estado = 'En revision' WHERE Inc_Cod = ? AND Tar_Cod = ?`,
      opts.incCod,
      cod
    );
  }

  const res = await crearTareaDesdeIncidencia(db, {
    incCod: opts.incCod,
    perCodAsignar: opts.perCod,
    usuCreador: opts.usuCod,
  });
  if (res.already) throw new IncidenciaTomadaError();
  await addIncidenciaEvento(db, opts.incCod, "tomada", `${opts.nombre} tomó la incidencia desde ExaMonitor.`);
  return { Tar_Cod: res.Tar_Cod, nueva: true };
}
