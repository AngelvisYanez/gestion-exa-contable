import { NextRequest, NextResponse } from "next/server";
import { procesarTicketsAgenteAutomatico } from "@/lib/ticket-agente/cron";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function run(req: NextRequest) {
  const expectedSecret = (process.env.CRON_SECRET || "").trim();
  if (expectedSecret) {
    const provided =
      req.headers.get("x-cron-secret") || req.nextUrl.searchParams.get("secret") || "";
    if (provided !== expectedSecret) {
      return NextResponse.json({ success: false, message: "No autorizado" }, { status: 401 });
    }
  } else {
    return NextResponse.json(
      { success: false, message: "Falta configurar CRON_SECRET" },
      { status: 503 }
    );
  }

  try {
    const agente = await procesarTicketsAgenteAutomatico();
    return NextResponse.json({ success: agente.errores === 0, agente });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        message: err instanceof Error ? err.message : "Error en el cron del agente de tickets",
      },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}
