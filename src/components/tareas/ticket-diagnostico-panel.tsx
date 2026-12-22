"use client";

import { useEffect, useState, type FormEvent } from "react";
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
};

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
  const [busy, setBusy] = useState<"buscar" | "analizar" | "vincular" | null>(null);
  const [reload, setReload] = useState(0);
  const params = new URLSearchParams({ db: origen, id: String(id), mios: mios ? "1" : "0" }).toString();
  const bases = [...new Set([db, ...projects.map((project) => project.dbDis).filter(Boolean)])];

  useEffect(() => {
    const controller = new AbortController();
    request<PanelData>(`${ENDPOINT}?${params}`, { signal: controller.signal })
      .then(setData)
      .catch((cause) => { if (!controller.signal.aborted) setError(mensaje(cause)); });
    return () => controller.abort();
  }, [params, reload]);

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

  async function guardar(action: "analizar" | "vincular", incidencia?: IncidenciaVinculada | null) {
    setBusy(action);
    setError("");
    try {
      const payload = await request<{ diagnostico: DiagnosticoTicket }>(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ db: origen, id, mios, action, incidencia }),
      });
      setData((current) => current && { ...current, diagnostico: payload.diagnostico });
      if (action === "vincular") setResultados(null);
    } catch (cause) {
      setError(mensaje(cause));
      if (action === "analizar") setReload((value) => value + 1);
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

  const { incidencia, incidenciaRestringida, incidenciaNoDisponible, analisis, analisisRestringido } = data.diagnostico;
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
            <Button type="button" size="sm" disabled={!!busy || incidenciaRestringida || incidenciaNoDisponible}
              onClick={() => void guardar("analizar")}>
              {busy === "analizar" ? "Analizando…" : analisis && !analisis.desactualizado ? "Volver a analizar" : "Analizar error"}
            </Button>
          )}
        </div>
        {analisis ? (
          <>
            {analisis.desactualizado && <p role="status" className="text-sm font-medium">El vínculo cambió desde este análisis. Genera otro para usar la evidencia actual.</p>}
            <p className="text-xs text-muted-foreground">
              Propuesta interna de IA · {analisis.autor} · {fmtFechaHoraZona(analisis.fecha)} · {analisis.modelo}
            </p>
            <p className="whitespace-pre-wrap break-words text-sm">{analisis.texto}</p>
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
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </>
  );
}
