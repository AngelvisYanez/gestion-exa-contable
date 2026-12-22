import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth/session";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { seleccionarDestinatariosWhatsapp } from "@/lib/ticket-agente/destinatarios";
import {
  ticketAgentePruebaSchema,
  ticketAgenteReglaPatchSchema,
  ticketAgenteReglaSchema,
  zodErrorMessage,
} from "@/lib/ticket-agente/schema";
import {
  actualizarReglaAgente,
  crearReglaAgente,
  eliminarReglaAgente,
  listarReglasAgente,
} from "@/lib/ticket-agente/store";
import { getGestionWhatsappConfig } from "@/lib/whatsapp/gestion-wa-store";
import {
  DEFAULT_WAHA_API_KEY,
  sendGestionWhatsappMessage,
  wahaDiscover,
} from "@/lib/whatsapp/gestion-whatsapp";
import { resolvePhonesForTarea } from "@/lib/whatsapp/phones";
import { tasksDbDis } from "@/lib/empresa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function deny(message: string, status = 403) {
  return NextResponse.json({ success: false, message }, { status });
}

async function requireManager(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session) return { error: deny("No autenticado", 401) };
  if (!hasRolePermission(session, "configuracion.administrar")) {
    return { error: deny("Tu rol no puede configurar el agente de tickets.") };
  }
  return { session };
}

function envStatus() {
  return {
    gemini: Boolean((process.env.GEMINI_API_KEY || "").trim()),
    cursor: Boolean((process.env.CURSOR_API_KEY || "").trim()),
    waha: Boolean((process.env.WAHA_API_KEY || "").trim()),
    cron: Boolean((process.env.CRON_SECRET || "").trim()),
  };
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireManager(req);
    if (auth.error) return auth.error;
    const reglas = await listarReglasAgente();
    const wa = await getGestionWhatsappConfig(auth.session.dbDis);
    return NextResponse.json({
      success: true,
      reglas,
      env: envStatus(),
      whatsapp: {
        habilitado: wa.habilitado,
        grupoGestion: wa.grupoGestion,
        hasApiKey: Boolean(wa.apiKey || process.env.WAHA_API_KEY),
      },
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, message: err instanceof Error ? err.message : "Error leyendo reglas" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireManager(req);
    if (auth.error) return auth.error;
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return deny("JSON inválido", 400);
    const action = String(body.action || "crear");

    if (action === "crear") {
      const parsed = ticketAgenteReglaSchema.safeParse({
        accionGuia: "plantear_guia",
        accionCodigo: "plantear_solucion",
        notificarGuia: true,
        destinoGuia: "equipo",
        notificarClienteGuia: false,
        ...body,
        prioridad: Number(body.prioridad ?? 100),
        umbralCodigo: body.umbralCodigo == null ? 70 : Number(body.umbralCodigo),
      });
      if (!parsed.success) return deny(zodErrorMessage(parsed.error), 400);
      const regla = await crearReglaAgente(parsed.data);
      return NextResponse.json({ success: true, regla });
    }

    if (action === "descubrir_grupos") {
      const cfg = await getGestionWhatsappConfig(auth.session.dbDis);
      const apiKey = (cfg.apiKey || process.env.WAHA_API_KEY || DEFAULT_WAHA_API_KEY).trim();
      const disc = await wahaDiscover(cfg.apiUrl, apiKey, cfg.instancia);
      return NextResponse.json({
        success: !disc.error,
        groups: disc.groups,
        message: disc.error,
      });
    }

    if (action === "probar_notificacion") {
      const parsed = ticketAgentePruebaSchema.safeParse({ ...body, action: "probar_notificacion" });
      if (!parsed.success) return deny(zodErrorMessage(parsed.error), 400);
      const cfg = await getGestionWhatsappConfig(auth.session.dbDis);
      if (!cfg.habilitado) return deny("Activa WhatsApp en Configuración → WhatsApp.", 400);
      if (!(cfg.apiKey || process.env.WAHA_API_KEY || "").trim()) {
        return deny("Falta WAHA_API_KEY en el servidor.", 400);
      }
      const destino = parsed.data.destino || "ambos";
      const equipo = await resolvePhonesForTarea(tasksDbDis(), { perCods: [], includeManagers: true });
      const destinos = seleccionarDestinatariosWhatsapp({
        destino,
        grupoChatId: parsed.data.grupoChatId,
        grupoFallback: cfg.grupoGestion,
        equipo: equipo.map((p) => ({ nombre: p.nombre, telefono: p.telefono })),
      });
      if (!destinos.length) return deny("No hay destinatarios para la prueba.", 400);
      const texto =
        parsed.data.mensaje ||
        "✅ Prueba del agente de tickets — Gestión EXA. Si lees esto, WAHA entregó el aviso.";
      const resultados = [];
      for (const dest of destinos) {
        const res = await sendGestionWhatsappMessage(
          { ...cfg, habilitado: true },
          dest.target,
          dest.etiqueta,
          texto
        );
        resultados.push({ destino: dest.etiqueta, ok: res.ok, detalle: res.detalle });
      }
      const ok = resultados.some((r) => r.ok);
      return NextResponse.json({ success: ok, resultados });
    }

    return deny(`Acción no soportada: ${action}`, 400);
  } catch (err) {
    return NextResponse.json(
      { success: false, message: err instanceof Error ? err.message : "Error en el agente de tickets" },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    const auth = await requireManager(req);
    if (auth.error) return auth.error;
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return deny("JSON inválido", 400);
    const parsed = ticketAgenteReglaPatchSchema.safeParse({
      ...body,
      Reg_Cod: Number(body.Reg_Cod),
      prioridad: body.prioridad == null ? undefined : Number(body.prioridad),
      umbralCodigo: body.umbralCodigo == null ? undefined : Number(body.umbralCodigo),
    });
    if (!parsed.success) return deny(zodErrorMessage(parsed.error), 400);
    const { Reg_Cod, ...patch } = parsed.data;
    const regla = await actualizarReglaAgente(Reg_Cod, patch);
    return NextResponse.json({ success: true, regla });
  } catch (err) {
    return NextResponse.json(
      { success: false, message: err instanceof Error ? err.message : "Error actualizando regla" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireManager(req);
    if (auth.error) return auth.error;
    const regCod = Number(req.nextUrl.searchParams.get("Reg_Cod") || 0);
    if (!Number.isSafeInteger(regCod) || regCod <= 0) return deny("Reg_Cod inválido", 400);
    await eliminarReglaAgente(regCod);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json(
      { success: false, message: err instanceof Error ? err.message : "Error eliminando regla" },
      { status: 500 }
    );
  }
}
