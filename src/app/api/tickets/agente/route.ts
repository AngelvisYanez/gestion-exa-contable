import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth/session";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { ticketAgenteAccionSchema, zodErrorMessage } from "@/lib/ticket-agente/schema";
import { ejecutarAccionManual, vistaAgenteTicket } from "@/lib/ticket-agente/ejecutar";
import { resolveTicketDatabaseIds } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

function deny(message: string, status = 403) {
  return NextResponse.json({ success: false, message }, { status });
}

function puedeEjecutarCodigo(session: { role: string; permissions?: unknown }) {
  return hasRolePermission(session as never, "configuracion.administrar");
}

export async function GET(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return deny("No autenticado", 401);
    if (!hasRolePermission(session, "tickets.ver")) {
      return deny("Tu rol no tiene acceso a tickets.");
    }
    const ticCod = Number(req.nextUrl.searchParams.get("Tic_Cod") || 0);
    const db = String(req.nextUrl.searchParams.get("Db_Origen") || req.nextUrl.searchParams.get("db") || "");
    const bases = await resolveTicketDatabaseIds();
    if (!Number.isSafeInteger(ticCod) || ticCod <= 0 || !bases.includes(db)) {
      return deny("Ticket no encontrado", 404);
    }
    const vista = await vistaAgenteTicket(db, ticCod);
    return NextResponse.json({
      success: true,
      ...vista,
      puedeCodigo: puedeEjecutarCodigo(session),
      puedeConfigurar: hasRolePermission(session, "configuracion.administrar"),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error leyendo el agente del ticket";
    const status = message === "Ticket no encontrado" ? 404 : 500;
    return NextResponse.json({ success: false, message }, { status });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return deny("No autenticado", 401);
    if (!hasRolePermission(session, "tickets.ver")) {
      return deny("Tu rol no tiene acceso a tickets.");
    }
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return deny("JSON inválido", 400);
    const parsed = ticketAgenteAccionSchema.safeParse({
      ...body,
      Tic_Cod: Number(body.Tic_Cod),
    });
    if (!parsed.success) return deny(zodErrorMessage(parsed.error), 400);

    const bases = await resolveTicketDatabaseIds();
    if (!bases.includes(parsed.data.Db_Origen)) return deny("Ticket no encontrado", 404);

    const accion = parsed.data.action;
    if (accion === "lanzar_agente_codigo" || accion === "resolver_automaticamente") {
      if (!puedeEjecutarCodigo(session)) {
        return deny("Tu rol no puede lanzar acciones de código.");
      }
    } else if (accion === "reclasificar") {
      if (!puedeEjecutarCodigo(session) && !hasRolePermission(session, "tickets.asignar")) {
        return deny("Tu rol no puede reclasificar el ticket.");
      }
    } else if (!hasRolePermission(session, "tickets.avance") && !hasRolePermission(session, "tickets.asignar")) {
      return deny("Tu rol no puede ejecutar el agente de tickets.");
    }

    const ejecucion = await ejecutarAccionManual({
      db: parsed.data.Db_Origen,
      ticCod: parsed.data.Tic_Cod,
      accion,
      categoria: parsed.data.categoria,
      usuCod: session.usuCod,
      proveedor: parsed.data.proveedor,
    });
    const vista = await vistaAgenteTicket(parsed.data.Db_Origen, parsed.data.Tic_Cod);
    return NextResponse.json({
      success: ejecucion.Eje_Estado === "ok",
      ejecucion,
      message: ejecucion.Eje_Error || undefined,
      ...vista,
      puedeCodigo: puedeEjecutarCodigo(session),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error ejecutando el agente";
    const status = message === "Ticket no encontrado" ? 404 : 500;
    return NextResponse.json({ success: false, message }, { status });
  }
}
