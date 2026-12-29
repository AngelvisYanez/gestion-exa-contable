import fs from "fs";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { getMonitorSession, getSessionFromRequest } from "@/lib/auth/session";
import { perCodDeCaptura, resolveCaptureFile } from "@/lib/captures";
import { isAllowedEvidenciaExt, mimeForExt } from "@/lib/evidencia-files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const { path: segments } = await ctx.params;
  const file = resolveCaptureFile(segments || []);
  if (!file) {
    return new NextResponse("No encontrado", { status: 404 });
  }

  // Las capturas de pantalla las ve su dueño o quien tiene Monitoreo. Las evidencias
  // siguen abiertas por su nombre aleatorio: ExaMonitor las muestra sin cabeceras.
  const perCod = perCodDeCaptura(file);
  if (perCod !== null) {
    const session = (await getSessionFromRequest(req)) || (await getMonitorSession(req));
    if (!session) return new NextResponse("No autenticado", { status: 401 });
    if (session.perCod !== perCod && !hasRolePermission(session, "monitoreo.ver")) {
      return new NextResponse("Sin acceso", { status: 403 });
    }
  }

  const ext = path.extname(file).slice(1).toLowerCase();
  if (!isAllowedEvidenciaExt(ext)) {
    return new NextResponse("No encontrado", { status: 404 });
  }

  const data = await fs.promises.readFile(file);
  return new NextResponse(new Uint8Array(data), {
    status: 200,
    headers: {
      "Content-Type": mimeForExt(ext),
      "Content-Length": String(data.length),
      "Cache-Control": perCod === null ? "private, max-age=3600" : "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
    },
  });
}
