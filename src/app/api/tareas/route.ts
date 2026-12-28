import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth/session";
import { resolvePerCod } from "@/lib/auth/resolvePer";
import { matchTeamMember } from "@/lib/auth/users";
import { publishAsignacion, publishEvent } from "@/lib/events";
import { tareaContexto } from "@/lib/event-context";
import { listOfsercontCatalogo } from "@/lib/brief/catalog";
import { generateTareaBrief } from "@/lib/brief/generate";
import { tasksDbDis, tasksEmpCod } from "@/lib/empresa";
import { developerUpdatePermission } from "@/lib/tarea-permissions";
import { esTareaProyecto, type TareaProyecto } from "@/lib/tarea-proyectos";
import { estadoTrasAvance } from "@/lib/standby";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { AdjuntoTemporalError, prepareTareaDrafts } from "@/lib/tarea-adjuntos-temporales";
import { contenidoAvanceTarea, descripcionDeTarea, MencionInvalidaError, publicarMenciones, validarMenciones } from "@/lib/tarea-menciones";
import { puedeLeerPorMencion } from "@/lib/tarea-lectores-mencion";
import {
  AsignacionInvalidaError,
  TareaDescripcionEnConflictoError,
  attachEvidenciasTarea,
  createTarea,
  deleteTarea,
  descripcionAvanceDesdeBody,
  getTareaDetalle,
  getTareaAccess,
  isAsignableTeamMember,
  kpisTareas,
  leerPlazoTarea,
  listAsignables,
  listTareas,
  ponerTareaEnStandby,
  registrarAvance,
  salirDeStandby,
  setTareaAsignados,
  updateTarea,
} from "@/lib/tareas";

export const dynamic = "force-dynamic";

async function developerAccess(db: string, tarCod: number, session: NonNullable<Awaited<ReturnType<typeof getSessionFromRequest>>>) {
  const ownAccess = await getTareaAccess(db, tarCod, session.usuCod);
  if (!ownAccess || ownAccess.isCreator) return ownAccess;
  const perCod = await resolvePerCod(db, {
    perCod: session.perCod > 0 ? session.perCod : undefined,
    prsCod: session.prsCod,
    cedula: session.cedula,
    nameMatch: matchTeamMember(session.name)?.nameMatch,
  });
  return getTareaAccess(db, tarCod, session.usuCod, perCod);
}

export async function GET(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return NextResponse.json({ success: false, message: "No autenticado" }, { status: 401 });
    if (!hasRolePermission(session, "tareas.ver")) {
      return NextResponse.json({ success: false, message: "Tu rol no tiene acceso a tareas." }, { status: 403 });
    }
    if (session.role === "developer" && session.usuCod <= 0) {
      return NextResponse.json({ success: false, message: "Usuario sin identificador" }, { status: 403 });
    }
    const sp = req.nextUrl.searchParams;
    const db = tasksDbDis();

    if (sp.get("catalogo") === "ofsercont") {
      const modulos = await listOfsercontCatalogo(db);
      return NextResponse.json({ success: true, db, modulos });
    }

    const detalleCod = parseInt(sp.get("detalle") || "0", 10);
    if (detalleCod > 0) {
      let soloLectura = false;
      if (session.role === "developer") {
        const access = await developerAccess(db, detalleCod, session);
        if (!access?.isCreator && !access?.isAssigned) {
          soloLectura = !!access && await puedeLeerPorMencion(db, detalleCod, session.usuCod);
          if (!soloLectura) return NextResponse.json({ success: false, message: "Tarea no encontrada" }, { status: 404 });
        }
      }
      const canViewCapturas = !soloLectura && hasRolePermission(session, "monitoreo.ver");
      const capturasDias = parseInt(sp.get("capturas_dias") || "7", 10);
      const capturasDesde = sp.get("capturas_desde") || sp.get("desde") || null;
      const capturasHasta = sp.get("capturas_hasta") || sp.get("hasta") || null;
      const detalle = await getTareaDetalle(db, detalleCod, {
        capturasDias,
        capturasDesde,
        capturasHasta,
        includeCapturas: canViewCapturas,
        capturasLimit: parseInt(sp.get("capturas_limit") || "80", 10) || 80,
      });
      if (!detalle) {
        return NextResponse.json({ success: false, message: "Tarea no encontrada" }, { status: 404 });
      }
      return NextResponse.json({
        success: true,
        db,
        can_view_capturas: canViewCapturas,
        solo_lectura_por_mencion: soloLectura,
        ...detalle,
      });
    }

    const empCod = tasksEmpCod(sp.get("Emp_Cod"));
    const perCod = parseInt(sp.get("Per_Cod") || "0", 10) || undefined;
    const estado = sp.get("estado") || "todos";
    const plazo = sp.get("plazo") || "todos";
    const proyecto = sp.get("proyecto") || "todos";
    const q = sp.get("q") || "";
    const desde = sp.get("desde") || undefined;
    const hasta = sp.get("hasta") || undefined;
    const withKpis = sp.get("kpis") === "1";

    const usuCreador = session.role === "developer" ? session.usuCod : undefined;
    const tareas = await listTareas(db, { empCod, perCod, estado, plazo, proyecto, q, usuCreador, desde, hasta });
    const payload: Record<string, unknown> = {
      success: true,
      db,
      Emp_Cod: empCod,
      tareas,
    };
    if (withKpis) payload.kpis = await kpisTareas(db, empCod, { usuCreador, desde, hasta });
    return NextResponse.json(payload);
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : "Error";
    return NextResponse.json({ success: false, message: mensaje }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const db = tasksDbDis();
    const action = String(body.action || "create");
    const empCod = tasksEmpCod(body.empCod ?? body.Emp_Cod);
    const session = await getSessionFromRequest(req);
    if (!session) return NextResponse.json({ success: false, message: "No autenticado" }, { status: 401 });
    if (!hasRolePermission(session, "tareas.ver")) {
      return NextResponse.json({ success: false, message: "Tu rol no tiene acceso a tareas." }, { status: 403 });
    }
    if (session.role === "developer" && session.usuCod <= 0) {
      return NextResponse.json({ success: false, message: "Usuario sin identificador" }, { status: 403 });
    }

    if (action === "create") {
      if (!hasRolePermission(session, "tareas.crear")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede crear tareas." }, { status: 403 });
      }
      if ((body.perCodAsignar !== undefined || body.asignados !== undefined || body.Per_Cod !== undefined) &&
          !hasRolePermission(session, "tareas.asignar")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede asignar tareas." }, { status: 403 });
      }
      if (session.role === "developer" &&
          (body.perCodAsignar !== undefined || body.asignados !== undefined || body.Per_Cod !== undefined)) {
        return NextResponse.json({ success: false, message: "No puedes asignar tareas." }, { status: 403 });
      }
      const titulo = String(body.titulo || "").trim();
      if (!titulo) {
        return NextResponse.json({ success: false, message: "Titulo requerido" }, { status: 400 });
      }
      const proyecto = body.proyecto;
      if (proyecto != null && !esTareaProyecto(proyecto)) {
        return NextResponse.json({ success: false, message: "Proyecto inválido." }, { status: 400 });
      }
      const perCodAsignar = session.role === "developer"
        ? await resolvePerCod(db, {
            perCod: session.perCod > 0 ? session.perCod : undefined,
            prsCod: session.prsCod,
            cedula: session.cedula,
            nameMatch: matchTeamMember(session.name)?.nameMatch,
          })
        : body.perCodAsignar ? Number(body.perCodAsignar) : undefined;
      if (session.role === "developer" && !perCodAsignar) {
        return NextResponse.json({ success: false, message: "Tu usuario no tiene ficha en personal para asignarte la tarea." }, { status: 409 });
      }
      const usuCreador = session.role !== "developer" && body.usuCreador
        ? Number(body.usuCreador)
        : session.usuCod || undefined;
      const mencion = await validarMenciones(db, session.usuCod, String(body.descripcion ?? ""));
      const temporales = prepareTareaDrafts(session.usuCod, mencion.texto,
        Array.isArray(body.adjuntosTemporales) ? body.adjuntosTemporales.map(String) : []);
      const tarea = await createTarea(db, {
        titulo,
        descripcion: temporales ? "" : mencion.texto,
        prioridad: body.prioridad,
        complejidad: body.complejidad,
        proyecto: proyecto ?? undefined,
        fechaInicio: body.fechaInicio,
        fechaFin: body.fechaFin,
        estado:
          body.estado === "Standby"
            ? "Standby"
            : session.role === "developer"
              ? "Pendiente"
              : body.estado,
        empCod,
        usuCreador,
        perCodAsignar,
        prepararAdjuntos: temporales?.persist,
        lectoresMencion: mencion.lectores,
      }).catch((error) => {
        temporales?.rollback();
        throw error;
      });
      temporales?.commit();

      const ctx = await tareaContexto(db, tarea.Tar_Cod);
      publicarMenciones(db, tarea.Tar_Cod, session, mencion.destinatarios, { ...ctx, titulo: tarea.Tar_Titulo });
      const autor = session?.name || "Alguien";
      if (perCodAsignar && perCodAsignar > 0) {
        publishAsignacion({
          kind: "tarea",
          title: "Nueva tarea asignada",
          message: ctx.asignadoA
            ? `${autor} creó la tarea y la asignó a ${ctx.asignadoA}.`
            : `${autor} creó la tarea y la asignó.`,
          db,
          tarCod: tarea.Tar_Cod,
          perCod: perCodAsignar,
          estado: tarea.Tar_Estado,
          actor: session?.name,
          titulo: tarea.Tar_Titulo,
          prioridad: ctx.prioridad || tarea.Tar_Prioridad,
          asignadoA: ctx.asignadoA,
          fechaFin: ctx.fechaFin,
        });
      } else {
        publishEvent({
          type: "tarea_creada",
          title: "Nueva tarea",
          message: `${autor} creó una tarea sin asignar.`,
          db,
          tarCod: tarea.Tar_Cod,
          estado: tarea.Tar_Estado,
          actor: session?.name,
          kind: "tarea",
          titulo: tarea.Tar_Titulo,
          prioridad: ctx.prioridad || tarea.Tar_Prioridad,
          fechaFin: ctx.fechaFin,
        });
      }
      return NextResponse.json({ success: true, tarea });
    }

    if (action === "attach_evidencias") {
      if (!hasRolePermission(session, "tareas.editar")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede editar tareas." }, { status: 403 });
      }
      const tarCod = Number(body.Tar_Cod || 0);
      const rutas = Array.isArray(body.adjuntos) ? body.adjuntos.map(String) : [];
      if (!tarCod) return NextResponse.json({ success: false, message: "Tar_Cod requerido" }, { status: 400 });
      if (session.role === "developer") {
        const access = await getTareaAccess(db, tarCod, session.usuCod);
        if (!access?.isCreator) {
          return NextResponse.json({ success: false, message: "No puedes adjuntar evidencias a esa tarea." }, { status: 403 });
        }
      }
      const res = await attachEvidenciasTarea(db, tarCod, rutas);
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "update") {
      const tarCod = Number(body.Tar_Cod || 0);
      if (!tarCod) return NextResponse.json({ success: false, message: "Tar_Cod requerido" }, { status: 400 });

      const patch: {
        titulo?: string;
        descripcion?: string;
        prioridad?: string;
        complejidad?: string;
        proyecto?: TareaProyecto | null;
        fechaInicio?: string;
        fechaFin?: string | null;
        estado?: string;
        apoyoPerCod?: number | null;
        adjuntos?: string[];
      } = {};
      if (body.titulo != null) patch.titulo = String(body.titulo);
      if (body.descripcion != null) patch.descripcion = String(body.descripcion);
      if (body.prioridad != null) patch.prioridad = String(body.prioridad);
      if (body.complejidad != null) patch.complejidad = String(body.complejidad);
      const proyecto = body.proyecto;
      if (proyecto !== undefined) {
        if (proyecto !== null && !esTareaProyecto(proyecto)) {
          return NextResponse.json({ success: false, message: "Proyecto inválido." }, { status: 400 });
        }
        patch.proyecto = proyecto;
      }
      if (body.fechaInicio != null) patch.fechaInicio = String(body.fechaInicio);
      if (body.fechaFin !== undefined) patch.fechaFin = body.fechaFin ? String(body.fechaFin) : null;
      if (body.estado != null && body.estado !== "") patch.estado = String(body.estado);
      if (Array.isArray(body.adjuntos)) patch.adjuntos = body.adjuntos.map(String);

      const rawApoyo = body.apoyoPerCod !== undefined ? body.apoyoPerCod : body.Apoyo_Per_Cod;
      const wantsApoyo = rawApoyo !== undefined;
      if (wantsApoyo) {
        const vacio = rawApoyo === null || rawApoyo === "" || rawApoyo === 0 || rawApoyo === "0";
        const n = vacio ? null : Number(rawApoyo);
        if (n !== null && (!Number.isInteger(n) || n <= 0)) {
          return NextResponse.json({ success: false, message: "Apoyo invalido" }, { status: 400 });
        }
        patch.apoyoPerCod = n;
      }

      const contentKeys = ["titulo", "descripcion", "prioridad", "complejidad", "proyecto", "fechaInicio", "fechaFin", "adjuntos"] as const;
      const touchesContent = contentKeys.some((k) => patch[k] !== undefined);
      const wantsAssign =
        body.perCodAsignar !== undefined ||
        body.asignados !== undefined ||
        body.Per_Cod !== undefined;
      if (touchesContent && !hasRolePermission(session, "tareas.editar")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede editar tareas." }, { status: 403 });
      }
      if (patch.estado !== undefined && !hasRolePermission(session, "tareas.avance")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede cambiar el estado." }, { status: 403 });
      }
      if (wantsApoyo && !hasRolePermission(session, "tareas.editar")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede editar tareas." }, { status: 403 });
      }
      if (wantsAssign && !hasRolePermission(session, "tareas.asignar")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede asignar tareas." }, { status: 403 });
      }
      if (Object.keys(patch).length === 0 && !wantsAssign) {
        return NextResponse.json({ success: false, message: "Sin campos para actualizar" }, { status: 400 });
      }

      if (session.role === "developer") {
        const access = await developerAccess(db, tarCod, session);
        const permission = developerUpdatePermission(access, {
          touchesContent,
          changesState: patch.estado !== undefined,
          nextState: patch.estado,
        });
        if (permission === "forbidden") {
          return NextResponse.json({ success: false, message: "No puedes editar esa tarea." }, { status: 403 });
        }
        if (permission === "unassigned") {
          return NextResponse.json({ success: false, message: "No puedes marcar una tarea sin asignar como asignada." }, { status: 400 });
        }
        // El apoyo solo lo marca quien participa en la tarea (creador o asignado).
        if (wantsApoyo && !access?.isCreator && !access?.isAssigned) {
          return NextResponse.json({ success: false, message: "No puedes editar esa tarea." }, { status: 403 });
        }
      }

      // El apoyo debe ser una persona del equipo autorizado (misma regla que asignación).
      if (patch.apoyoPerCod != null) {
        const okApoyo = await isAsignableTeamMember(db, patch.apoyoPerCod);
        if (!okApoyo) {
          return NextResponse.json(
            { success: false, message: "El apoyo debe ser un miembro del equipo autorizado." },
            { status: 400 }
          );
        }
      }

      let perCods: number[] = [];
      if (wantsAssign) {
        const codigos = Array.isArray(body.asignados)
          ? body.asignados
          : [body.perCodAsignar != null && body.perCodAsignar !== "" ? body.perCodAsignar : body.Per_Cod];
        perCods = codigos.map(Number).filter((n: number) => n > 0);
      }

      let descripcionAnterior: string | null | undefined;
      let destinatarios: number[] = [];
      let lectoresMencion: number[] | undefined;
      if (patch.descripcion !== undefined || patch.adjuntos !== undefined) {
        const actual = await descripcionDeTarea(db, tarCod);
        if (!actual) return NextResponse.json({ success: false, message: "Tarea no encontrada." }, { status: 404 });
        if (patch.descripcion !== undefined) {
          const mencion = await validarMenciones(db, session.usuCod, patch.descripcion, actual.descripcion);
          if (mencion.lectores && perCods.length) {
            const asignables = new Set((await listAsignables(db)).map((user) => user.Per_Cod));
            if (perCods.some((cod) => !asignables.has(cod))) throw new AsignacionInvalidaError();
          }
          patch.descripcion = mencion.texto;
          destinatarios = mencion.destinatarios;
          lectoresMencion = mencion.lectores;
        }
        descripcionAnterior = actual.descripcion;
      }
      const antes = await tareaContexto(db, tarCod);
      let tarea = Object.keys(patch).length
        ? await updateTarea(db, tarCod, patch, { descripcionAnterior, lectoresMencion })
        : { Tar_Cod: tarCod };
      const autor = session?.name || "Alguien";

      let asignacionPublicada = false;
      let desasignada = false;
      if (wantsAssign) {
        try {
          const asig = await setTareaAsignados(db, tarCod, perCods);
          tarea = { ...tarea, ...asig };
          if (perCods.length) {
            const despues = await tareaContexto(db, tarCod);
            publishAsignacion({
              kind: "tarea",
              title: "Tarea asignada",
              message: despues.asignadoA
                ? `${autor} asignó la tarea a ${despues.asignadoA}.`
                : `${autor} asignó la tarea.`,
              db,
              tarCod,
              perCod: perCods[0],
              estado: asig.Tar_Estado,
              actor: session?.name,
              titulo: despues.titulo || antes.titulo,
              prioridad: despues.prioridad || antes.prioridad,
              asignadoA: despues.asignadoA,
              fechaFin: despues.fechaFin,
            });
            asignacionPublicada = true;
          } else {
            desasignada = true;
          }
        } catch (e) {
          if (e instanceof AsignacionInvalidaError) {
            return NextResponse.json({ success: false, message: e.message }, { status: 400 });
          }
          throw e;
        }
      }

      // Si solo se asignó, el aviso de asignación ya describe el cambio.
      if (!(asignacionPublicada && Object.keys(patch).length === 0)) {
        const estado = patch.estado || (tarea as { Tar_Estado?: string }).Tar_Estado;
        const cambios: string[] = [];
        if (patch.titulo !== undefined) cambios.push("título");
        if (patch.descripcion !== undefined) cambios.push("descripción");
        if (patch.prioridad !== undefined) cambios.push("prioridad");
        if (patch.complejidad !== undefined) cambios.push("complejidad");
        if (patch.proyecto !== undefined) cambios.push("proyecto");
        if (patch.fechaInicio !== undefined) cambios.push("fecha de inicio");
        if (patch.fechaFin !== undefined) cambios.push("plazo");
        if (patch.adjuntos !== undefined) cambios.push("adjuntos");
        if (patch.apoyoPerCod !== undefined) cambios.push("apoyo");
        if (desasignada) cambios.push("asignación (quedó sin responsable)");
        const despuesCtx = await tareaContexto(db, tarCod);
        publicarMenciones(db, tarCod, session, destinatarios, despuesCtx);
        publishEvent({
          type: patch.estado ? "estado_cambiado" : "tarea_actualizada",
          title: patch.estado ? "Estado actualizado" : "Tarea actualizada",
          message: patch.estado
            ? `${autor} cambió el estado de «${antes.estado || "—"}» a «${patch.estado}».`
            : cambios.length
              ? `${autor} modificó: ${cambios.join(", ")}.`
              : `${autor} guardó cambios en la tarea.`,
          db,
          tarCod,
          estado,
          estadoAnterior: patch.estado ? antes.estado : undefined,
          actor: session?.name,
          kind: "tarea",
          titulo: despuesCtx.titulo || antes.titulo,
          prioridad: despuesCtx.prioridad || antes.prioridad,
          asignadoA: despuesCtx.asignadoA,
          fechaFin: despuesCtx.fechaFin,
        });
      }
      return NextResponse.json({ success: true, tarea });
    }

    if (action === "delete") {
      if (!hasRolePermission(session, "tareas.eliminar")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede eliminar tareas." }, { status: 403 });
      }
      const tarCod = Number(body.Tar_Cod || 0);
      if (!tarCod) {
        return NextResponse.json({ success: false, message: "Tar_Cod requerido" }, { status: 400 });
      }
      let tarea: { Tar_Cod: number; Tar_Titulo: string };
      const antesBorrar = await tareaContexto(db, tarCod);
      try {
        tarea = await deleteTarea(db, tarCod);
      } catch (e) {
        if (e instanceof Error && e.message === "Tarea no encontrada") {
          return NextResponse.json({ success: false, message: e.message }, { status: 404 });
        }
        throw e;
      }
      publishEvent({
        type: "tarea_actualizada",
        title: "Tarea eliminada",
        message: `${session?.name || "Alguien"} eliminó la tarea${antesBorrar.asignadoA ? ` (estaba asignada a ${antesBorrar.asignadoA})` : ""}.`,
        db,
        tarCod,
        actor: session?.name,
        kind: "tarea",
        titulo: tarea.Tar_Titulo || antesBorrar.titulo,
        prioridad: antesBorrar.prioridad,
        estado: antesBorrar.estado,
        asignadoA: antesBorrar.asignadoA,
        sinEnlace: true,
      });
      return NextResponse.json({ success: true, tarea });
    }

    if (action === "avance") {
      if (!hasRolePermission(session, "tareas.avance")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede registrar avances." }, { status: 403 });
      }
      const tarCod = Number(body.Tar_Cod || 0);
      const porcentaje = Number(body.porcentaje ?? 0);
      if (!tarCod) return NextResponse.json({ success: false, message: "Tar_Cod requerido" }, { status: 400 });
      if (session.role === "developer") {
        const access = await developerAccess(db, tarCod, session);
        if (!access?.isCreator && !access?.isAssigned) {
          return NextResponse.json({ success: false, message: "No puedes registrar avances en esa tarea." }, { status: 403 });
        }
      }
      let apoyo: string | null = null;
      if (body.apoyoPerCod != null && body.apoyoPerCod !== "") {
        const apoyoPerCod = Number(body.apoyoPerCod);
        if (!Number.isSafeInteger(apoyoPerCod) || apoyoPerCod <= 0) {
          return NextResponse.json({ success: false, message: "Apoyo inválido." }, { status: 400 });
        }
        apoyo = (await listAsignables(db)).find((a) => a.Per_Cod === apoyoPerCod)?.Nombre || null;
        if (!apoyo) {
          return NextResponse.json({ success: false, message: "El apoyo debe ser un miembro del equipo autorizado." }, { status: 400 });
        }
      }
      // Standby: la tarea espera feedback/validacion y se queda sin fecha de fin.
      // Quien registra el avance no fija fecha: solo escribe el motivo.
      const notaStandby = String(body.standby ?? "").trim();
      // Si el avance cierra la tarea (100%) no se toca el plazo: la tarea queda finalizada.
      const enStandby = notaStandby.length > 0 && porcentaje < 100;
      const plazoAnterior = enStandby ? await leerPlazoTarea(db, tarCod) : null;
      const mencion = await validarMenciones(db, session.usuCod, contenidoAvanceTarea(body.realizado ?? body.descripcion));
      const descripcion = descripcionAvanceDesdeBody(body, tarCod, apoyo, {
        plazoAnterior,
        realizadoValidado: mencion.texto,
      });
      const resumen = String(body.realizado ?? body.descripcion ?? "").trim();
      const res = await registrarAvance(db, {
        tarCod,
        porcentaje,
        descripcion,
        usuCod: session?.usuCod || (body.usuCod ? Number(body.usuCod) : undefined),
        lectoresMencion: mencion.lectores,
      });
      if (enStandby) {
        // Standby: la tarea pasa a estado Standby (en pausa) y se queda sin fecha de fin.
        await ponerTareaEnStandby(db, tarCod);
      } else {
        // Un avance sin nota de standby reanuda la tarea (si estaba en pausa).
        await salirDeStandby(db, tarCod);
      }
      const ctxAv = await tareaContexto(db, tarCod);
      publicarMenciones(db, tarCod, session, mencion.destinatarios, ctxAv, true);
      publishEvent({
        type: "avance_registrado",
        title: res.porcentaje >= 100 ? "Tarea completada" : "Avance registrado",
        message:
          `${session?.name || "Alguien"} reportó ${res.porcentaje}% de avance` +
          (enStandby ? " y dejó la tarea en standby (sin fecha de fin)" : "") +
          ".",
        db,
        tarCod,
        porcentaje: res.porcentaje,
        estado: estadoTrasAvance({ porcentaje: res.porcentaje, enStandby }),
        actor: session?.name,
        kind: "tarea",
        titulo: ctxAv.titulo,
        prioridad: ctxAv.prioridad,
        asignadoA: ctxAv.asignadoA,
        fechaFin: ctxAv.fechaFin,
        detalle: resumen ? resumen.slice(0, 200) : undefined,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "generate_brief") {
      if (!hasRolePermission(session, "tareas.editar")) {
        return NextResponse.json({ success: false, message: "Tu rol no puede editar tareas." }, { status: 403 });
      }
      if (!hasRolePermission(session, "monitoreo.ver")) {
        return NextResponse.json(
          { success: false, message: "Tu rol no puede generar el brief." },
          { status: 403 }
        );
      }
      const tarCod = Number(body.Tar_Cod || 0);
      if (!tarCod) {
        return NextResponse.json({ success: false, message: "Tar_Cod requerido" }, { status: 400 });
      }
      const titulo = String(body.titulo || "").trim();
      if (!titulo) {
        return NextResponse.json({ success: false, message: "Titulo requerido" }, { status: 400 });
      }
      const tipoRaw = String(body.tipo || body.Tar_Brief_Tipo || "mejora").toLowerCase();
      const tipo = tipoRaw === "creacion" || tipoRaw === "creación" ? "creacion" : "mejora";
      const result = await generateTareaBrief({
        dbDis: db,
        tarCod,
        titulo,
        descripcion: String(body.descripcion || ""),
        proceso: String(body.proceso || ""),
        modulo: String(body.modulo || ""),
        directorio: String(body.directorio || ""),
        tipo,
        actor: session?.name,
        publicBaseUrl: String(body.publicBaseUrl || process.env.PUBLIC_APP_URL || ""),
      });
      return NextResponse.json({ success: true, brief: result });
    }

    return NextResponse.json({ success: false, message: "Accion desconocida" }, { status: 400 });
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : "Error";
    const status = err instanceof TareaDescripcionEnConflictoError
      ? 409
      : err instanceof AsignacionInvalidaError || err instanceof MencionInvalidaError || err instanceof AdjuntoTemporalError
        ? 400
        : 500;
    return NextResponse.json({ success: false, message: mensaje }, { status });
  }
}
