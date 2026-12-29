import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth/session";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { publishAsignacion, publishEvent } from "@/lib/events";
import { tareaContexto } from "@/lib/event-context";
import { GeminiGenerationError } from "@/lib/brief/gemini";
import { tasksDbDis } from "@/lib/empresa";
import {
  IA_ANALISIS,
  IA_PROPUESTA,
  analizarIncidencia,
  getIncidenciaPropuesta,
  listIncidenciaEventos,
  registrarHitoIncidencia,
  proponerCorreccionCursor,
  crearTareaDesdeIncidencia,
  esIncProyecto,
  IncidenciaTomadaError,
  listIncidencias,
  ProyectoInactivoError,
  verificarProyectoActivo,
  reiniciarIncidencias,
  resolverIncidenciaConSolucion,
  updateIncidenciaEstado,
  type IncEstado,
} from "@/lib/incidencias";
import { listAsignables } from "@/lib/tareas";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) {
      return NextResponse.json({ success: false, message: "No autenticado" }, { status: 401 });
    }
    if (!hasRolePermission(session, "incidencias.ver")) {
      return NextResponse.json({ success: false, message: "Tu rol no tiene acceso a incidencias." }, { status: 403 });
    }
    const canManage = hasRolePermission(session, "incidencias.gestionar");
    const sp = req.nextUrl.searchParams;
    const db = tasksDbDis(sp.get("Ses_Dat_Dis"));
    const estado = sp.get("estado") || "todos";
    const nivel = sp.get("nivel") || "todos";
    const proyecto = sp.get("proyecto") || "todos";
    const fechaDesde = sp.get("fechaDesde") || "";
    const fechaHasta = sp.get("fechaHasta") || "";
    const q = sp.get("q") || "";
    const sync = canManage && sp.get("sync") !== "0";
    const withAssignees = canManage && sp.get("assignees") === "1" &&
      hasRolePermission(session, "tareas.crear") && hasRolePermission(session, "tareas.asignar");
    const eventIncCod = Number(sp.get("eventos"));
    if (Number.isSafeInteger(eventIncCod) && eventIncCod > 0) {
      const eventos = await listIncidenciaEventos(db, eventIncCod);
      const propuesta = await getIncidenciaPropuesta(db, eventIncCod);
      return NextResponse.json({ success: true, eventos, propuesta });
    }

    const data = await listIncidencias(db, { estado, nivel, proyecto, fechaDesde, fechaHasta, q, sync });
    const payload: Record<string, unknown> = {
      success: true,
      db,
      ...data,
    };
    if (withAssignees) {
      payload.asignables = await listAsignables(db);
    }
    return NextResponse.json(payload);
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : "Error";
    return NextResponse.json({ success: false, message: mensaje }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) {
      return NextResponse.json({ success: false, message: "No autenticado" }, { status: 401 });
    }
    if (!hasRolePermission(session, "incidencias.gestionar")) {
      return NextResponse.json({ success: false, message: "Tu rol no puede gestionar incidencias." }, { status: 403 });
    }
    const body = await req.json();
    const db = tasksDbDis(body.Ses_Dat_Dis);
    const action = String(body.action || "");

    if (action === "reiniciar") {
      const proyecto = body.proyecto;
      if (!esIncProyecto(proyecto)) {
        return NextResponse.json({ success: false, message: "Selecciona un proyecto para reiniciar." }, { status: 400 });
      }
      return NextResponse.json({ success: true, ...(await reiniciarIncidencias(db, proyecto)) });
    }

    // Ningún cambio sobre incidencias de un proyecto deshabilitado (p. ej. Ofsercont).
    const incAccion = Number(body.Inc_Cod);
    if (Number.isSafeInteger(incAccion) && incAccion > 0) await verificarProyectoActivo(db, incAccion);

    if (action === "registrar_hito") {
      if (!hasRolePermission(session, "tareas.crear")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede registrar hitos." }, { status: 403 });
      }
      const incCod = Number(body.Inc_Cod);
      const tipo = body.tipo;
      const referencia = String(body.referencia || "").trim();
      if (!Number.isSafeInteger(incCod) || incCod <= 0 || !["mr", "despliegue"].includes(tipo) || !referencia || referencia.length > 500) {
        return NextResponse.json({ success: false, message: "Indica un tipo y una referencia válida de hasta 500 caracteres." }, { status: 400 });
      }
      await registrarHitoIncidencia(db, incCod, tipo, referencia);
      return NextResponse.json({ success: true });
    }

    if (action === "cursor_proponer") {
      if (!hasRolePermission(session, "tareas.crear")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede solicitar correcciones." }, { status: 403 });
      }
      const incCod = Number(body.Inc_Cod);
      if (!Number.isSafeInteger(incCod) || incCod <= 0) {
        return NextResponse.json({ success: false, message: "Inc_Cod invalido" }, { status: 400 });
      }
      const proveedor = body.proveedor ?? "auto";
      if (!IA_PROPUESTA.includes(proveedor)) {
        return NextResponse.json({ success: false, message: "Proveedor de corrección no válido." }, { status: 400 });
      }
      return NextResponse.json({ success: true, ...(await proponerCorreccionCursor(db, incCod, proveedor)) });
    }

    if (action === "analizar") {
      const incCod = Number(body.Inc_Cod);
      if (!Number.isSafeInteger(incCod) || incCod <= 0) {
        return NextResponse.json({ success: false, message: "Inc_Cod invalido" }, { status: 400 });
      }
      const proveedor = body.proveedor ?? "auto";
      if (!IA_ANALISIS.includes(proveedor)) {
        return NextResponse.json({ success: false, message: "Proveedor de análisis no válido." }, { status: 400 });
      }
      return NextResponse.json({ success: true, ...(await analizarIncidencia(db, incCod, proveedor)) });
    }

    if (action === "crear_tarea") {
      if (!hasRolePermission(session, "tareas.crear")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede crear tareas." }, { status: 403 });
      }
      if (body.perCodAsignar && !hasRolePermission(session, "tareas.asignar")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede asignar tareas." }, { status: 403 });
      }
      const perCodAsignar = body.perCodAsignar ? Number(body.perCodAsignar) : undefined;
      const res = await crearTareaDesdeIncidencia(db, {
        incCod: body.Inc_Cod ? Number(body.Inc_Cod) : undefined,
        fingerprint: body.fingerprint ? String(body.fingerprint) : undefined,
        perCodAsignar,
        usuCreador: body.usuCreador ? Number(body.usuCreador) : undefined,
        prioridad: body.prioridad ? String(body.prioridad) : undefined,
        titulo: body.titulo ? String(body.titulo) : undefined,
      });
      if (!res.already) {
        const titulo = res.tarea?.Tar_Titulo || "error EXA";
        const ctx = await tareaContexto(db, res.Tar_Cod);
        const autor = session?.name || "Alguien";
        if (perCodAsignar && perCodAsignar > 0) {
          publishAsignacion({
            kind: "tarea",
            title: "Tarea desde incidencia",
            message: ctx.asignadoA
              ? `${autor} creó una tarea a partir de una incidencia y la asignó a ${ctx.asignadoA}.`
              : `${autor} creó una tarea a partir de una incidencia y la asignó.`,
            db,
            tarCod: res.Tar_Cod,
            perCod: perCodAsignar,
            estado: res.tarea?.Tar_Estado,
            actor: session?.name,
            titulo: ctx.titulo || titulo,
            prioridad: ctx.prioridad,
            asignadoA: ctx.asignadoA,
            fechaFin: ctx.fechaFin,
          });
        } else {
          publishEvent({
            type: "tarea_creada",
            title: "Tarea desde incidencia",
            message: `${autor} creó una tarea a partir de una incidencia (sin asignar).`,
            db,
            tarCod: res.Tar_Cod,
            estado: res.tarea?.Tar_Estado,
            actor: session?.name,
            kind: "tarea",
            titulo: ctx.titulo || titulo,
            prioridad: ctx.prioridad,
            fechaFin: ctx.fechaFin,
          });
        }
      }
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "estado") {
      const incCod = Number(body.Inc_Cod || 0);
      const estado = String(body.estado || "") as IncEstado;
      if (!incCod || !estado) {
        return NextResponse.json(
          { success: false, message: "Inc_Cod y estado requeridos" },
          { status: 400 }
        );
      }
      if (estado === "Resuelta") {
        const resolved = await resolverIncidenciaConSolucion(db, incCod);
        return NextResponse.json({ success: true, ...resolved });
      }
      await updateIncidenciaEstado(db, incCod, estado);
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ success: false, message: "Accion desconocida" }, { status: 400 });
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : "Error";
    const status = err instanceof GeminiGenerationError ? err.status : err instanceof ProyectoInactivoError || err instanceof IncidenciaTomadaError ? 409 : 500;
    return NextResponse.json({ success: false, message: mensaje }, { status });
  }
}
