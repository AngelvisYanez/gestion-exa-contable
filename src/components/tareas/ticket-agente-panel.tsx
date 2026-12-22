"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, Copy, ExternalLink, Loader2, MessageCircle, Sparkles } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CATEGORIA_LABEL,
  ORIGEN_LABEL,
  type TicketAgenteAccion,
  type TicketAgenteCategoria,
} from "@/lib/ticket-agente/types";

type Ejecucion = {
  Eje_Cod: number;
  Eje_Accion: string;
  Eje_Estado: string;
  Eje_Propuesta: string | null;
  Eje_Cursor_Url: string | null;
  Eje_Wa_Estado: string | null;
  Eje_Wa_Detalle: string | null;
  Eje_Error: string | null;
  Eje_Categoria: string | null;
  Eje_Motivo: string | null;
  Eje_Reclasificada: boolean;
  Eje_Creado: string | null;
};

type Vista = {
  origen: "exa-ofsercont" | "exa-relavera";
  regla: {
    Reg_Cod: number;
    Reg_Nombre: string;
    Reg_Modo: string;
    Reg_Acciones: TicketAgenteAccion[];
    Reg_Accion_Guia: string;
    Reg_Destino: string;
    Reg_Notificar_Cliente_Guia: boolean;
  } | null;
  clasificacion: {
    categoria: TicketAgenteCategoria;
    confianza: number;
    motivo: string;
    fuente: string;
    reclasificadaManual: boolean;
  } | null;
  categoriaEfectiva: TicketAgenteCategoria | null;
  ejecuciones: Ejecucion[];
  ultimaPropuesta: string | null;
  ultimaGuia: string | null;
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
  const [copiado, setCopiado] = useState(false);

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

  async function correr(action: string, extra: Record<string, unknown> = {}) {
    setBusy(action);
    setError("");
    try {
      const res = await fetch("/api/tickets/agente", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ Tic_Cod: ticCod, Db_Origen: dbOrigen, action, ...extra }),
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

  const categoria = vista?.categoriaEfectiva || vista?.clasificacion?.categoria || null;
  const esGuia = categoria === "guia_uso";
  const accionesCodigo = vista?.regla?.Reg_Acciones || [];
  const guiaTexto = vista?.ultimaGuia || (esGuia ? vista?.ultimaPropuesta : null);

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
            {categoria ? (
              <Badge variant={esGuia ? "warning" : "danger"}>{CATEGORIA_LABEL[categoria]}</Badge>
            ) : null}
            {vista.regla ? (
              <Badge variant="outline">{vista.regla.Reg_Modo === "automatico" ? "Automático" : "Manual"}</Badge>
            ) : null}
            <Badge variant="outline">WhatsApp: {waLabel(vista.ultimoWaEstado)}</Badge>
          </div>
          {vista.clasificacion?.motivo ? (
            <p className="text-xs text-muted-foreground">
              {vista.clasificacion.motivo}
              {vista.clasificacion.reclasificadaManual ? " · reclasificado a mano" : ""}
              {` · certeza ${Math.round((vista.clasificacion.confianza || 0) * 100)}%`}
            </p>
          ) : null}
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
              En automático, una guía de uso nunca lanza agente de código. Puedes reclasificar o forzar una acción a mano.
            </p>
          ) : null}
          {vista.regla ? (
            <div className="flex flex-wrap gap-2">
              {esGuia ? (
                <>
                  <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void correr("plantear_guia")}>
                    {busy === "plantear_guia" ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                    Plantear guía
                  </Button>
                  <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void correr("solo_notificar")}>
                    Solo notificar
                  </Button>
                </>
              ) : (
                <>
                  {accionesCodigo.includes("plantear_solucion") ? (
                    <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void correr("plantear_solucion")}>
                      {busy === "plantear_solucion" ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                      Plantear solución
                    </Button>
                  ) : null}
                  {accionesCodigo.includes("lanzar_agente_codigo") && vista.puedeCodigo ? (
                    <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void correr("lanzar_agente_codigo")}>
                      Lanzar agente de código
                    </Button>
                  ) : null}
                  {accionesCodigo.includes("resolver_automaticamente") && vista.puedeCodigo ? (
                    <Button type="button" size="sm" disabled={Boolean(busy)} onClick={() => void correr("resolver_automaticamente")}>
                      Resolver automáticamente
                    </Button>
                  ) : null}
                </>
              )}
              {vista.puedeCodigo && esGuia ? (
                <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void correr("lanzar_agente_codigo")}>
                  Forzar agente de código
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void correr("reenviar_whatsapp")}>
                {busy === "reenviar_whatsapp" ? <Loader2 className="size-4 animate-spin" /> : <MessageCircle className="size-4" />}
                Reenviar notificación
              </Button>
              {esGuia ? (
                <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void correr("enviar_guia_cliente")}>
                  Enviar guía al cliente
                </Button>
              ) : null}
            </div>
          ) : null}
          {vista.regla ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void correr("reclasificar", { categoria: "guia_uso" })}
              >
                Marcar como guía de uso
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={Boolean(busy) || !vista.puedeCodigo}
                onClick={() => void correr("reclasificar", { categoria: "codigo" })}
              >
                Marcar como código / error
              </Button>
            </div>
          ) : null}
          {guiaTexto ? (
            <div className="space-y-2">
              <div className="rounded-lg bg-muted/40 p-3 text-sm whitespace-pre-wrap">{guiaTexto}</div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={async () => {
                  await navigator.clipboard.writeText(guiaTexto);
                  setCopiado(true);
                  setTimeout(() => setCopiado(false), 1500);
                }}
              >
                <Copy className="size-4" />
                {copiado ? "Copiado" : "Copiar guía"}
              </Button>
            </div>
          ) : null}
          {!esGuia && vista.ultimaPropuesta ? (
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
                  {eje.Eje_Categoria ? ` · ${eje.Eje_Categoria}` : ""}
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
