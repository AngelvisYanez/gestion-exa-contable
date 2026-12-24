"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import type { DiagnosticoTicket, IncidenciaVinculada } from "@/lib/ticket-diagnostico";
import { fmtFechaHoraZona } from "@/lib/timezone";

const ENDPOINT = "/api/tickets/diagnostico";

type PanelData = {
  diagnostico: DiagnosticoTicket;
  puedeAnalizar: boolean;
  puedeVincular: boolean;
  puedeProponer: boolean;
  proyectos: Array<{ id: string; label: string }>;
  proyectoSugerido: string | null;
};

type IaAnalisis = "auto" | "gemini" | "codex" | "claude" | "antigravity";
type IaPropuesta = "auto" | "cursor" | "codex" | "claude" | "antigravity" | "gemini";
const NOMBRE_IA: Record<string, string> = {
  gemini: "Gemini", codex: "ChatGPT (Codex)", claude: "Claude", antigravity: "Antigravity (Gemini)", cursor: "Cursor",
};
/** IA que también puede editar el repositorio y abrir el Merge Request. */
const AGENTES_REPO: readonly string[] = ["codex", "claude", "antigravity"];
const selectClass = "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";

function etiquetaEnlace(url: string) {
  return url.startsWith("https://gitlab.com/") ? "Abrir Merge Request en GitLab" : "Abrir propuesta en Cursor";
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok || !data.success) throw new Error(data.message || "No se pudo consultar el diagnóstico.");
  return data;
}

function mensaje(error: unknown) {
  return error instanceof Error ? error.message : "No se pudo completar la acción.";
}

export function TicketDiagnosticoPanel({ id, origen, mios }: { id: number; origen: string; mios: boolean }) {
  const { db, projects } = useAuth();
  const [base, setBase] = useState(db);
  const [data, setData] = useState<PanelData | null>(null);
  const [error, setError] = useState("");
  const [busqueda, setBusqueda] = useState("");
  const [resultados, setResultados] = useState<IncidenciaVinculada[] | null>(null);
  const [busy, setBusy] = useState<"buscar" | "analizar" | "vincular" | "proponer" | null>(null);
  const [reload, setReload] = useState(0);
  const [iaAnalisis, setIaAnalisis] = useState<IaAnalisis>("auto");
  const [iaPropuesta, setIaPropuesta] = useState<IaPropuesta>("auto");
  const [proyecto, setProyecto] = useState("");
  const [confirmar, setConfirmar] = useState(false);
  const seccionPropuesta = useRef<HTMLElement>(null);
  const params = new URLSearchParams({ db: origen, id: String(id), mios: mios ? "1" : "0" }).toString();
  const bases = [...new Set([db, ...projects.map((project) => project.dbDis).filter(Boolean)])];

  useEffect(() => {
    const controller = new AbortController();
    request<PanelData>(`${ENDPOINT}?${params}`, { signal: controller.signal })
      .then(setData)
      .catch((cause) => { if (!controller.signal.aborted) setError(mensaje(cause)); });
    return () => controller.abort();
  }, [params, reload]);

  // La propuesta con Codex o Claude termina en segundo plano: consultar hasta que deje enlace o motivo.
  const pendiente = data?.diagnostico.propuesta?.estado === "pendiente";
  useEffect(() => {
    if (!pendiente) return;
    const timer = setTimeout(() => setReload((value) => value + 1), 3000);
    return () => clearTimeout(timer);
  }, [pendiente, data]);

  async function buscar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("buscar");
    setError("");
    setResultados(null);
    try {
      const filtros = new URLSearchParams(params);
      filtros.set("incDb", base);
      filtros.set("buscar", busqueda);
      const payload = await request<{ incidencias: IncidenciaVinculada[] }>(`${ENDPOINT}?${filtros}`);
      setResultados(payload.incidencias);
    } catch (cause) {
      setError(mensaje(cause));
    } finally {
      setBusy(null);
    }
  }

  async function guardar(action: "analizar" | "vincular" | "proponer", incidencia?: IncidenciaVinculada | null) {
    setBusy(action);
    setError("");
    try {
      const extra = action === "analizar" ? { proveedor: iaAnalisis }
        : action === "proponer" ? { proveedor: iaPropuesta, proyecto: proyectoElegido || undefined }
        : { incidencia };
      const payload = await request<{ diagnostico: DiagnosticoTicket }>(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ db: origen, id, mios, action, ...extra }),
      });
      setData((current) => current && { ...current, diagnostico: payload.diagnostico });
      if (action === "vincular") setResultados(null);
      if (action === "proponer") setConfirmar(false);
    } catch (cause) {
      setError(mensaje(cause));
      if (action !== "vincular") setReload((value) => value + 1);
    } finally {
      setBusy(null);
    }
  }

  if (!data) return error ? (
    <div className="flex flex-wrap items-center gap-3">
      <p role="alert" className="text-sm text-destructive">{error}</p>
      <Button type="button" size="sm" variant="outline" onClick={() => { setError(""); setReload((value) => value + 1); }}>
        Reintentar
      </Button>
    </div>
  ) : <p role="status" className="text-sm text-muted-foreground">Cargando diagnóstico…</p>;

  const {
    incidencia, incidenciaRestringida, incidenciaNoDisponible, analisis, analisisRestringido,
    propuesta, propuestaRestringida, proyectoIncidencia,
  } = data.diagnostico;
  const proyectoElegido = proyectoIncidencia?.id || proyecto || data.proyectoSugerido || "";
  const bloqueadaPorLog = incidenciaRestringida || incidenciaNoDisponible;
  const puedePedirPropuesta = data.puedeProponer && !bloqueadaPorLog &&
    (!propuesta || propuesta.estado === "texto" || propuesta.estado === "error");
  const nombreAnalisis = analisis?.proveedor ? NOMBRE_IA[analisis.proveedor] : null;
  const nombreProyecto = proyectoIncidencia?.label ||
    data.proyectos.find((opcion) => opcion.id === proyectoElegido)?.label || "el proyecto elegido";
  return (
    <>
      <section className="space-y-3 rounded-xl border border-border/70 p-3">
        <h3 className="text-sm font-semibold">Incidencia del log</h3>
        {incidencia ? (
          <div className="space-y-1 text-sm">
            <p className="font-medium">#{incidencia.id} · {incidencia.titulo}</p>
            <p className="text-xs text-muted-foreground">
              {incidencia.proyecto} · {incidencia.db} · {fmtFechaHoraZona(incidencia.ultimaVez)}
              {!incidencia.activa && " · Archivada"}
            </p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {incidenciaRestringida ? "El log vinculado requiere acceso a Incidencias." :
              incidenciaNoDisponible ? "La incidencia vinculada ya no está disponible." : "Sin incidencia vinculada."}
          </p>
        )}
        {data.puedeVincular && (
          <>
            {(incidencia || incidenciaNoDisponible) && (
              <Button type="button" size="sm" variant="outline" disabled={!!busy} onClick={() => void guardar("vincular", null)}>
                Desvincular incidencia
              </Button>
            )}
            <form onSubmit={buscar} className="flex flex-wrap items-end gap-2">
              {bases.length > 1 && (
                <label className="grid gap-1 text-xs font-medium">
                  Base del log
                  <select className="h-9 rounded-md border border-input bg-background px-2 text-sm" value={base}
                    disabled={!!busy} onChange={(event) => { setBase(event.target.value); setResultados(null); }}>
                    {bases.map((opcion) => <option key={opcion} value={opcion}>{opcion}</option>)}
                  </select>
                </label>
              )}
              <label className="grid min-w-36 flex-1 gap-1 text-xs font-medium">
                Buscar incidencia
                <Input value={busqueda} maxLength={120} onChange={(event) => setBusqueda(event.target.value)}
                  placeholder="Número, título o proyecto" disabled={!!busy} />
              </label>
              <Button type="submit" size="sm" variant="outline" disabled={!!busy}>
                {busy === "buscar" ? "Buscando…" : "Buscar"}
              </Button>
            </form>
            {resultados && (resultados.length ? (
              <ul className="max-h-48 space-y-2 overflow-y-auto">
                {resultados.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2">
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="break-words">#{item.id} · {item.titulo}</p>
                      <p className="text-xs text-muted-foreground">{item.proyecto} · {fmtFechaHoraZona(item.ultimaVez)}</p>
                    </div>
                    <Button type="button" size="sm" variant="outline"
                      disabled={!!busy || (item.id === incidencia?.id && item.db === incidencia.db)}
                      onClick={() => void guardar("vincular", item)}>
                      {item.id === incidencia?.id && item.db === incidencia.db ? "Vinculada" : "Vincular"}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : <p role="status" className="text-sm text-muted-foreground">No se encontraron incidencias activas.</p>)}
          </>
        )}
      </section>

      <section className="space-y-3 rounded-xl border border-border/70 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Diagnóstico y solución sugerida</h3>
          {data.puedeAnalizar && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid gap-1 text-xs font-medium">
                IA
                <select className={selectClass} value={iaAnalisis} disabled={!!busy}
                  onChange={(event) => setIaAnalisis(event.target.value as IaAnalisis)}>
                  <option value="auto">Automático</option>
                  <option value="gemini">Gemini</option>
                  <option value="codex">ChatGPT (Codex)</option>
                  <option value="claude">Claude</option>
                  <option value="antigravity">Antigravity (Gemini)</option>
                </select>
              </label>
              <Button type="button" size="sm" disabled={!!busy || bloqueadaPorLog}
                onClick={() => void guardar("analizar")}>
                {busy === "analizar" ? "Analizando…" : analisis && !analisis.desactualizado ? "Volver a analizar" : "Analizar error"}
              </Button>
            </div>
          )}
        </div>
        {data.puedeAnalizar && (
          <p className="text-xs text-muted-foreground">Automático prueba Gemini, luego ChatGPT, Claude y Antigravity si están activos en el servidor. No modifica código.</p>
        )}
        {analisis ? (
          <>
            {analisis.desactualizado && <p role="status" className="text-sm font-medium">El vínculo cambió desde este análisis. Genera otro para usar la evidencia actual.</p>}
            <p className="text-xs text-muted-foreground">
              Propuesta interna de IA · {analisis.autor} · {fmtFechaHoraZona(analisis.fecha)} · {nombreAnalisis && nombreAnalisis !== analisis.modelo && !analisis.modelo.startsWith(nombreAnalisis) ? `${nombreAnalisis} · ` : ""}{analisis.modelo}
            </p>
            <p className="whitespace-pre-wrap break-words text-sm">{analisis.texto}</p>
            {puedePedirPropuesta && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 p-2">
                <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                  La propuesta usará este diagnóstico como guía y quedará para revisión humana.
                </p>
                <Button type="button" size="sm" variant="outline" disabled={!!busy} onClick={() => {
                  // Misma IA que analizó, si también sabe editar el repositorio.
                  if (analisis.proveedor && AGENTES_REPO.includes(analisis.proveedor)) setIaPropuesta(analisis.proveedor as IaPropuesta);
                  setError("");
                  setConfirmar(true);
                  seccionPropuesta.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}>
                  Proponer corrección con este análisis
                </Button>
              </div>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            {analisisRestringido ? "El diagnóstico guardado requiere acceso a Incidencias." :
              data.puedeAnalizar ? "Analiza el reporte del cliente para obtener una propuesta de solución." :
              "Aún no hay diagnóstico. Puede generarlo un integrante asignado con permiso de avance."}
          </p>
        )}
        {busy === "analizar" && <p role="status" className="sr-only">Generando diagnóstico y solución sugerida.</p>}
      </section>

      {(data.puedeProponer || propuesta || propuestaRestringida) && (
        <section ref={seccionPropuesta} className="scroll-mt-4 space-y-3 rounded-xl border border-border/70 p-3">
          <div>
            <h3 className="text-sm font-semibold">Proponer corrección</h3>
            <p className="text-xs text-muted-foreground">
              Cursor, ChatGPT, Claude y Antigravity crean una rama y un Merge Request para revisión humana. Gemini solo sugiere el cambio en texto.
              Si ya hay diagnóstico, se envía como guía. La aplicación nunca fusiona ni despliega la propuesta.
            </p>
          </div>

          {propuestaRestringida && <p className="text-sm text-muted-foreground">La propuesta guardada usó el log vinculado y requiere acceso a Incidencias.</p>}
          {propuesta?.estado === "pendiente" && (
            <p role="status" className="text-sm text-muted-foreground">
              Propuesta en curso{propuesta.proveedor ? ` con ${NOMBRE_IA[propuesta.proveedor] ?? propuesta.proveedor}` : ""} para {propuesta.proyecto}…
            </p>
          )}
          {propuesta?.estado === "enlace" && propuesta.url && (
            <div className="space-y-2">
              <a href={propuesta.url} target="_blank" rel="noopener noreferrer" className="break-all text-sm font-semibold text-primary underline">
                {etiquetaEnlace(propuesta.url)}
              </a>
              <p className="text-xs text-muted-foreground">
                {propuesta.proveedor ? `${NOMBRE_IA[propuesta.proveedor] ?? propuesta.proveedor} · ` : ""}{propuesta.proyecto}
                {propuesta.autor && ` · ${propuesta.autor}`}{propuesta.fecha && ` · ${fmtFechaHoraZona(propuesta.fecha)}`}
              </p>
              {propuesta.texto && <p className="whitespace-pre-wrap break-words text-sm">{propuesta.texto}</p>}
            </div>
          )}
          {propuesta?.estado === "texto" && propuesta.texto && (
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">
                Corrección sugerida por Gemini para {propuesta.proyecto} · aplícala a mano y revísala antes de desplegar
                {propuesta.fecha && ` · ${fmtFechaHoraZona(propuesta.fecha)}`}
              </p>
              <p className="whitespace-pre-wrap break-words text-sm">{propuesta.texto}</p>
            </div>
          )}
          {propuesta?.estado === "error" && propuesta.error && (
            <p role="alert" className="text-sm text-destructive">
              {propuesta.proveedor ? `${NOMBRE_IA[propuesta.proveedor] ?? propuesta.proveedor} no pudo crear la propuesta: ` : "No se pudo crear la propuesta: "}
              {propuesta.error}
            </p>
          )}

          {data.puedeProponer && bloqueadaPorLog && !propuesta && (
            <p className="text-sm text-muted-foreground">Resuelve el acceso a la incidencia vinculada para proponer una corrección.</p>
          )}
          {puedePedirPropuesta && (
            <>
              <div className="flex flex-wrap items-end gap-2">
                <label className="grid min-w-40 gap-1 text-xs font-medium">
                  IA
                  <select className={selectClass} value={iaPropuesta} disabled={!!busy}
                    onChange={(event) => { setIaPropuesta(event.target.value as IaPropuesta); setConfirmar(false); }}>
                    <option value="auto">Automático (Cursor → ChatGPT)</option>
                    <option value="cursor">Cursor</option>
                    <option value="codex">ChatGPT (Codex)</option>
                    <option value="claude">Claude</option>
                    <option value="antigravity">Antigravity (Gemini)</option>
                    <option value="gemini">Gemini (solo texto)</option>
                  </select>
                </label>
                {proyectoIncidencia ? (
                  <p className="pb-2 text-xs text-muted-foreground">Proyecto: {proyectoIncidencia.label} (de la incidencia vinculada)</p>
                ) : (
                  <label className="grid min-w-40 gap-1 text-xs font-medium">
                    Proyecto
                    <select className={selectClass} value={proyectoElegido} disabled={!!busy}
                      onChange={(event) => { setProyecto(event.target.value); setConfirmar(false); }}>
                      {data.proyectos.map((opcion) => <option key={opcion.id} value={opcion.id}>{opcion.label}</option>)}
                    </select>
                  </label>
                )}
                <Button type="button" size="sm" variant={confirmar ? "default" : "outline"} disabled={!!busy || !proyectoElegido}
                  onClick={() => confirmar || iaPropuesta === "gemini" ? void guardar("proponer") : setConfirmar(true)}>
                  {busy === "proponer"
                    ? (iaPropuesta === "gemini" ? "Generando…" : "Iniciando propuesta…")
                    : confirmar ? "Autorizar propuesta" : propuesta ? "Proponer de nuevo" : "Proponer corrección"}
                </Button>
                {confirmar && busy !== "proponer" && (
                  <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmar(false)}>Cancelar</Button>
                )}
              </div>
              {confirmar && (
                <p className="rounded-lg bg-muted/50 p-2 text-xs text-muted-foreground">
                  {iaPropuesta === "cursor"
                    ? `Cursor abrirá un agente que propone la corrección en una rama nueva de ${nombreProyecto}.`
                    : AGENTES_REPO.includes(iaPropuesta)
                      ? `${NOMBRE_IA[iaPropuesta]} creará una rama y un Merge Request en GitLab para ${nombreProyecto}.`
                      : `Se intentará con Cursor. Si no está disponible, ChatGPT (Codex) creará una rama y un Merge Request en GitLab para ${nombreProyecto}.`}
                  {" "}Pulsa «Autorizar propuesta» para continuar.
                </p>
              )}
              {busy === "proponer" && <p role="status" className="text-xs text-muted-foreground">Puede tardar hasta dos minutos.</p>}
            </>
          )}
        </section>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </>
  );
}
