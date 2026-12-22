import { NextRequest, NextResponse } from "next/server";
import {
  buildReporteCierreGestion,
  buildReportePendientesGestion,
} from "@/lib/whatsapp/gestion-reportes";
import {
  getGestionWhatsappConfig,
  setGestionWhatsappConfig,
} from "@/lib/whatsapp/gestion-wa-store";
import { sendGestionWhatsappMessage } from "@/lib/whatsapp/gestion-whatsapp";
import { enviarRendimientoDiario } from "@/lib/whatsapp/envio-rendimiento-diario";
import { horarioRendimiento } from "@/lib/whatsapp/reporte-rendimiento-diario";
import { procesarTicketsAgenteAutomatico } from "@/lib/ticket-agente/cron";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function runScheduledReports(req: NextRequest) {
  const expectedSecret = (process.env.CRON_SECRET || "").trim();
  if (expectedSecret) {
    const provided =
      req.headers.get("x-cron-secret") || req.nextUrl.searchParams.get("secret") || "";
    if (provided !== expectedSecret) {
      return NextResponse.json({ success: false, message: "No autorizado" }, { status: 401 });
    }
  }

  const { fecha: hoy, hora: horaActual } = horarioRendimiento(new Date());
  const cfg = await getGestionWhatsappConfig();
  const resultados: Array<{ tipo: string; ok: boolean; detalle: string }> = [];

  let agenteTickets: Awaited<ReturnType<typeof procesarTicketsAgenteAutomatico>> | undefined;
  try {
    agenteTickets = await procesarTicketsAgenteAutomatico();
  } catch (err) {
    agenteTickets = {
      revisados: 0,
      ejecutados: 0,
      omitidos: 0,
      errores: 1,
      detalle: [err instanceof Error ? err.message : "Error en el agente de tickets"],
    };
  }

  if (!cfg.habilitado || (!cfg.grupoGestion && !cfg.reporteRendimientoActivo)) {
    return NextResponse.json({
      success: true,
      skipped: true,
      message: "WhatsApp desactivado o sin grupo",
      horaActual,
      agenteTickets,
    });
  }

  let changed = false;
  const nextPatch: Partial<typeof cfg> = {};
  let rendimiento: Awaited<ReturnType<typeof enviarRendimientoDiario>> | undefined;
  let estadoRendimiento = 200;

  if (cfg.reporteRendimientoActivo && horaActual >= cfg.reporteRendimientoHora) {
    if (!expectedSecret) {
      estadoRendimiento = 503;
      resultados.push({ tipo: "rendimiento", ok: false, detalle: "Falta configurar CRON_SECRET" });
    } else {
      try {
        rendimiento = await enviarRendimientoDiario(cfg, hoy);
        const ok = rendimiento.destinos > 0 && !rendimiento.rechazados && !rendimiento.inciertos
          && !rendimiento.enCurso && !rendimiento.sinTelefono;
        resultados.push({ tipo: "rendimiento", ok, detalle: "Consulta los conteos de entrega" });
      } catch {
        estadoRendimiento = 500;
        resultados.push({ tipo: "rendimiento", ok: false, detalle: "Error al consultar o guardar el reporte diario" });
      }
    }
  }

  if (
    cfg.grupoGestion &&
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
    cfg.grupoGestion &&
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
    success: estadoRendimiento === 200,
    fecha: hoy,
    horaActual,
    resultados,
    rendimiento,
    agenteTickets,
  }, { status: estadoRendimiento });
}

export async function GET(req: NextRequest) {
  return runScheduledReports(req);
}

export async function POST(req: NextRequest) {
  return runScheduledReports(req);
}
