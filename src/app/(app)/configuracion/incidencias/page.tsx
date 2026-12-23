"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  EyeOff,
  FileWarning,
  Loader2,
  RefreshCw,
  Search,
  UserPlus,
} from "lucide-react";
import Topbar from "@/components/layout/Topbar";
import {
  FilterBar,
  PaginationBar,
  ViewModeToggle,
  useResponsiveListView,
  type ListViewMode,
} from "@/components/list-controls";
import { PrioridadBadge } from "@/components/status-badges";
import { useAuth } from "@/contexts/AuthContext";
import { usePagination } from "@/hooks/use-pagination";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { roleLabel } from "@/lib/auth/users";
import type { IncidenciaView } from "@/lib/incidencias";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

type Incidencia = IncidenciaView;

type Asignable = {
  Per_Cod: number;
  Nombre: string;
  Cedula?: string;
  Rol?: string;
};

type Kpis = {
  total: number;
  nuevas: number;
  fatales: number;
  conTarea: number;
  ignoradas: number;
};

type LogFile = { path: string; exists: boolean; size: number };
type IncidenciaEvento = { Eve_Cod: number; Eve_Tipo: string; Eve_Detalle: string | null; Eve_Referencia: string | null; Eve_Fecha: string };

const etiquetasEvento: Record<string, string> = {
  analisis_ia: "Análisis con IA",
  analisis_error: "Error del análisis con IA",
  cursor: "Solicitud a Cursor",
  cursor_error: "Error de Cursor",
  cursor_fallback: "Cursor no disponible: delegado a ChatGPT (Codex)",
  codex: "Solicitud a ChatGPT (Codex)",
  gemini_propuesta: "Corrección sugerida por Gemini (texto)",
  gemini_error: "Error de Gemini al proponer",
  codex_mr: "Merge Request creado por ChatGPT (Codex)",
  codex_error: "Error de ChatGPT (Codex)",
  mr: "MR registrado manualmente",
  despliegue: "Despliegue registrado manualmente",
};

function etiquetaEvento(evento: IncidenciaEvento) {
  if (evento.Eve_Tipo === "analisis_ia" && /codex/i.test(evento.Eve_Referencia || "")) return "Análisis con ChatGPT (Codex)";
  return etiquetasEvento[evento.Eve_Tipo] || evento.Eve_Tipo;
}

function nivelTone(nivel: string) {
  if (nivel === "Fatal") return "danger" as const;
  if (nivel === "Error") return "warning" as const;
  if (nivel === "Warning") return "secondary" as const;
  return "muted" as const;
}

function etiquetaConfianza(c: Incidencia["ips"][number]["confianza"]) {
  if (c === "confirmada") return { texto: "Confirmada", tone: "success" as const };
  if (c === "probable") return { texto: "Probable", tone: "warning" as const };
  if (c === "compartida") return { texto: "IP compartida", tone: "danger" as const };
  return { texto: "Sin dato", tone: "muted" as const };
}

function resumenIps(incidencia: Incidencia) {
  const ips = incidencia.ips ?? [];
  if (!ips.length) return null;
  return ips.length === 1 ? "IP " + ips[0].ip : ips.length + " IPs";
}

function etiquetaEmpresa(codigo: number, nombre: string | null) {
  return nombre ? `${nombre} (#${codigo})` : `Empresa #${codigo}`;
}

function ResumenEmpresas({ incidencia, className }: { incidencia: Incidencia; className?: string }) {
  const total = incidencia.empresasAfectadas.length;
  if (total === 0) return null;
  return (
    <span className={cn("text-xs text-muted-foreground", className)}>
      {total === 1 ? "1 empresa afectada" : `${total} empresas afectadas`}
    </span>
  );
}

function estadoTone(estado: string) {
  if (estado === "Nueva") return "warning" as const;
  if (estado === "Tarea creada") return "info" as const;
  if (estado === "Resuelta") return "success" as const;
  if (estado === "Ignorada") return "muted" as const;
  return "secondary" as const;
}

function fmtWhen(v: string) {
  if (!v) return "—";
  return String(v).replace("T", " ").slice(0, 19);
}

function prioridadSugerida(nivel: string) {
  if (nivel === "Fatal" || nivel === "Error") return "Alta";
  if (nivel === "Warning") return "Media";
  return "Baja";
}

function proyectoTone(proyecto: string | null | undefined) {
  if (proyecto === "relavera") return "secondary" as const;
  if (proyecto === "ofsercont") return "info" as const;
  if (proyecto === "erp") return "default" as const;
  return "muted" as const;
}

export default function IncidenciasPage() {
  const { db, user } = useAuth();
  const canManage = hasRolePermission(user, "incidencias.gestionar");
  const canCreateTask = canManage && hasRolePermission(user, "tareas.crear");
  const canAssignTask = canCreateTask && hasRolePermission(user, "tareas.asignar");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [rows, setRows] = useState<Incidencia[]>([]);
  const [asignables, setAsignables] = useState<Asignable[]>([]);
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [logFiles, setLogFiles] = useState<LogFile[]>([]);
  const [logConfigured, setLogConfigured] = useState(true);
  const [reinicioOpen, setReinicioOpen] = useState(false);
  const [proyectoReinicio, setProyectoReinicio] = useState("");
  const [reiniciando, setReiniciando] = useState(false);
  const [reinicioError, setReinicioError] = useState("");
  const [reinicioOk, setReinicioOk] = useState("");
  const peticionBandeja = useRef(0);
  const [filtroEstado, setFiltroEstado] = useState("todos");
  const [filtroNivel, setFiltroNivel] = useState("todos");
  const [filtroProyecto, setFiltroProyecto] = useState("todos");
  const [fechaDesde, setFechaDesde] = useState("");
  const [fechaHasta, setFechaHasta] = useState("");
  const [q, setQ] = useState("");
  const [viewMode, setViewMode] = useState<ListViewMode>("grid");
  const displayMode = useResponsiveListView(viewMode);

  const [taskOpen, setTaskOpen] = useState<Incidencia | null>(null);
  const [perCod, setPerCod] = useState("");
  const [prio, setPrio] = useState("Alta");
  const [taskSaving, setTaskSaving] = useState(false);
  const [taskError, setTaskError] = useState("");
  const [taskOk, setTaskOk] = useState("");

  const [detail, setDetail] = useState<Incidencia | null>(null);
  const [eventos, setEventos] = useState<IncidenciaEvento[]>([]);
  const [hitoTipo, setHitoTipo] = useState<"mr" | "despliegue">("mr");
  const [hitoReferencia, setHitoReferencia] = useState("");
  const [hitoSaving, setHitoSaving] = useState(false);
  const [hitoError, setHitoError] = useState("");
  const [analisis, setAnalisis] = useState<{ texto: string; proveedor: string; respaldo: boolean } | null>(null);
  const [iaAnalisis, setIaAnalisis] = useState<"auto" | "gemini" | "codex">("auto");
  const [iaPropuesta, setIaPropuesta] = useState<"auto" | "cursor" | "codex" | "gemini">("auto");
  const [propuestaGemini, setPropuestaGemini] = useState<string | null>(null);
  const [analisisError, setAnalisisError] = useState("");
  const [analizando, setAnalizando] = useState(false);
  const [cursorConfirm, setCursorConfirm] = useState(false);
  const [cursorLoading, setCursorLoading] = useState(false);
  const [cursorError, setCursorError] = useState("");
  useEffect(() => {
    setAnalisis(null);
    setAnalisisError("");
    setCursorConfirm(false);
    setCursorError("");
    setPropuestaGemini(null);
  }, [detail?.Inc_Cod]);
  const detalleCod = detail?.Inc_Cod;
  const propuestaEnCurso = detail?.Inc_Cursor_Url === "pending";
  useEffect(() => {
    if (!detalleCod) { setEventos([]); return; }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const actualizar = async () => {
      try {
        const res = await fetch(`/api/incidencias?Ses_Dat_Dis=${encodeURIComponent(db)}&eventos=${detalleCod}`, { cache: "no-store" });
        const data = await res.json();
        if (!active) return;
        if (!data.success) throw new Error("No se pudo cargar la línea del tiempo.");
        setEventos(data.eventos || []);
        if (!cursorLoading && data.propuesta !== undefined) {
          const url: string | null = data.propuesta;
          setDetail((current) => current?.Inc_Cod === detalleCod && current.Inc_Cursor_Url !== url
            ? { ...current, Inc_Cursor_Url: url } : current);
          if (propuestaEnCurso && url !== "pending") {
            setRows((current) => current.map((inc) => inc.Inc_Cod === detalleCod ? { ...inc, Inc_Cursor_Url: url } : inc));
            // La propuesta termina en segundo plano: si no dejó enlace, mostrar el motivo registrado.
            const ultimo = (data.eventos as IncidenciaEvento[] | undefined)?.[0];
            if (!url && ultimo && (ultimo.Eve_Tipo === "codex_error" || ultimo.Eve_Tipo === "cursor_error")) {
              setCursorError(`${ultimo.Eve_Tipo === "codex_error" ? "ChatGPT (Codex)" : "Cursor"} no pudo crear la propuesta: ${ultimo.Eve_Detalle || "motivo desconocido"}`);
            }
            return;
          }
        }
      } catch {
        if (active && !propuestaEnCurso) setHitoError("No se pudo cargar la línea del tiempo.");
      }
      if (active && propuestaEnCurso) timer = setTimeout(actualizar, 3000);
    };
    void actualizar();
    return () => { active = false; clearTimeout(timer); };
  }, [db, detalleCod, propuestaEnCurso, analisis, analisisError, cursorLoading, hitoSaving]);

  const guardarHito = async () => {
    if (!detail?.Inc_Cod || !hitoReferencia.trim()) return;
    setHitoSaving(true);
    setHitoError("");
    try {
      const res = await fetch("/api/incidencias", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "registrar_hito", Ses_Dat_Dis: db, Inc_Cod: detail.Inc_Cod, tipo: hitoTipo, referencia: hitoReferencia.trim() }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.message || "No se pudo registrar el hito");
      setHitoReferencia("");
    } catch (e) { setHitoError(e instanceof Error ? e.message : "Error al registrar el hito"); }
    finally { setHitoSaving(false); }
  };
  const [resolveOpen, setResolveOpen] = useState<Incidencia | null>(null);
  const [resolving, setResolving] = useState(false);
  const [solucionText, setSolucionText] = useState("");
  const [solucionError, setSolucionError] = useState("");

  const load = useCallback(async () => {
    const peticion = ++peticionBandeja.current;
    setLoading(true);
    setError("");
    try {
      const url =
        `/api/incidencias?Ses_Dat_Dis=${encodeURIComponent(db)}` +
        `&estado=${encodeURIComponent(filtroEstado)}` +
        `&nivel=${encodeURIComponent(filtroNivel)}` +
        `&proyecto=${encodeURIComponent(filtroProyecto)}` +
        `&fechaDesde=${encodeURIComponent(fechaDesde)}` +
        `&fechaHasta=${encodeURIComponent(fechaHasta)}` +
        `&q=${encodeURIComponent(q)}&assignees=${canAssignTask ? "1" : "0"}`;
      const res = await fetch(url);
      const j = await res.json();
      if (peticion !== peticionBandeja.current) return;
      if (!j.success) throw new Error(j.message || "Error al cargar incidencias");
      setRows(j.incidencias || []);
      setAsignables(j.asignables || []);
      setKpis(j.kpis || null);
      setLogFiles(j.logFiles || []);
      setLogConfigured(!!j.logConfigured);
    } catch (e) {
      if (peticion !== peticionBandeja.current) return;
      setKpis(null);
      setError(e instanceof Error ? e.message : "Error");
    } finally {
      if (peticion === peticionBandeja.current) setLoading(false);
    }
  }, [db, filtroEstado, filtroNivel, filtroProyecto, fechaDesde, fechaHasta, q, canAssignTask]);

  useEffect(() => {
    void load();
  }, [load]);

  const reiniciarBandeja = async () => {
    if (!proyectoReinicio || reiniciando) return;
    setReiniciando(true);
    setReinicioError("");
    try {
      const res = await fetch("/api/incidencias", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reiniciar", Ses_Dat_Dis: db, proyecto: proyectoReinicio }),
      });
      const resultado = await res.json();
      if (!res.ok || !resultado.success) throw new Error(resultado.message || "No se pudo reiniciar la bandeja.");
      setReinicioOpen(false);
      setReinicioOk(resultado.archivadas === 1
        ? "Bandeja reiniciada. Se archivó 1 incidencia."
        : `Bandeja reiniciada. Se archivaron ${resultado.archivadas} incidencias.`);
      await load();
    } catch (e) {
      setReinicioError(e instanceof Error ? e.message : "No se pudo reiniciar la bandeja.");
    } finally {
      setReiniciando(false);
    }
  };

  const pager = usePagination(rows, {
    initialSize: 12,
    resetKey: `${filtroEstado}|${filtroNivel}|${filtroProyecto}|${fechaDesde}|${fechaHasta}|${q}|${rows.length}`,
  });

  const openTask = (inc: Incidencia) => {
    setTaskError("");
    setTaskOk("");
    setPerCod("");
    setPrio(prioridadSugerida(inc.Inc_Nivel));
    setTaskOpen(inc);
  };

  const crearTarea = async () => {
    if (!taskOpen?.Inc_Cod) {
      setTaskError("Incidencia sin codigo. Actualiza el monitor primero.");
      return;
    }
    setTaskSaving(true);
    setTaskError("");
    setTaskOk("");
    try {
      const res = await fetch("/api/incidencias", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "crear_tarea",
          Ses_Dat_Dis: db,
          Inc_Cod: taskOpen.Inc_Cod,
          perCodAsignar: canAssignTask && perCod ? Number(perCod) : undefined,
          usuCreador: user?.usuCod || undefined,
          prioridad: prio,
        }),
      });
      const j = await res.json();
      if (!j.success) throw new Error(j.message || "No se pudo crear la tarea");
      setTaskOk(
        j.already
          ? `Ya existia la tarea #${j.Tar_Cod}`
          : `Tarea #${j.Tar_Cod} creada${perCod ? " y asignada" : ""}`
      );
      await load();
      setTimeout(() => {
        setTaskOpen(null);
        setTaskOk("");
      }, 1200);
    } catch (e) {
      setTaskError(e instanceof Error ? e.message : "Error");
    } finally {
      setTaskSaving(false);
    }
  };

  const setEstado = async (inc: Incidencia, estado: string) => {
    if (!inc.Inc_Cod) return;
    if (estado === "Resuelta") {
      setResolveOpen(inc);
      setSolucionText(inc.Inc_Solucion || "");
      setSolucionError("");
      setResolving(true);
      try {
        const res = await fetch("/api/incidencias", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "estado",
            Ses_Dat_Dis: db,
            Inc_Cod: inc.Inc_Cod,
            estado: "Resuelta",
          }),
        });
        const j = await res.json();
        if (!j.success) throw new Error(j.message || "Error al resolver");
        setSolucionText(j.Inc_Solucion || "");
        if (j.aiError) setSolucionError(String(j.aiError));
        await load();
      } catch (e) {
        setSolucionError(e instanceof Error ? e.message : "Error");
      } finally {
        setResolving(false);
      }
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/incidencias", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "estado",
          Ses_Dat_Dis: db,
          Inc_Cod: inc.Inc_Cod,
          estado,
        }),
      });
      const j = await res.json();
      if (!j.success) throw new Error(j.message || "Error");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
      setLoading(false);
    }
  };

  const analizar = async (inc: Incidencia) => {
    if (!inc.Inc_Cod) return;
    setAnalizando(true);
    setAnalisis(null);
    setAnalisisError("");
    try {
      const res = await fetch("/api/incidencias", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "analizar", Ses_Dat_Dis: db, Inc_Cod: inc.Inc_Cod, proveedor: iaAnalisis }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.message || "No se pudo analizar la incidencia");
      setAnalisis({ texto: data.analisis || "Sin respuesta de IA", proveedor: data.proveedor, respaldo: Boolean(data.respaldo) });
    } catch (e) {
      setAnalisisError(e instanceof Error ? e.message : "Error al analizar");
    } finally {
      setAnalizando(false);
    }
  };

  const solicitarCursor = async (inc: Incidencia) => {
    if (!inc.Inc_Cod) return;
    setCursorLoading(true);
    setCursorError("");
    try {
      const res = await fetch("/api/incidencias", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cursor_proponer", Ses_Dat_Dis: db, Inc_Cod: inc.Inc_Cod, proveedor: iaPropuesta }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.message || "No se pudo iniciar la propuesta");
      if (data.proveedor === "gemini") {
        setPropuestaGemini(data.propuesta || "Gemini no devolvió texto.");
        setCursorConfirm(false);
        return;
      }
      setDetail((current) => current?.Inc_Cod === inc.Inc_Cod ? { ...current, Inc_Cursor_Url: data.url } : current);
      setRows((current) => current.map((row) => row.Inc_Cod === inc.Inc_Cod ? { ...row, Inc_Cursor_Url: data.url } : row));
      setCursorConfirm(false);
    } catch (e) {
      setCursorError(e instanceof Error ? e.message : "Error al iniciar la propuesta");
    } finally {
      setCursorLoading(false);
    }
  };

  return (
    <>
      <Topbar title="Incidencias" subtitle="Logs de error EXA" />
      <main className="mx-auto w-full min-w-0 max-w-[1400px] lg:max-w-none animate-fade-in px-4 py-6 sm:px-6">
        <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {[
            { label: "Total", value: kpis?.total ?? "—", tone: "text-sky-700" },
            { label: "Nuevas", value: kpis?.nuevas ?? "—", tone: "text-amber-700" },
            { label: "Fatales", value: kpis?.fatales ?? "—", tone: "text-brand-red" },
            { label: "Con tarea", value: kpis?.conTarea ?? "—", tone: "text-primary" },
            { label: "Cerradas", value: kpis?.ignoradas ?? "—", tone: "text-emerald-700" },
          ].map((k) => (
            <div key={k.label} className="rounded-xl border border-border/80 bg-card p-3 shadow-sm">
              <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {k.label}
              </div>
              <div className={cn("mt-1 text-2xl font-bold tabular-nums", k.tone)}>{k.value}</div>
            </div>
          ))}
        </div>

        {!logConfigured && (
          <div className="mb-4">
            <Alert variant="destructive">
              No se encontro el log de errores EXA. Configura{" "}
              <code className="rounded bg-black/10 px-1">EXA_ERROR_LOG</code> en{" "}
              <code className="rounded bg-black/10 px-1">.env</code> a las carpetas
              sincronizadas de ofsercont/relavera (o un{" "}
              <code className="rounded bg-black/10 px-1">exa-*.log</code>).
              {logFiles[0] ? ` Probado: ${logFiles[0].path}` : ""}
            </Alert>
          </div>
        )}

        {logConfigured && (
          <p className="mb-4 break-all text-[11px] text-muted-foreground">
            Leyendo{" "}
            {logFiles
              .filter((f) => f.exists)
              .map((f) => f.path)
              .join(" · ") || "log EXA"}
            . Se agrupan errores repetidos y puedes generar tareas asignables.
          </p>
        )}

        <FilterBar className="mb-4">
          <div className="relative w-full min-w-0 sm:w-[260px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-9 min-h-0 pl-9 text-sm"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Buscar por mensaje, archivo..."
            />
          </div>
          <Select
            value={filtroEstado}
            onChange={(e) => setFiltroEstado(e.target.value)}
            wrapperClassName="w-full sm:w-[170px]"
            className="h-9 min-h-0 w-full py-0 text-sm"
          >
            <option value="todos">Todos los estados</option>
            <option value="Nueva">Nuevas</option>
            <option value="En revision">En revision</option>
            <option value="Tarea creada">Con tarea</option>
            <option value="Ignorada">Ignoradas</option>
            <option value="Resuelta">Resueltas</option>
          </Select>
          <Select
            value={filtroNivel}
            onChange={(e) => setFiltroNivel(e.target.value)}
            wrapperClassName="w-full sm:w-[150px]"
            className="h-9 min-h-0 w-full py-0 text-sm"
          >
            <option value="todos">Todos los niveles</option>
            <option value="Fatal">Fatal</option>
            <option value="Error">Error</option>
            <option value="Warning">Warning</option>
            <option value="Notice">Notice</option>
          </Select>
          <Select
            value={filtroProyecto}
            onChange={(e) => setFiltroProyecto(e.target.value)}
            wrapperClassName="w-full sm:w-[190px]"
            className="h-9 min-h-0 w-full py-0 text-sm"
          >
            <option value="todos">Todos los proyectos</option>
            <option value="ofsercont">EXA Ofsercont</option>
            <option value="relavera">EXA Relavera</option>
            <option value="erp">ERP Exa Contable</option>
          </Select>
          <label className="flex w-full items-center gap-2 text-xs text-muted-foreground sm:w-auto">
            Desde
            <Input type="date" aria-label="Fecha desde" value={fechaDesde} max={fechaHasta || undefined}
              onChange={(e) => setFechaDesde(e.target.value)} className="h-9 min-h-0 w-full sm:w-[145px] text-sm" />
          </label>
          <label className="flex w-full items-center gap-2 text-xs text-muted-foreground sm:w-auto">
            Hasta
            <Input type="date" aria-label="Fecha hasta" value={fechaHasta} min={fechaDesde || undefined}
              onChange={(e) => setFechaHasta(e.target.value)} className="h-9 min-h-0 w-full sm:w-[145px] text-sm" />
          </label>
          <Button type="button" variant="secondary" className="h-9" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={loading ? "animate-spin" : ""} />
            Escanear
          </Button>
          {canManage && (
            <Button type="button" variant="outline" className="h-9" disabled={loading || reiniciando} onClick={() => {
              setProyectoReinicio(filtroProyecto === "todos" ? "" : filtroProyecto);
              setReinicioError("");
              setReinicioOk("");
              setReinicioOpen(true);
            }}>
              Reiniciar incidencias
            </Button>
          )}
          <ViewModeToggle value={viewMode} onChange={setViewMode} className="ml-auto" />
        </FilterBar>

        {reinicioOk && <p className="mb-4 text-sm text-muted-foreground" role="status">{reinicioOk}</p>}
        {error && (
          <div className="mb-4">
            <Alert variant="destructive">{error}</Alert>
          </div>
        )}

        {loading && rows.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Escaneando logs de EXA...
          </div>
        ) : rows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-card/50 px-6 py-14 text-center">
            <FileWarning className="mx-auto mb-3 size-8 text-muted-foreground" />
            <p className="text-sm font-semibold text-brand-gray-900">Sin incidencias detectadas</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Cuando EXA registre errores en el log, apareceran aqui para evaluarlos y convertirlos en
              tareas.
            </p>
          </div>
        ) : (
          <div className="w-full min-w-0">
            {displayMode === "grid" ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {pager.slice.map((inc) => (
                  <article
                    key={inc.Inc_Fingerprint}
                    className={cn(
                      "rounded-xl border bg-card p-4 shadow-sm transition-colors",
                      inc.Inc_Nivel === "Fatal"
                        ? "border-brand-red/30 bg-brand-red-subtle/30"
                        : inc.Inc_Estado === "Nueva"
                          ? "border-amber-200 bg-amber-50/30"
                          : "border-border/80"
                    )}
                  >
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      {inc.Inc_Cod != null && (
                        <span className="font-mono text-xs text-muted-foreground">#{inc.Inc_Cod}</span>
                      )}
                      <Badge variant={proyectoTone(inc.Inc_Proyecto)}>
                        {inc.Inc_Proyecto_Label || "Sin proyecto"}
                      </Badge>
                      <ResumenEmpresas incidencia={inc} />
                      {resumenIps(inc) && (
                        <span className="font-mono text-[11px] text-muted-foreground">{resumenIps(inc)}</span>
                      )}
                      <Badge variant={nivelTone(inc.Inc_Nivel)}>
                        <AlertTriangle className="mr-1 size-3" />
                        {inc.Inc_Nivel}
                      </Badge>
                      <Badge variant={estadoTone(inc.Inc_Estado)}>{inc.Inc_Estado}</Badge>
                      <PrioridadBadge prioridad={prioridadSugerida(inc.Inc_Nivel)} />
                      {inc.enLog && (
                        <Badge variant="secondary" className="text-[10px]">
                          En log actual
                        </Badge>
                      )}
                      <span className="text-[11px] text-muted-foreground">×{inc.Inc_Ocurrencias}</span>
                    </div>
                    <h3 className="text-sm font-bold text-brand-gray-900 line-clamp-2">{inc.Inc_Titulo}</h3>
                    {(inc.Inc_Archivo || inc.Inc_Fuente) && (
                      <p className="mt-1 break-all font-mono text-[11px] text-muted-foreground">
                        {inc.Inc_Archivo
                          ? `${inc.Inc_Archivo}${inc.Inc_Linea != null ? `:${inc.Inc_Linea}` : ""}`
                          : null}
                        {inc.Inc_Fuente ? ` · ${inc.Inc_Fuente}` : null}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                      <span>Primera: {fmtWhen(inc.Inc_Primera_Vez)}</span>
                      <span>Ultima: {fmtWhen(inc.Inc_Ultima_Vez)}</span>
                      {inc.Tar_Cod && (
                        <span className="font-semibold text-foreground">Tarea #{inc.Tar_Cod}</span>
                      )}
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="outline" onClick={() => setDetail(inc)}>
                        Detalle
                      </Button>
                      {canCreateTask &&
                        !inc.Tar_Cod &&
                        inc.Inc_Estado !== "Ignorada" &&
                        inc.Inc_Estado !== "Resuelta" && (
                          <Button type="button" size="sm" onClick={() => openTask(inc)}>
                            <ClipboardList className="size-3.5" />
                            Generar tarea
                          </Button>
                        )}
                      {canManage && inc.Inc_Estado === "Nueva" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => void setEstado(inc, "En revision")}
                        >
                          Revisar
                        </Button>
                      )}
                      {canManage && inc.Inc_Estado !== "Ignorada" && inc.Inc_Estado !== "Resuelta" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => void setEstado(inc, "Ignorada")}
                        >
                          <EyeOff className="size-3.5" />
                          Ignorar
                        </Button>
                      )}
                      {canManage && (inc.Inc_Estado === "Tarea creada" || inc.Inc_Estado === "En revision") && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => void setEstado(inc, "Resuelta")}
                        >
                          <CheckCircle2 className="size-3.5" />
                          Resuelta
                        </Button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm">
                <Table className="responsive-card-table min-w-[720px] lg:min-w-0">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="min-w-[220px]">Incidencia</TableHead>
                      <TableHead className="w-[130px]">Proyecto</TableHead>
                      <TableHead className="w-[100px]">Nivel</TableHead>
                      <TableHead className="w-[110px]">Estado</TableHead>
                      <TableHead className="w-[90px]">Veces</TableHead>
                      <TableHead className="w-[150px]">Ultima</TableHead>
                      <TableHead className="min-w-[220px] text-right">Acciones</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pager.slice.map((inc) => (
                      <TableRow key={inc.Inc_Fingerprint}>
                        <TableCell data-label="Incidencia">
                          <div className="min-w-0">
                            <div className="mb-0.5 flex flex-wrap items-center gap-2">
                              {inc.Inc_Cod != null && (
                                <span className="font-mono text-xs text-muted-foreground">
                                  #{inc.Inc_Cod}
                                </span>
                              )}
                              {inc.enLog && (
                                <Badge variant="secondary" className="text-[10px]">
                                  En log
                                </Badge>
                              )}
                              {inc.Tar_Cod && (
                                <span className="text-[11px] font-semibold text-foreground">
                                  Tarea #{inc.Tar_Cod}
                                </span>
                              )}
                            </div>
                            <p className="text-sm font-semibold text-brand-gray-900 line-clamp-2">
                              {inc.Inc_Titulo}
                            </p>
                            {(inc.Inc_Archivo || inc.Inc_Fuente) && (
                              <p className="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">
                                {inc.Inc_Archivo
                                  ? `${inc.Inc_Archivo}${inc.Inc_Linea != null ? `:${inc.Inc_Linea}` : ""}`
                                  : null}
                                {inc.Inc_Fuente ? ` · ${inc.Inc_Fuente}` : null}
                              </p>
                            )}
                          </div>
                        </TableCell>
                        <TableCell data-label="Proyecto">
                          <Badge variant={proyectoTone(inc.Inc_Proyecto)}>
                            {inc.Inc_Proyecto_Label || "Sin proyecto"}
                          </Badge>
                          <ResumenEmpresas incidencia={inc} className="mt-1 block" />
                          {resumenIps(inc) && (
                            <p className="font-mono text-[11px] text-muted-foreground">{resumenIps(inc)}</p>
                          )}
                        </TableCell>
                        <TableCell data-label="Nivel">
                          <Badge variant={nivelTone(inc.Inc_Nivel)}>{inc.Inc_Nivel}</Badge>
                        </TableCell>
                        <TableCell data-label="Estado">
                          <Badge variant={estadoTone(inc.Inc_Estado)}>{inc.Inc_Estado}</Badge>
                        </TableCell>
                        <TableCell data-label="Veces" className="tabular-nums">
                          ×{inc.Inc_Ocurrencias}
                        </TableCell>
                        <TableCell data-label="Ultima" className="text-xs text-muted-foreground">
                          {fmtWhen(inc.Inc_Ultima_Vez)}
                        </TableCell>
                        <TableCell data-label="Acciones" className="text-right">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setDetail(inc)}
                            >
                              Detalle
                            </Button>
                            {canCreateTask &&
                              !inc.Tar_Cod &&
                              inc.Inc_Estado !== "Ignorada" &&
                              inc.Inc_Estado !== "Resuelta" && (
                                <Button type="button" size="sm" onClick={() => openTask(inc)}>
                                  <ClipboardList className="size-3.5" />
                                  Tarea
                                </Button>
                              )}
                            {canManage && inc.Inc_Estado === "Nueva" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                onClick={() => void setEstado(inc, "En revision")}
                              >
                                Revisar
                              </Button>
                            )}
                            {canManage && inc.Inc_Estado !== "Ignorada" && inc.Inc_Estado !== "Resuelta" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => void setEstado(inc, "Ignorada")}
                              >
                                <EyeOff className="size-3.5" />
                              </Button>
                            )}
                            {canManage && (inc.Inc_Estado === "Tarea creada" ||
                              inc.Inc_Estado === "En revision") && (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                onClick={() => void setEstado(inc, "Resuelta")}
                              >
                                <CheckCircle2 className="size-3.5" />
                                Resuelta
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            <PaginationBar
              page={pager.page}
              totalPages={pager.totalPages}
              total={pager.total}
              from={pager.from}
              to={pager.to}
              pageSize={pager.pageSize}
              onPageChange={pager.setPage}
              onPageSizeChange={pager.setPageSize}
            />
          </div>
        )}
      </main>

      <Dialog open={reinicioOpen} onOpenChange={(open) => !reiniciando && setReinicioOpen(open)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reiniciar incidencias</DialogTitle>
            <DialogDescription>
              Archiva las incidencias nuevas sin tarea del proyecto elegido en la base actual.
              La bandeja admitirá errores registrados a partir del reinicio.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="proyecto-reinicio">Proyecto</Label>
            <Select id="proyecto-reinicio" value={proyectoReinicio} onChange={(e) => setProyectoReinicio(e.target.value)} disabled={reiniciando}>
              <option value="">Selecciona un proyecto</option>
              <option value="ofsercont">EXA Ofsercont</option>
              <option value="relavera">EXA Relavera</option>
              <option value="erp">ERP Exa Contable</option>
            </Select>
          </div>
          {reinicioError && <Alert variant="destructive">{reinicioError}</Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setReinicioOpen(false)} disabled={reiniciando}>Cancelar</Button>
            <Button type="button" onClick={() => void reiniciarBandeja()} disabled={reiniciando || !proyectoReinicio}>
              {reiniciando ? "Reiniciando…" : "Archivar y reiniciar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!taskOpen} onOpenChange={(o) => !o && !taskSaving && setTaskOpen(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Generar tarea desde incidencia</DialogTitle>
            <DialogDescription>
              Se creara una tarea en el panel con el detalle del error EXA. Opcionalmente asignala a un
              colaborador.
            </DialogDescription>
          </DialogHeader>
          {taskOpen && (
            <div className="space-y-4">
              <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs">
                <div className="mb-1 flex gap-2">
                  <Badge variant={nivelTone(taskOpen.Inc_Nivel)}>{taskOpen.Inc_Nivel}</Badge>
                  <PrioridadBadge prioridad={prio} />
                </div>
                <p className="font-semibold text-foreground line-clamp-3">{taskOpen.Inc_Titulo}</p>
              </div>
              <div className="space-y-2">
                <Label>Prioridad</Label>
                <Select value={prio} onChange={(e) => setPrio(e.target.value)}>
                  <option value="Alta">Alta</option>
                  <option value="Media">Media</option>
                  <option value="Baja">Baja</option>
                </Select>
              </div>
              {canAssignTask && <div className="space-y-2">
                <Label>Asignar a (opcional)</Label>
                <Select value={perCod} onChange={(e) => setPerCod(e.target.value)}>
                  <option value="">Sin asignar — queda Pendiente</option>
                  {asignables.map((a) => (
                    <option key={a.Per_Cod} value={String(a.Per_Cod)}>
                      {a.Nombre}
                      {a.Rol === "atencion" ? ` · ${roleLabel(a.Rol)}` : ""}
                      {a.Cedula ? ` · ${a.Cedula}` : ""}
                    </option>
                  ))}
                </Select>
              </div>}
              {taskError && <Alert variant="destructive">{taskError}</Alert>}
              {taskOk && <Alert>{taskOk}</Alert>}
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={taskSaving}
              onClick={() => setTaskOpen(null)}
            >
              Cancelar
            </Button>
            <Button type="button" disabled={taskSaving} onClick={() => void crearTarea()}>
              {taskSaving ? <Loader2 className="animate-spin" /> : <UserPlus />}
              Crear tarea
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!detail} onOpenChange={(o) => { if (!o) { setDetail(null); setAnalisis(null); setAnalisisError(""); } }}>
        <DialogContent className="max-h-[90dvh] sm:max-w-5xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Detalle de incidencia</DialogTitle>
            <DialogDescription>
              {detail?.Inc_Proyecto_Label ? `${detail.Inc_Proyecto_Label} · ` : ""}
              {detail?.Inc_Archivo
                ? `${detail.Inc_Archivo}${detail.Inc_Linea != null ? `:${detail.Inc_Linea}` : ""}`
                : "Mensaje completo del log"}
            </DialogDescription>
          </DialogHeader>
          {detail && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
                <span>Primera vez: {fmtWhen(detail.Inc_Primera_Vez)}</span>
                <span>Última vez: {fmtWhen(detail.Inc_Ultima_Vez)}</span>
                <span>Ocurrencias: {detail.Inc_Ocurrencias}</span>
                <span>Estado: {detail.Inc_Estado}</span>
              </div>
              {detail.empresasAfectadas.length > 0 && (
                <section className="space-y-1 rounded-lg border border-border p-3">
                  <h3 className="text-sm font-semibold">Empresas afectadas</h3>
                  <p className="text-xs text-muted-foreground">Registros con empresa en el log disponible</p>
                  <ul className="space-y-1 text-sm">
                    {detail.empresasAfectadas.map(({ base, codigo, nombre, registros }) => (
                      <li key={`${base}:${codigo}`} className="flex flex-wrap justify-between gap-x-3">
                        <span>{etiquetaEmpresa(codigo, nombre)} <span className="text-xs text-muted-foreground">({base})</span></span>
                        <span className="tabular-nums">{registros}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {(detail.ips?.length ?? 0) > 0 && (
                <section className="space-y-1 rounded-lg border border-border p-3">
                  <h3 className="text-sm font-semibold">IPs y empresa</h3>
                  <p className="text-xs text-muted-foreground">
                    Confirmada: empresa de la sesión del ERP o IP usada por una sola empresa. Probable: IP compartida con
                    una sola empresa cerca de la hora del error. IP compartida: se muestran las empresas candidatas.
                  </p>
                  <ul className="space-y-1 text-sm">
                    {detail.ips.map((u) => {
                      const et = etiquetaConfianza(u.confianza);
                      return (
                        <li key={u.ip} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs">{u.ip}</span>
                            <Badge variant={et.tone} className="text-[10px]">{et.texto}</Badge>
                            {u.codigo != null ? (
                              <span>
                                {etiquetaEmpresa(u.codigo, u.nombre)}
                                {u.base && <span className="text-xs text-muted-foreground"> ({u.base})</span>}
                              </span>
                            ) : u.candidatas.length > 0 ? (
                              <span className="text-xs">
                                Candidatas:{" "}
                                {u.candidatas.map((c) => etiquetaEmpresa(c.codigo, c.nombre)).join(", ")}
                              </span>
                            ) : null}
                          </span>
                          <span className="tabular-nums" title={u.motivo}>{u.registros}</span>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
              <pre className="max-h-[55vh] overflow-auto rounded-lg border border-border bg-[#141413] p-4 text-xs leading-relaxed text-[#e8e8e4] whitespace-pre-wrap break-words">
                {detail.Inc_Mensaje || detail.Inc_Titulo}
              </pre>
              {analisisError && <Alert variant="destructive">{analisisError}</Alert>}
              {cursorError && <Alert variant="destructive">{cursorError}</Alert>}
              {cursorConfirm && <p className="text-xs text-muted-foreground">
                {iaPropuesta === "cursor"
                  ? "Cursor abrirá un agente que propone la corrección en una rama nueva."
                  : iaPropuesta === "codex"
                    ? "ChatGPT (Codex) creará una rama y un Merge Request en GitLab."
                    : "Se intentará con Cursor. Si no está disponible, ChatGPT (Codex) creará una rama y un Merge Request en GitLab."}
                {" "}La propuesta queda para revisión humana: la aplicación nunca la fusiona ni la despliega automáticamente.
              </p>}
              {detail.Inc_Cursor_Url === "pending" && <p role="status" className="text-sm text-muted-foreground">Propuesta en curso...</p>}
              {detail.Inc_Cursor_Url && detail.Inc_Cursor_Url !== "pending" && (
                <a href={detail.Inc_Cursor_Url} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-blue-700 underline">
                  {detail.Inc_Cursor_Url.startsWith("https://gitlab.com/") ? "Abrir Merge Request en GitLab (ChatGPT/Codex)" : "Abrir propuesta en Cursor"}
                </a>
              )}
              {propuestaGemini && (
                <div className="rounded-lg border border-violet-200 bg-violet-50/60 p-3">
                  <p className="mb-1 text-xs font-semibold text-violet-900">Corrección sugerida por Gemini · aplícala a mano y revísala antes de desplegar</p>
                  <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-violet-950">{propuestaGemini}</pre>
                </div>
              )}
              {analisis && (
                <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-3">
                  <p className="mb-1 text-xs font-semibold text-blue-900">{analisis.proveedor === "codex"
                    ? `Análisis sugerido por ChatGPT (Codex)${analisis.respaldo ? ", respaldo de Gemini" : ""}`
                    : "Análisis sugerido por Gemini"}</p>
                  <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-blue-950">{analisis.texto}</pre>
                </div>
              )}
              {detail.Inc_Solucion && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3">
                  <p className="mb-1 text-xs font-semibold text-emerald-900">Posible solucion (IA)</p>
                  <pre className="max-h-[30vh] overflow-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-emerald-950">
                    {detail.Inc_Solucion}
                  </pre>
                </div>
              )}
              <section className="space-y-3 border-t border-border pt-4">
                <h3 className="text-sm font-semibold">Línea del tiempo</h3>
                {eventos.length === 0 && <p className="text-xs text-muted-foreground">Aún no hay acciones registradas.</p>}
                <ol className="space-y-3">
                  {eventos.map((evento) => (
                    <li key={evento.Eve_Cod} className="rounded-lg border border-border p-3 text-xs">
                      <div className="flex flex-wrap justify-between gap-2 font-semibold">
                        <span>{etiquetaEvento(evento)}</span>
                        <time className="font-normal text-muted-foreground">{fmtWhen(evento.Eve_Fecha)}</time>
                      </div>
                      {evento.Eve_Detalle && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words font-sans leading-relaxed">{evento.Eve_Detalle}</pre>}
                      {evento.Eve_Referencia?.startsWith("https://") && <a href={evento.Eve_Referencia} target="_blank" rel="noopener noreferrer" className="mt-2 block break-all text-blue-700 underline">Abrir referencia</a>}
                    </li>
                  ))}
                </ol>
                {canCreateTask && <p className="text-xs text-muted-foreground">Registra el MR o despliegue cuando tengas una referencia verificable.</p>}
                {canCreateTask && <div className="flex flex-wrap items-center gap-2">
                  <Select value={hitoTipo} onChange={(e) => setHitoTipo(e.target.value as "mr" | "despliegue")} wrapperClassName="w-full sm:w-[170px]">
                    <option value="mr">MR creado</option><option value="despliegue">Despliegue realizado</option>
                  </Select>
                  <Input value={hitoReferencia} onChange={(e) => setHitoReferencia(e.target.value)} placeholder="URL del MR o referencia del despliegue" className="min-w-0 flex-1" maxLength={500} />
                  <Button type="button" variant="outline" disabled={hitoSaving || !hitoReferencia.trim()} onClick={() => void guardarHito()}>Registrar</Button>
                </div>}
                {hitoError && <Alert variant="destructive">{hitoError}</Alert>}
              </section>
            </div>
          )}
          <DialogFooter>
            {canCreateTask && detail?.Inc_Cod && detail.Inc_Proyecto && !detail.Inc_Cursor_Url && (
              <div className="flex items-center gap-1">
                <Select
                  aria-label="IA para proponer la corrección"
                  title="IA para proponer la corrección"
                  value={iaPropuesta}
                  disabled={cursorLoading}
                  onChange={(e) => { setIaPropuesta(e.target.value as typeof iaPropuesta); setCursorConfirm(false); setCursorError(""); }}
                  wrapperClassName="w-[150px]"
                >
                  <option value="auto">Automático</option>
                  <option value="cursor">Cursor</option>
                  <option value="codex">ChatGPT (Codex)</option>
                  <option value="gemini">Gemini (solo texto)</option>
                </Select>
                <Button type="button" variant="outline" disabled={cursorLoading} onClick={() => cursorConfirm || iaPropuesta === "gemini" ? void solicitarCursor(detail) : setCursorConfirm(true)}>
                  {cursorLoading ? (iaPropuesta === "gemini" ? "Generando..." : "Iniciando propuesta...") : cursorConfirm ? "Autorizar propuesta" : "Proponer corrección"}
                </Button>
              </div>
            )}
            {canManage && detail?.Inc_Cod && (
              <div className="flex items-center gap-1">
                <Select
                  aria-label="IA para analizar"
                  title="IA para analizar"
                  value={iaAnalisis}
                  disabled={analizando}
                  onChange={(e) => { setIaAnalisis(e.target.value as typeof iaAnalisis); setAnalisisError(""); }}
                  wrapperClassName="w-[150px]"
                >
                  <option value="auto">Automático</option>
                  <option value="gemini">Gemini</option>
                  <option value="codex">ChatGPT (Codex)</option>
                </Select>
                <Button type="button" variant="outline" disabled={analizando} onClick={() => void analizar(detail)}>
                  {analizando ? <Loader2 className="size-4 animate-spin" /> : null}
                  {analizando ? "Analizando..." : "Analizar"}
                </Button>
              </div>
            )}
            <Button type="button" variant="secondary" onClick={() => setDetail(null)}>
              Cerrar
            </Button>
            {canCreateTask && detail && !detail.Tar_Cod && detail.Inc_Estado !== "Ignorada" && detail.Inc_Estado !== "Resuelta" && (
              <Button
                type="button"
                onClick={() => {
                  setDetail(null);
                  openTask(detail);
                }}
              >
                Generar tarea
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!resolveOpen}
        onOpenChange={(o) => {
          if (!o && !resolving) {
            setResolveOpen(null);
            setSolucionText("");
            setSolucionError("");
          }
        }}
      >
        <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Incidencia resuelta</DialogTitle>
            <DialogDescription>
              {resolveOpen?.Inc_Proyecto_Label || "EXA"} · se genero una posible solucion con IA para
              guiar el cierre.
            </DialogDescription>
          </DialogHeader>
          {resolving ? (
            <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Analizando el error con IA...
            </div>
          ) : (
            <div className="space-y-3">
              {resolveOpen && (
                <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs">
                  <Badge variant={proyectoTone(resolveOpen.Inc_Proyecto)} className="mb-2">
                    {resolveOpen.Inc_Proyecto_Label || "Sin proyecto"}
                  </Badge>
                  <p className="font-semibold text-foreground">{resolveOpen.Inc_Titulo}</p>
                </div>
              )}
              {solucionError && <Alert variant="destructive">{solucionError}</Alert>}
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3">
                <p className="mb-1 text-xs font-semibold text-emerald-900">Posible solucion</p>
                <pre className="max-h-[45vh] overflow-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-emerald-950">
                  {solucionText || "Sin texto generado."}
                </pre>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={resolving}
              onClick={() => {
                setResolveOpen(null);
                setSolucionText("");
                setSolucionError("");
              }}
            >
              Cerrar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
