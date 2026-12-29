import { NextRequest } from "next/server";
import { CAPACITACION_PROYECTOS, nombreProyectoCapacitacion } from "@/lib/capacitaciones-proyectos";
import {
  actualizarCapacitacion,
  CapacitacionInvalidaError,
  crearCapacitacion,
  eliminarCapacitacion,
  listResponsablesCapacitacion,
} from "@/lib/capacitaciones";
import { assertApiKey, isUploadedFile, jsonRes, pick, readBody } from "@/lib/api";
import { authenticateByCedula } from "@/lib/auth/exaLogin";
import { createMonitorSessionToken, getMonitorSession } from "@/lib/auth/session";
import { canAssignWork, normalizePanelRole } from "@/lib/auth/users";
import { hasRolePermission, type RolePermissionKey } from "@/lib/auth/role-permissions";
import { loadRolePermissions } from "@/lib/auth/role-permissions-db";
import { saveEvidencia, saveScreenshot, toPublicCaptureUrl } from "@/lib/captures";
import { altDatabase, getPrisma, telemetriaMirrorEnabled } from "@/lib/db";
import { consumeDevNotifications, eventoTextoPlano, publishAsignacion, publishEvent } from "@/lib/events";
import { tareaContexto } from "@/lib/event-context";
import { tasksDbDis, tasksEmpCod } from "@/lib/empresa";
import {
  findDesarrollador,
  mapDevResponse,
  resolvePanelRol,
  resolveUsuCodFromPer,
  resolveUsuCodesFromPer,
  syncPresenciaAlt,
  tareasActivasDev,
  upsertPresencia,
} from "@/lib/monitoreo";
import { ensureMonitoreoSchema } from "@/lib/monitoreo-global";
import { detalleIncidenciaEquipo, incidenciasEquipo, tomarIncidencia } from "@/lib/incidencias-equipo";
import { IncidenciaTomadaError, ProyectoInactivoError } from "@/lib/incidencias";
import { inicioPersona } from "@/lib/monitoreo-inicio";
import { convieneRenovar, identidadMonitor } from "@/lib/monitoreo-sesion";
import { estadoReunion, iniciarReunion, presenciaVisible, reunionActiva, terminarReunion } from "@/lib/monitoreo-reuniones";
import { esPerCodEnGestion, findPanelActivo } from "@/lib/panel-usuarios";
import { registrarConexionDiaria } from "@/lib/monitoreo-conexiones";
import { parseAsignadosTicket, parsePerCodsTarea } from "@/lib/monitoreo-asignacion";
import {
  TicketAvanceError,
  descripcionTicketAvance,
  listAvancesTicket,
  registrarAvanceTicket,
} from "@/lib/ticket-avances";
import {
  AsignacionInvalidaError,
  attachEvidenciasTarea,
  createTarea,
  descripcionAvanceDesdeBody,
  getTareaAccess,
  getTareaDetalle,
  leerPlazoTarea,
  ponerTareaEnStandby,
  registrarAvance,
  salirDeStandby,
  setTareaAsignados,
  updateTarea,
} from "@/lib/tareas";
import { esTareaProyecto } from "@/lib/tarea-proyectos";
import { estadoTrasAvance } from "@/lib/standby";
import { isImagePath } from "@/lib/avance-format";
import {
  attachTicketEvidencias,
  assignTicket,
  findTicketAsignado,
  kanbanToTicketEstado,
  listTicketAssignees,
  listTicketsAsignados,
  pickTicketByOrigen,
  ticketEstadoToKanban,
  ticketPerteneceA,
  updateTicketEstado,
} from "@/lib/tickets";

async function monitorHasPermission(
  prisma: Parameters<typeof resolvePanelRol>[0],
  perCod: number,
  key: RolePermissionKey
) {
  const usuCod = await resolveUsuCodFromPer(prisma, perCod);
  const role = (await resolvePanelRol(prisma, perCod, usuCod || undefined)) || "developer";
  const permissions = await loadRolePermissions(tasksDbDis(), role);
  return hasRolePermission({ role, permissions }, key);
}
async function monitorWorkspacePermissions(
  prisma: Parameters<typeof resolvePanelRol>[0],
  perCod: number,
  roleHint?: string | null
) {
  const usuCod = await resolveUsuCodFromPer(prisma, perCod);
  const role = normalizePanelRole(roleHint || await resolvePanelRol(prisma, perCod, usuCod || undefined));
  const permissions = await loadRolePermissions(tasksDbDis(), role);
  return {
    crear: hasRolePermission({ role, permissions }, "tareas.crear"),
    editar: hasRolePermission({ role, permissions }, "tareas.editar"),
    asignar: canAssignWork(role) && hasRolePermission({ role, permissions }, "tareas.asignar"),
    puede_crear_capacitacion: hasRolePermission({ role, permissions }, "capacitaciones.ver"),
    puede_gestionar_capacitacion: hasRolePermission({ role, permissions }, "capacitaciones.gestionar"),
    puede_tomar_incidencias: hasRolePermission({ role, permissions }, "incidencias.tomar"),
  };
}
// Auto-purga NO en hot path: satura MySQL. Ejecutar desde Config → ExaMonitor.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function mapNotificaciones(perCod: number, usuCod?: number) {
  return consumeDevNotifications({ perCod, usuCod }).map((n) => ({
    id: n.id,
    tipo: n.type,
    titulo: n.title,
    mensaje: eventoTextoPlano(n),
    Tar_Cod: n.tarCod ?? null,
    Tic_Cod: n.ticCod ?? null,
    kind: n.kind || null,
    at: n.at,
  }));
}

async function bandejaAgente(
  prisma: Awaited<ReturnType<typeof getPrisma>>,
  perCod: number,
  usuHint?: number,
  rolHint?: string | null
) {
  const usuCod =
    usuHint && usuHint > 0 ? usuHint : await resolveUsuCodFromPer(prisma, perCod);
  const rol = rolHint || (await resolvePanelRol(prisma, perCod, usuCod || undefined)) || "developer";
  const tareas = await tareasActivasDev(prisma, perCod, usuCod || undefined, rol);
  return { usuCod: usuCod || 0, rol, tareas };
}

async function asignablesMonitor() {
  const rows = await listTicketAssignees();
  return rows
    .filter((a) => a.Usu_Cod && a.Usu_Cod > 0)
    .map((a) => ({
      Per_Cod: a.Per_Cod,
      Usu_Cod: a.Usu_Cod as number,
      Nombre: a.Nombre,
    }));
}

async function capacitacionesMonitor() {
  const prisma = getPrisma("exa");
  const rows = await prisma.$queryRaw<Array<{
    Cap_Cod: number; Cap_Titulo: string; Cap_Empresa: string; Cap_Cliente: string;
    Cap_Proyecto: string; Cap_Responsable_Per_Cod: number; Cap_Responsable_Nombre: string;
    Cap_Inicio: Date; Cap_Duracion_Min: number; Cap_Estado: string;
  }>>`SELECT Cap_Cod, Cap_Titulo, Cap_Empresa, Cap_Cliente, Cap_Proyecto,
    Cap_Responsable_Per_Cod, Cap_Responsable_Nombre, Cap_Inicio, Cap_Duracion_Min, Cap_Estado
    FROM aud_capacitaciones ORDER BY Cap_Inicio ASC`;
  return rows.map((row) => ({
    ...row,
    Cap_Proyecto_Nombre: nombreProyectoCapacitacion(row.Cap_Proyecto),
  }));
}

type AccionCapacitacion = "opciones_capacitacion" | "crear_capacitacion" | "editar_capacitacion" | "eliminar_capacitacion";
const ACCIONES_CAPACITACION: readonly string[] = [
  "opciones_capacitacion", "crear_capacitacion", "editar_capacitacion", "eliminar_capacitacion",
];

async function gestionarCapacitacionMonitor(
  req: NextRequest,
  prisma: ReturnType<typeof getPrisma>,
  accion: AccionCapacitacion,
  campo: (nombre: string) => string,
) {
  const consulta = accion === "opciones_capacitacion";
  if (req.method !== "POST") return jsonRes("error", "Usa POST para programar capacitaciones.", null, 405);
  const sesion = await getMonitorSession(req);
  if (!sesion || sesion.usuCod <= 0 || sesion.perCod <= 0) {
    return jsonRes("error", "Vuelve a iniciar sesión en ExaMonitor.", null, 401);
  }

  try {
    const panel = await findPanelActivo(prisma, sesion.usuCod);
    if (!panel) return jsonRes("error", "Tu usuario no está habilitado en la gestión.", null, 403);
    if (panel.perCod > 0 && panel.perCod !== sesion.perCod) {
      return jsonRes("error", "Vuelve a iniciar sesión en ExaMonitor.", null, 401);
    }
    const acceso = { role: panel.rol, permissions: await loadRolePermissions(tasksDbDis(), panel.rol) };
    if (!hasRolePermission(acceso, "capacitaciones.ver")) {
      return jsonRes("error", "Tu rol no tiene acceso a capacitaciones.", null, 403);
    }
    const puedeDelegar = hasRolePermission(acceso, "capacitaciones.gestionar");
    if (accion === "editar_capacitacion" || accion === "eliminar_capacitacion") {
      if (!puedeDelegar) return jsonRes("error", "Tu rol no puede gestionar capacitaciones.", null, 403);
      const texto = campo("id").trim();
      const id = Number(texto);
      if (!/^\d+$/.test(texto) || !Number.isSafeInteger(id) || id < 1) return jsonRes("error", "Identificador inválido.");
      const existe = accion === "eliminar_capacitacion"
        ? await eliminarCapacitacion(id)
        : await actualizarCapacitacion(id, {
            titulo: campo("titulo"),
            empresa: campo("empresa"),
            cliente: campo("cliente"),
            proyecto: campo("proyecto"),
            responsablePerCod: campo("responsablePerCod"),
            inicio: campo("inicio"),
            duracionMin: campo("duracionMin"),
          });
      if (!existe) return jsonRes("error", "Capacitación no encontrada.", null, 404);
      return jsonRes("ok", accion === "eliminar_capacitacion" ? "Capacitación eliminada." : "Capacitación actualizada.");
    }
    if (consulta) {
      return jsonRes("ok", "Opciones para programar la capacitación.", {
        proyectos: CAPACITACION_PROYECTOS,
        puede_delegar: puedeDelegar,
        miembros: puedeDelegar ? await listResponsablesCapacitacion() : [],
        responsable_propio: sesion.name,
      });
    }

    await crearCapacitacion({
      titulo: campo("titulo"),
      empresa: campo("empresa"),
      cliente: campo("cliente"),
      proyecto: campo("proyecto"),
      responsablePerCod: campo("responsablePerCod"),
      inicio: campo("inicio"),
      duracionMin: campo("duracionMin"),
    }, sesion, puedeDelegar);
    return jsonRes("ok", "Capacitación programada.", null, 201);
  } catch (err) {
    if (err instanceof CapacitacionInvalidaError) return jsonRes("error", err.message);
    console.error("[monitoreo] capacitaciones", err);
    const mensajes: Record<AccionCapacitacion, string> = {
      opciones_capacitacion: "No se pudo cargar el formulario.",
      crear_capacitacion: "No se pudo programar la capacitación.",
      editar_capacitacion: "No se pudo actualizar la capacitación.",
      eliminar_capacitacion: "No se pudo eliminar la capacitación.",
    };
    return jsonRes("error", mensajes[accion], null, 500);
  }
}

/** La persona sale de la sesión firmada de ExaMonitor, nunca del Per_Cod que llega en el cuerpo. */
async function gestionarReunionMonitor(req: NextRequest, prisma: ReturnType<typeof getPrisma>, iniciar: boolean) {
  if (req.method !== "POST") return jsonRes("error", "Usa POST para la reunión.", null, 405);
  const sesion = await getMonitorSession(req);
  if (!sesion || sesion.perCod <= 0) return jsonRes("error", "Vuelve a iniciar sesión en ExaMonitor.", null, 401);
  try {
    if (!(await esPerCodEnGestion(prisma, sesion.perCod))) {
      return jsonRes("error", "Tu usuario no está habilitado en la gestión.", null, 403);
    }
    const reuniones = getPrisma(tasksDbDis());
    if (iniciar) {
      const reunion = await iniciarReunion(reuniones, sesion.perCod, "examonitor");
      return jsonRes("ok", "Reunión iniciada. El monitoreo está en pausa.", estadoReunion(reunion));
    }
    await terminarReunion(reuniones, sesion.perCod, "examonitor");
    return jsonRes("ok", "Reunión terminada. El monitoreo se reanuda.", estadoReunion(null));
  } catch (err) {
    console.error("[monitoreo] reunion", err);
    return jsonRes("error", iniciar ? "No se pudo iniciar la reunión." : "No se pudo terminar la reunión.", null, 500);
  }
}

/** Acciones nuevas de 2.15.3: solo con la sesión firmada, nunca con el Per_Cod del cuerpo. */
const ACCIONES_CON_SESION: readonly string[] = ["inicio", "incidencias", "detalle_incidencia", "tomar_incidencia"];

async function panelPersonalMonitor(
  req: NextRequest,
  prisma: ReturnType<typeof getPrisma>,
  accion: string,
  perCod: number,
  campo: (nombre: string) => string,
) {
  if (req.method !== "POST") return jsonRes("error", "Usa POST para esta acción.", null, 405);
  const db = tasksDbDis();
  try {
    if (!(await esPerCodEnGestion(prisma, perCod))) {
      return jsonRes("error", "Tu usuario no está habilitado en la gestión.", null, 403);
    }
    const usuCods = await resolveUsuCodesFromPer(prisma, perCod);
    if (accion === "inicio") return jsonRes("ok", "Inicio.", await inicioPersona(prisma, { perCod, usuCods }));

    if (!(await monitorHasPermission(prisma, perCod, "incidencias.tomar"))) {
      return jsonRes("error", "Tu rol no puede ver ni tomar incidencias en ExaMonitor.", null, 403);
    }
    if (accion === "incidencias") return jsonRes("ok", "Incidencias.", await incidenciasEquipo(db, perCod));

    const incCod = Number(campo("Inc_Cod"));
    if (!Number.isSafeInteger(incCod) || incCod <= 0) return jsonRes("error", "Incidencia inválida.");
    if (accion === "detalle_incidencia") {
      const detalle = await detalleIncidenciaEquipo(db, incCod, perCod);
      return detalle
        ? jsonRes("ok", "Detalle de la incidencia.", detalle)
        : jsonRes("error", "La incidencia ya no está en la bandeja.", null, 404);
    }

    const persona = await findDesarrollador(prisma, String(perCod));
    const nombre = `${persona?.persona?.Prs_Ape || ""} ${persona?.persona?.Prs_Nom || ""}`.trim() || "Alguien";
    const res = await tomarIncidencia(db, { incCod, perCod, usuCod: usuCods[0] || 0, nombre });
    const ctx = await tareaContexto(db, res.Tar_Cod);
    // Sin perCod: avisa a los encargados, no a quien acaba de tomarla.
    publishEvent({
      type: res.nueva ? "tarea_creada" : "tarea_actualizada",
      title: "Incidencia tomada",
      message: `${nombre} tomó una incidencia desde ExaMonitor.`,
      db,
      tarCod: res.Tar_Cod,
      actor: nombre,
      kind: "tarea",
      titulo: ctx.titulo,
      prioridad: ctx.prioridad,
      asignadoA: ctx.asignadoA,
    });
    const { tareas } = await bandejaAgente(prisma, perCod, usuCods[0]);
    return jsonRes("ok", `Incidencia tomada. Es tu tarea #${res.Tar_Cod}.`, { Tar_Cod: res.Tar_Cod, mis_tareas: tareas });
  } catch (err) {
    if (err instanceof IncidenciaTomadaError || err instanceof ProyectoInactivoError) {
      return jsonRes("error", err.message, null, 409);
    }
    if (err instanceof AsignacionInvalidaError) return jsonRes("error", err.message, null, 403);
    console.error(`[monitoreo] ${accion}`, err);
    return jsonRes("error", "No se pudo completar la solicitud. Inténtalo de nuevo.", null, 500);
  }
}

async function handle(req: NextRequest) {
  const keyErr = assertApiKey(req);
  if (keyErr) return keyErr;

  try {
    const { form, json } = await readBody(req);
    const accion = pick(form, json, req, "accion").trim();
    // Scope fijo: Emp_Cod=96 / Dat_Dis=exa (Torres Carrion MATRIZ)
    const dbDis = tasksDbDis();
    const empCod = tasksEmpCod();
    const prisma = getPrisma(dbDis);
    if (accion === "iniciar_reunion" || accion === "terminar_reunion") {
      return await gestionarReunionMonitor(req, prisma, accion === "iniciar_reunion");
    }
    if (ACCIONES_CAPACITACION.includes(accion)) {
      return await gestionarCapacitacionMonitor(req, prisma, accion as AccionCapacitacion, (nombre) => pick(form, json, req, nombre));
    }
    await ensureMonitoreoSchema(prisma);

    if (accion === "login") {
      const cedula =
        pick(form, json, req, "cedula").trim() ||
        pick(form, json, req, "identificador").trim();
      const password =
        pick(form, json, req, "password") ||
        pick(form, json, req, "clave") ||
        pick(form, json, req, "Usu_Pal");
      if (!cedula || !password) {
        return jsonRes("error", "Cedula y contrasena EXA son obligatorias.");
      }

      const { user, reason } = await authenticateByCedula(cedula, password, dbDis);
      if (!user) {
        return jsonRes("error", reason || "Cedula o contrasena incorrectas.");
      }
      if (!user.perCod || user.perCod <= 0) {
        return jsonRes(
          "error",
          "Tu usuario EXA es valido, pero no tiene ficha en personal de Emp_Cod=" +
            empCod +
            " (MATRIZ). Pide vincular tu Per_Cod."
        );
      }

      const prismaUser = getPrisma(user.dbDis || dbDis);
      const row = await findDesarrollador(prismaUser, String(user.perCod));
      if (!row) {
        return jsonRes(
          "error",
          "Usuario autenticado, pero no se encontro ficha de personal activa en Emp_Cod=" +
            empCod +
            "."
        );
      }

      const mac = pick(form, json, req, "mac_address").replace(/[^0-9A-Fa-f:]/g, "").slice(0, 32);
      const version = pick(form, json, req, "version_agente", "1.1").replace(/[^0-9A-Za-z.\-]/g, "").slice(0, 20);

      await upsertPresencia(prismaUser, {
        perCod: row.Per_Cod,
        ventana: "ExaMonitor Conectado",
        proceso: "ExaMonitor.exe",
        esIde: 0,
        mac,
        version,
      });
      await registrarConexionDiaria(prismaUser, row.Per_Cod);

      const { rol, tareas } = await bandejaAgente(prismaUser, row.Per_Cod, user.usuCod, user.role);
      const refreshed = await findDesarrollador(prismaUser, String(row.Per_Cod));
      const mapped = await mapDevResponse(prismaUser, refreshed || row);
      const notificaciones = mapNotificaciones(row.Per_Cod, user.usuCod);
      const asignables = canAssignWork(rol) ? await asignablesMonitor() : [];
      // Equipo completo para elegir "quién ayudó" en un avance (el desarrollador
      // también puede registrar apoyo, aunque no pueda asignar trabajo).
      const equipo = await asignablesMonitor();
      const { puede_crear_capacitacion, puede_gestionar_capacitacion, puede_tomar_incidencias, ...permisos_tarea } = await monitorWorkspacePermissions(prismaUser, row.Per_Cod, rol);

      return jsonRes("ok", "Desarrollador autenticado con exito.", {
        sesion_monitor: await createMonitorSessionToken({ ...user, perCod: row.Per_Cod }),
        desarrollador: {
          ...mapped,
          Cedula: user.cedula,
          Nombre: mapped.Nombre || user.name,
          Usu_Cod: user.usuCod,
          Db_Dis: user.dbDis,
          Emp_Cod: empCod,
          Rol: rol,
        },
        tareas,
        mis_tareas: tareas,
        asignables,
        equipo,
        capacitaciones: await capacitacionesMonitor(),
        puede_crear_capacitacion,
        puede_gestionar_capacitacion,
        puede_tomar_incidencias,
        permisos_tarea,
        notificaciones,
      });
    }

    const identidad = await identidadMonitor(req, {
      perCod: parseInt(pick(form, json, req, "Per_Cod"), 10) || 0,
      version: pick(form, json, req, "version_agente").replace(/[^0-9A-Za-z.\-]/g, "").slice(0, 20),
      exigir: ACCIONES_CON_SESION.includes(accion),
      // 2.15.2 envía al crear una tarea una sesión que no sabe renovar.
      toleraVencida: accion === "crear_tarea",
    });
    if (!identidad.ok) {
      return jsonRes("error", identidad.mensaje, { sesion_vencida: identidad.status === 401 }, identidad.status);
    }

    if (ACCIONES_CON_SESION.includes(accion)) {
      return await panelPersonalMonitor(req, prisma, accion, identidad.perCod, (nombre) => pick(form, json, req, nombre));
    }

    if (accion === "heartbeat" || accion === "check_status") {
      const perCod = identidad.perCod;
      if (perCod <= 0) return jsonRes("error", "Codigo de desarrollador invalido.");
      if (!(await esPerCodEnGestion(prisma, perCod))) {
        return jsonRes("error", "Este usuario no esta habilitado en la gestion; no se monitorea.");
      }

      // En reunión solo se conserva la conexión: ni ventana ni programa.
      const enReunion = Boolean(await reunionActiva(getPrisma(tasksDbDis()), perCod));
      const ventana = pick(form, json, req, "ventana_activa");
      const proceso = pick(form, json, req, "proceso_activo");
      const esIde = parseInt(pick(form, json, req, "es_ide", "0"), 10) || 0;
      const mac = pick(form, json, req, "mac_address").replace(/[^0-9A-Fa-f:]/g, "").slice(0, 32);
      const version = pick(form, json, req, "version_agente", "1.1").replace(/[^0-9A-Za-z.\-]/g, "").slice(0, 20);

      const presencia = presenciaVisible({ perCod, ventana, proceso, esIde, mac, version }, enReunion);
      await upsertPresencia(prisma, presencia);
      const row = await findDesarrollador(prisma, String(perCod));
      if (!row) return jsonRes("error", "Desarrollador no encontrado.");
      await registrarConexionDiaria(prisma, perCod);
      await syncPresenciaAlt(dbDis, presencia);

      const usuCod = await resolveUsuCodFromPer(prisma, perCod);
      const { rol, tareas } = await bandejaAgente(prisma, perCod, usuCod || undefined);
      const mapped = await mapDevResponse(prisma, row);
      const notificaciones = mapNotificaciones(perCod, usuCod || undefined);
      const asignables = canAssignWork(rol) ? await asignablesMonitor() : [];
      const equipo = await asignablesMonitor();
      const { puede_crear_capacitacion, puede_gestionar_capacitacion, puede_tomar_incidencias, ...permisos_tarea } = await monitorWorkspacePermissions(prisma, perCod, rol);

      const sesion = identidad.sesion;
      const sesion_monitor = sesion && convieneRenovar(sesion) ? await createMonitorSessionToken(sesion) : undefined;

      return jsonRes("ok", "Presencia y estado sincronizados.", {
        ...(sesion_monitor ? { sesion_monitor } : {}),
        Mon_Activo: mapped.Mon_Activo,
        Mon_En_Reunion: mapped.Mon_En_Reunion,
        Reu_Inicio: mapped.Reu_Inicio,
        Reu_Vence: mapped.Reu_Vence,
        Reu_Max_Minutos: mapped.Reu_Max_Minutos,
        Mon_Intervalo_Minutos: mapped.Mon_Intervalo_Minutos,
        Mon_Captura_Pantalla: mapped.Mon_Captura_Pantalla,
        Mon_Forzar_Bandeja: mapped.Mon_Forzar_Bandeja,
        Mon_Permitir_Salir: mapped.Mon_Permitir_Salir,
        Rol: rol,
        tareas,
        mis_tareas: tareas,
        asignables,
        equipo,
        capacitaciones: await capacitacionesMonitor(),
        puede_crear_capacitacion,
        puede_gestionar_capacitacion,
        puede_tomar_incidencias,
        permisos_tarea,
        notificaciones,
      });
    }

    if (accion === "crear_tarea") {
      if (req.method !== "POST") return jsonRes("error", "Usa POST para crear tareas.", null, 405);
      const perCod = identidad.perCod;
      if (perCod <= 0) return jsonRes("error", "Codigo de usuario invalido.");
      const usuCod = await resolveUsuCodFromPer(prisma, perCod);
      if (!usuCod) return jsonRes("error", "Usuario sin identificador.");
      const permisos = await monitorWorkspacePermissions(prisma, perCod);
      if (!permisos.crear) return jsonRes("error", "Tu rol no puede crear tareas.", null, 403);
      const rolCreador = normalizePanelRole(await resolvePanelRol(prisma, perCod, usuCod));
      const titulo = pick(form, json, req, "titulo").trim();
      if (!titulo) return jsonRes("error", "Titulo requerido.");
      const perCodAsignar = parseInt(pick(form, json, req, "perCodAsignar"), 10) || 0;
      if (perCodAsignar && !permisos.asignar) {
        return jsonRes("error", "Tu rol no puede asignar tareas.", null, 403);
      }
      const proyecto = pick(form, json, req, "proyecto");
      if (proyecto && !esTareaProyecto(proyecto)) {
        return jsonRes("error", "Proyecto inválido.");
      }
      if (proyecto) {
        const sesion = await getMonitorSession(req);
        if (sesion?.perCod !== perCod) {
          return jsonRes("error", "Vuelve a iniciar sesión en ExaMonitor.", null, 401);
        }
      }
      const asignadoFinal = rolCreador === "developer" ? perCod : perCodAsignar;
      const fechaFin = pick(form, json, req, "fechaFin").trim();
      const fechaInicio = pick(form, json, req, "fechaInicio").trim();
      const fechaValida = (value: string) =>
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value;
      if (fechaInicio && !fechaValida(fechaInicio)) {
        return jsonRes("error", "Fecha de inicio invalida.");
      }
      if (fechaFin && (!/^\d{4}-\d{2}-\d{2}$/.test(fechaFin) ||
          Number.isNaN(Date.parse(fechaFin)) || new Date(fechaFin).toISOString().slice(0, 10) !== fechaFin)) {
        return jsonRes("error", "Fecha limite invalida.");
      }
      let tarea;
      try {
        tarea = await createTarea(dbDis, {
          titulo,
          descripcion: pick(form, json, req, "descripcion"),
          prioridad: pick(form, json, req, "prioridad") || "Media",
          complejidad: pick(form, json, req, "complejidad") || "Media",
          proyecto: esTareaProyecto(proyecto) ? proyecto : undefined,
          fechaInicio: fechaInicio || undefined,
          fechaFin: fechaFin || null,
          estado: pick(form, json, req, "estado") === "Standby" ? "Standby" : undefined,
          empCod,
          usuCreador: usuCod,
          perCodAsignar: asignadoFinal || undefined,
        });
      } catch (err) {
        if (err instanceof AsignacionInvalidaError) return jsonRes("error", err.message);
        throw err;
      }
      const ctxNueva = await tareaContexto(dbDis, tarea.Tar_Cod);
      if (asignadoFinal) {
        publishAsignacion({
          kind: "tarea", title: "Nueva tarea asignada",
          message: ctxNueva.asignadoA
            ? `ExaMonitor creó la tarea y la asignó a ${ctxNueva.asignadoA}.`
            : "ExaMonitor creó la tarea y la asignó.",
          db: dbDis, tarCod: tarea.Tar_Cod, perCod: asignadoFinal,
          estado: tarea.Tar_Estado, actor: "ExaMonitor",
          titulo: tarea.Tar_Titulo, prioridad: ctxNueva.prioridad || tarea.Tar_Prioridad,
          asignadoA: ctxNueva.asignadoA, fechaFin: ctxNueva.fechaFin,
        });
      } else {
        publishEvent({
          type: "tarea_creada", title: "Nueva tarea",
          message: "ExaMonitor creó una tarea sin asignar.",
          db: dbDis, tarCod: tarea.Tar_Cod,
          estado: tarea.Tar_Estado, actor: "ExaMonitor", kind: "tarea",
          titulo: tarea.Tar_Titulo, prioridad: ctxNueva.prioridad || tarea.Tar_Prioridad,
          fechaFin: ctxNueva.fechaFin,
        });
      }
      const { tareas } = await bandejaAgente(prisma, perCod, usuCod);
      return jsonRes("ok", "Tarea creada.", { tarea, tareas, mis_tareas: tareas });
    }

    if (accion === "editar_proyecto_tarea") {
      if (req.method !== "POST") return jsonRes("error", "Usa POST para editar tareas.", null, 405);
      const sesion = await getMonitorSession(req);
      if (!sesion || sesion.perCod <= 0) {
        return jsonRes("error", "Vuelve a iniciar sesión en ExaMonitor.", null, 401);
      }
      const tarCod = Number(form?.get("Tar_Cod"));
      const proyecto = form?.get("proyecto");
      if (!Number.isSafeInteger(tarCod) || tarCod <= 0) return jsonRes("error", "Código de tarea inválido.");
      if (proyecto !== "" && !esTareaProyecto(proyecto)) return jsonRes("error", "Proyecto inválido.");

      const { perCod } = sesion;
      const usuCod = await resolveUsuCodFromPer(prisma, perCod);
      if (!usuCod) return jsonRes("error", "Usuario sin identificador.", null, 403);
      const rol = normalizePanelRole(await resolvePanelRol(prisma, perCod, usuCod));
      const acceso = await getTareaAccess(dbDis, tarCod, usuCod, perCod);
      const permisos = await monitorWorkspacePermissions(prisma, perCod, rol);
      if (!acceso || !permisos.editar || !(acceso.isCreator || canAssignWork(rol))) {
        return jsonRes("error", "No puedes editar esta tarea.", null, 403);
      }

      const tarea = await updateTarea(dbDis, tarCod, { proyecto: proyecto || null });
      const ctxProy = await tareaContexto(dbDis, tarCod);
      publishEvent({
        type: "tarea_actualizada", title: "Tarea actualizada",
        message: `${sesion.name || "Alguien"} cambió el proyecto a «${proyecto || "sin proyecto"}».`,
        db: dbDis, tarCod, actor: sesion.name, kind: "tarea",
        titulo: ctxProy.titulo, prioridad: ctxProy.prioridad, asignadoA: ctxProy.asignadoA,
        estado: ctxProy.estado,
      });
      return jsonRes("ok", "Proyecto actualizado.", { tarea });
    }

    if (accion === "subir_telemetria") {
      const perCod = identidad.perCod;
      if (perCod <= 0) return jsonRes("error", "Codigo de desarrollador invalido.");
      if (!(await esPerCodEnGestion(prisma, perCod))) {
        return jsonRes("error", "Este usuario no esta habilitado en la gestion; no se monitorea.");
      }
      if (await reunionActiva(getPrisma(tasksDbDis()), perCod)) {
        return jsonRes("ok", "En reunión: no se registra actividad.", { en_reunion: 1, captura_guardada: false });
      }

      const tarRaw = pick(form, json, req, "Tar_Cod");
      const ticRaw = pick(form, json, req, "Tic_Cod");
      let tarCod = tarRaw ? parseInt(tarRaw, 10) : null;
      let ticCod = ticRaw ? parseInt(ticRaw, 10) : null;
      if (tarCod && tarCod > 0) {
        // El combo del agente puede enviar Tic_Cod como Tar_Cod.
        const hit = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
          `SELECT 1 AS n FROM aud_tareas WHERE Tar_Cod = ? AND Tar_Est = 'A' LIMIT 1`,
          tarCod
        );
        if (!hit.length) {
          if (!ticCod || ticCod <= 0) ticCod = tarCod;
          tarCod = null;
        }
      }
      const clicks = parseInt(pick(form, json, req, "clicks", "0"), 10) || 0;
      const teclas = parseInt(pick(form, json, req, "teclas", "0"), 10) || 0;
      const segundos = parseInt(pick(form, json, req, "segundos_activos", "0"), 10) || 0;
      const porc = parseFloat(pick(form, json, req, "porc_actividad", "0")) || 0;
      const ventana = pick(form, json, req, "ventana_activa").slice(0, 250);
      const proceso = pick(form, json, req, "proceso_activo").slice(0, 95);
      const esIde = parseInt(pick(form, json, req, "es_ide", "0"), 10) || 0;
      const lineas = parseInt(pick(form, json, req, "lineas_estimadas", "0"), 10) || 0;
      const mac = pick(form, json, req, "mac_address").replace(/[^0-9A-Fa-f:]/g, "").slice(0, 32);
      const version = pick(form, json, req, "version_agente", "1.1").replace(/[^0-9A-Za-z.\-]/g, "").slice(0, 20);

      let capturaRuta: string | null = null;
      const shot = form?.get("screenshot");
      if (isUploadedFile(shot) && shot.size > 0) {
        capturaRuta = await saveScreenshot(perCod, shot);
      }

      const telData = {
        Per_Cod: perCod,
        Tar_Cod: tarCod && tarCod > 0 ? tarCod : null,
        Tel_Fecha_Hora: new Date(),
        Tel_Clicks: clicks,
        Tel_Teclas: teclas,
        Tel_Segundos_Activos: segundos,
        Tel_Porc_Actividad: porc,
        Tel_Ventana_Activa: ventana || null,
        Tel_Proceso_Activo: proceso || null,
        Tel_Es_IDE: esIde,
        Tel_Lineas_Estimadas: lineas,
        Tel_Captura_Ruta: capturaRuta,
        Tel_Estado: "OK",
        Tel_Mac_Address: mac || null,
      };

      const created = await prisma.aud_dev_telemetria.create({ data: telData });

      if (ticCod && ticCod > 0) {
        try {
          await prisma.$executeRawUnsafe(
            `UPDATE aud_dev_telemetria SET Tic_Cod = ? WHERE Tel_Cod = ?`,
            ticCod,
            created.Tel_Cod
          );
        } catch {
          /* columna Tic_Cod puede no existir aún */
        }
      }

      const presencia = { perCod, ventana, proceso, esIde, mac, version };
      await upsertPresencia(prisma, presencia);

      // Mirror a BD secundaria solo si TELEMETRIA_MIRROR=1 (ahorra conexiones)
      if (telemetriaMirrorEnabled()) {
        try {
          const alt = getPrisma(altDatabase(dbDis));
          const createdAlt = await alt.aud_dev_telemetria.create({ data: telData });
          if (ticCod && ticCod > 0) {
            try {
              await alt.$executeRawUnsafe(
                `UPDATE aud_dev_telemetria SET Tic_Cod = ? WHERE Tel_Cod = ?`,
                ticCod,
                createdAlt.Tel_Cod
              );
            } catch {
              /* ignore */
            }
          }
          await upsertPresencia(alt, presencia);
        } catch {
          /* ignore secondary */
        }
      }

      return jsonRes("ok", "Telemetria registrada correctamente.", {
        captura_guardada: capturaRuta !== null,
        captura_ruta: capturaRuta,
      });
    }

    if (accion === "detalle_trabajo") {
      const perCod = identidad.perCod;
      if (perCod <= 0) return jsonRes("error", "Codigo de desarrollador invalido.");

      const tipo = (pick(form, json, req, "tipo") || "tarea").trim().toLowerCase();
      const cod =
        parseInt(pick(form, json, req, "Tar_Cod"), 10) ||
        parseInt(pick(form, json, req, "Tic_Cod"), 10) ||
        0;
      if (cod <= 0) return jsonRes("error", "Codigo de trabajo invalido.");

      const row = await findDesarrollador(prisma, String(perCod));
      if (!row) return jsonRes("error", "Desarrollador no encontrado.");

      const usuCod = await resolveUsuCodFromPer(prisma, perCod);
      const rol = (await resolvePanelRol(prisma, perCod, usuCod || undefined)) || "developer";
      const aseCodes = await resolveUsuCodesFromPer(prisma, perCod);
      if (usuCod && usuCod > 0 && !aseCodes.includes(usuCod)) aseCodes.unshift(usuCod);

      if (tipo === "ticket") {
        const mesa = canAssignWork(rol);
        const preferDb = pick(form, json, req, "Db_Origen");
        const ticket = mesa
          ? await (async () => {
              const rows = await listTicketsAsignados({ ticCod: cod, limit: 5 });
              return pickTicketByOrigen(rows, preferDb);
            })()
          : await findTicketAsignado({
              ticCod: cod,
              aseCodes,
              perCodes: perCod > 0 ? [perCod] : [],
              preferDb,
            });
        // Un desarrollador tambien puede abrir un ticket sin asignar para tomarselo.
        const libre =
          !ticket && !mesa
            ? pickTicketByOrigen(await listTicketsAsignados({ ticCod: cod, limit: 5 }), preferDb)
            : null;
        const detalleTicket =
          ticket ||
          (libre && !libre.Asignado_Usu_Cod && !(libre.Asignados || []).length ? libre : null);
        if (!detalleTicket) {
          return jsonRes("error", "Ticket no encontrado o no asignado a ti.");
        }
        const sinAsignar = !detalleTicket.Asignado_Usu_Cod && !(detalleTicket.Asignados || []).length;
        const mio = ticketPerteneceA(detalleTicket, aseCodes, perCod);
        // El desarrollador puede asignarse un ticket libre a si mismo (solo su ficha).
        const puedeAutoasignarse =
          !mesa &&
          sinAsignar &&
          (await monitorHasPermission(prisma, perCod, "tickets.asignar"));
        if (!mesa && !mio && !puedeAutoasignarse) {
          return jsonRes("error", "Ticket no encontrado o no asignado a ti.");
        }
        const asignables = mesa
          ? await asignablesMonitor()
          : puedeAutoasignarse
            ? (await asignablesMonitor()).filter(
                (a) => (a.Usu_Cod && aseCodes.includes(a.Usu_Cod)) || a.Per_Cod === perCod
              )
            : [];
        const avances = detalleTicket.Db_Origen
          ? await listAvancesTicket(detalleTicket.Db_Origen, detalleTicket.Tic_Cod)
          : [];
        const pct =
          detalleTicket.Ava_Porcentaje != null
            ? detalleTicket.Ava_Porcentaje
            : detalleTicket.Tic_Estado === "Cerrado"
              ? 100
              : 0;
        return jsonRes("ok", "Detalle de ticket.", {
          tipo: "ticket",
          trabajo: {
            Cod: detalleTicket.Tic_Cod,
            Titulo: detalleTicket.Tic_Titulo,
            Descripcion: detalleTicket.Tic_Descripcion || "",
            Prioridad: detalleTicket.Tic_Prioridad || "Media",
            Complejidad: null,
            Estado: sinAsignar ? "Por asignar" : ticketEstadoToKanban(detalleTicket.Tic_Estado),
            Fecha_Fin: null,
            Fecha_Asignacion: sinAsignar ? null : detalleTicket.Fecha_Asignacion || null,
            Ava_Porcentaje: pct,
            puede_registrar_avance: mio && detalleTicket.Tic_Estado !== "Cerrado" && await monitorHasPermission(prisma, perCod, "tickets.avance"),
            puede_cambiar_estado: mio && detalleTicket.Tic_Estado !== "Cerrado" && detalleTicket.Tic_Estado !== "En Proceso" && await monitorHasPermission(prisma, perCod, "tickets.avance"),
            puede_subir_evidencia: mio,
            puede_asignar: (mesa && sinAsignar) || puedeAutoasignarse,
            Enviado_Por: detalleTicket.Enviado_Por || detalleTicket.Creador_Nombre || null,
            Empresa: detalleTicket.Emp_Nom || null,
            Telefono: detalleTicket.Tic_Tel || null,
            Proceso: detalleTicket.Proceso || null,
            Asignado_Nombre: detalleTicket.Asignado_Nombre || null,
            Db_Origen: detalleTicket.Db_Origen || null,
            Tar_Cod_Vinculado: detalleTicket.Tar_Cod ?? null,
          },
          evidencias: detalleTicket.Evidencias || [],
          avances: avances.slice(0, 8).map((a) => ({
            Ava_Porcentaje: a.Ava_Porcentaje,
            Ava_Fecha: a.Ava_Fecha,
            realizado: a.realizado || "",
            Autor: a.Autor || "",
            adjuntos: a.adjuntos,
          })),
          asignables,
        });
      }

      const titulares = await prisma.$queryRawUnsafe<Array<{ Per_Cod: number | bigint }>>(
        `SELECT Per_Cod FROM aud_tareas_asignadas
         WHERE Tar_Cod = ? AND Tas_Est = 'A'`,
        cod
      );
      const mia = titulares.some((a) => Number(a.Per_Cod) === perCod);
      const sinAsignar = titulares.length === 0;
      const mesa = canAssignWork(rol);
      const acceso = await getTareaAccess(dbDis, cod, usuCod || 0, perCod);
      const creador = !!acceso?.isCreator;
      if (!mia && !mesa && !creador) {
        return jsonRes("error", "Tarea no encontrada o no asignada a ti.");
      }

      const detalle = await getTareaDetalle(dbDis, cod, { includeCapturas: false });
      if (!detalle) return jsonRes("error", "No se pudo cargar el detalle de la tarea.");

      const asignablesTarea = mesa && sinAsignar ? await asignablesMonitor() : [];
      const permisosTarea = await monitorWorkspacePermissions(prisma, perCod, rol);
      return jsonRes("ok", "Detalle de tarea.", {
        tipo: "tarea",
        trabajo: {
          Cod: detalle.tarea.Tar_Cod,
          Titulo: detalle.tarea.Tar_Titulo,
          Descripcion: detalle.tarea.Tar_Descripcion || "",
          Prioridad: detalle.tarea.Tar_Prioridad || "Media",
          Complejidad: detalle.tarea.Tar_Complejidad || "Media",
          Proyecto: detalle.tarea.Tar_Proyecto,
          puede_editar_proyecto: permisosTarea.editar && (creador || mesa),
          Estado: sinAsignar ? "Por asignar" : detalle.tarea.Tar_Estado || "",
          Fecha_Fin: detalle.tarea.Tar_Fecha_Fin,
          Ava_Porcentaje: detalle.tarea.Ava_Porcentaje ?? 0,
          puede_registrar_avance: mia && await monitorHasPermission(prisma, perCod, "tareas.avance"),
          puede_cambiar_estado: false,
          puede_subir_evidencia: mia || (creador && permisosTarea.editar),
          es_creador: creador,
          puede_asignar: mesa && sinAsignar,
          puede_standby: mia && await monitorHasPermission(prisma, perCod, "tareas.avance"),
          Tar_Apoyo_Per_Cod: detalle.tarea.Tar_Apoyo_Per_Cod ?? null,
          Apoyo: detalle.tarea.Apoyo || null,
          Creador: detalle.tarea.Creador || null,
          Fecha_Inicio: detalle.tarea.Tar_Fecha_Inicio || null,
        },
        asignables: asignablesTarea,
        tickets_vinculados: detalle.tickets_vinculados || [],
        evidencias: detalle.evidencias_iniciales || [],
        avances: (detalle.avances || []).slice(0, 8).map((a) => ({
          Ava_Porcentaje: a.Ava_Porcentaje,
          Ava_Fecha: a.Ava_Fecha,
          realizado: a.realizado || "",
          Autor: a.Autor || "",
        })),
      });
    }

    if (accion === "registrar_avance") {
      const perCod = identidad.perCod;
      if (perCod <= 0) return jsonRes("error", "Codigo de desarrollador invalido.");
      if (!(await monitorHasPermission(prisma, perCod, "tareas.avance"))) {
        return jsonRes("error", "Tu rol no puede registrar avances en tareas.");
      }

      const tarCod = parseInt(pick(form, json, req, "Tar_Cod"), 10) || 0;
      if (tarCod <= 0) return jsonRes("error", "Tar_Cod invalido.");

      const porcentaje = Number(pick(form, json, req, "porcentaje", "0"));
      if (!Number.isFinite(porcentaje) || porcentaje < 0 || porcentaje > 100) {
        return jsonRes("error", "Porcentaje debe estar entre 0 y 100.");
      }

      const realizado = pick(form, json, req, "realizado") || pick(form, json, req, "descripcion");
      if (!realizado.trim()) {
        return jsonRes("error", "Describe lo que avanzaste para registrar el avance.");
      }

      const assigned = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT 1 AS n FROM aud_tareas_asignadas
         WHERE Tar_Cod = ? AND Per_Cod = ? AND Tas_Est = 'A' LIMIT 1`,
        tarCod,
        perCod
      );
      if (!assigned.length) {
        return jsonRes("error", "No puedes actualizar esa tarea (no esta asignada a ti).");
      }

      const usuCod = await resolveUsuCodFromPer(prisma, perCod);
      let adjuntos: string[] = [];
      const rawAdj = pick(form, json, req, "adjuntos");
      if (rawAdj.trim()) {
        try {
          const parsed = JSON.parse(rawAdj);
          if (Array.isArray(parsed)) adjuntos = parsed.map((x) => String(x));
        } catch {
          adjuntos = rawAdj.split(",").map((s) => s.trim()).filter(Boolean);
        }
      }
      let apoyo = pick(form, json, req, "apoyo") || pick(form, json, req, "apoyoNombre") || "";
      const apoyoPerCodRaw = pick(form, json, req, "apoyoPerCod") || pick(form, json, req, "apoyo_per_cod") || "";
      if (!apoyo.trim() && apoyoPerCodRaw.trim()) {
        const ap = parseInt(apoyoPerCodRaw, 10);
        if (ap > 0) {
          try {
            const rows = await prisma.$queryRawUnsafe<Array<{ Nombre: string | null }>>(
              `SELECT CONVERT(TRIM(CONCAT(IFNULL(p.Prs_Ape,''), ' ', IFNULL(p.Prs_Nom,''))) USING utf8mb4) AS Nombre
               FROM personal per
               LEFT JOIN persona p ON p.Prs_Cod = per.Prs_Cod
               WHERE per.Per_Cod = ? LIMIT 1`,
              ap
            );
            apoyo = (rows[0]?.Nombre || "").trim();
          } catch {
            /* ignore */
          }
        }
      }
      const notaStandby = pick(form, json, req, "standby").trim();
      // Al 100% la tarea se finaliza: no aplica standby.
      const enStandby = notaStandby.length > 0 && porcentaje < 100;
      const plazoAnterior = enStandby ? await leerPlazoTarea(dbDis, tarCod) : null;
      const bodyAvance = {
        realizado,
        siguiente: pick(form, json, req, "siguiente"),
        bloqueos: pick(form, json, req, "bloqueos"),
        standby: notaStandby,
        horas: pick(form, json, req, "horas"),
        adjuntos,
      };
      const descripcion = descripcionAvanceDesdeBody(
        bodyAvance,
        tarCod,
        apoyo.trim() || null,
        { plazoAnterior }
      );
      const res = await registrarAvance(dbDis, {
        tarCod,
        porcentaje,
        descripcion,
        usuCod: usuCod || undefined,
      });
      // Mismas reglas que el panel: con nota de standby la tarea queda en pausa
      // y sin fecha de fin; un avance normal la reanuda.
      if (enStandby) {
        await ponerTareaEnStandby(dbDis, tarCod);
      } else {
        await salirDeStandby(dbDis, tarCod);
      }
      const estadoFinal = estadoTrasAvance({ porcentaje: res.porcentaje, enStandby });

      const ctxAv = await tareaContexto(dbDis, tarCod);
      publishEvent({
        type: "avance_registrado",
        title: res.porcentaje >= 100 ? "Tarea completada" : "Avance registrado",
        message:
          `ExaMonitor reportó ${res.porcentaje}% de avance` +
          (enStandby ? " y dejó la tarea en standby (sin fecha de fin)" : "") +
          ".",
        db: dbDis,
        tarCod,
        porcentaje: res.porcentaje,
        actor: "ExaMonitor",
        estado: estadoFinal,
        kind: "tarea",
        titulo: ctxAv.titulo,
        prioridad: ctxAv.prioridad,
        asignadoA: ctxAv.asignadoA,
        fechaFin: ctxAv.fechaFin,
      });

      let tareas;
      try {
        ({ tareas } = await bandejaAgente(prisma, perCod, usuCod || undefined));
      } catch (err) {
        console.error("[monitoreo] avance guardado; no se pudo refrescar la bandeja:", err);
      }
      return jsonRes("ok", "Avance registrado.", {
        porcentaje: res.porcentaje,
        Tar_Cod: tarCod,
        estado: estadoFinal,
        standby: enStandby,
        ...(tareas ? { mis_tareas: tareas, tareas } : {}),
      });
    }

    if (accion === "registrar_avance_ticket") {
      const perCod = identidad.perCod;
      if (perCod <= 0) return jsonRes("error", "Codigo de desarrollador invalido.");
      if (!(await monitorHasPermission(prisma, perCod, "tickets.avance"))) {
        return jsonRes("error", "Tu rol no puede registrar avances en tickets.");
      }

      const ticCod =
        parseInt(pick(form, json, req, "Tic_Cod"), 10) ||
        parseInt(pick(form, json, req, "Tar_Cod"), 10) ||
        0;
      if (ticCod <= 0) return jsonRes("error", "Tic_Cod invalido.");

      const porcentaje = Number(pick(form, json, req, "porcentaje", "0"));
      if (!Number.isFinite(porcentaje) || porcentaje < 0 || porcentaje > 100) {
        return jsonRes("error", "Porcentaje debe estar entre 0 y 100.");
      }

      const realizado = pick(form, json, req, "realizado") || pick(form, json, req, "descripcion");
      if (!realizado.trim()) {
        return jsonRes("error", "Describe lo que avanzaste para registrar el avance.");
      }

      const usuCod = await resolveUsuCodFromPer(prisma, perCod);
      const aseCodes = await resolveUsuCodesFromPer(prisma, perCod);
      if (usuCod && usuCod > 0 && !aseCodes.includes(usuCod)) aseCodes.unshift(usuCod);
      const mio = await findTicketAsignado({
        ticCod,
        aseCodes,
        perCodes: perCod > 0 ? [perCod] : [],
        preferDb: pick(form, json, req, "Db_Origen"),
      });
      if (!mio) return jsonRes("error", "Ese ticket no esta asignado a ti.");

      let adjuntos: string[] = [];
      const rawAdj = pick(form, json, req, "adjuntos");
      if (rawAdj.trim()) {
        try {
          const parsed = JSON.parse(rawAdj);
          if (Array.isArray(parsed)) adjuntos = parsed.map((x) => String(x));
        } catch {
          adjuntos = rawAdj.split(",").map((s) => s.trim()).filter(Boolean);
        }
      }
      const descripcion = descripcionTicketAvance({ realizado, adjuntos }, ticCod);
      const ticketDb = mio.Db_Origen || dbDis;
      const res = await registrarAvanceTicket(ticketDb, {
        ticCod,
        porcentaje,
        descripcion,
        usuCod: usuCod || undefined,
        perCod,
      });
      publishEvent({
        type: "avance_registrado",
        title: res.porcentaje >= 100 ? "Ticket resuelto" : "Avance de ticket",
        message: `ExaMonitor reportó ${res.porcentaje}% de avance en el ticket.`,
        db: ticketDb,
        ticCod,
        porcentaje: res.porcentaje,
        actor: "ExaMonitor",
        estado: res.estado || mio.Tic_Estado,
        kind: "ticket",
        titulo: mio.Tic_Titulo,
        prioridad: mio.Tic_Prioridad,
        asignadoA: mio.Asignado_Nombre || undefined,
      });
      let tareas;
      try {
        const rolAv = (await resolvePanelRol(prisma, perCod, usuCod || undefined)) || "developer";
        ({ tareas } = await bandejaAgente(prisma, perCod, usuCod || undefined, rolAv));
      } catch (err) {
        console.error("[monitoreo] avance de ticket guardado; no se pudo refrescar la bandeja:", err);
      }
      return jsonRes("ok", "Avance registrado.", {
        porcentaje: res.porcentaje,
        Tic_Cod: ticCod,
        estado: res.estado,
        resueltoAhora: res.resueltoAhora,
        ...(tareas ? { mis_tareas: tareas, tareas } : {}),
      });
    }

    if (accion === "cambiar_estado_ticket") {
      const perCod = identidad.perCod;
      if (perCod <= 0) return jsonRes("error", "Codigo de desarrollador invalido.");
      if (!(await monitorHasPermission(prisma, perCod, "tickets.avance"))) {
        return jsonRes("error", "Tu rol no puede cambiar el estado de tickets.");
      }

      const ticCod =
        parseInt(pick(form, json, req, "Tic_Cod"), 10) ||
        parseInt(pick(form, json, req, "Tar_Cod"), 10) ||
        0;
      if (ticCod <= 0) return jsonRes("error", "Tic_Cod invalido.");

      const estadoRaw = pick(form, json, req, "estado").trim();
      if (!estadoRaw) return jsonRes("error", "Estado requerido.");

      const usuCod = await resolveUsuCodFromPer(prisma, perCod);
      const aseCodes = await resolveUsuCodesFromPer(prisma, perCod);
      if (usuCod && usuCod > 0 && !aseCodes.includes(usuCod)) aseCodes.unshift(usuCod);
      if (!aseCodes.length) return jsonRes("error", "Sin Usu_Cod vinculado.");

      const mio = await findTicketAsignado({
        ticCod,
        aseCodes,
        perCodes: perCod > 0 ? [perCod] : [],
        preferDb: pick(form, json, req, "Db_Origen"),
      });
      if (!mio) {
        return jsonRes("error", "Ese ticket no esta asignado a ti.");
      }

      const estado = kanbanToTicketEstado(estadoRaw);
      if (estado === "Cerrado") {
        return jsonRes("error", "El ticket se resuelve al registrar el avance en 100%.");
      }
      const ticketDb = mio.Db_Origen || dbDis;
      await updateTicketEstado(ticketDb, ticCod, estado);
      publishEvent({
        type: "estado_cambiado",
        title: "Estado de ticket actualizado",
        message: `ExaMonitor cambió el estado de «${mio.Tic_Estado || "—"}» a «${estado}».`,
        db: ticketDb,
        ticCod,
        estado,
        estadoAnterior: mio.Tic_Estado,
        kind: "ticket",
        actor: "ExaMonitor",
        titulo: mio.Tic_Titulo,
        prioridad: mio.Tic_Prioridad,
        asignadoA: mio.Asignado_Nombre || undefined,
      });

      const { tareas } = await bandejaAgente(prisma, perCod, usuCod || undefined);
      return jsonRes("ok", "Estado de ticket actualizado.", {
        Tic_Cod: ticCod,
        estado,
        Estado_Kanban: ticketEstadoToKanban(estado),
        mis_tareas: tareas,
        tareas,
      });
    }

    if (accion === "asignar_ticket") {
      const perCod = identidad.perCod;
      if (perCod <= 0) return jsonRes("error", "Codigo de desarrollador invalido.");

      const ticCod =
        parseInt(pick(form, json, req, "Tic_Cod"), 10) ||
        parseInt(pick(form, json, req, "Tar_Cod"), 10) ||
        0;
      const usuCod = parseInt(pick(form, json, req, "Usu_Cod"), 10) || 0;
      const elegidos = parseAsignadosTicket(
        pick(form, json, req, "asignados") || pick(form, json, req, "Usu_Cods"),
        usuCod
      );
      if (ticCod <= 0 || !elegidos.length) {
        return jsonRes("error", "Tic_Cod y desarrollador son obligatorios.");
      }

      const usuActor = await resolveUsuCodFromPer(prisma, perCod);
      const rol = (await resolvePanelRol(prisma, perCod, usuActor || undefined)) || "developer";
      const mesa = canAssignWork(rol);
      if (!(await monitorHasPermission(prisma, perCod, "tickets.asignar"))) {
        return jsonRes("error", "Tu rol no puede asignar tickets desde ExaMonitor.");
      }
      // El desarrollador solo puede asignarse el ticket a si mismo (igual que el panel).
      let destinos = elegidos;
      if (!mesa) {
        const propios = await resolveUsuCodesFromPer(prisma, perCod);
        if (usuActor && usuActor > 0 && !propios.includes(usuActor)) propios.unshift(usuActor);
        if (!elegidos.every((e) => propios.includes(e.usuCod))) {
          return jsonRes("error", "Solo puedes asignarte el ticket a ti mismo.");
        }
        destinos = elegidos.map((e) => ({ usuCod: e.usuCod, perCod }));
      }

      const preferDb = pick(form, json, req, "Db_Origen");
      const candidatos = await listTicketsAsignados({ ticCod, limit: 5 });
      const ticket = pickTicketByOrigen(candidatos, preferDb);
      if (!ticket) {
        return jsonRes(
          "error",
          candidatos.length > 1
            ? "Hay un ticket con el mismo numero en EXA y en Servicios. Actualiza ExaMonitor."
            : "Ticket no encontrado."
        );
      }
      if (ticket.Asignado_Usu_Cod) {
        return jsonRes("error", "Este ticket ya fue asignado.");
      }

      const asignablesTodos = await asignablesMonitor();
      const asignables = mesa
        ? asignablesTodos
        : asignablesTodos.filter((a) => destinos.some((d) => d.usuCod === a.Usu_Cod));
      const equipo = destinos.map((e) => {
        const row = asignables.find((a) => a.Usu_Cod === e.usuCod);
        return row
          ? { usuCod: e.usuCod, perCod: e.perCod || row.Per_Cod, nombre: row.Nombre }
          : null;
      });
      if (equipo.some((e) => !e)) {
        return jsonRes("error", "Ese desarrollador no esta en el equipo.");
      }
      const validos = equipo.filter((e): e is NonNullable<typeof e> => !!e);

      const ticketDb = ticket.Db_Origen || dbDis;
      const res = await assignTicket(ticketDb, {
        ticCod,
        asignados: validos.map((e) => ({ usuCod: e.usuCod, perCod: e.perCod })),
      });
      const titulo = res.ticket?.Tic_Titulo || ticket.Tic_Titulo || `Ticket #${ticCod}`;
      const nombre = validos.map((e) => e.nombre).join(", ");
      const actorRow = await findDesarrollador(prisma, String(perCod));
      const actor =
        `${actorRow?.persona?.Prs_Ape || ""} ${actorRow?.persona?.Prs_Nom || ""}`.trim() ||
        "Atencion al cliente";
      for (const elegido of validos) {
        publishAsignacion({
          kind: "ticket",
          title: "Ticket asignado",
          message: `${actor} asignó el ticket a ${nombre}.`,
          db: ticketDb,
          ticCod,
          perCod: elegido.perCod,
          usuCod: elegido.usuCod,
          estado: res.ticket?.Tic_Estado || "Asignado",
          actor,
          titulo,
          prioridad: res.ticket?.Tic_Prioridad,
          asignadoA: nombre,
        });
      }

      const { tareas } = await bandejaAgente(prisma, perCod, undefined, rol);
      return jsonRes("ok", `Ticket #${ticCod} asignado a ${nombre}.`, {
        Tic_Cod: ticCod,
        estado: res.ticket?.Tic_Estado || "Asignado",
        Asignado_Nombre: nombre,
        mis_tareas: tareas,
        tareas,
        asignables,
      });
    }

    if (accion === "asignar_tarea") {
      const perCod = identidad.perCod;
      if (perCod <= 0) return jsonRes("error", "Codigo de desarrollador invalido.");

      const tarCod = parseInt(pick(form, json, req, "Tar_Cod"), 10) || 0;
      const perCods = parsePerCodsTarea(
        pick(form, json, req, "Per_Cods") || pick(form, json, req, "asignados")
      );
      if (tarCod <= 0 || !perCods.length) {
        return jsonRes("error", "Tar_Cod y al menos una persona son obligatorios.");
      }

      const usuActor = await resolveUsuCodFromPer(prisma, perCod);
      const rol = (await resolvePanelRol(prisma, perCod, usuActor || undefined)) || "developer";
      if (!canAssignWork(rol) || !(await monitorHasPermission(prisma, perCod, "tareas.asignar"))) {
        return jsonRes("error", "Solo el encargado o atencion al cliente pueden asignar tareas desde ExaMonitor.");
      }

      const [tareaRow] = await prisma.$queryRawUnsafe<
        Array<{ Tar_Titulo: string | null; Tar_Estado: string | null; n: number | bigint }>
      >(
        `SELECT CONVERT(t.Tar_Titulo USING utf8mb4) AS Tar_Titulo,
                CONVERT(t.Tar_Estado USING utf8mb4) AS Tar_Estado,
                (SELECT COUNT(*) FROM aud_tareas_asignadas a
                 WHERE a.Tar_Cod = t.Tar_Cod AND a.Tas_Est = 'A') AS n
         FROM aud_tareas t
         WHERE t.Tar_Cod = ? AND t.Tar_Est = 'A'
         LIMIT 1`,
        tarCod
      );
      if (!tareaRow) return jsonRes("error", "Tarea no encontrada.");
      if (String(tareaRow.Tar_Estado || "") === "Finalizada") {
        return jsonRes("error", "No se puede asignar una tarea finalizada.");
      }
      if (Number(tareaRow.n) > 0) {
        return jsonRes("error", "Esta tarea ya fue asignada.");
      }

      let estado = "Asignado";
      try {
        const asig = await setTareaAsignados(dbDis, tarCod, perCods);
        estado = asig.Tar_Estado;
      } catch (e) {
        if (e instanceof AsignacionInvalidaError) {
          return jsonRes("error", e.message);
        }
        throw e;
      }

      const asignables = await asignablesMonitor();
      const titulo = (tareaRow.Tar_Titulo || "").trim() || `Tarea #${tarCod}`;
      const nombres = perCods.map(
        (id) => asignables.find((a) => a.Per_Cod === id)?.Nombre || "el equipo"
      );
      const nombre = nombres.join(", ");
      const actorRow = await findDesarrollador(prisma, String(perCod));
      const actor =
        `${actorRow?.persona?.Prs_Ape || ""} ${actorRow?.persona?.Prs_Nom || ""}`.trim() ||
        "Atencion al cliente";
      for (const id of perCods) {
        const row = asignables.find((a) => a.Per_Cod === id);
        publishAsignacion({
          kind: "tarea",
          title: "Tarea asignada",
          message: `${actor} asignó la tarea a ${nombre}.`,
          db: dbDis,
          tarCod,
          perCod: id,
          usuCod: row?.Usu_Cod,
          estado,
          actor,
          titulo,
          asignadoA: nombre,
        });
      }

      const { tareas } = await bandejaAgente(prisma, perCod, undefined, rol);
      return jsonRes("ok", `Tarea #${tarCod} asignada a ${nombre}.`, {
        Tar_Cod: tarCod,
        estado,
        Asignado_Nombre: nombre,
        mis_tareas: tareas,
        tareas,
        asignables,
      });
    }

    if (accion === "subir_evidencia") {
      const perCod = identidad.perCod;
      if (perCod <= 0) return jsonRes("error", "Codigo de desarrollador invalido.");

      const tarCod = parseInt(pick(form, json, req, "Tar_Cod"), 10) || 0;
      const ticCod = parseInt(pick(form, json, req, "Tic_Cod"), 10) || 0;
      if (!tarCod && !ticCod) return jsonRes("error", "Tar_Cod o Tic_Cod requerido.");
      if (tarCod && ticCod) return jsonRes("error", "Indica solo una tarea o un ticket.");
      if (ticCod > 0 && !(await monitorHasPermission(prisma, perCod, "tickets.avance"))) {
        return jsonRes("error", "Tu rol no puede adjuntar evidencias a ese trabajo.");
      }

      const usuCod = await resolveUsuCodFromPer(prisma, perCod);
      const aseCodes = await resolveUsuCodesFromPer(prisma, perCod);
      if (usuCod && usuCod > 0 && !aseCodes.includes(usuCod)) aseCodes.unshift(usuCod);

      let ticketDb = dbDis;
      if (ticCod > 0) {
        const rolEv = (await resolvePanelRol(prisma, perCod, usuCod || undefined)) || "developer";
        const preferDb = pick(form, json, req, "Db_Origen");
        const ticket = canAssignWork(rolEv)
          ? await (async () => {
              const rows = await listTicketsAsignados({ ticCod, limit: 5 });
              return pickTicketByOrigen(rows, preferDb);
            })()
          : await findTicketAsignado({
              ticCod,
              aseCodes,
              perCodes: perCod > 0 ? [perCod] : [],
              preferDb,
            });
        if (!ticket) {
          return jsonRes("error", "No puedes adjuntar evidencias a ese ticket.");
        }
        ticketDb = ticket.Db_Origen || dbDis;
      } else {
        const assigned = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
          `SELECT 1 AS n FROM aud_tareas_asignadas
           WHERE Tar_Cod = ? AND Per_Cod = ? AND Tas_Est = 'A' LIMIT 1`,
          tarCod,
          perCod
        );
        const acceso = await getTareaAccess(dbDis, tarCod, usuCod || 0, perCod);
        const puedeEditar = await monitorHasPermission(prisma, perCod, "tareas.editar");
        const puedeAvance = assigned.length > 0 && await monitorHasPermission(prisma, perCod, "tareas.avance");
        if (!puedeAvance && !(acceso?.isCreator && puedeEditar)) {
          return jsonRes("error", "No puedes adjuntar evidencias a esa tarea.");
        }
        if (pick(form, json, req, "vincular_descripcion") === "1" && !(acceso?.isCreator && puedeEditar)) {
          return jsonRes("error", "No puedes adjuntar archivos a la descripcion.", null, 403);
        }
      }

      const files: File[] = [];
      if (form) {
        for (const key of ["files", "file", "evidencia", "screenshot"]) {
          for (const v of form.getAll(key)) {
            if (isUploadedFile(v) && v.size > 0) files.push(v);
          }
        }
      }
      if (!files.length) return jsonRes("error", "No se recibieron archivos.");
      if (files.length > 10) return jsonRes("error", "Maximo 10 archivos por solicitud.");

      const kind = ticCod > 0 ? "tic" : "tar";
      const refCod = ticCod > 0 ? ticCod : tarCod;
      const adjuntos = [];
      for (const f of files) {
        const ruta = await saveEvidencia(refCod, f, kind);
        adjuntos.push({
          ruta,
          url: toPublicCaptureUrl(ruta),
          nombre: f.name,
          esImagen: isImagePath(ruta),
        });
      }

      if (tarCod > 0 && pick(form, json, req, "vincular_descripcion") === "1") {
        await attachEvidenciasTarea(dbDis, tarCod, adjuntos.map((a) => a.ruta));
      }

      // En tickets se vinculan al cuerpo; en un avance las rutas viajan con la nota.
      const vincular = pick(form, json, req, "vincular", "1") !== "0";
      if (ticCod > 0 && vincular) {
        await attachTicketEvidencias(
          ticketDb,
          ticCod,
          adjuntos.map((a) => a.ruta)
        );
      }

      return jsonRes("ok", "Evidencias subidas.", {
        adjuntos,
        Tar_Cod: tarCod || null,
        Tic_Cod: ticCod || null,
      });
    }

    return jsonRes("error", "Accion no especificada o desconocida.");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Error interno";
    if (!(err instanceof TicketAvanceError)) console.error("[monitoreo]", msg);
    return jsonRes("error", msg, null, err instanceof TicketAvanceError ? err.status : 500);
  }
}

export async function GET(req: NextRequest) {
  return handle(req);
}

export async function POST(req: NextRequest) {
  return handle(req);
}

export async function OPTIONS() {
  return new Response(null, { status: 200 });
}
