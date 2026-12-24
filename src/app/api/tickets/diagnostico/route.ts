import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth/session";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { allowedDatabases, resolveTicketDatabaseIds } from "@/lib/db";
import {
  buscarIncidenciasParaTicket,
  IA_ANALISIS,
  IA_PROPUESTA,
  proyectosActivos,
  type IaAnalisisProveedor,
  type IaPropuestaProveedor,
} from "@/lib/incidencias";
import {
  generarDiagnosticoTicket,
  leerDiagnosticoTicket,
  proponerCorreccionTicket,
  proyectoSugeridoTicket,
  TicketDiagnosticoError,
  vincularIncidenciaTicket,
} from "@/lib/ticket-diagnostico";
import { ticketScopeForSession } from "@/lib/ticket-scope";
import { listTickets, ticketPerteneceA } from "@/lib/tickets";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

function error(message: string, status: number) {
  return NextResponse.json({ success: false, message }, { status });
}

function idValido(value: unknown) {
  if (typeof value !== "number" && (typeof value !== "string" || !/^[1-9]\d*$/.test(value))) return 0;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

async function acceso(req: NextRequest, db: unknown, id: unknown, mios = false, escritura = false) {
  const actor = await getSessionFromRequest(req);
  if (!actor) return error("No autenticado.", 401);
  if (!hasRolePermission(actor, "tickets.ver")) return error("Tu rol no tiene acceso a tickets.", 403);
  const puedeAvanzar = hasRolePermission(actor, "tickets.avance");
  if (escritura && !puedeAvanzar) return error("Tu rol no puede gestionar el diagnóstico de tickets.", 403);

  const ticCod = idValido(id);
  if (!ticCod || typeof db !== "string" || !(await resolveTicketDatabaseIds()).includes(db)) {
    return error("Ticket o base de origen inválidos.", 400);
  }
  const [ticket] = await listTickets(db, { ticCod, limit: 1 });
  if (!ticket || ticket.Db_Origen !== db) return error("Ticket no encontrado.", 404);

  const scope = mios || puedeAvanzar ? await ticketScopeForSession(actor) : null;
  const propio = Boolean(scope && ticketPerteneceA(ticket, scope.aseCodes, scope.perCod));
  if (mios && !propio) return error("Ticket no encontrado.", 404);
  const verIncidencias = hasRolePermission(actor, "incidencias.ver");
  return {
    actor,
    ticket,
    identidad: { db, id: ticCod },
    verIncidencias,
    puedeVincular: puedeAvanzar && verIncidencias && (propio || actor.role === "manager"),
    puedeAnalizar: puedeAvanzar && propio,
    // Igual que en Incidencias: abrir ramas y Merge Requests exige además crear tareas.
    puedeProponer: puedeAvanzar && propio && hasRolePermission(actor, "tareas.crear"),
  };
}

function responderError(cause: unknown) {
  if (cause instanceof TicketDiagnosticoError) return error(cause.message, cause.status);
  console.error("[ticket-diagnostico]", cause);
  return error("No se pudo cargar o guardar el diagnóstico del ticket.", 500);
}

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const ctx = await acceso(req, sp.get("db"), sp.get("id"), sp.get("mios") === "1");
    if (ctx instanceof NextResponse) return ctx;
    if (sp.has("buscar")) {
      if (!ctx.puedeVincular) return error("Tu rol no puede vincular incidencias a este ticket.", 403);
      const incDb = sp.get("incDb");
      if (!incDb || !allowedDatabases().includes(incDb)) return error("Base de incidencias inválida.", 400);
      const incidencias = await buscarIncidenciasParaTicket(incDb, (sp.get("buscar") || "").trim().slice(0, 120));
      return NextResponse.json({ success: true, incidencias });
    }
    return NextResponse.json({
      success: true,
      diagnostico: await leerDiagnosticoTicket(ctx.identidad, ctx.verIncidencias),
      puedeAnalizar: ctx.puedeAnalizar,
      puedeVincular: ctx.puedeVincular,
      puedeProponer: ctx.puedeProponer,
      proyectos: ctx.puedeProponer ? proyectosActivos() : [],
      proyectoSugerido: ctx.puedeProponer ? proyectoSugeridoTicket(ctx.identidad.db) : null,
    });
  } catch (cause) {
    return responderError(cause);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return error("Solicitud inválida.", 400);
    const ctx = await acceso(req, body.db, body.id, body.mios === true, true);
    if (ctx instanceof NextResponse) return ctx;

    if (body.action === "analizar") {
      if (!ctx.puedeAnalizar) return error("El ticket debe estar asignado a ti para analizarlo.", 403);
      const proveedor = body.proveedor ?? "auto";
      if (!IA_ANALISIS.includes(proveedor)) return error("Proveedor de análisis no válido.", 400);
      await generarDiagnosticoTicket(ctx.identidad, ctx.ticket, ctx.actor, ctx.verIncidencias, proveedor as IaAnalisisProveedor);
    } else if (body.action === "proponer") {
      if (!ctx.puedeProponer) {
        return error("Para proponer una corrección, el ticket debe estar asignado a ti y tu rol debe poder crear tareas.", 403);
      }
      const proveedor = body.proveedor ?? "auto";
      if (!IA_PROPUESTA.includes(proveedor)) return error("Proveedor de corrección no válido.", 400);
      if (body.proyecto !== undefined && !proyectosActivos().some((p) => p.id === body.proyecto)) {
        return error("Proyecto no válido.", 400);
      }
      await proponerCorreccionTicket(ctx.identidad, ctx.ticket, ctx.actor, ctx.verIncidencias,
        proveedor as IaPropuestaProveedor, body.proyecto);
    } else if (body.action === "vincular") {
      if (!ctx.puedeVincular) return error("Tu rol no puede vincular incidencias a este ticket.", 403);
      if (body.incidencia === null) {
        await vincularIncidenciaTicket(ctx.identidad, null);
      } else {
        const id = idValido(body.incidencia?.id);
        const db = body.incidencia?.db;
        if (!id || typeof db !== "string" || !allowedDatabases().includes(db)) {
          return error("Incidencia o base de origen inválidas.", 400);
        }
        await vincularIncidenciaTicket(ctx.identidad, { db, id });
      }
    } else {
      return error("Acción desconocida.", 400);
    }
    return NextResponse.json({
      success: true,
      diagnostico: await leerDiagnosticoTicket(ctx.identidad, ctx.verIncidencias),
    });
  } catch (cause) {
    return responderError(cause);
  }
}
