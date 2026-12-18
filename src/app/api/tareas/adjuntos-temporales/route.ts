import fs from "node:fs/promises";
import { NextRequest, NextResponse } from "next/server";
import { isUploadedFile } from "@/lib/api";
import { getSessionFromRequest } from "@/lib/auth/session";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { AdjuntoTemporalError, readTareaDraft, stageTareaFile } from "@/lib/tarea-adjuntos-temporales";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session) return NextResponse.json({ success: false, message: "Debe iniciar sesión." }, { status: 401 });
  if (!hasRolePermission(session, "tareas.crear")) {
    return NextResponse.json({ success: false, message: "Tu rol no puede crear tareas." }, { status: 403 });
  }
  try {
    const file = (await req.formData()).get("file");
    if (!isUploadedFile(file)) throw new AdjuntoTemporalError("No se recibió el archivo.");
    const adjunto = await stageTareaFile(session.usuCod, file);
    return NextResponse.json({ success: true, adjuntos: [adjunto] });
  } catch (error) {
    if (error instanceof AdjuntoTemporalError) {
      return NextResponse.json({ success: false, message: error.message }, { status: 400 });
    }
    console.error("Error al preparar evidencia de tarea", error);
    return NextResponse.json({ success: false, message: "No se pudo preparar el archivo." }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session || !hasRolePermission(session, "tareas.crear")) return new Response(null, { status: 404 });
  try {
    const id = req.nextUrl.searchParams.get("id") || "";
    const draft = readTareaDraft(session.usuCod, id);
    return new Response(new Uint8Array(await fs.readFile(draft.file)), {
      headers: {
        "Content-Type": draft.mime,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": draft.mime.startsWith("image/") ? "inline" : "attachment",
      },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
