import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth/session";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { resolvePerCod } from "@/lib/auth/resolvePer";
import { matchTeamMember } from "@/lib/auth/users";
import { tasksDbDis } from "@/lib/empresa";
import { usuariosMencionables } from "@/lib/tarea-menciones";
import { getTareaAccess } from "@/lib/tareas";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session) return NextResponse.json({ success: false, message: "No autenticado." }, { status: 401 });
  const params = req.nextUrl.searchParams;
  const tarCod = Number(params.get("tarea") || 0);
  const esAvance = params.get("modo") === "avance";
  if (!hasRolePermission(session, tarCod ? (esAvance ? "tareas.avance" : "tareas.editar") : "tareas.crear")) {
    return NextResponse.json({ success: false, message: "Sin permiso para obtener participantes." }, { status: 403 });
  }
  try {
    const db = tasksDbDis();
    if (tarCod) {
      const perCod = esAvance && session.role === "developer"
        ? await resolvePerCod(db, {
            perCod: session.perCod,
            prsCod: session.prsCod,
            cedula: session.cedula,
            nameMatch: matchTeamMember(session.name)?.nameMatch,
          })
        : 0;
      const acceso = await getTareaAccess(db, tarCod, session.usuCod, perCod);
      if (!acceso || (session.role === "developer" && !acceso.isCreator && !acceso.isAssigned)) {
        return NextResponse.json({ success: false, message: "Tarea no encontrada." }, { status: 404 });
      }
    }
    const usuarios = await usuariosMencionables(db, session.usuCod);
    return NextResponse.json({ success: true, usuarios });
  } catch (error) {
    console.error("No se pudieron consultar las menciones de tarea", error);
    return NextResponse.json({ success: false, message: "No se pudo cargar la lista de personas." }, { status: 500 });
  }
}
