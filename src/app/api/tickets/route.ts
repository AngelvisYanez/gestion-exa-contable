import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth/session";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { publishAsignacion, publishEvent } from "@/lib/events";
import { resumenAvance, tareaContexto, ticketContexto } from "@/lib/event-context";
import { resolveTicketDatabaseIds, sanitizeDbDis } from "@/lib/db";
import { tasksDbDis, tasksEmpCod } from "@/lib/empresa";
import { createTarea, setTareaAsignados } from "@/lib/tareas";
import { normalizePrioridad } from "@/lib/domain-constants";
import { fechaFinPorPlazo } from "@/lib/plazo";
import { linkTicketTarea } from "@/lib/ticket-tarea";
import { asignacionSoloPropia, puedeAutoasignarAlCerrar } from "@/lib/ticket-assign";
import { ticketScopeForSession } from "@/lib/ticket-scope";
import { listOfsercontCatalogo } from "@/lib/brief/catalog";
import { hoyFecha } from "@/lib/timezone";
import {
  assignTicket,
  attachTicketEvidencias,
  createTicket,
  findTicketAsignado,
  listCapturasTicket,
  listTicketAssignees,
  listTicketEmpresas,
  listTickets,
  listTicketsAsignados,
  pickTicketByOrigen,
  resumirTickets,
  ticketsKpisBases,
  updateTicketEstado,
  type TicketEstado,
} from "@/lib/tickets";
import {
  TicketAvanceError,
  descripcionTicketAvance,
  listAvancesTicket,
  registrarAvanceTicket,
  reabrirTicket,
} from "@/lib/ticket-avances";
import { dispararAgenteSiAutomatico } from "@/lib/ticket-agente/ejecutar";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const actor = await getSessionFromRequest(req);
    if (!actor) return NextResponse.json({ success: false, message: "No autenticado" }, { status: 401 });
    if (!hasRolePermission(actor, "tickets.ver")) {
      return NextResponse.json({ success: false, message: "Tu rol no tiene acceso a tickets." }, { status: 403 });
    }
    const sp = req.nextUrl.searchParams;
    if (sp.get("resumen") === "1") {
      const hoy = hoyFecha();
      const { sin_asignar } = await ticketsKpisBases({ desde: hoy, hasta: hoy });
      return NextResponse.json({ success: true, kpis: { sin_asignar } });
    }
    if (sp.get("modulos") === "1") {
      const db = sanitizeDbDis(sp.get("Ses_Dat_Dis"));
      const modulos = await listOfsercontCatalogo(db);
      return NextResponse.json({ success: true, modulos: modulos.map(({ id, nombre }) => ({ id, nombre })) });
    }
    const itemParam = sp.get("item");
    if (itemParam !== null) {
      const itemCod = Number(itemParam);
      const rawDb = sp.get("db") || "";
      const bases = await resolveTicketDatabaseIds();
      if (!Number.isSafeInteger(itemCod) || itemCod <= 0 || !bases.includes(rawDb)) {
        return NextResponse.json({ success: false, message: "Ticket no encontrado" }, { status: 404 });
      }
      // mios=1 limita a tickets del colaborador; la bandeja general (encargado/dev) ve todos.
      const scope = sp.get("mios") === "1" ? await ticketScopeForSession(actor) : null;
      const tickets = scope && !scope.aseCodes.length && !scope.perCodes.length
        ? []
        : await listTicketsAsignados({
            ticCod: itemCod,
            bases: [rawDb],
            limit: 1,
            ...(scope ? { aseCodes: scope.aseCodes, perCodes: scope.perCodes } : {}),
          });
      const ticket = tickets.find((t) => t.Tic_Cod === itemCod && t.Db_Origen === rawDb);
      if (!ticket) {
        return NextResponse.json({ success: false, message: "Ticket no encontrado" }, { status: 404 });
      }
      return NextResponse.json({ success: true, ticket });
    }
    const detalleCod = parseInt(sp.get("detalle") || "0", 10);
    if (detalleCod > 0) {
      const session = await getSessionFromRequest(req);
      if (!hasRolePermission(session, "monitoreo.ver")) {
        return NextResponse.json(
          { success: false, message: "Tu rol no puede ver el historial de capturas." },
          { status: 403 }
        );
      }
      const db = sanitizeDbDis(sp.get("Ses_Dat_Dis"));
      const capturas = await listCapturasTicket(db, detalleCod, {
        dias: parseInt(sp.get("capturas_dias") || "30", 10) || 30,
        desde: sp.get("capturas_desde") || sp.get("desde"),
        hasta: sp.get("capturas_hasta") || sp.get("hasta"),
        limit: parseInt(sp.get("capturas_limit") || "80", 10) || 80,
      });
      return NextResponse.json({
        success: true,
        db,
        Tic_Cod: detalleCod,
        can_view_capturas: true,
        ...capturas,
      });
    }

    const historial = parseInt(sp.get("historial") || "0", 10);
    if (historial > 0) {
      const session = await getSessionFromRequest(req);
      if (!session) {
        return NextResponse.json({ success: false, message: "Debe iniciar sesion." }, { status: 401 });
      }
      const prefer = sp.get("Db_Origen") || sp.get("Ses_Dat_Dis");
      const ticketDb = sanitizeDbDis(prefer);
      // Con tickets.ver se puede consultar el historial de cualquier ticket
      // (la escritura de avance sigue limitada a los asignados).
      const avances = await listAvancesTicket(ticketDb, historial);
      return NextResponse.json({
        success: true,
        Tic_Cod: historial,
        porcentaje: avances[0]?.Ava_Porcentaje ?? 0,
        avances,
      });
    }

    const estado = sp.get("estado") || "todos";
    const bandeja = sp.get("bandeja") || "";
    const q = sp.get("q") || "";
    const desde = sp.get("desde") || "";
    const hasta = sp.get("hasta") || "";
    const withAssignees = sp.get("assignees") === "1";
    const limit = parseInt(sp.get("limit") || "500", 10) || 500;
    const db = sanitizeDbDis(sp.get("Ses_Dat_Dis"));
    const session = actor;

    if (sp.get("mios") === "1") {
      const scope = await ticketScopeForSession(session);
      const assigned =
        scope.aseCodes.length || scope.perCodes.length
          ? await listTicketsAsignados({
              aseCodes: scope.aseCodes,
              perCodes: scope.perCodes,
              q: q || undefined,
              desde: desde || undefined,
              hasta: hasta || undefined,
              sinLimite: true,
            })
          : [];
      const resumen = resumirTickets(assigned);
      const kpisMios = { ...resumen, asignados: resumen.total - resumen.resueltos };
      const vista =
        bandeja === "resueltos"
          ? "resueltos"
          : bandeja === "todos"
              ? "todos"
              : "asignados";
      const tickets =
        vista === "resueltos"
          ? assigned.filter((t) => t.Tic_Estado === "Cerrado")
            : vista === "todos"
              ? assigned
              : assigned.filter((t) => t.Tic_Estado !== "Cerrado");
      const payload: Record<string, unknown> = {
        success: true,
        db,
        source: "tickets-mios",
        solo_mios: true,
        tickets: tickets.slice(0, Math.min(Math.max(limit, 500), 2000)),
        kpis: kpisMios,
        bandeja: vista,
        desde: desde || null,
        hasta: hasta || null,
      };
      if (withAssignees) {
        const todos = await listTicketAssignees();
        // Un desarrollador solo puede asignarse tickets a si mismo.
        const propios = todos.filter(
          (a) =>
            (a.Usu_Cod != null && scope.aseCodes.includes(a.Usu_Cod)) ||
            (a.Per_Cod != null && a.Per_Cod > 0 && scope.perCodes.includes(a.Per_Cod))
        );
        payload.asignables = session.role === "developer" ? (propios.length
          ? propios
          : scope.aseCodes.length
            ? [
                {
                  Per_Cod: scope.perCodes[0] || 0,
                  Usu_Cod: scope.aseCodes[0],
                  Nombre: session.name,
                  Cedula: session.cedula,
                  Rol: "developer",
                },
              ]
            : []) : todos;
      }
      return NextResponse.json(payload);
    }

    const bases = await resolveTicketDatabaseIds();
    const [tickets, kpis] = await Promise.all([
      listTicketsAsignados({
        estado: bandeja ? "todos" : estado,
        bandeja: bandeja || undefined,
        q,
        desde: desde || undefined,
        hasta: hasta || undefined,
        limit,
        bases,
      }),
      ticketsKpisBases({ desde: desde || undefined, hasta: hasta || undefined, q, bases }),
    ]);

    const payload: Record<string, unknown> = {
      success: true,
      db,
      source: "tickets",
      bases,
      tickets,
      kpis,
      bandeja: bandeja || "todos",
      desde: desde || null,
      hasta: hasta || null,
    };
    if (withAssignees) {
      const [asignables, empresas] = await Promise.all([
        listTicketAssignees(),
        listTicketEmpresas(db),
      ]);
      if (session.role === "developer") {
        // Ve la bandeja completa, pero solo puede elegirse a si mismo al asignar.
        const scope = await ticketScopeForSession(session);
        const propios = asignables.filter(
          (a) =>
            (a.Usu_Cod != null && scope.aseCodes.includes(a.Usu_Cod)) ||
            (a.Per_Cod != null && a.Per_Cod > 0 && scope.perCodes.includes(a.Per_Cod))
        );
        payload.asignables = propios.length
          ? propios
          : scope.aseCodes.length
            ? [
                {
                  Per_Cod: scope.perCodes[0] || 0,
                  Usu_Cod: scope.aseCodes[0],
                  Nombre: session.name,
                  Cedula: session.cedula,
                  Rol: "developer",
                },
              ]
            : [];
      } else {
        payload.asignables = asignables;
      }
      payload.empresas = empresas;
    }
    return NextResponse.json(payload);
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : "Error";
    return NextResponse.json({ success: false, message: mensaje }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const db = sanitizeDbDis(body.Ses_Dat_Dis);
    const action = String(body.action || "create");
    const session = await getSessionFromRequest(req);

    if (!session) return NextResponse.json({ success: false, message: "No autenticado" }, { status: 401 });
    const needed = action === "create" || action === "attach_evidencias"
      ? "tickets.crear"
      : action === "assign"
        ? "tickets.asignar"
        : action === "convertir_tarea"
          ? "tickets.convertir"
          : action === "reabrir"
            ? "tickets.reabrir"
            : "tickets.avance";
    // Cada accion se abre con su permiso; el desarrollador sigue asignando solo a si mismo.
    if (!hasRolePermission(session, needed)) {
      return NextResponse.json({ success: false, message: "Tu rol no tiene permiso para esa accion." }, { status: 403 });
    }

    if (action === "create") {
      if (!Number.isSafeInteger(Number(body.orgCod)) || Number(body.orgCod) <= 0) {
        return NextResponse.json({ success: false, message: "Selecciona un módulo válido." }, { status: 400 });
      }
      const adjuntos = Array.isArray(body.adjuntos) ? body.adjuntos.map(String) : [];
      const ticket = await createTicket(db, {
        titulo: String(body.titulo || ""),
        descripcion: body.descripcion,
        prioridad: body.prioridad,
        origen: body.origen,
        empCod: body.empCod ? Number(body.empCod) : undefined,
        usuCreador: body.usuCreador ? Number(body.usuCreador) : session?.usuCod || undefined,
        enviadoPor: body.enviadoPor != null ? String(body.enviadoPor) : undefined,
        empresa: body.empresa != null ? String(body.empresa) : undefined,
        telefono: body.telefono != null ? String(body.telefono) : undefined,
        proceso: body.proceso != null ? String(body.proceso) : undefined,
        orgCod: body.orgCod ? Number(body.orgCod) : undefined,
        adjuntos,
      });
      publishEvent({
        type: "tarea_creada",
        title: "Nuevo ticket",
        message: [
          `${session?.name || "Alguien"} registró un ticket nuevo`,
          body.empresa ? `de ${String(body.empresa).slice(0, 60)}` : "",
        ].filter(Boolean).join(" ") + ".",
        db,
        ticCod: (ticket as { Tic_Cod: number }).Tic_Cod,
        kind: "ticket",
        actor: session?.name,
        titulo: String((ticket as { Tic_Titulo?: string }).Tic_Titulo || body.titulo || "").slice(0, 120) || undefined,
        prioridad: body.prioridad ? String(body.prioridad) : undefined,
        detalle: body.proceso ? `Proceso: ${String(body.proceso).slice(0, 120)}` : undefined,
      });
      void dispararAgenteSiAutomatico(db, (ticket as { Tic_Cod: number }).Tic_Cod);
      return NextResponse.json({ success: true, ticket });
    }

    if (action === "attach_evidencias") {
      const ticCod = Number(body.Tic_Cod || 0);
      const rutas = Array.isArray(body.adjuntos) ? body.adjuntos.map(String) : [];
      const ticketDb = String(body.Db_Origen || body.Ses_Dat_Dis || db);
      if (!Number.isSafeInteger(ticCod) || ticCod <= 0 || !(await resolveTicketDatabaseIds()).includes(ticketDb)) {
        return NextResponse.json({ success: false, message: "Ticket o base de origen inválidos." }, { status: 400 });
      }
      const res = await attachTicketEvidencias(ticketDb, ticCod, rutas);
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "convertir_tarea") {
      // Decisión manual de quien tenga el permiso de convertir (ya validado arriba).
      const ticCod = Number(body.Tic_Cod || 0);
      if (!ticCod) {
        return NextResponse.json({ success: false, message: "Tic_Cod requerido" }, { status: 400 });
      }
      const preferDb = body.Db_Origen != null ? String(body.Db_Origen) : db;
      const rows = await listTicketsAsignados({ ticCod, limit: 5 });
      const ticket = pickTicketByOrigen(rows, preferDb);
      if (!ticket) {
        return NextResponse.json({ success: false, message: "Ticket no encontrado." }, { status: 404 });
      }
      if (ticket.Tar_Cod && ticket.Tar_Cod > 0) {
        return NextResponse.json(
          {
            success: false,
            message: `El ticket ya está convertido en la tarea #${ticket.Tar_Cod}.`,
            Tar_Cod: ticket.Tar_Cod,
          },
          { status: 409 }
        );
      }
      const ticDb = ticket.Db_Origen || preferDb;
      const tasksDb = tasksDbDis();
      const origen =
        ticDb === "servicios"
          ? "Servicios"
          : ticDb.startsWith("relavera")
            ? "Relavera"
            : "EXA";
      const partes = [`Convertido desde el ticket #${ticket.Tic_Cod} (${origen}).`];
      if (ticket.Tic_Descripcion && String(ticket.Tic_Descripcion).trim()) {
        partes.push(String(ticket.Tic_Descripcion).trim());
      }

      // Prioridad elegida en el diálogo (por defecto la del ticket).
      const prioridad = normalizePrioridad(
        body.prioridad != null ? String(body.prioridad) : null,
        normalizePrioridad(ticket.Tic_Prioridad)
      );
      // Plazo: fija la fecha de fin de la tarea (Diaria = hoy, Semanal = +7, Mensual = +1 mes).
      const fechaFin =
        body.fechaFin != null && body.fechaFin !== ""
          ? String(body.fechaFin)
          : fechaFinPorPlazo(body.plazo != null ? String(body.plazo) : null);

      // Asignación múltiple (Per_Cods). `perCodAsignar` sigue funcionando por compatibilidad.
      const perCods = Array.isArray(body.perCods)
        ? (body.perCods as unknown[])
            .map((v) => Number(v))
            .filter((n) => Number.isFinite(n) && n > 0)
        : [];
      if (!perCods.length && Number(body.perCodAsignar || 0) > 0) {
        perCods.push(Number(body.perCodAsignar));
      }

      let tarCod = 0;
      let tarea: Awaited<ReturnType<typeof createTarea>> | null = null;
      try {
        tarea = await createTarea(tasksDb, {
          titulo: ticket.Tic_Titulo || `Ticket #${ticket.Tic_Cod}`,
          descripcion: partes.join("\n\n"),
          prioridad,
          complejidad: body.complejidad != null ? String(body.complejidad) : "Media",
          fechaFin,
          empCod: tasksEmpCod(),
          usuCreador: session?.usuCod || undefined,
        });
        tarCod = Number((tarea as { Tar_Cod: number }).Tar_Cod);
        if (perCods.length) {
          await setTareaAsignados(tasksDb, tarCod, perCods);
        }
      } catch (err) {
        const mensaje = err instanceof Error ? err.message : "No se pudo crear la tarea.";
        return NextResponse.json({ success: false, message: mensaje }, { status: 400 });
      }

      await linkTicketTarea({ tarCod, ticCod, ticDb });
      const ctxConv = await tareaContexto(tasksDb, tarCod);
      publishEvent({
        type: "tarea_creada",
        title: "Ticket convertido a tarea",
        message:
          `${session?.name || "Alguien"} convirtió el ticket #${ticCod} en la tarea #${tarCod}` +
          (ctxConv.asignadoA ? ` y la asignó a ${ctxConv.asignadoA}` : "") +
          ".",
        db: tasksDb,
        tarCod,
        ticCod,
        kind: "tarea",
        actor: session?.name,
        titulo: ticket.Tic_Titulo || ctxConv.titulo,
        prioridad: ctxConv.prioridad || prioridad,
        estado: ctxConv.estado,
        asignadoA: ctxConv.asignadoA,
        fechaFin: ctxConv.fechaFin,
      });
      return NextResponse.json({ success: true, tarea, Tic_Cod: ticCod, Tar_Cod: tarCod });
    }

    if (action === "assign") {
      const ticCod = Number(body.Tic_Cod || 0);
      const rawList = Array.isArray(body.asignados) ? body.asignados : [];
      let asignados = rawList
        .map((a: { Usu_Cod?: number; usuCod?: number; Per_Cod?: number; perCod?: number }) => ({
          usuCod: Number(a.Usu_Cod ?? a.usuCod ?? 0),
          perCod: Number(a.Per_Cod ?? a.perCod ?? 0) || undefined,
        }))
        .filter((a: { usuCod: number }) => a.usuCod > 0);
      let usuCod = Number(body.Usu_Cod || 0);
      let perCod = body.Per_Cod ? Number(body.Per_Cod) : undefined;
      if (!ticCod) {
        return NextResponse.json(
          { success: false, message: "Tic_Cod y al menos un desarrollador son requeridos" },
          { status: 400 }
        );
      }
      if (session.role === "developer") {
        // Solo puede asignarse el ticket a si mismo (sin tocar a otros).
        const scope = await ticketScopeForSession(session);
        const destino = asignacionSoloPropia(
          asignados.length ? asignados : usuCod ? [{ usuCod, perCod }] : [],
          scope
        );
        if (!destino) {
          return NextResponse.json(
            { success: false, message: "Solo puedes asignarte el ticket a ti mismo." },
            { status: 403 }
          );
        }
        asignados = destino;
        usuCod = destino[0].usuCod;
        perCod = destino[0].perCod;
      } else if (!usuCod && !asignados.length) {
        return NextResponse.json(
          { success: false, message: "Tic_Cod y al menos un desarrollador son requeridos" },
          { status: 400 }
        );
      }
      const ticketDb = sanitizeDbDis(body.Db_Origen || db);
      const res = await assignTicket(ticketDb, {
        ticCod,
        usuCod: usuCod || undefined,
        perCod,
        asignados: asignados.length ? asignados : undefined,
      });
      const titulo = res.ticket?.Tic_Titulo || `Ticket #${ticCod}`;
      const nombre = res.ticket?.Asignado_Nombre || "Asesor asignado";
      const destinos =
        res.asignados && res.asignados.length
          ? res.asignados
          : [{ usuCod, perCod }];
      for (const dest of destinos) {
        publishAsignacion({
          kind: "ticket",
          title: "Ticket asignado",
          message: `${session?.name || "Alguien"} asignó el ticket a ${nombre}.`,
          db: ticketDb,
          ticCod,
          perCod: dest.perCod ?? undefined,
          usuCod: dest.usuCod,
          estado: res.ticket?.Tic_Estado || "Asignado",
          actor: session?.name,
          titulo,
          prioridad: res.ticket?.Tic_Prioridad,
          asignadoA: nombre,
        });
      }
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "avance") {
      const ticCod = Number(body.Tic_Cod || 0);
      const porcentaje = Number(body.porcentaje ?? 0);
      if (!Number.isSafeInteger(ticCod) || ticCod <= 0) {
        return NextResponse.json({ success: false, message: "Tic_Cod requerido" }, { status: 400 });
      }
      if (!Number.isInteger(porcentaje) || porcentaje < 0 || porcentaje > 100) {
        return NextResponse.json(
          { success: false, message: "Porcentaje debe ser un entero entre 0 y 100." },
          { status: 400 }
        );
      }
      const scope = await ticketScopeForSession(session);
      const origen = String(body.Db_Origen || body.Ses_Dat_Dis || db);
      if (!(await resolveTicketDatabaseIds()).includes(origen)) {
        return NextResponse.json({ success: false, message: "Base de origen inválida." }, { status: 400 });
      }
      const requiereAsignacion = body.usuCodAsignar != null;
      let ticket = requiereAsignacion ? null : await findTicketAsignado({
        ticCod,
        aseCodes: scope.aseCodes,
        perCodes: scope.perCodes,
        preferDb: origen,
      });
      let asesorAlCerrar: Awaited<ReturnType<typeof listTicketAssignees>>[number] | undefined;
      if (!ticket && porcentaje === 100 && puedeAutoasignarAlCerrar(session)) {
        const [candidato] = await listTickets(origen, { ticCod, limit: 1 });
        if (!candidato) {
          return NextResponse.json({ success: false, message: "Ticket no encontrado." }, { status: 404 });
        }
        if (candidato.Tic_Estado === "Cerrado" || candidato.Asignado_Usu_Cod) {
          return NextResponse.json({
            success: false,
            message: "El ticket ya está asignado o cerrado. Actualiza la bandeja antes de continuar.",
          }, { status: 409 });
        }
        const usuCodAsignar = Number(body.usuCodAsignar);
        if (Number.isSafeInteger(usuCodAsignar) && usuCodAsignar > 0) {
          asesorAlCerrar = (await listTicketAssignees()).find((asesor) => asesor.Usu_Cod === usuCodAsignar);
        }
        if (!asesorAlCerrar?.Usu_Cod) {
          return NextResponse.json({ success: false, message: "Selecciona un asesor válido para cerrar el ticket." }, { status: 400 });
        }
        ticket = candidato;
      }
      if (!ticket) {
        return NextResponse.json(
          { success: false, message: "Ese ticket no esta asignado a ti." },
          { status: 403 }
        );
      }
      const descripcion = descripcionTicketAvance(body, ticCod);
      if (!descripcion.trim()) {
        return NextResponse.json(
          { success: false, message: "Describe lo que avanzaste para registrar el avance." },
          { status: 400 }
        );
      }
      const ticketDb = ticket.Db_Origen || db;
      const res = await registrarAvanceTicket(ticketDb, {
        ticCod,
        porcentaje,
        descripcion,
        usuCod: session.usuCod || undefined,
        perCod: scope.perCodes[0],
        asignarAlCerrar: asesorAlCerrar?.Usu_Cod ? {
          usuCod: asesorAlCerrar.Usu_Cod,
          perCod: asesorAlCerrar.Per_Cod || undefined,
        } : undefined,
      });
      publishEvent({
        type: "avance_registrado",
        title: res.porcentaje >= 100 ? "Ticket resuelto" : "Avance de ticket",
        message: `${session?.name || "Alguien"} reportó ${res.porcentaje}% de avance en el ticket.`,
        db: ticketDb,
        ticCod,
        porcentaje: res.porcentaje,
        actor: session.name,
        estado: res.estado || ticket.Tic_Estado,
        kind: "ticket",
        titulo: ticket.Tic_Titulo,
        prioridad: ticket.Tic_Prioridad,
        asignadoA: asesorAlCerrar?.Nombre || ticket.Asignado_Nombre || undefined,
        detalle: resumenAvance(body),
      });
      return NextResponse.json({ success: true, ...res, Tic_Cod: ticCod });
    }

    if (action === "reabrir") {
      const ticCod = Number(body.Tic_Cod);
      const ticketDb = String(body.Db_Origen || body.Ses_Dat_Dis || "");
      if (!Number.isSafeInteger(ticCod) || ticCod <= 0 || !(await resolveTicketDatabaseIds()).includes(ticketDb)) {
        return NextResponse.json({ success: false, message: "Ticket o base de origen inválidos." }, { status: 400 });
      }
      const ctxReab = await ticketContexto(ticketDb, ticCod);
      await reabrirTicket(ticketDb, ticCod, session.usuCod);
      publishEvent({
        type: "estado_cambiado",
        title: "Ticket reabierto",
        message: `${session.name || "Alguien"} reabrió el ticket${ctxReab.estado ? ` (estaba «${ctxReab.estado}»)` : ""}.`,
        db: ticketDb,
        ticCod,
        estado: "En Proceso",
        estadoAnterior: ctxReab.estado,
        kind: "ticket",
        actor: session.name,
        titulo: ctxReab.titulo,
        prioridad: ctxReab.prioridad,
        asignadoA: ctxReab.asignadoA,
      });
      return NextResponse.json({ success: true });
    }

    if (action === "estado") {
      const ticCod = Number(body.Tic_Cod || 0);
      const estado = String(body.estado || "") as TicketEstado;
      if (!ticCod || !estado) {
        return NextResponse.json({ success: false, message: "Datos incompletos" }, { status: 400 });
      }
      if (estado === "Cerrado") {
        return NextResponse.json(
          { success: false, message: "El ticket se resuelve al registrar el avance en 100%." },
          { status: 400 }
        );
      }
      let ticketDb = db;
      if (session?.role === "developer") {
        const scope = await ticketScopeForSession(session);
        const mio = await findTicketAsignado({
          ticCod,
          aseCodes: scope.aseCodes,
          perCodes: scope.perCodes,
          preferDb: body.Db_Origen || db,
        });
        if (!mio) {
          return NextResponse.json(
            { success: false, message: "Ese ticket no esta asignado a ti." },
            { status: 403 }
          );
        }
        ticketDb = mio.Db_Origen || db;
      }
      const ctxEst = await ticketContexto(ticketDb, ticCod);
      await updateTicketEstado(ticketDb, ticCod, estado);
      publishEvent({
        type: "estado_cambiado",
        title: "Estado de ticket actualizado",
        message: `${session?.name || "Alguien"} cambió el estado de «${ctxEst.estado || "—"}» a «${estado}».`,
        db: ticketDb,
        ticCod,
        estado,
        estadoAnterior: ctxEst.estado,
        kind: "ticket",
        actor: session?.name,
        titulo: ctxEst.titulo,
        prioridad: ctxEst.prioridad,
        asignadoA: ctxEst.asignadoA,
      });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ success: false, message: "Accion desconocida" }, { status: 400 });
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : "Error";
    return NextResponse.json({ success: false, message: mensaje }, { status: err instanceof TicketAvanceError ? err.status : 500 });
  }
}
