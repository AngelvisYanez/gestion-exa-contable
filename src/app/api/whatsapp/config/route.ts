import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth/session";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import {
  buildReporteCierreGestion,
  buildReportePendientesGestion,
} from "@/lib/whatsapp/gestion-reportes";
import {
  getGestionWhatsappConfig,
  maskGestionWhatsappConfig,
  setGestionWhatsappConfig,
} from "@/lib/whatsapp/gestion-wa-store";
import {
  DEFAULT_BOT_WEBHOOK_URL,
  DEFAULT_WAHA_API_KEY,
  DEFAULT_WAHA_URL,
  parseGestionWhatsappConfig,
  sanitizeWahaSessionName,
  sendGestionWhatsappMessage,
  wahaConfigureWebhook,
  wahaDiscover,
  wahaEnsureAndGetQr,
  wahaJoinGroupByLink,
  wahaSessionControl,
  type GestionWhatsappConfig,
} from "@/lib/whatsapp/gestion-whatsapp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function deny(message: string, status = 403) {
  return NextResponse.json({ success: false, message }, { status });
}

async function requireAdmin(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session) return { error: deny("No autenticado", 401) };
  if (
    !hasRolePermission(session, "whatsapp.ver") &&
    !hasRolePermission(session, "configuracion.administrar")
  ) {
    return { error: deny("Sin permiso para WhatsApp.") };
  }
  return { session };
}

function effectiveApiKey(cfg: GestionWhatsappConfig, incoming?: string): string {
  const fromBody = String(incoming || "").trim();
  if (fromBody && fromBody !== "••••••••") return fromBody;
  return (cfg.apiKey || DEFAULT_WAHA_API_KEY).trim();
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const cfg = await getGestionWhatsappConfig(auth.session.dbDis);
    return NextResponse.json({
      success: true,
      config: maskGestionWhatsappConfig(cfg),
      defaults: {
        apiUrl: DEFAULT_WAHA_URL,
        webhookUrl: DEFAULT_BOT_WEBHOOK_URL,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, message: err instanceof Error ? err.message : "Error leyendo config WhatsApp" },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return deny("JSON inválido", 400);

    const current = await getGestionWhatsappConfig(auth.session.dbDis);
    const mergedRaw = { ...current, ...body };
    if (String(body.apiKey || "").trim() === "••••••••") {
      mergedRaw.apiKey = current.apiKey;
    }
    const next = parseGestionWhatsappConfig(mergedRaw);
    const saved = await setGestionWhatsappConfig(auth.session.dbDis, next);

    if (saved.habilitado && saved.botActivo) {
      await wahaConfigureWebhook(
        saved.apiUrl,
        effectiveApiKey(saved),
        saved.instancia,
        true,
        DEFAULT_BOT_WEBHOOK_URL
      ).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      config: maskGestionWhatsappConfig(saved),
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, message: err instanceof Error ? err.message : "Error guardando config WhatsApp" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
  const auth = await requireAdmin(req);
  if (auth.error) return auth.error;

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return deny("JSON inválido", 400);

  const action = String(body.action || "").trim();
  const cfg = await getGestionWhatsappConfig(auth.session.dbDis);
  const apiUrl = String(body.apiUrl || cfg.apiUrl || DEFAULT_WAHA_URL).trim();
  const apiKey = effectiveApiKey(cfg, String(body.apiKey || ""));
  const sessionName =
    sanitizeWahaSessionName(String(body.instancia || cfg.instancia)) || "gestion";

  if (action === "waha_qr") {
    const qr = await wahaEnsureAndGetQr(apiUrl, apiKey, sessionName);
    return NextResponse.json({ success: !qr.error, ...qr });
  }

  if (action === "waha_discover") {
    const disc = await wahaDiscover(apiUrl, apiKey, sessionName);
    return NextResponse.json({
      success: !disc.error,
      sessions: disc.sessions,
      groups: disc.groups,
      message: disc.error,
    });
  }

  if (action === "waha_control") {
    const act = String(body.control || "restart") as
      | "start"
      | "stop"
      | "restart"
      | "logout"
      | "delete";
    const res = await wahaSessionControl(apiUrl, apiKey, sessionName, act);
    return NextResponse.json({ success: res.ok, status: res.status, message: res.error });
  }

  if (action === "waha_join_group") {
    const link = String(body.linkGrupo || cfg.linkGrupo || "").trim();
    const res = await wahaJoinGroupByLink(apiUrl, apiKey, sessionName, link);
    if (res.ok && res.groupId) {
      await setGestionWhatsappConfig(auth.session.dbDis, {
        grupoGestion: res.groupId,
        linkGrupo: link || cfg.linkGrupo,
      });
    }
    return NextResponse.json({
      success: res.ok,
      groupId: res.groupId,
      name: res.name,
      message: res.error,
    });
  }

  if (action === "sync_bot_webhook") {
    const enabled = body.enabled !== false;
    const res = await wahaConfigureWebhook(
      apiUrl,
      apiKey,
      sessionName,
      enabled,
      DEFAULT_BOT_WEBHOOK_URL
    );
    return NextResponse.json({
      success: res.ok,
      webhookUrl: DEFAULT_BOT_WEBHOOK_URL,
      message: res.error,
    });
  }

  if (action === "enviar_reporte") {
    const tipo = String(body.tipo || "pendientes");
    if (!cfg.grupoGestion) return deny("Configura el grupo primero.", 400);
    const msg =
      tipo === "cierre"
        ? await buildReporteCierreGestion(auth.session.dbDis)
        : await buildReportePendientesGestion(auth.session.dbDis);
    const res = await sendGestionWhatsappMessage(
      { ...cfg, habilitado: true },
      cfg.grupoGestion,
      `Reporte ${tipo}`,
      msg
    );
    return NextResponse.json({ success: res.ok, detalle: res.detalle });
  }

  if (action === "enviar_prueba" || !action) {
    const destino = String(body.destino || cfg.grupoGestion || "").trim();
    if (!destino) return deny("Indica destino (grupo o número).", 400);
    const texto =
      String(body.mensaje || "").trim() ||
      "✅ Prueba WhatsApp Gestión EXA — conexión WAHA OK.";
    const res = await sendGestionWhatsappMessage(
      { ...cfg, habilitado: true, apiUrl, apiKey, instancia: sessionName },
      destino,
      "Prueba",
      texto
    );
    return NextResponse.json({ success: res.ok, detalle: res.detalle, destino: res.destino });
  }

  return deny(`Acción no soportada: ${action}`, 400);
  } catch (err) {
    return NextResponse.json(
      { success: false, message: err instanceof Error ? err.message : "Error en acción WhatsApp" },
      { status: 500 }
    );
  }
}
