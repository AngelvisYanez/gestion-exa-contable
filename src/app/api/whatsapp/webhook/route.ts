import { NextRequest, NextResponse } from "next/server";
import { handleGestionWhatsappBotMessage } from "@/lib/whatsapp/gestion-bot";
import { getGestionWhatsappConfig } from "@/lib/whatsapp/gestion-wa-store";
import { sanitizeWahaSessionName } from "@/lib/whatsapp/gestion-whatsapp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type WahaWebhookPayload = {
  event?: string;
  session?: string;
  payload?: {
    id?: string;
    from?: string;
    to?: string;
    fromMe?: boolean;
    body?: string;
    text?: string;
    _data?: { body?: string };
  };
};

export async function GET() {
  return NextResponse.json({ ok: true, service: "gestion-whatsapp-webhook" });
}

export async function POST(req: NextRequest) {
  try {
    const data = (await req.json().catch(() => null)) as WahaWebhookPayload | null;
    if (!data || !data.payload) {
      return NextResponse.json({ ok: true, ignored: "empty" });
    }

    const event = String(data.event || "").toLowerCase();
    if (event && event !== "message" && event !== "message.any") {
      return NextResponse.json({ ok: true, ignored: `event:${event}` });
    }

    const fromMe = Boolean(data.payload.fromMe);
    const session = sanitizeWahaSessionName(data.session);
    const rawFrom = String(data.payload.from || "").trim();
    const rawTo = String(data.payload.to || "").trim();
    const chatId = fromMe
      ? rawTo.includes("@g.us")
        ? rawTo
        : rawFrom
      : rawFrom;
    const rawText = String(
      data.payload.body || data.payload.text || data.payload._data?.body || ""
    ).trim();

    const esRespuestaBot =
      /^(?:🤖|📊|💻|👤|🎫|☀️|📋|✅|📝|👥|❌|🔍|📌|⚠️|🔧|📡|🌙)/.test(rawText) ||
      rawText.length > 450;
    if (fromMe && esRespuestaBot) {
      return NextResponse.json({ ok: true, ignored: "fromMe_bot_reply" });
    }

    if (!session || !chatId.includes("@g.us") || !rawText) {
      return NextResponse.json({ ok: true, ignored: "not_group_or_empty" });
    }

    const cfg = await getGestionWhatsappConfig();
    if (!cfg.habilitado || cfg.botActivo === false) {
      return NextResponse.json({ ok: true, ignored: "bot_off" });
    }

    const cfgSession = sanitizeWahaSessionName(cfg.instancia);
    if (cfgSession && session !== cfgSession) {
      return NextResponse.json({ ok: true, ignored: "session_mismatch" });
    }
    if (cfg.grupoGestion && chatId !== cfg.grupoGestion) {
      return NextResponse.json({ ok: true, ignored: "group_mismatch" });
    }

    const result = await handleGestionWhatsappBotMessage({
      cfg,
      chatId,
      rawText,
    });
    return NextResponse.json({
      ok: result.ok,
      handled: result.handled,
      detalle: result.detalle,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "webhook_error",
      },
      { status: 500 }
    );
  }
}
