import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db";
import { tasksDbDis } from "@/lib/empresa";
import { estadoReunion, iniciarReunion, reunionActiva, terminarReunion } from "@/lib/monitoreo-reuniones";
import { esPerCodEnGestion } from "@/lib/panel-usuarios";

export const dynamic = "force-dynamic";

const bad = (message: string, status = 400) => NextResponse.json({ success: false, message }, { status });

/** Cada persona maneja solo su propia reunión: el Per_Cod sale de la sesión. */
async function persona(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session) return { error: bad("Vuelve a iniciar sesión.", 401) };
  if (!session.perCod || session.perCod <= 0) {
    return { error: bad("Tu cuenta no tiene ficha de personal; no se monitorea.", 403) };
  }
  return { perCod: session.perCod, prisma: getPrisma(tasksDbDis()) };
}

export async function GET(req: NextRequest) {
  const p = await persona(req);
  if (p.error) return p.error;
  try {
    return NextResponse.json({ success: true, ...estadoReunion(await reunionActiva(p.prisma, p.perCod)) });
  } catch (e) {
    console.error("reunion GET", e);
    return bad("No se pudo consultar la reunión.", 500);
  }
}

export async function POST(req: NextRequest) {
  const p = await persona(req);
  if (p.error) return p.error;
  const body = await req.json().catch(() => null);
  const accion = body?.accion;
  if (accion !== "iniciar" && accion !== "terminar") return bad("Acción inválida.");
  try {
    if (accion === "iniciar") {
      if (!(await esPerCodEnGestion(p.prisma, p.perCod))) {
        return bad("Tu usuario no está habilitado en la gestión; no se monitorea.", 403);
      }
      return NextResponse.json({ success: true, ...estadoReunion(await iniciarReunion(p.prisma, p.perCod, "gestion")) });
    }
    await terminarReunion(p.prisma, p.perCod, "gestion");
    return NextResponse.json({ success: true, ...estadoReunion(null) });
  } catch (e) {
    console.error("reunion POST", e);
    return bad(accion === "iniciar" ? "No se pudo iniciar la reunión." : "No se pudo terminar la reunión.", 500);
  }
}
