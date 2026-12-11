import { NextRequest, NextResponse } from "next/server";
import { hoyFecha } from "@/lib/timezone";
import {
  buildReporteCierreGestion,
  buildReportePendientesGestion,
} from "@/lib/whatsapp/gestion-reportes";
import {
  getGestionWhatsappConfig,
  setGestionWhatsappConfig,
} from "@/lib/whatsapp/gestion-wa-store";
import { sendGestionWhatsappMessage } from "@/lib/whatsapp/gestion-whatsapp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function horaEcuadorHHmm(): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Guayaquil",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const h = parts.find((p) => p.type === "hour")?.value || "00";
  const m = parts.find((p) => p.type === "minute")?.value || "00";
  return `${h}:${m}`;
}

async function runScheduledReports(req: NextRequest) {
  const expectedSecret = (process.env.CRON_SECRET || "").trim();
  if (expectedSecret) {
    const provided =
      req.headers.get("x-cron-secret") || req.nextUrl.searchParams.get("secret") || "";
    if (provided !== expectedSecret) {
      return NextResponse.json({ success: false, message: "No autorizado" }, { status: 401 });
    }
  }

  const hoy = hoyFecha();
  const horaActual = horaEcuadorHHmm();
  const cfg = await getGestionWhatsappConfig();
  const resultados: Array<{ tipo: string; ok: boolean; detalle: string }> = [];

  if (!cfg.habilitado || !cfg.grupoGestion) {
    return NextResponse.json({
      success: true,
      skipped: true,
      message: "WhatsApp desactivado o sin grupo",
      horaActual,
    });
  }

  let changed = false;
  const nextPatch: Partial<typeof cfg> = {};

  if (
    cfg.reportePendientesActivo &&
    horaActual >= cfg.reportePendientesHora &&
    cfg.ultimoEnvioPendientes !== hoy
  ) {
    const msg = await buildReportePendientesGestion();
    const res = await sendGestionWhatsappMessage(
      cfg,
      cfg.grupoGestion,
      "Grupo Gestión (Pendientes)",
      msg
    );
    resultados.push({ tipo: "pendientes", ok: res.ok, detalle: res.detalle });
    if (res.ok) {
      nextPatch.ultimoEnvioPendientes = hoy;
      changed = true;
    }
  }

  if (
    cfg.reporteCierreActivo &&
    horaActual >= cfg.reporteCierreHora &&
    cfg.ultimoEnvioCierre !== hoy
  ) {
    const msg = await buildReporteCierreGestion();
    const res = await sendGestionWhatsappMessage(
      cfg,
      cfg.grupoGestion,
      "Grupo Gestión (Cierre)",
      msg
    );
    resultados.push({ tipo: "cierre", ok: res.ok, detalle: res.detalle });
    if (res.ok) {
      nextPatch.ultimoEnvioCierre = hoy;
      changed = true;
    }
  }

  if (changed) await setGestionWhatsappConfig(null, nextPatch);

  return NextResponse.json({
    success: true,
    fecha: hoy,
    horaActual,
    resultados,
  });
}

export async function GET(req: NextRequest) {
  return runScheduledReports(req);
}

export async function POST(req: NextRequest) {
  return runScheduledReports(req);
}
