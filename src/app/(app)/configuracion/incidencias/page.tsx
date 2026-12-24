"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  ExternalLink,
  EyeOff,
  FileWarning,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  UserPlus,
  WrapText,
  Wrench,
  X,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
  claude: "Solicitud a Claude",
  claude_mr: "Merge Request creado por Claude",
  claude_error: "Error de Claude",
  antigravity: "Solicitud a Antigravity (Gemini)",
  antigravity_mr: "Merge Request creado por Antigravity (Gemini)",
  antigravity_error: "Error de Antigravity (Gemini)",
  mr: "MR registrado manualmente",
  despliegue: "Despliegue registrado manualmente",
};

function etiquetaEvento(evento: IncidenciaEvento) {
  if (evento.Eve_Tipo === "analisis_ia" && /codex/i.test(evento.Eve_Referencia || "")) return "Análisis con ChatGPT (Codex)";
  if (evento.Eve_Tipo === "analisis_ia" && /claude/i.test(evento.Eve_Referencia || "")) return "Análisis con Claude";
  if (evento.Eve_Tipo === "analisis_ia" && /antigravity/i.test(evento.Eve_Referencia || "")) return "Análisis con Antigravity (Gemini)";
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
  if (proyecto === "despacho") return "warning" as const;
  if (proyecto === "gestion") return "success" as const;
  if (proyecto === "ati") return "info" as const;
  return "muted" as const;
}

type ProyectoOpcion = { id: string; label: string };
// Respaldo hasta que responda el servidor, que decide qué proyectos están activos.
const PROYECTOS_POR_DEFECTO: ProyectoOpcion[] = [
  { id: "relavera", label: "EXA Relavera" },
  { id: "erp", label: "ERP Exa Contable" },
  { id: "despacho", label: "Despacho EXA" },
  { id: "gestion", label: "Gestión EXA" },
  { id: "ati", label: "ATI EXA" },
];

const NOMBRE_AGENTE_UI: Record<string, string> = {
  codex: "ChatGPT (Codex)", claude: "Claude", antigravity: "Antigravity (Gemini)",
};

function etiquetaEnlacePropuesta(url: string) {
  return url.startsWith("https://gitlab.com/") ? "Abrir Merge Request en GitLab" : "Abrir propuesta en Cursor";
}

type DetalleTab = "resumen" | "log" | "ia" | "historial";

function useCopiar() {
  const [copiado, setCopiado] = useState(false);
  const copiar = async (texto: string) => {
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 1500);
    } catch { /* El navegador puede bloquear el portapapeles. */ }
  };
  return { copiado, copiar };
}

/** Visor de log: nunca ensancha el diálogo; permite ajustar líneas o desplazar en horizontal. */
function LogViewer({ texto, className, compacto }: { texto: string; className?: string; compacto?: boolean }) {
  const [ajustar, setAjustar] = useState(true);
  const { copiado, copiar } = useCopiar();
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-border bg-[#141413]">
      {!compacto && (
        <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-[#a8a8a0]">
            {texto.split(/\r?\n/).length} líneas
          </span>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setAjustar((v) => !v)} aria-pressed={ajustar}
              title={ajustar ? "Desactivar ajuste de línea" : "Ajustar líneas al ancho"}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-xs text-[#e8e8e4] hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40">
              <WrapText className="size-3.5" /><span className="hidden sm:inline">{ajustar ? "Ajustado" : "Sin ajuste"}</span>
            </button>
            <button type="button" onClick={() => void copiar(texto)} title="Copiar log"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-xs text-[#e8e8e4] hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40">
              {copiado ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}<span className="hidden sm:inline">{copiado ? "Copiado" : "Copiar"}</span>
            </button>
          </div>
        </div>
      )}
      <pre className={cn(
        "max-w-full overflow-auto p-3 font-mono text-[11px] leading-relaxed text-[#e8e8e4] sm:p-4 sm:text-xs",
        ajustar ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre",
        className,
      )}>
        {texto}
      </pre>
    </div>
  );
}

const tonosIA = {
  blue: "border-blue-200 bg-blue-50/60 text-blue-950 [&_p]:text-blue-900",
  violet: "border-violet-200 bg-violet-50/60 text-violet-950 [&_p]:text-violet-900",
  emerald: "border-emerald-200 bg-emerald-50/60 text-emerald-950 [&_p]:text-emerald-900",
} as const;

function TextoIA({ titulo, texto, tono }: { titulo: string; texto: string; tono: keyof typeof tonosIA }) {
  const { copiado, copiar } = useCopiar();
  return (
    <div className={cn("min-w-0 rounded-lg border p-3", tonosIA[tono])}>
      <div className="mb-1.5 flex items-start justify-between gap-2">
        <p className="min-w-0 text-xs font-semibold">{titulo}</p>
        <button type="button" onClick={() => void copiar(texto)} title="Copiar texto"
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md opacity-70 hover:bg-black/5 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {copiado ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          <span className="sr-only">Copiar</span>
        </button>
      </div>
      <pre className="max-h-[45vh] overflow-auto whitespace-pre-wrap font-sans text-xs leading-relaxed [overflow-wrap:anywhere]">{texto}</pre>
    </div>
  );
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
  const [proyectos, setProyectos] = useState<ProyectoOpcion[]>(PROYECTOS_POR_DEFECTO);
  const [logConfigured, setLogConfigured] = useState(true);
  const [reinicioOpen, setReinicioOpen] = useState(false);
  const [proyectoReinicio, setProyectoReinicio] = useState("");
  const [reiniciando, setReiniciando] = useState(false);
  const [reinicioError, setReinicioError] = useState("");
  const [reinicioOk, setReinicioOk] = useState("");
  const peticionBandeja = useRef(0);
  const seccionPropuesta = useRef<HTMLElement>(null);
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
  const [iaAnalisis, setIaAnalisis] = useState<"auto" | "gemini" | "codex" | "claude" | "antigravity">("auto");
  const [iaPropuesta, setIaPropuesta] = useState<"auto" | "cursor" | "codex" | "claude" | "antigravity" | "gemini">("auto");
  const [propuestaGemini, setPropuestaGemini] = useState<string | null>(null);
  const [detalleTab, setDetalleTab] = useState<DetalleTab>("resumen");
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
    setDetalleTab("resumen");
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
            const quien: Record<string, string> = {
              codex_error: "ChatGPT (Codex)", claude_error: "Claude", antigravity_error: "Antigravity (Gemini)", cursor_error: "Cursor",
            };
            if (!url && ultimo && quien[ultimo.Eve_Tipo]) {
              setCursorError(`${quien[ultimo.Eve_Tipo]} no pudo crear la propuesta: ${ultimo.Eve_Detalle || "motivo desconocido"}`);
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
      if (Array.isArray(j.proyectos) && j.proyectos.length) setProyectos(j.proyectos);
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

  const hayFiltros = filtroEstado !== "todos" || filtroNivel !== "todos" || filtroProyecto !== "todos" ||
    Boolean(fechaDesde || fechaHasta || q.trim());
  const limpiarFiltros = () => {
    setFiltroEstado("todos"); setFiltroNivel("todos"); setFiltroProyecto("todos");
    setFechaDesde(""); setFechaHasta(""); setQ("");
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
        <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-5">
          {([
            { label: "Total", value: kpis?.total, tone: "text-sky-700", activo: filtroEstado === "todos" && filtroNivel === "todos",
              aplicar: () => { setFiltroEstado("todos"); setFiltroNivel("todos"); } },
            { label: "Nuevas", value: kpis?.nuevas, tone: "text-amber-700", activo: filtroEstado === "Nueva",
              aplicar: () => setFiltroEstado(filtroEstado === "Nueva" ? "todos" : "Nueva") },
            { label: "Fatales", value: kpis?.fatales, tone: "text-brand-red", activo: filtroNivel === "Fatal",
              aplicar: () => setFiltroNivel(filtroNivel === "Fatal" ? "todos" : "Fatal") },
            { label: "Con tarea", value: kpis?.conTarea, tone: "text-primary", activo: filtroEstado === "Tarea creada",
              aplicar: () => setFiltroEstado(filtroEstado === "Tarea creada" ? "todos" : "Tarea creada") },
            { label: "Cerradas", value: kpis?.ignoradas, tone: "text-emerald-700", activo: filtroEstado === "Resuelta",
              aplicar: () => setFiltroEstado(filtroEstado === "Resuelta" ? "todos" : "Resuelta"), titulo: "Resueltas e ignoradas. Al pulsar filtra las resueltas." },
          ] as const).map((k) => (
            <button
              key={k.label}
              type="button"
              onClick={k.aplicar}
              aria-pressed={k.activo}
              title={"titulo" in k ? k.titulo : `Filtrar: ${k.label}`}
              className={cn(
                "min-w-0 rounded-xl border bg-card p-3 text-left shadow-sm transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                k.activo ? "border-primary/60 ring-1 ring-primary/30" : "border-border/80",
                k.label === "Cerradas" && "col-span-2 sm:col-span-1",
              )}
            >
              <div className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">{k.label}</div>
              <div className={cn("mt-1 text-2xl font-bold tabular-nums", k.tone)}>{k.value ?? "—"}</div>
            </button>
          ))}
        </div>

        {!logConfigured && (
          <div className="mb-4">
            <Alert variant="destructive">
              No se encontro el log de errores EXA. Configura{" "}
              <code className="rounded bg-black/10 px-1">EXA_ERROR_LOG</code> en{" "}
              <code className="rounded bg-black/10 px-1">.env</code> a las carpetas
              sincronizadas de Relavera y el ERP (o un{" "}
              <code className="rounded bg-black/10 px-1">exa-*.log</code>).
              {logFiles[0] ? ` Probado: ${logFiles[0].path}` : ""}
            </Alert>
          </div>
        )}

        {logConfigured && (
          <details className="group mb-4 text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none list-none py-1 hover:text-foreground [&::-webkit-details-marker]:hidden">
              Se agrupan errores repetidos de {logFiles.filter((f) => f.exists).length || 1} log(s) y puedes generar tareas asignables.{" "}
              <span className="underline underline-offset-2 group-open:hidden">Ver orígenes</span>
            </summary>
            <ul className="mt-1 space-y-0.5 pl-3">
              {(logFiles.filter((f) => f.exists).map((f) => f.path).length ? logFiles.filter((f) => f.exists).map((f) => f.path) : ["log EXA"])
                .map((ruta) => <li key={ruta} className="break-all font-mono text-[11px]">{ruta}</li>)}
            </ul>
          </details>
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
            {proyectos.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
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
          {hayFiltros && (
            <Button type="button" variant="ghost" className="h-9" onClick={limpiarFiltros}>
              <X className="size-4" />
              Limpiar filtros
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
            <p className="text-sm font-semibold text-brand-gray-900">
              {hayFiltros ? "Ninguna incidencia coincide con los filtros" : "Sin incidencias detectadas"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {hayFiltros
                ? "Prueba con otro estado, nivel o rango de fechas."
                : "Cuando EXA registre errores en el log, aparecerán aquí para evaluarlos y convertirlos en tareas."}
            </p>
            {hayFiltros && (
              <Button type="button" variant="outline" size="sm" className="mt-4" onClick={limpiarFiltros}>Limpiar filtros</Button>
            )}
          </div>
        ) : (
          <div className="w-full min-w-0">
            {displayMode === "grid" ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {pager.slice.map((inc) => (
                  <article
                    key={inc.Inc_Fingerprint}
                    className={cn(
                      "flex min-w-0 flex-col rounded-xl border bg-card p-4 shadow-sm transition-colors hover:border-primary/40",
                      inc.Inc_Nivel === "Fatal"
                        ? "border-brand-red/30 bg-brand-red-subtle/30"
                        : inc.Inc_Estado === "Nueva"
                          ? "border-amber-200 bg-amber-50/30"
                          : "border-border/80"
                    )}
                  >
                    <div className="mb-2 flex flex-wrap items-center gap-1.5">
                      <Badge variant={nivelTone(inc.Inc_Nivel)}>
                        <AlertTriangle className="mr-1 size-3" />
                        {inc.Inc_Nivel}
                      </Badge>
                      <Badge variant={estadoTone(inc.Inc_Estado)}>{inc.Inc_Estado}</Badge>
                      <Badge variant={proyectoTone(inc.Inc_Proyecto)}>{inc.Inc_Proyecto_Label || "Sin proyecto"}</Badge>
                      <span className="ml-auto text-xs font-semibold tabular-nums text-muted-foreground" title="Ocurrencias">×{inc.Inc_Ocurrencias}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDetail(inc)}
                      className="rounded text-left text-sm font-bold text-brand-gray-900 line-clamp-2 break-words hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {inc.Inc_Titulo}
                    </button>
                    {(inc.Inc_Archivo || inc.Inc_Fuente) && (
                      <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground"
                        title={[inc.Inc_Archivo ? `${inc.Inc_Archivo}${inc.Inc_Linea != null ? `:${inc.Inc_Linea}` : ""}` : "", inc.Inc_Fuente || ""].filter(Boolean).join(" · ")}>
                        {inc.Inc_Archivo
                          ? `${inc.Inc_Archivo}${inc.Inc_Linea != null ? `:${inc.Inc_Linea}` : ""}`
                          : null}
                        {inc.Inc_Fuente ? ` · ${inc.Inc_Fuente}` : null}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                      {inc.Inc_Cod != null && <span className="font-mono">#{inc.Inc_Cod}</span>}
                      <span>Última: {fmtWhen(inc.Inc_Ultima_Vez)}</span>
                      <ResumenEmpresas incidencia={inc} className="text-[11px]" />
                      {resumenIps(inc) && <span className="font-mono">{resumenIps(inc)}</span>}
                      {inc.Tar_Cod && <span className="font-semibold text-foreground">Tarea #{inc.Tar_Cod}</span>}
                      {inc.enLog && <span className="font-semibold text-foreground">En log actual</span>}
                    </div>
                    <div className="mt-auto flex flex-wrap gap-2 pt-3">
                      <Button type="button" size="sm" variant="outline" onClick={() => setDetail(inc)}>
                        Ver detalle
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
                        <Button type="button" size="sm" variant="secondary" onClick={() => void setEstado(inc, "En revision")}>
                          Revisar
                        </Button>
                      )}
                      {canManage && (inc.Inc_Estado === "Tarea creada" || inc.Inc_Estado === "En revision") && (
                        <Button type="button" size="sm" variant="secondary" onClick={() => void setEstado(inc, "Resuelta")}>
                          <CheckCircle2 className="size-3.5" />
                          Resuelta
                        </Button>
                      )}
                      {canManage && inc.Inc_Estado !== "Ignorada" && inc.Inc_Estado !== "Resuelta" && (
                        <Button type="button" size="sm" variant="ghost" className="ml-auto" title="Ignorar incidencia" onClick={() => void setEstado(inc, "Ignorada")}>
                          <EyeOff className="size-3.5" />
                          Ignorar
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
                            <button
                              type="button"
                              onClick={() => setDetail(inc)}
                              className="rounded text-left text-sm font-semibold text-brand-gray-900 line-clamp-2 break-words hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {inc.Inc_Titulo}
                            </button>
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
                                title="Ignorar incidencia"
                                aria-label="Ignorar incidencia"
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
              {proyectos.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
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
              Se creará una tarea en el panel con el detalle del error EXA. Opcionalmente asígnala a un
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
                <p className="break-words font-semibold text-foreground line-clamp-3">{taskOpen.Inc_Titulo}</p>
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
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:h-[min(90dvh,960px)] sm:max-w-5xl">
          {detail && (
            <>
              <DialogHeader className="shrink-0 space-y-2 border-b border-border px-4 pb-3 pt-4 sm:px-6 sm:pt-5">
                <div className="flex flex-wrap items-center gap-1.5">
                  {detail.Inc_Cod != null && <span className="font-mono text-xs text-muted-foreground">#{detail.Inc_Cod}</span>}
                  <Badge variant={proyectoTone(detail.Inc_Proyecto)}>{detail.Inc_Proyecto_Label || "Sin proyecto"}</Badge>
                  <Badge variant={nivelTone(detail.Inc_Nivel)}>{detail.Inc_Nivel}</Badge>
                  <Badge variant={estadoTone(detail.Inc_Estado)}>{detail.Inc_Estado}</Badge>
                  <span className="text-xs tabular-nums text-muted-foreground">×{detail.Inc_Ocurrencias}</span>
                </div>
                <DialogTitle className="line-clamp-3 break-words text-base leading-snug sm:text-lg">{detail.Inc_Titulo}</DialogTitle>
                <DialogDescription className="break-all font-mono text-xs">
                  {detail.Inc_Archivo
                    ? `${detail.Inc_Archivo}${detail.Inc_Linea != null ? `:${detail.Inc_Linea}` : ""}`
                    : "Archivo no identificado en el log"}
                </DialogDescription>
              </DialogHeader>

              <Tabs value={detalleTab} onValueChange={(v) => setDetalleTab(v as DetalleTab)} className="flex min-h-0 flex-1 flex-col">
                <div className="shrink-0 px-4 pt-3 sm:px-6">
                  <TabsList className="sm:justify-start">
                    <TabsTrigger value="resumen">Resumen</TabsTrigger>
                    <TabsTrigger value="log">Log</TabsTrigger>
                    <TabsTrigger value="ia">
                      IA
                      {(analisis || propuestaGemini || (detail.Inc_Cursor_Url && detail.Inc_Cursor_Url !== "pending")) && (
                        <span className="ml-1.5 size-1.5 rounded-full bg-primary" aria-label="con resultados" />
                      )}
                    </TabsTrigger>
                    <TabsTrigger value="historial">
                      Historial{eventos.length > 0 && <span className="ml-1 tabular-nums text-muted-foreground">({eventos.length})</span>}
                    </TabsTrigger>
                  </TabsList>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5 sm:px-6">
                  <TabsContent value="resumen" className="mt-4 space-y-4">
                    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      {[
                        { k: "Primera vez", v: fmtWhen(detail.Inc_Primera_Vez) },
                        { k: "Última vez", v: fmtWhen(detail.Inc_Ultima_Vez) },
                        { k: "Ocurrencias", v: String(detail.Inc_Ocurrencias) },
                        { k: "Tarea", v: detail.Tar_Cod ? `#${detail.Tar_Cod}` : "Sin tarea" },
                      ].map(({ k, v }) => (
                        <div key={k} className="min-w-0 rounded-lg border border-border bg-muted/30 px-3 py-2">
                          <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{k}</dt>
                          <dd className="mt-0.5 truncate text-sm font-semibold tabular-nums" title={v}>{v}</dd>
                        </div>
                      ))}
                    </dl>
                    {detail.Inc_Fuente && (
                      <p className="break-all text-xs text-muted-foreground">Fuente: <span className="font-mono">{detail.Inc_Fuente}</span></p>
                    )}

                    <section className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold">Extracto del log</h3>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setDetalleTab("log")}>Ver log completo</Button>
                      </div>
                      <LogViewer texto={detail.Inc_Mensaje || detail.Inc_Titulo} className="max-h-48" compacto />
                    </section>

                    {detail.Inc_Solucion && (
                      <TextoIA titulo="Posible solución (IA)" texto={detail.Inc_Solucion} tono="emerald" />
                    )}

                    {detail.empresasAfectadas.length > 0 && (
                      <section className="space-y-2 rounded-lg border border-border p-3">
                        <div>
                          <h3 className="text-sm font-semibold">Empresas afectadas</h3>
                          <p className="text-xs text-muted-foreground">Registros con empresa en el log disponible</p>
                        </div>
                        <ul className="divide-y divide-border text-sm">
                          {detail.empresasAfectadas.map(({ base, codigo, nombre, registros }) => (
                            <li key={`${base}:${codigo}`} className="flex items-start justify-between gap-3 py-1.5">
                              <span className="min-w-0 break-words">{etiquetaEmpresa(codigo, nombre)} <span className="text-xs text-muted-foreground">({base})</span></span>
                              <span className="shrink-0 tabular-nums text-muted-foreground">{registros}</span>
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}

                    {(detail.ips?.length ?? 0) > 0 && (
                      <section className="space-y-2 rounded-lg border border-border p-3">
                        <div>
                          <h3 className="text-sm font-semibold">IPs y empresa</h3>
                          <p className="text-xs text-muted-foreground">
                            Confirmada: empresa de la sesión del ERP o IP usada por una sola empresa. Probable: IP compartida con
                            una sola empresa cerca de la hora del error. IP compartida: se muestran las empresas candidatas.
                          </p>
                        </div>
                        <ul className="divide-y divide-border text-sm">
                          {detail.ips.map((u) => {
                            const et = etiquetaConfianza(u.confianza);
                            return (
                              <li key={u.ip} className="flex items-start justify-between gap-3 py-1.5">
                                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                                  <span className="font-mono text-xs">{u.ip}</span>
                                  <Badge variant={et.tone} className="text-[10px]">{et.texto}</Badge>
                                  {u.codigo != null ? (
                                    <span className="break-words">
                                      {etiquetaEmpresa(u.codigo, u.nombre)}
                                      {u.base && <span className="text-xs text-muted-foreground"> ({u.base})</span>}
                                    </span>
                                  ) : u.candidatas.length > 0 ? (
                                    <span className="break-words text-xs">
                                      Candidatas: {u.candidatas.map((c) => etiquetaEmpresa(c.codigo, c.nombre)).join(", ")}
                                    </span>
                                  ) : null}
                                </span>
                                <span className="shrink-0 tabular-nums text-muted-foreground" title={u.motivo}>{u.registros}</span>
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    )}
                  </TabsContent>

                  <TabsContent value="log" className="mt-4">
                    <LogViewer texto={detail.Inc_Mensaje || detail.Inc_Titulo} className="max-h-[calc(100dvh-20rem)] sm:max-h-[calc(min(90dvh,960px)-17rem)]" />
                  </TabsContent>

                  <TabsContent value="ia" className="mt-4 space-y-4">
                    {!canManage && <p className="text-sm text-muted-foreground">Tu rol puede ver los resultados, pero no solicitar análisis ni correcciones.</p>}

                    {canManage && detail.Inc_Cod && (
                      <section className="space-y-3 rounded-xl border border-border p-3 sm:p-4">
                        <div>
                          <h3 className="text-sm font-semibold">Analizar el error</h3>
                          <p className="text-xs text-muted-foreground">
                            Explica la causa probable y cómo verificarla. No modifica código.
                            Automático prueba Gemini, luego ChatGPT, Claude y Antigravity si están activos en el servidor.
                          </p>
                        </div>
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                          <div className="min-w-0 space-y-1 sm:w-56">
                            <Label htmlFor="ia-analisis" className="text-xs">IA</Label>
                            <Select
                              id="ia-analisis"
                              value={iaAnalisis}
                              disabled={analizando}
                              onChange={(e) => { setIaAnalisis(e.target.value as typeof iaAnalisis); setAnalisisError(""); }}
                            >
                              <option value="auto">Automático</option>
                              <option value="gemini">Gemini</option>
                              <option value="codex">ChatGPT (Codex)</option>
                              <option value="claude">Claude</option>
                              <option value="antigravity">Antigravity (Gemini)</option>
                            </Select>
                          </div>
                          <Button type="button" disabled={analizando} onClick={() => void analizar(detail)} className="sm:w-auto">
                            {analizando ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                            {analizando ? "Analizando…" : "Analizar"}
                          </Button>
                        </div>
                        {analizando && <p role="status" className="text-xs text-muted-foreground">Puede tardar hasta dos minutos.</p>}
                        {analisisError && <Alert variant="destructive">{analisisError}</Alert>}
                        {analisis && (
                          <TextoIA
                            titulo={analisis.proveedor === "gemini"
                              ? "Análisis de Gemini"
                              : `Análisis de ${NOMBRE_AGENTE_UI[analisis.proveedor] ?? "ChatGPT (Codex)"}${analisis.respaldo ? ", respaldo de Gemini" : ""}`}
                            texto={analisis.texto}
                            tono="blue"
                          />
                        )}
                        {analisis && canCreateTask && detail.Inc_Proyecto && !detail.Inc_Cursor_Url && (
                          <div className="flex flex-col gap-2 rounded-lg bg-muted/40 p-2 sm:flex-row sm:items-center sm:justify-between">
                            <p className="text-xs text-muted-foreground">
                              La propuesta usará este análisis como guía y quedará en un Merge Request para revisión. Nada se aplica en producción sin aprobación.
                            </p>
                            <Button
                              type="button"
                              size="sm"
                              className="shrink-0"
                              onClick={() => {
                                // Misma IA que analizó, si también sabe editar el repositorio.
                                if (analisis.proveedor === "claude" || analisis.proveedor === "codex" || analisis.proveedor === "antigravity") {
                                  setIaPropuesta(analisis.proveedor);
                                }
                                setCursorError("");
                                setCursorConfirm(true);
                                seccionPropuesta.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                              }}
                            >
                              Proponer corrección con este análisis
                              <ArrowRight className="size-4" />
                            </Button>
                          </div>
                        )}
                      </section>
                    )}

                    {canCreateTask && detail.Inc_Cod && (
                      <section ref={seccionPropuesta} className="scroll-mt-4 space-y-3 rounded-xl border border-border p-3 sm:p-4">
                        <div>
                          <h3 className="text-sm font-semibold">Proponer corrección</h3>
                          <p className="text-xs text-muted-foreground">
                            Cursor, ChatGPT, Claude y Antigravity crean una rama para revisión humana. Gemini solo sugiere el cambio en texto.
                            Si ya analizaste la incidencia, el análisis se envía como guía.
                            La aplicación nunca fusiona ni despliega la propuesta.
                          </p>
                        </div>
                        {!detail.Inc_Proyecto ? (
                          <p className="text-sm text-muted-foreground">Asigna un proyecto a la incidencia para solicitar una corrección.</p>
                        ) : detail.Inc_Cursor_Url === "pending" ? (
                          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Propuesta en curso…</p>
                        ) : detail.Inc_Cursor_Url ? (
                          <a href={detail.Inc_Cursor_Url} target="_blank" rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 break-all text-sm font-semibold text-blue-700 underline">
                            <ExternalLink className="size-4 shrink-0" />
                            {etiquetaEnlacePropuesta(detail.Inc_Cursor_Url)}
                          </a>
                        ) : (
                          <>
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                              <div className="min-w-0 space-y-1 sm:w-56">
                                <Label htmlFor="ia-propuesta" className="text-xs">IA</Label>
                                <Select
                                  id="ia-propuesta"
                                  value={iaPropuesta}
                                  disabled={cursorLoading}
                                  onChange={(e) => { setIaPropuesta(e.target.value as typeof iaPropuesta); setCursorConfirm(false); setCursorError(""); }}
                                >
                                  <option value="auto">Automático (Cursor → ChatGPT)</option>
                                  <option value="cursor">Cursor</option>
                                  <option value="codex">ChatGPT (Codex)</option>
                                  <option value="claude">Claude</option>
                                  <option value="antigravity">Antigravity (Gemini)</option>
                                  <option value="gemini">Gemini (solo texto)</option>
                                </Select>
                              </div>
                              <Button
                                type="button"
                                variant={cursorConfirm ? "default" : "outline"}
                                disabled={cursorLoading}
                                onClick={() => cursorConfirm || iaPropuesta === "gemini" ? void solicitarCursor(detail) : setCursorConfirm(true)}
                              >
                                {cursorLoading ? <Loader2 className="size-4 animate-spin" /> : <Wrench className="size-4" />}
                                {cursorLoading
                                  ? (iaPropuesta === "gemini" ? "Generando…" : "Iniciando propuesta…")
                                  : cursorConfirm ? "Autorizar propuesta" : "Proponer corrección"}
                              </Button>
                              {cursorConfirm && !cursorLoading && (
                                <Button type="button" variant="ghost" onClick={() => setCursorConfirm(false)}>Cancelar</Button>
                              )}
                            </div>
                            {cursorConfirm && (
                              <p className="rounded-lg bg-muted/50 p-2 text-xs text-muted-foreground">
                                {iaPropuesta === "cursor"
                                  ? "Cursor abrirá un agente que propone la corrección en una rama nueva."
                                  : iaPropuesta === "codex" || iaPropuesta === "claude" || iaPropuesta === "antigravity"
                                    ? `${NOMBRE_AGENTE_UI[iaPropuesta]} creará una rama y un Merge Request en GitLab.`
                                    : `Se intentará con Cursor. Si no está disponible, ChatGPT (Codex) creará una rama y un Merge Request en GitLab.`}
                                {" "}Pulsa «Autorizar propuesta» para continuar.
                              </p>
                            )}
                          </>
                        )}
                        {cursorError && <Alert variant="destructive">{cursorError}</Alert>}
                        {propuestaGemini && (
                          <TextoIA titulo="Corrección sugerida por Gemini · aplícala a mano y revísala antes de desplegar" texto={propuestaGemini} tono="violet" />
                        )}
                      </section>
                    )}
                  </TabsContent>

                  <TabsContent value="historial" className="mt-4 space-y-4">
                    {eventos.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                        Aún no hay acciones registradas. Los análisis, propuestas y despliegues aparecerán aquí.
                      </p>
                    ) : (
                      <ol className="relative space-y-3 border-l border-border pl-4">
                        {eventos.map((evento) => (
                          <li key={evento.Eve_Cod} className="relative min-w-0">
                            <span className={cn("absolute -left-[21px] top-1.5 size-2.5 rounded-full border-2 border-background",
                              /error/.test(evento.Eve_Tipo) ? "bg-brand-red" : "bg-primary")} />
                            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs">
                              <span className="font-semibold">{etiquetaEvento(evento)}</span>
                              <time className="text-muted-foreground">{fmtWhen(evento.Eve_Fecha)}</time>
                            </div>
                            {evento.Eve_Detalle && (
                              <pre className="mt-1.5 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/40 p-2.5 font-sans text-xs leading-relaxed [overflow-wrap:anywhere]">{evento.Eve_Detalle}</pre>
                            )}
                            {evento.Eve_Referencia?.startsWith("https://") && (
                              <a href={evento.Eve_Referencia} target="_blank" rel="noopener noreferrer" className="mt-1.5 inline-flex items-center gap-1 break-all text-xs text-blue-700 underline">
                                <ExternalLink className="size-3 shrink-0" />Abrir referencia
                              </a>
                            )}
                          </li>
                        ))}
                      </ol>
                    )}
                    {canCreateTask && (
                      <section className="space-y-2 rounded-xl border border-border p-3">
                        <h3 className="text-sm font-semibold">Registrar hito</h3>
                        <p className="text-xs text-muted-foreground">Registra el MR o el despliegue cuando tengas una referencia verificable.</p>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <Select aria-label="Tipo de hito" value={hitoTipo} onChange={(e) => setHitoTipo(e.target.value as "mr" | "despliegue")} wrapperClassName="w-full sm:w-[190px]">
                            <option value="mr">MR creado</option><option value="despliegue">Despliegue realizado</option>
                          </Select>
                          <Input aria-label="Referencia del hito" value={hitoReferencia} onChange={(e) => setHitoReferencia(e.target.value)} placeholder="URL del MR o referencia del despliegue" className="min-w-0 flex-1" maxLength={500} />
                          <Button type="button" variant="outline" disabled={hitoSaving || !hitoReferencia.trim()} onClick={() => void guardarHito()}>
                            {hitoSaving && <Loader2 className="size-4 animate-spin" />}Registrar
                          </Button>
                        </div>
                      </section>
                    )}
                    {hitoError && <Alert variant="destructive">{hitoError}</Alert>}
                  </TabsContent>
                </div>
              </Tabs>

              <DialogFooter className="shrink-0 border-t border-border bg-background px-4 py-3 sm:px-6">
                <Button type="button" variant="secondary" onClick={() => setDetail(null)}>Cerrar</Button>
                {canCreateTask && !detail.Tar_Cod && detail.Inc_Estado !== "Ignorada" && detail.Inc_Estado !== "Resuelta" && (
                  <Button type="button" onClick={() => { setDetail(null); openTask(detail); }}>
                    <ClipboardList className="size-4" />Generar tarea
                  </Button>
                )}
              </DialogFooter>
            </>
          )}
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
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Incidencia resuelta</DialogTitle>
            <DialogDescription>
              {resolveOpen?.Inc_Proyecto_Label || "EXA"} · se generó una posible solución con IA para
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
                  <p className="break-words font-semibold text-foreground">{resolveOpen.Inc_Titulo}</p>
                </div>
              )}
              {solucionError && <Alert variant="destructive">{solucionError}</Alert>}
              <TextoIA titulo="Posible solución" texto={solucionText || "Sin texto generado."} tono="emerald" />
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
