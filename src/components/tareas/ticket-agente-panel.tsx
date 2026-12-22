"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, Copy, ExternalLink, Loader2, MessageCircle, Sparkles } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ACCION_GUIA_LABEL,
  ACCION_LABEL,
  CATEGORIA_LABEL,
  ORIGEN_LABEL,
  type TicketAgenteAccion,
  type TicketAgenteCategoria,
  type TicketAgenteAccionEjecucion,
  type TicketAgenteEjecucion,
  type TicketAgenteEstado,
} from "@/lib/ticket-agente/types";

const accionEjecucionLabel: Record<TicketAgenteAccionEjecucion, string> = {
  ...ACCION_LABEL,
  ...ACCION_GUIA_LABEL,
  clasificar: "Clasificar",
  reclasificar: "Reclasificar",
  reenviar_whatsapp: "Reenviar notificación",
  enviar_guia_cliente: "Enviar guía al cliente",
};

const estadoEjecucionLabel: Record<TicketAgenteEstado, string> = {
  pendiente: "Pendiente",
  en_curso: "En curso",
  ok: "Completada",
  error: "Error",
  omitido: "Omitida",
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
  ejecuciones: TicketAgenteEjecucion[];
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
  const propuesta = esGuia ? null : vista?.ultimaPropuesta;

  return (
    <div className="min-w-0 space-y-4">
      {loading ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Cargando agente…
        </p>
      ) : null}
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {vista ? (
        <>
          <section className="space-y-3 rounded-xl border border-border/70 p-4 sm:p-5">
            <h3 className="flex items-center gap-2 text-base font-semibold">
              <Bot className="size-5 text-brand-red" />
              Agente de tickets
            </h3>
            <div className="flex flex-wrap gap-2">
              <Badge variant="secondary">{ORIGEN_LABEL[vista.origen]}</Badge>
              <Badge className="min-w-0 break-words" variant={vista.regla ? "info" : "muted"}>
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
              <p className="break-words text-sm text-muted-foreground">
                {vista.clasificacion.motivo}
                {vista.clasificacion.reclasificadaManual ? " · reclasificado a mano" : ""}
                {` · certeza ${Math.round((vista.clasificacion.confianza || 0) * 100)}%`}
              </p>
            ) : null}
            {!vista.env.gemini || !vista.env.cursor || !vista.env.waha ? (
              <p className="break-words text-sm text-muted-foreground">
                {!vista.env.gemini ? "Falta GEMINI_API_KEY. " : ""}
                {!vista.env.cursor ? "Falta CURSOR_API_KEY. " : ""}
                {!vista.env.waha ? "Falta WAHA_API_KEY. " : ""}
                El resto del ticket sigue disponible.
              </p>
            ) : null}
            {vista.regla?.Reg_Modo === "automatico" ? (
              <p className="break-words text-sm text-muted-foreground">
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
          </section>

          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,0.55fr)]">
            <section className="min-w-0 space-y-4 rounded-xl border border-border/70 p-4 sm:p-5">
              {guiaTexto && (
                <div className="space-y-3">
                  <h3 className="text-base font-semibold">Guía de uso</h3>
                  <p className="whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-4 text-base leading-relaxed">{guiaTexto}</p>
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
              )}
              {propuesta && (
                <div className="space-y-3">
                  <h3 className="text-base font-semibold">Propuesta de solución</h3>
                  <p className="whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-4 text-base leading-relaxed">{propuesta}</p>
                </div>
              )}
              {!guiaTexto && !propuesta && (
                <div className="space-y-1">
                  <h3 className="text-base font-semibold">Respuesta del agente</h3>
                  <p className="text-sm text-muted-foreground">Aún no hay una guía ni una propuesta de solución.</p>
                </div>
              )}
              {vista.ultimoCursorUrl ? (
                <a
                  href={vista.ultimoCursorUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-navy underline-offset-2 hover:underline"
                >
                  Abrir agente de código <ExternalLink className="size-3.5" />
                </a>
              ) : null}
            </section>

            <section className="min-w-0 space-y-3 rounded-xl border border-border/70 p-4 sm:p-5">
              <h3 className="text-base font-semibold">Historial de ejecuciones</h3>
              {vista.ejecuciones.length ? (
                <ul className="divide-y divide-border/60">
                  {vista.ejecuciones.slice(0, 6).map((eje) => (
                    <li key={eje.Eje_Cod} className="space-y-1 py-3 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="break-words text-sm font-semibold">
                          {accionEjecucionLabel[eje.Eje_Accion] ?? eje.Eje_Accion}
                        </span>
                        <Badge variant={eje.Eje_Estado === "error" ? "danger" : "secondary"}>
                          {estadoEjecucionLabel[eje.Eje_Estado] ?? eje.Eje_Estado}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
                        {eje.Eje_Creado && <span>{String(eje.Eje_Creado).replace("T", " ").slice(0, 19)}</span>}
                        {eje.Eje_Categoria && <span>{CATEGORIA_LABEL[eje.Eje_Categoria] ?? eje.Eje_Categoria}</span>}
                        {eje.Eje_Wa_Estado && <span>WhatsApp: {waLabel(eje.Eje_Wa_Estado)}</span>}
                      </div>
                      {eje.Eje_Error && <p className="break-words text-sm text-destructive">{eje.Eje_Error}</p>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">Todavía no hay ejecuciones para este ticket.</p>
              )}
            </section>
          </div>
        </>
      ) : null}
    </div>
  );
}
