import type { NextRequest } from "next/server";
import { getMonitorSession, MONITOR_SESSION_MS, type SessionData } from "./auth/session";

export const SESION_VENCIDA = "Tu sesión de ExaMonitor venció. Vuelve a iniciar sesión.";

export type IdentidadMonitor =
  | { ok: true; perCod: number; sesion: SessionData | null }
  | { ok: false; status: 401 | 403; mensaje: string };

/** Con 1, ExaMonitor deja de aceptar versiones que no envían la sesión (anteriores a 2.15.3). */
export function sesionObligatoria() {
  return process.env.EXA_MONITOR_SESION_OBLIGATORIA?.trim() === "1";
}

const avisadas = new Set<string>();

/**
 * Persona que hace la solicitud. Con sesión sale del token firmado; el Per_Cod del cuerpo
 * solo se acepta de versiones antiguas, mientras la sesión no sea obligatoria.
 */
export async function identidadMonitor(
  req: NextRequest,
  opts: { perCod: number; version?: string; exigir?: boolean; toleraVencida?: boolean }
): Promise<IdentidadMonitor> {
  const exigir = opts.exigir || sesionObligatoria();
  if (req.headers.get("x-exa-monitor-session")) {
    const sesion = await getMonitorSession(req);
    if (sesion && sesion.perCod > 0) {
      if (opts.perCod > 0 && opts.perCod !== sesion.perCod) {
        return { ok: false, status: 403, mensaje: "La sesión de ExaMonitor pertenece a otra persona." };
      }
      return { ok: true, perCod: sesion.perCod, sesion };
    }
    if (exigir || !opts.toleraVencida) return { ok: false, status: 401, mensaje: SESION_VENCIDA };
  }
  if (exigir) return { ok: false, status: 401, mensaje: SESION_VENCIDA };

  const clave = `${opts.perCod}:${opts.version || "?"}`;
  if (opts.perCod > 0 && !avisadas.has(clave)) {
    if (avisadas.size > 500) avisadas.clear();
    avisadas.add(clave);
    console.warn(`[monitoreo] Per_Cod ${opts.perCod} sin sesión (versión ${opts.version || "desconocida"})`);
  }
  return { ok: true, perCod: opts.perCod, sesion: null };
}

export function convieneRenovar(sesion: Pick<SessionData, "exp">, ahora = Date.now()) {
  return sesion.exp - ahora < MONITOR_SESSION_MS / 2;
}
