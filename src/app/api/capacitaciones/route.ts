import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth/session";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { getPrisma } from "@/lib/db";
import { CAPACITACION_PROYECTOS, nombreProyectoCapacitacion } from "@/lib/capacitaciones-proyectos";
import { actualizarCapacitacion, CapacitacionInvalidaError, crearCapacitacion, eliminarCapacitacion, listResponsablesCapacitacion } from "@/lib/capacitaciones";

export const dynamic = "force-dynamic";
type Row = { Cap_Cod: number; Cap_Titulo: string; Cap_Empresa: string; Cap_Cliente: string; Cap_Proyecto: string; Cap_Responsable_Per_Cod: number; Cap_Responsable_Nombre: string; Cap_Inicio: Date; Cap_Duracion_Min: number; Cap_Estado: string; Cap_Finalizada: Date | null; Cap_Actualizada: Date };
const db = () => getPrisma("exa");
const bad = (message: string, status = 400) => NextResponse.json({ success: false, message }, { status });

export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session || !hasRolePermission(session, "capacitaciones.ver")) return bad("Tu rol no tiene acceso a capacitaciones.", 403);
  const consultarMiembros = req.nextUrl.searchParams.get("view") === "miembros";
  try {
    const proyecto = req.nextUrl.searchParams.get("proyecto");
    if (proyecto && !CAPACITACION_PROYECTOS.some((p) => p.id === proyecto)) return bad("Proyecto inválido.");
    if (consultarMiembros) {
      if (!hasRolePermission(session, "capacitaciones.gestionar")) return bad("Tu rol no puede gestionar capacitaciones.", 403);
      if (!proyecto || !CAPACITACION_PROYECTOS.some((p) => p.id === proyecto)) return bad("Proyecto inválido.");
      const miembros = await listResponsablesCapacitacion();
      return NextResponse.json({ success: true, miembros });
    }
    const rows = await db().$queryRaw<Row[]>`SELECT Cap_Cod, Cap_Titulo, Cap_Empresa, Cap_Cliente, Cap_Proyecto, Cap_Responsable_Per_Cod, Cap_Responsable_Nombre, Cap_Inicio, Cap_Duracion_Min, Cap_Estado, Cap_Finalizada, Cap_Actualizada FROM aud_capacitaciones ORDER BY Cap_Inicio ASC`;
    const visible = proyecto ? rows.filter((r) => r.Cap_Proyecto === proyecto) : rows;
    if (req.nextUrl.searchParams.get("format") !== "ics") return NextResponse.json({ success: true, items: visible });
    const escape = (s: string) => s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
    const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//EXA//Capacitaciones//ES", "CALSCALE:GREGORIAN", ...visible.flatMap((r) => [
      "BEGIN:VEVENT", `UID:capacitacion-${r.Cap_Cod}@gestion.exacontable.com`, `DTSTAMP:${stamp(r.Cap_Actualizada)}`,
      `DTSTART:${stamp(r.Cap_Inicio)}`, `DTEND:${stamp(new Date(r.Cap_Inicio.getTime() + r.Cap_Duracion_Min * 60000))}`,
      `SUMMARY:${escape(r.Cap_Titulo)}`, `DESCRIPTION:${escape(`Proyecto: ${nombreProyectoCapacitacion(r.Cap_Proyecto)}\nResponsable: ${r.Cap_Responsable_Nombre}\nEmpresa: ${r.Cap_Empresa}\nCliente: ${r.Cap_Cliente}\nEstado: ${r.Cap_Estado}`)}`,
      `STATUS:${r.Cap_Estado === "Finalizada" ? "CONFIRMED" : "TENTATIVE"}`, "END:VEVENT",
    ]), "END:VCALENDAR"];
    return new NextResponse(lines.join("\r\n") + "\r\n", { headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": "attachment; filename=capacitaciones.ics", "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("capacitaciones GET", e);
    return bad(consultarMiembros
      ? "No se pudo cargar el equipo de gestión."
      : "No se pudieron consultar las capacitaciones. Verifica que la tabla esté instalada.", 500);
  }
}

export async function POST(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session || !hasRolePermission(session, "capacitaciones.ver")) return bad("Tu rol no tiene acceso a capacitaciones.", 403);
  try {
    await crearCapacitacion(await req.json(), session, hasRolePermission(session, "capacitaciones.gestionar"));
    return NextResponse.json({ success: true }, { status: 201 });
  } catch (e) {
    if (e instanceof CapacitacionInvalidaError) return bad(e.message);
    console.error("capacitaciones POST", e);
    return bad("No se pudo crear la capacitación.", 500);
  }
}

export async function PUT(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session || !hasRolePermission(session, "capacitaciones.gestionar")) return bad("Tu rol no puede gestionar capacitaciones.", 403);
  try {
    const datos = await req.json().catch(() => null);
    if (!datos || !Number.isSafeInteger(datos.id) || datos.id < 1) return bad("Identificador inválido.");
    if (!(await actualizarCapacitacion(datos.id, datos))) return bad("Capacitación no encontrada.", 404);
    return NextResponse.json({ success: true });
  } catch (e) {
    if (e instanceof CapacitacionInvalidaError) return bad(e.message);
    console.error("capacitaciones PUT", e);
    return bad("No se pudo actualizar la capacitación.", 500);
  }
}

export async function PATCH(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session || !hasRolePermission(session, "capacitaciones.gestionar")) return bad("Tu rol no puede gestionar capacitaciones.", 403);
  try {
    const { id } = await req.json();
    if (!Number.isSafeInteger(id) || id < 1) return bad("Identificador inválido.");
    const rows = await db().$queryRaw<Array<{ Cap_Proyecto: string }>>`SELECT Cap_Proyecto FROM aud_capacitaciones WHERE Cap_Cod = ${id} LIMIT 1`;
    if (!rows.length) return bad("Capacitación no encontrada.", 404);
    const count = await db().$executeRaw`UPDATE aud_capacitaciones SET Cap_Estado = 'Finalizada', Cap_Finalizada = NOW(), Cap_Actualizada = NOW() WHERE Cap_Cod = ${id} AND Cap_Estado = 'Programada'`;
    if (!count) return bad("La capacitación no existe o ya fue finalizada.", 409);
    return NextResponse.json({ success: true });
  } catch (e) { console.error("capacitaciones PATCH", e); return bad("No se pudo finalizar la capacitación.", 500); }
}

export async function DELETE(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session || !hasRolePermission(session, "capacitaciones.gestionar")) return bad("Tu rol no puede gestionar capacitaciones.", 403);
  const param = req.nextUrl.searchParams.get("id");
  const id = Number(param);
  if (!param || !/^\d+$/.test(param) || !Number.isSafeInteger(id) || id < 1) return bad("Identificador inválido.");
  try {
    if (!(await eliminarCapacitacion(id))) return bad("Capacitación no encontrada.", 404);
    return NextResponse.json({ success: true });
  } catch (e) {
    console.error("capacitaciones DELETE", e);
    return bad("No se pudo eliminar la capacitación.", 500);
  }
}
