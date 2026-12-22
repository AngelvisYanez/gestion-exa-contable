"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, ExternalLink, Loader2, MessageCircle, Sparkles } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ORIGEN_LABEL, type TicketAgenteAccion } from "@/lib/ticket-agente/types";

type Ejecucion = {
  Eje_Cod: number;
  Eje_Accion: string;
  Eje_Estado: string;
  Eje_Propuesta: string | null;
  Eje_Cursor_Url: string | null;
  Eje_Wa_Estado: string | null;
  Eje_Wa_Detalle: string | null;
  Eje_Error: string | null;
  Eje_Creado: string | null;
};

type Vista = {
  origen: "exa-ofsercont" | "exa-relavera";
  regla: {
    Reg_Cod: number;
    Reg_Nombre: string;
    Reg_Modo: string;
    Reg_Acciones: TicketAgenteAccion[];
    Reg_Destino: string;
  } | null;
  ejecuciones: Ejecucion[];
  ultimaPropuesta: string | null;
  ultimoCursorUrl: string | null;
  ultimoWaEstado: string | null;
  env: { gemini: boolean; cursor: boolean; waha: boolean };
  puedeCodigo?: boolean;
};

function waLabel(estado: string | null | undefined) {
  if (estado === "enviado") return "Enviado";
  if (estado === "pendiente") return "Pendiente";
  if (estado === "error") return "Error";
  if (estado === "omitido") return "Omitido por config";
  return "Sin envío";
}

export function TicketAgentePanel({
  ticCod,
  dbOrigen,
}: {
  ticCod: number;
  dbOrigen: string;
}) {
  const [vista, setVista] = useState<Vista | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!ticCod || !dbOrigen) return;
    setLoading(true);
    setError("");
    try {
      const sp = new URLSearchParams({ Tic_Cod: String(ticCod), Db_Origen: dbOrigen });
      const res = await fetch(`/api/tickets/agente?${sp}`);
      const data = (await res.json()) as Vista & { success?: boolean; message?: string };
      if (!res.ok || data.success === false) throw new Error(data.message || "No se pudo cargar el agente");
      setVista(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error cargando el agente");
      setVista(null);
    } finally {
      setLoading(false);
    }
  }, [ticCod, dbOrigen]);

  useEffect(() => {
    void load();
  }, [load]);

  async function correr(action: string) {
    setBusy(action);
    setError("");
    try {
      const res = await fetch("/api/tickets/agente", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ Tic_Cod: ticCod, Db_Origen: dbOrigen, action }),
      });
      const data = (await res.json()) as Vista & { success?: boolean; message?: string };
      if (!res.ok) throw new Error(data.message || "No se pudo ejecutar la acción");
      setVista(data);
      if (data.success === false && data.message) setError(data.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy("");
    }
  }

  const acciones = vista?.regla?.Reg_Acciones || [];

  return (
    <section className="space-y-3 rounded-xl border border-border/70 p-3">
      <div className="flex items-center gap-2">
        <Bot className="size-4 text-brand-red" />
        <h3 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
          Agente de tickets
        </h3>
      </div>
      {loading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Cargando agente…
        </p>
      ) : null}
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {vista ? (
        <>
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge variant="secondary">{ORIGEN_LABEL[vista.origen]}</Badge>
            <Badge variant={vista.regla ? "info" : "muted"}>
              {vista.regla ? vista.regla.Reg_Nombre : "Sin regla aplicable"}
            </Badge>
            {vista.regla ? (
              <Badge variant="outline">{vista.regla.Reg_Modo === "automatico" ? "Automático" : "Manual"}</Badge>
            ) : null}
            <Badge variant="outline">WhatsApp: {waLabel(vista.ultimoWaEstado)}</Badge>
          </div>
          {!vista.env.gemini || !vista.env.cursor || !vista.env.waha ? (
            <p className="text-xs text-muted-foreground">
              {!vista.env.gemini ? "Falta GEMINI_API_KEY. " : ""}
              {!vista.env.cursor ? "Falta CURSOR_API_KEY. " : ""}
              {!vista.env.waha ? "Falta WAHA_API_KEY. " : ""}
              El resto del ticket sigue disponible.
            </p>
          ) : null}
          {vista.regla?.Reg_Modo === "automatico" ? (
            <p className="text-xs text-muted-foreground">
              Esta regla corre en automático al detectar tickets nuevos. También puedes lanzar una acción a mano.
            </p>
          ) : null}
          {vista.regla ? (
            <div className="flex flex-wrap gap-2">
              {acciones.includes("plantear_solucion") ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={Boolean(busy)}
                  onClick={() => void correr("plantear_solucion")}
                >
                  {busy === "plantear_solucion" ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                  Plantear solución
                </Button>
              ) : null}
              {acciones.includes("lanzar_agente_codigo") && vista.puedeCodigo ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={Boolean(busy)}
                  onClick={() => void correr("lanzar_agente_codigo")}
                >
                  {busy === "lanzar_agente_codigo" ? <Loader2 className="size-4 animate-spin" /> : <Bot className="size-4" />}
                  Lanzar agente de código
                </Button>
              ) : null}
              {acciones.includes("resolver_automaticamente") && vista.puedeCodigo ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={Boolean(busy)}
                  onClick={() => void correr("resolver_automaticamente")}
                >
                  {busy === "resolver_automaticamente" ? <Loader2 className="size-4 animate-spin" /> : <Bot className="size-4" />}
                  Resolver automáticamente
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={Boolean(busy)}
                onClick={() => void correr("reenviar_whatsapp")}
              >
                {busy === "reenviar_whatsapp" ? <Loader2 className="size-4 animate-spin" /> : <MessageCircle className="size-4" />}
                Reenviar notificación
              </Button>
            </div>
          ) : null}
          {vista.ultimaPropuesta ? (
            <div className="rounded-lg bg-muted/40 p-3 text-sm whitespace-pre-wrap">{vista.ultimaPropuesta}</div>
          ) : null}
          {vista.ultimoCursorUrl ? (
            <a
              href={vista.ultimoCursorUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm font-semibold text-brand-navy underline-offset-2 hover:underline"
            >
              Abrir agente de código <ExternalLink className="size-3.5" />
            </a>
          ) : null}
          {vista.ejecuciones.length ? (
            <ul className="space-y-1 text-xs text-muted-foreground">
              {vista.ejecuciones.slice(0, 6).map((eje) => (
                <li key={eje.Eje_Cod}>
                  {eje.Eje_Creado ? String(eje.Eje_Creado).replace("T", " ").slice(0, 19) : "—"} · {eje.Eje_Accion} ·{" "}
                  {eje.Eje_Estado}
                  {eje.Eje_Wa_Estado ? ` · WA ${waLabel(eje.Eje_Wa_Estado)}` : ""}
                  {eje.Eje_Error ? ` · ${eje.Eje_Error}` : ""}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">Todavía no hay ejecuciones para este ticket.</p>
          )}
        </>
      ) : null}
    </section>
  );
}
