"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Building2,
  ImagePlus,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  UserPlus,
  Wrench,
  X,
} from "lucide-react";
import Topbar from "@/components/layout/Topbar";
import { PaginationBar, FilterBar, ViewModeToggle, useResponsiveListView, type ListViewMode } from "@/components/list-controls";
import {
  DateRangeFilter,
  TICKET_FECHA_PRESETS,
  detectTicketFechaPreset,
  rangoTicketsPreset,
  type DateRangeValue,
} from "@/components/date-range-filter";
import { PrioridadBadge } from "@/components/status-badges";
import { useAuth } from "@/contexts/AuthContext";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { roleLabel } from "@/lib/auth/users";
import { useNotifications } from "@/contexts/NotificationsContext";
import { usePagination } from "@/hooks/use-pagination";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { KanbanBoard, type KanbanEstado } from "@/components/dashboard/kanban-board";
import type { Tarea } from "@/components/dashboard/types";
import { TicketDetalleDialog } from "@/components/tareas/ticket-detalle-dialog";
import { AvanceDialog } from "@/components/tareas/avance-dialog";
import { ticketAsTarea, type Ticket } from "@/lib/ticket-view";
import { puedeAutoasignarAlCerrar } from "@/lib/ticket-assign";
import { fmtFechaHoraZona } from "@/lib/timezone";
import { RichTextEditor } from "@/components/ui/rich-text-editor";
import { plainTextFromHtml } from "@/components/ui/rich-text";
import { cn } from "@/lib/utils";
import { DETAIL_LINK_EVENT, clearDetailLink, detailIdFromSearch } from "@/lib/detail-link";
import { TAR_PRIORIDADES, normalizePrioridad } from "@/lib/domain-constants";
import { PLAZOS_TAREA, ayudaPlazo, type PlazoTarea } from "@/lib/plazo";
import {
  EVIDENCIA_ACCEPT,
  EVIDENCIA_HELP,
  EVIDENCIA_MAX_BYTES,
  evidenciaLabel,
  isAllowedEvidenciaFile,
} from "@/lib/evidencia-files";

type Asignable = {
  Per_Cod: number;
  Usu_Cod: number | null;
  Nombre: string;
  Cedula?: string;
  Rol?: string;
};

type EmpresaOpt = {
  Emp_Cod: number;
  Emp_Nom: string;
};
type ModuloOpt = { id: number; nombre: string };

type Kpis = {
  total: number;
  nuevos: number;
  asignados: number;
  proceso: number;
  cerrados: number;
  sin_asignar?: number;
  resueltos?: number;
};

type Bandeja = "todos" | "sin_asignar" | "asignados" | "resueltos";

const BANDEJAS: Array<{ id: Bandeja; label: string }> = [
  { id: "todos", label: "Todos" },
  { id: "sin_asignar", label: "Sin asignar" },
  { id: "asignados", label: "Asignados" },
  { id: "resueltos", label: "Resueltos" },
];

const MAX_FOTOS = 5;

function estadoTone(estado: string) {
  if (estado === "Nuevo") return "warning" as const;
  if (estado === "Asignado") return "secondary" as const;
  if (estado === "En Proceso") return "info" as const;
  if (estado === "Cerrado") return "success" as const;
  return "muted" as const;
}

function origenLabel(db?: string | null) {
  const id = String(db || "");
  if (id === "servicios") return "Servicios";
  if (id === "relavera" || id.startsWith("relavera")) return "Relavera";
  return "EXA";
}

function origenEsRelavera(db?: string | null) {
  const id = String(db || "");
  return id === "relavera" || id.startsWith("relavera");
}

function usuDeTicket(t: Ticket) {
  const ids = new Set<number>();
  if (t.Asignado_Usu_Cod && t.Asignado_Usu_Cod > 0) ids.add(t.Asignado_Usu_Cod);
  for (const a of t.Asignados || []) {
    if (a.Usu_Cod > 0) ids.add(a.Usu_Cod);
  }
  return [...ids];
}

function normNombre(nombre: string) {
  return nombre
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

type OpcionDev = {
  id: string;
  nombre: string;
  usuCods: number[];
};

function fmtWhen(v: string) {
  if (!v) return "—";
  const formatted = fmtFechaHoraZona(v, {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return formatted === "—" ? "—" : formatted;
}

export default function TicketsPage({ mode = "all" }: { mode?: "all" | "mine" }) {
  const { db, user, loading: authLoading } = useAuth();
  // mode="mine" = /mis-tickets. /tickets muestra la bandeja completa (como encargado).
  const isMine = mode === "mine";
  const puedeAsignar = hasRolePermission(user, "tickets.asignar");
  // El desarrollador puede asignarse tickets, pero solo a si mismo.
  const soloAsignarme = user?.role === "developer";
  const puedeCrear = hasRolePermission(user, "tickets.crear");
  const puedeAvanzar = hasRolePermission(user, "tickets.avance");
  const puedeCerrarSinAsignar = puedeAutoasignarAlCerrar(user);
  const puedeReabrir = hasRolePermission(user, "tickets.reabrir");
  // Convertir ticket → tarea: depende del permiso del rol.
  const puedeConvertir = hasRolePermission(user, "tickets.convertir");
  const { lastTaskEventAt } = useNotifications();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [asignables, setAsignables] = useState<Asignable[]>([]);
  const [empresas, setEmpresas] = useState<EmpresaOpt[]>([]);
  const [empQuery, setEmpQuery] = useState("");
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [bandeja, setBandeja] = useState<Bandeja>("todos");
  const [rango, setRango] = useState<DateRangeValue>(() => rangoTicketsPreset("hoy"));
  const [todasLasFechas, setTodasLasFechas] = useState(false);
  type SortKey =
    | "Tic_Cod"
    | "Tic_Titulo"
    | "Tic_Estado"
    | "Tic_Prioridad"
    | "Emp_Nom"
    | "Contacto"
    | "Asignado_Nombre"
    | "Tic_Fecha_Llegada";
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({
    key: "Tic_Fecha_Llegada",
    dir: "desc",
  });
  const [vistaLista, setVistaLista] = useState(false);
  const [q, setQ] = useState("");
  const [filtroDev, setFiltroDev] = useState("");
  const [viewMode, setViewMode] = useState<ListViewMode>("lista");
  const displayMode = useResponsiveListView(viewMode);
  const [avanceTarea, setAvanceTarea] = useState<Tarea | null>(null);
  const [detalleCod, setDetalleCod] = useState<number | null>(null);
  const [detalleDb, setDetalleDb] = useState<string | null>(null);
  const [linkedTicket, setLinkedTicket] = useState<Ticket | null>(null);
  const [linkError, setLinkError] = useState("");
  const [convertOpen, setConvertOpen] = useState<Ticket | null>(null);
  const [convertComplejidad, setConvertComplejidad] = useState("Media");
  const [convertPrioridad, setConvertPrioridad] = useState<string>("Media");
  const [convertPlazo, setConvertPlazo] = useState<"" | PlazoTarea>("");
  const [convertPerCods, setConvertPerCods] = useState<number[]>([]);
  const [convertSaving, setConvertSaving] = useState(false);
  const [convertError, setConvertError] = useState("");
  useEffect(() => {
    let controller: AbortController | null = null;
    // Se ejecuta al montar y cada vez que una notificación cambia ?detalle= sin recargar.
    const openFromUrl = () => {
      const params = new URLSearchParams(window.location.search);
      if (!params.has("detalle")) return;
      setLinkError("");
      const id = detailIdFromSearch(window.location.search);
      const origen = params.get("db");
      if (id === null || !origen) {
        setLinkError("El enlace del ticket no es válido.");
        return;
      }
      controller?.abort();
      const current = new AbortController();
      controller = current;
      fetch(`/api/tickets?item=${id}&db=${encodeURIComponent(origen)}${isMine ? "&mios=1" : ""}`, { signal: current.signal })
        .then(async (res) => {
          const body = await res.json();
          if (!res.ok || !body.success) throw new Error(body.message || "No se pudo abrir el ticket.");
          return body;
        })
        .then((body) => {
          setLinkedTicket(body.ticket);
          setDetalleCod(id);
          setDetalleDb(origen);
        })
        .catch((error) => {
          if (!current.signal.aborted) setLinkError(error instanceof Error ? error.message : "No se pudo abrir el ticket.");
        });
    };
    openFromUrl();
    window.addEventListener(DETAIL_LINK_EVENT, openFromUrl);
    return () => {
      controller?.abort();
      window.removeEventListener(DETAIL_LINK_EVENT, openFromUrl);
    };
  }, [isMine]);
  const opcionesDev = useMemo(() => {
    const byName = new Map<string, { nombre: string; usuCods: Set<number> }>();
    const add = (usu: number | null | undefined, nombre: string | null | undefined) => {
      const id = Number(usu || 0);
      const nom = (nombre || "").trim();
      if (!id || !nom) return;
      const key = normNombre(nom);
      if (!key) return;
      const row = byName.get(key) || { nombre: nom, usuCods: new Set<number>() };
      row.usuCods.add(id);
      byName.set(key, row);
    };
    for (const d of asignables) {
      if (d.Usu_Cod) add(d.Usu_Cod, d.Nombre);
    }
    for (const t of tickets) {
      for (const a of t.Asignados || []) add(a.Usu_Cod, a.Nombre);
      if (!t.Asignados?.length) add(t.Asignado_Usu_Cod, t.Asignado_Nombre);
    }
    const opciones: OpcionDev[] = [...byName.values()].map((row) => {
      const usuCods = [...row.usuCods].sort((a, b) => a - b);
      return { id: usuCods.join(","), nombre: row.nombre, usuCods };
    });
    opciones.sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
    return opciones;
  }, [asignables, tickets]);

  const ticketsVisibles = useMemo(() => {
    if (isMine || !filtroDev) return tickets;
    const ids = new Set(
      filtroDev
        .split(",")
        .map((n) => Number(n))
        .filter((n) => n > 0)
    );
    if (!ids.size) return tickets;
    return tickets.filter((t) => usuDeTicket(t).some((id) => ids.has(id)));
  }, [tickets, filtroDev, isMine]);

  const conteoPorDev = useMemo(() => {
    const map = new Map<string, number>();
    for (const op of opcionesDev) {
      const ids = new Set(op.usuCods);
      let n = 0;
      for (const t of tickets) {
        if (usuDeTicket(t).some((id) => ids.has(id))) n += 1;
      }
      map.set(op.id, n);
    }
    return map;
  }, [opcionesDev, tickets]);

  const prioridadPeso = useCallback((p?: string | null) => {
    const v = String(p || "").toLowerCase();
    if (v === "alta") return 3;
    if (v === "media") return 2;
    if (v === "baja") return 1;
    return 0;
  }, []);

  const ticketsOrdenados = useMemo(() => {
    const arr = [...ticketsVisibles];
    const dir = sort.dir === "asc" ? 1 : -1;
    arr.sort((a, b) => {
      if (sort.key === "Tic_Cod") {
        return (Number(a.Tic_Cod || 0) - Number(b.Tic_Cod || 0)) * dir;
      }
      if (sort.key === "Tic_Fecha_Llegada") {
        const ta = a.Tic_Fecha_Llegada ? new Date(a.Tic_Fecha_Llegada).getTime() : 0;
        const tb = b.Tic_Fecha_Llegada ? new Date(b.Tic_Fecha_Llegada).getTime() : 0;
        return (ta - tb) * dir;
      }
      if (sort.key === "Tic_Prioridad") {
        return (prioridadPeso(a.Tic_Prioridad) - prioridadPeso(b.Tic_Prioridad)) * dir;
      }
      if (sort.key === "Contacto") {
        const va = a.Enviado_Por || a.Creador_Nombre || "";
        const vb = b.Enviado_Por || b.Creador_Nombre || "";
        return va.localeCompare(vb, "es", { sensitivity: "base" }) * dir;
      }
      const va = a[sort.key];
      const vb = b[sort.key];
      const sa = va == null ? "" : String(va);
      const sb = vb == null ? "" : String(vb);
      return sa.localeCompare(sb, "es", { sensitivity: "base" }) * dir;
    });
    return arr;
  }, [ticketsVisibles, sort, prioridadPeso]);

  const pager = usePagination(ticketsOrdenados, {
    resetKey: `${bandeja}|${q}|${rango.desde}|${rango.hasta}|${filtroDev}|${sort.key}|${sort.dir}|${todasLasFechas ? "all" : "range"}`,
  });

  const toggleSort = useCallback((key: SortKey) => {
    setSort((prev) => {
      if (prev.key === key) {
        return { key, dir: prev.dir === "asc" ? "desc" : "asc" };
      }
      return { key, dir: "asc" };
    });
  }, []);

  const sortIcon = useCallback(
    (key: SortKey) => {
      if (sort.key !== key) return <span className="ml-1 text-muted-foreground/60">↕</span>;
      return <span className="ml-1">{sort.dir === "asc" ? "↑" : "↓"}</span>;
    },
    [sort]
  );
  const linkedDetalle = linkedTicket?.Tic_Cod === detalleCod && linkedTicket.Db_Origen === detalleDb
    ? linkedTicket : null;
  const detalleTicket = linkedDetalle ?? (detalleCod != null
    ? tickets.find((t) => t.Tic_Cod === detalleCod && (!detalleDb || t.Db_Origen === detalleDb)) ?? null
    : null);
  const detalleTarea = detalleTicket ? ticketAsTarea(detalleTicket) : null;
  const bandejasVisibles = isMine
    ? [
        { id: "asignados" as Bandeja, label: "Abiertos" },
        { id: "resueltos" as Bandeja, label: "Resueltos" },
        { id: "todos" as Bandeja, label: "Todos" },
      ]
    : BANDEJAS;

  const abrirDetalle = (t: Ticket) => {
    setDetalleCod(t.Tic_Cod);
    setDetalleDb(t.Db_Origen || null);
  };

  const [formOpen, setFormOpen] = useState(false);
  const [formEnviadoPor, setFormEnviadoPor] = useState("");
  const [formEmpresa, setFormEmpresa] = useState("");
  const [formEmpCod, setFormEmpCod] = useState("");
  const [formTel, setFormTel] = useState("");
  const [formProceso, setFormProceso] = useState("Modificar");
  const [formOrgCod, setFormOrgCod] = useState("");
  const [modulos, setModulos] = useState<ModuloOpt[]>([]);
  const [formTitulo, setFormTitulo] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formPrio, setFormPrio] = useState("Media");
  const [formFotos, setFormFotos] = useState<File[]>([]);
  const [formError, setFormError] = useState("");
  const [formSaving, setFormSaving] = useState(false);
  const [ticketCreado, setTicketCreado] = useState<{ codigo: number; db: string } | null>(null);
  const fotoRef = useRef<HTMLInputElement>(null);
  const [fotoPreviews, setFotoPreviews] = useState<string[]>([]);

  const [assignOpen, setAssignOpen] = useState<Ticket | null>(null);
  const [assignUsus, setAssignUsus] = useState<number[]>([]);
  const [assignSaving, setAssignSaving] = useState(false);
  const [assignError, setAssignError] = useState("");

  useEffect(() => {
    const urls = formFotos.map((f) => URL.createObjectURL(f));
    setFotoPreviews(urls);
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, [formFotos]);

  const resetForm = () => {
    setTicketCreado(null);
    setFormEnviadoPor("");
    setFormEmpresa("");
    setFormEmpCod("");
    setEmpQuery("");
    setFormTel("");
    setFormProceso("Modificar");
    setFormOrgCod("");
    setFormTitulo("");
    setFormDesc("");
    setFormPrio("Media");
    setFormFotos([]);
    setFormError("");
  };

  const addFotos = (files: FileList | null) => {
    if (!files?.length) return;
    const next = Array.from(files).filter((f) => {
      if (f.size > EVIDENCIA_MAX_BYTES) {
        setFormError(`"${f.name}" supera ${Math.round(EVIDENCIA_MAX_BYTES / (1024 * 1024))} MB.`);
        return false;
      }
      if (!isAllowedEvidenciaFile(f)) {
        setFormError(`"${f.name}": formato no permitido.`);
        return false;
      }
      return true;
    });
    setFormFotos((prev) => [...prev, ...next].slice(0, MAX_FOTOS));
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({
        Ses_Dat_Dis: db,
        bandeja,
        q,
        limit: "2000",
      });
      if (isMine) params.set("mios", "1");
      if (!todasLasFechas) {
        params.set("desde", rango.desde);
        params.set("hasta", rango.hasta);
      }
      if (puedeAsignar) params.set("assignees", "1");
      const url = `/api/tickets?${params.toString()}`;
      const res = await fetch(url);
      const j = await res.json();
      if (!j.success) throw new Error(j.message || "Error al cargar tickets");
      setTickets(j.tickets || []);
      setAsignables(j.asignables || []);
      setEmpresas(j.empresas || []);
      setKpis(j.kpis || null);
    } catch (e) {
      setKpis(null);
      setError(e instanceof Error ? e.message : "Error");
    } finally {
      setLoading(false);
    }
  }, [bandeja, q, rango.desde, rango.hasta, db, todasLasFechas, puedeAsignar, isMine]);

  useEffect(() => {
    if (!formOpen) return;
    let active = true;
    fetch(`/api/tickets?modulos=1&Ses_Dat_Dis=${encodeURIComponent(db)}`)
      .then((r) => r.json())
      .then((j) => { if (active) setModulos(j.success ? j.modulos || [] : []); })
      .catch(() => { if (active) setModulos([]); });
    return () => { active = false; };
  }, [formOpen, db]);

  const vistaIniciada = useRef(false);
  useEffect(() => {
    if (authLoading || !user || vistaIniciada.current) return;
    vistaIniciada.current = true;
    if (isMine) {
      setBandeja("asignados");
      setTodasLasFechas(true);
    } else if (new URLSearchParams(window.location.search).get("bandeja") === "sin_asignar") {
      setBandeja("sin_asignar");
      setRango(rangoTicketsPreset("hoy"));
    }
    setVistaLista(true);
  }, [authLoading, user, isMine]);

  useEffect(() => {
    if (!vistaLista) return;
    void load();
  }, [vistaLista, load]);

  useEffect(() => {
    if (!lastTaskEventAt || !vistaLista) return;
    const t = setTimeout(() => void load(), 400);
    return () => clearTimeout(t);
  }, [lastTaskEventAt, load, vistaLista]);

  const crearTicket = async () => {
    if (!formOrgCod) {
      setFormError("Selecciona el módulo del ticket.");
      return;
    }
    if (!formTitulo.trim()) {
      setFormError("El titulo es obligatorio.");
      return;
    }
    if (!plainTextFromHtml(formDesc).trim() && !formDesc.trim()) {
      setFormError("La descripcion del problema es obligatoria.");
      return;
    }
    setFormSaving(true);
    setFormError("");
    try {
      let creado = ticketCreado;
      if (!creado) {
        const res = await fetch("/api/tickets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "create",
            Ses_Dat_Dis: db,
            titulo: formTitulo,
            descripcion: formDesc,
            prioridad: formPrio,
            enviadoPor: formEnviadoPor,
            empresa: formEmpCod
              ? empresas.find((e) => String(e.Emp_Cod) === formEmpCod)?.Emp_Nom || formEmpresa
              : "TODAS EMPRESAS",
            empCod: formEmpCod ? Number(formEmpCod) : undefined,
            telefono: formTel,
            proceso: formProceso,
            orgCod: formOrgCod ? Number(formOrgCod) : undefined,
            usuCreador: user?.usuCod || undefined,
          }),
        });
        const j = await res.json();
        if (!j.success) throw new Error(j.message || "No se pudo crear");
        const codigo = Number(j.ticket?.Tic_Cod || 0);
        if (!Number.isSafeInteger(codigo) || codigo <= 0) throw new Error("No se recibió el código del ticket creado.");
        creado = { codigo, db: j.ticket?.Db_Origen || db };
        setTicketCreado(creado);
      }
      const { codigo: ticCod, db: ticketDb } = creado;

      if (ticCod > 0 && formFotos.length) {
        const fd = new FormData();
        fd.set("Tic_Cod", String(ticCod));
        fd.set("Db_Origen", ticketDb);
        for (const f of formFotos) fd.append("files", f);
        const up = await fetch("/api/evidencias", { method: "POST", body: fd });
        const uj = await up.json();
        if (!up.ok || !uj.success) throw new Error(uj.message || "No se subieron las evidencias");
        const adjuntos = (uj.adjuntos || []).map((a: { ruta: string }) => a.ruta);
        if (adjuntos.length) {
          const att = await fetch("/api/tickets", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "attach_evidencias",
              Ses_Dat_Dis: ticketDb,
              Tic_Cod: ticCod,
              adjuntos,
            }),
          });
          const aj = await att.json();
          if (!att.ok || !aj.success) throw new Error(aj.message || "No se vincularon las evidencias");
        }
      }

      setFormOpen(false);
      resetForm();
      await load();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Error");
    } finally {
      setFormSaving(false);
    }
  };

  const asignar = async () => {
    const mio = asignables.find((a) => a.Usu_Cod === user?.usuCod) ?? asignables[0];
    const asignados = soloAsignarme
      ? (() => {
          const usuCod = mio?.Usu_Cod ?? user?.usuCod ?? 0;
          return usuCod > 0 ? [{ Usu_Cod: usuCod, Per_Cod: mio?.Per_Cod }] : [];
        })()
      : assignUsus.map((usu) => {
          const chosen = asignables.find((a) => a.Usu_Cod === usu);
          return { Usu_Cod: usu, Per_Cod: chosen?.Per_Cod };
        });
    if (!assignOpen || asignados.length === 0) {
      setAssignError(
        soloAsignarme
          ? "No encontramos tu usuario EXA para asignarte el ticket."
          : "Selecciona al menos un desarrollador del equipo."
      );
      return;
    }
    setAssignSaving(true);
    setAssignError("");
    try {
      const res = await fetch("/api/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "assign",
          Ses_Dat_Dis: assignOpen.Db_Origen || db,
          Db_Origen: assignOpen.Db_Origen || undefined,
          Tic_Cod: assignOpen.Tic_Cod,
          asignados,
        }),
      });
      const j = await res.json();
      if (!j.success) throw new Error(j.message || "No se pudo asignar");
      setAssignOpen(null);
      setAssignUsus([]);
      await load();
    } catch (e) {
      setAssignError(e instanceof Error ? e.message : "Error");
    } finally {
      setAssignSaving(false);
    }
  };

  const abrirAsignar = (t: Ticket) => {
    const ids =
      t.Asignados && t.Asignados.length
        ? t.Asignados.map((a) => a.Usu_Cod)
        : t.Asignado_Usu_Cod
          ? [t.Asignado_Usu_Cod]
          : [];
    const miUsuCod =
      asignables.find((a) => a.Usu_Cod === user?.usuCod)?.Usu_Cod ??
      asignables[0]?.Usu_Cod ??
      user?.usuCod ??
      0;
    setAssignError("");
    setAssignUsus(soloAsignarme ? (miUsuCod > 0 ? [miUsuCod] : []) : ids);
    setAssignOpen(t);
  };

  const abrirConvertir = (t: Ticket) => {
    const usus = new Set<number>();
    if (t.Asignado_Usu_Cod && t.Asignado_Usu_Cod > 0) usus.add(t.Asignado_Usu_Cod);
    for (const a of t.Asignados || []) if (a.Usu_Cod > 0) usus.add(a.Usu_Cod);
    // Preselecciona a los asignados del ticket que sigan siendo equipo asignable.
    const candidatos = new Set<number>();
    if (t.Per_Cod_Asignado && t.Per_Cod_Asignado > 0) candidatos.add(t.Per_Cod_Asignado);
    for (const a of t.Asignados || []) if (a.Per_Cod && a.Per_Cod > 0) candidatos.add(a.Per_Cod);
    for (const a of asignables) {
      if (a.Usu_Cod != null && a.Usu_Cod > 0 && usus.has(a.Usu_Cod) && a.Per_Cod > 0) {
        candidatos.add(a.Per_Cod);
      }
    }
    const validos = new Set(asignables.map((a) => a.Per_Cod).filter((p) => p > 0));
    setConvertComplejidad("Media");
    setConvertPrioridad(normalizePrioridad(t.Tic_Prioridad));
    setConvertPlazo("");
    setConvertPerCods(Array.from(candidatos).filter((p) => validos.has(p)));
    setConvertError("");
    setConvertOpen(t);
  };

  const convertir = async () => {
    if (!convertOpen) return;
    setConvertSaving(true);
    setConvertError("");
    try {
      const res = await fetch("/api/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "convertir_tarea",
          Ses_Dat_Dis: convertOpen.Db_Origen || db,
          Db_Origen: convertOpen.Db_Origen || undefined,
          Tic_Cod: convertOpen.Tic_Cod,
          complejidad: convertComplejidad,
          prioridad: convertPrioridad,
          plazo: convertPlazo || undefined,
          perCods: convertPerCods.length ? convertPerCods : undefined,
        }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.message || "No se pudo convertir el ticket.");
      setConvertOpen(null);
      await load();
    } catch (e) {
      setConvertError(e instanceof Error ? e.message : "Error");
    } finally {
      setConvertSaving(false);
    }
  };

  const setEstado = async (t: Ticket, estado: string, action = "estado") => {
    setLoading(true);
    try {
      const res = await fetch("/api/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          Ses_Dat_Dis: t.Db_Origen || db,
          Db_Origen: t.Db_Origen || undefined,
          Tic_Cod: t.Tic_Cod,
          estado,
        }),
      });
      const j = await res.json();
      if (!j.success) throw new Error(j.message || "Error");
      await load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
      setLoading(false);
      return false;
    }
  };

  const kanbanItems = useMemo(() => ticketsVisibles.map(ticketAsTarea), [ticketsVisibles]);
  const puedeAbrirAvance = (t: Tarea) => puedeAvanzar && t.Tar_Estado !== "Finalizada"
    && (!!t.Asignados?.length || (puedeCerrarSinAsignar && !t.Tar_Cod_Vinculado));

  const vacioMsg = isMine
    ? "No tienes tickets asignados o que hayas tomado en este filtro."
    : filtroDev
      ? "Ningún ticket de este periodo está asignado a esa persona."
      : todasLasFechas
        ? "No hay tickets en este filtro."
        : `No hay tickets entre ${rango.desde} y ${rango.hasta}. Prueba otro periodo.`;

  const moverKanban = async (t: Tarea, estado: KanbanEstado) => {
    const ticCod = t.Tic_Cod || t.Tar_Cod;
    const ticket = tickets.find(
      (x) => x.Tic_Cod === ticCod && (!t.Db_Origen || x.Db_Origen === t.Db_Origen)
    );
    if (!ticket) return;
    if (estado === "Finalizada") return;
    const next = estado === "Pendiente" ? "Nuevo" : estado;
    await setEstado(ticket, next);
  };

  return (
    <>
      <Topbar
        title={isMine ? "Mis tickets" : "Tickets"}
        subtitle={
          isMine
            ? todasLasFechas
              ? "Asignados a ti · EXA, Servicios y Relavera"
              : `Asignados a ti · ${rango.desde} a ${rango.hasta}`
            : todasLasFechas
              ? "EXA, Servicios y Relavera juntos"
              : `EXA, Servicios y Relavera · ${rango.desde} a ${rango.hasta}`
        }
      />
      <main className="mx-auto w-full min-w-0 max-w-[1400px] lg:max-w-none animate-fade-in px-4 py-6 sm:px-6">
        <div className={cn("mb-5 grid grid-cols-2 gap-3", isMine ? "sm:grid-cols-3" : "sm:grid-cols-4")}>
          {(isMine
            ? [
                { label: "Total", value: kpis?.total ?? "—", tone: "text-sky-700", id: "todos" as Bandeja },
                {
                  label: "Abiertos",
                  value: kpis?.asignados ?? "—",
                  tone: "text-violet-700",
                  id: "asignados" as Bandeja,
                },
                {
                  label: "Resueltos",
                  value: kpis?.resueltos ?? kpis?.cerrados ?? "—",
                  tone: "text-emerald-700",
                  id: "resueltos" as Bandeja,
                },
              ]
            : [
                { label: "Total", value: kpis?.total ?? "—", tone: "text-sky-700", id: "todos" as Bandeja },
                {
                  label: "Sin asignar",
                  value: kpis?.sin_asignar ?? kpis?.nuevos ?? "—",
                  tone: "text-amber-700",
                  id: "sin_asignar" as Bandeja,
                },
                {
                  label: "Asignados",
                  value: kpis?.asignados ?? "—",
                  tone: "text-violet-700",
                  id: "asignados" as Bandeja,
                },
                {
                  label: "Resueltos",
                  value: kpis?.resueltos ?? kpis?.cerrados ?? "—",
                  tone: "text-emerald-700",
                  id: "resueltos" as Bandeja,
                },
              ]
          ).map((k) => (
            <button
              key={k.label}
              type="button"
              onClick={() => setBandeja(k.id)}
              className={cn(
                "rounded-xl border bg-card p-3 text-left shadow-sm transition-colors",
                bandeja === k.id
                  ? "border-brand-red ring-2 ring-brand-red/25"
                  : "border-border/80 hover:border-brand-red/40"
              )}
            >
              <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {k.label}
              </div>
              <div className={cn("mt-1 text-2xl font-bold tabular-nums", k.tone)}>{k.value}</div>
            </button>
          ))}
        </div>

        <div className="mb-4 space-y-2">
          <FilterBar>
            <div className="flex h-10 max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-border/70 bg-muted/40 px-1 shadow-sm">
              {isMine && (
                <button
                  type="button"
                  onClick={() => setTodasLasFechas(true)}
                  className={cn(
                    "min-h-11 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-bold transition-colors sm:min-h-0",
                    todasLasFechas
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  Todas
                </button>
              )}
              {TICKET_FECHA_PRESETS.map((p) => {
                const activo = !todasLasFechas && detectTicketFechaPreset(rango) === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setTodasLasFechas(false);
                      setRango(rangoTicketsPreset(p.id));
                    }}
                    className={cn(
                      "min-h-11 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-bold transition-colors sm:min-h-0",
                      activo
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            <DateRangeFilter
              compact
              value={rango}
              onChange={(next) => {
                setTodasLasFechas(false);
                setRango(next);
              }}
              showAll
              allActive={todasLasFechas}
              allLabel="Todas"
              onAll={() => {
                setTodasLasFechas(true);
              }}
            />
            <Button type="button" variant="secondary" className="h-9" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={loading ? "animate-spin" : ""} />
              Actualizar
            </Button>
            {puedeCrear && (
              <Button
                type="button"
                className="h-9"
                onClick={() => {
                  setFormError("");
                  setFormOpen(true);
                }}
              >
                <Plus />
                Nuevo ticket
              </Button>
            )}
          </FilterBar>
          <FilterBar>
            <div className="relative w-full min-w-0 sm:w-[260px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-9 min-h-0 pl-9 text-sm"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Buscar por #, tema, empresa..."
              />
            </div>
            {!isMine && (
              <Select
                className="h-9 min-h-0 text-sm"
                wrapperClassName="w-full min-w-[220px] sm:w-[260px]"
                value={filtroDev}
                onChange={(e) => setFiltroDev(e.target.value)}
                aria-label="Filtrar por asignado"
              >
                <option value="">Todos los asignados</option>
                {opcionesDev.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.nombre} ({conteoPorDev.get(d.id) || 0})
                  </option>
                ))}
              </Select>
            )}
            <div className="flex max-w-full overflow-x-auto rounded-lg border border-border bg-muted/40 p-0.5">
              {bandejasVisibles.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setBandeja(b.id)}
                  className={cn(
                    "min-h-11 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-bold transition-colors sm:min-h-0",
                    bandeja === b.id
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {b.label}
                </button>
              ))}
            </div>
            <ViewModeToggle value={viewMode} onChange={setViewMode} withKanban />
          </FilterBar>
        </div>

        {error && (
          <div className="mb-4">
            <Alert variant="destructive">{error}</Alert>
          </div>
        )}
        {linkError && (
          <div className="mb-4">
            <Alert variant="destructive">{linkError}</Alert>
          </div>
        )}

        <div
          className={cn(
            "mb-6 w-full min-w-0",
            displayMode === "kanban" &&
              "flex h-[min(70dvh,calc(100dvh-18rem))] min-h-[320px] flex-col overflow-hidden rounded-xl border border-border/80 bg-card p-2 shadow-sm sm:p-3"
          )}
        >
            {displayMode === "kanban" ? (
              <KanbanBoard
                tareas={kanbanItems}
                loading={loading}
                onAvance={puedeAvanzar ? (t) => setAvanceTarea(t) : undefined}
                canRegisterAvance={puedeAbrirAvance}
                onMoveEstado={moverKanban}
                canMoveEstado={(t) => puedeAvanzar && t.Tar_Estado !== "Finalizada"}
                onOpen={(t) => {
                  setDetalleCod(t.Tic_Cod || t.Tar_Cod);
                  setDetalleDb(t.Db_Origen || null);
                }}
                className="min-h-0 flex-1"
              />
            ) : displayMode === "grid" ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {pager.slice.map((t) => (
                  <article
                    key={`${t.Db_Origen || "db"}-${t.Tic_Cod}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => abrirDetalle(t)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        abrirDetalle(t);
                      }
                    }}
                    className={cn(
                      "cursor-pointer rounded-xl border bg-card p-4 shadow-sm transition-colors hover:border-brand-navy/30",
                      t.Tic_Estado === "Nuevo" ? "border-amber-200 bg-amber-50/30" : "border-border/80"
                    )}
                  >
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-muted-foreground">#{t.Tic_Cod}</span>
                      <Badge variant={t.Db_Origen === "servicios" ? "warning" : origenEsRelavera(t.Db_Origen) ? "secondary" : "info"}>
                        {origenLabel(t.Db_Origen)}
                      </Badge>
                      <Badge variant={estadoTone(t.Tic_Estado)}>{t.Tic_Estado}</Badge>
                      <PrioridadBadge prioridad={t.Tic_Prioridad} />
                    </div>
                    <h3 className="line-clamp-2 text-sm font-bold text-brand-gray-900">{t.Tic_Titulo}</h3>
                    {t.Tic_Descripcion && (
                      <p className="mt-1 line-clamp-3 text-xs text-muted-foreground">
                        {plainTextFromHtml(t.Tic_Descripcion)}
                      </p>
                    )}
                    <div className="mt-2 space-y-1 text-[11px] text-muted-foreground">
                      <div>Llego: {fmtWhen(t.Tic_Fecha_Llegada)}</div>
                      {(t.Enviado_Por || t.Creador_Nombre) && (
                        <div>
                          Enviado por:{" "}
                          <strong className="text-foreground">
                            {t.Enviado_Por || t.Creador_Nombre}
                          </strong>
                        </div>
                      )}
                      <div className="inline-flex items-center gap-1">
                        <Building2 className="size-3" />
                        {t.Emp_Nom || "Empresa no indicada"}
                      </div>
                      {t.Proceso && <div>Proceso: {t.Proceso}</div>}
                      {t.Modulo && <div>Módulo: {t.Modulo}</div>}
                      {t.Tic_Tel && <div>Tel: {t.Tic_Tel}</div>}
                      <div>
                        Desarrollador:{" "}
                        <strong className="text-foreground">{t.Asignado_Nombre || "Sin asignar"}</strong>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {puedeAsignar && t.Tic_Estado !== "Cerrado" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={(e) => {
                            e.stopPropagation();
                            abrirAsignar(t);
                          }}
                        >
                          <UserPlus className="size-3.5" />
                          {soloAsignarme ? "Asignarme" : t.Asignado_Usu_Cod ? "Reasignar" : "Asignar"}
                        </Button>
                      )}
                      {puedeAvanzar && t.Tic_Estado === "Asignado" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={(e) => {
                            e.stopPropagation();
                            void setEstado(t, "En Proceso");
                          }}
                        >
                          En proceso
                        </Button>
                      )}
                      {puedeAbrirAvance(ticketAsTarea(t)) && (
                        <Button
                          type="button"
                          size="sm"
                          variant="success"
                          onClick={(e) => {
                            e.stopPropagation();
                            setAvanceTarea(ticketAsTarea(t));
                          }}
                        >
                          Avance
                        </Button>
                      )}
                      {puedeConvertir && t.Tic_Estado !== "Cerrado" && !(t.Tar_Cod && t.Tar_Cod > 0) && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={(e) => {
                            e.stopPropagation();
                            abrirConvertir(t);
                          }}
                        >
                          <Wrench className="size-3.5" />
                          Convertir a tarea
                        </Button>
                      )}
                    </div>
                    {t.Tar_Cod && t.Tar_Cod > 0 && (
                      <p className="mt-2 text-[11px] text-muted-foreground">
                        Vinculado a la tarea{" "}
                        <a
                          href={`/tareas?detalle=${t.Tar_Cod}`}
                          className="font-semibold text-brand-navy underline-offset-2 hover:underline"
                          onClick={(e) => e.stopPropagation()}
                        >
                          #{t.Tar_Cod}
                        </a>
                      </p>
                    )}
                  </article>
                ))}
              </div>
            ) : ticketsVisibles.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
                {loading ? "Cargando tickets..." : vacioMsg}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border/80 bg-card shadow-sm">
                <Table className="min-w-[1180px]">
                  <TableHeader className="bg-muted [&_th]:text-muted-foreground">
                    <TableRow className="border-border hover:bg-muted">
                      <TableHead
                        className="w-16 cursor-pointer whitespace-nowrap select-none"
                        onClick={() => toggleSort("Tic_Cod")}
                      >
                        # {sortIcon("Tic_Cod")}
                      </TableHead>
                      <TableHead
                        className="min-w-[240px] cursor-pointer select-none"
                        onClick={() => toggleSort("Tic_Titulo")}
                      >
                        Ticket {sortIcon("Tic_Titulo")}
                      </TableHead>
                      <TableHead
                        className="w-[110px] cursor-pointer whitespace-nowrap select-none"
                        onClick={() => toggleSort("Tic_Estado")}
                      >
                        Estado {sortIcon("Tic_Estado")}
                      </TableHead>
                      <TableHead
                        className="w-[100px] cursor-pointer whitespace-nowrap select-none"
                        onClick={() => toggleSort("Tic_Prioridad")}
                      >
                        Prioridad {sortIcon("Tic_Prioridad")}
                      </TableHead>
                      <TableHead
                        className="min-w-[160px] cursor-pointer select-none"
                        onClick={() => toggleSort("Emp_Nom")}
                      >
                        Empresa {sortIcon("Emp_Nom")}
                      </TableHead>
                      <TableHead className="min-w-[150px]">Módulo</TableHead>
                      <TableHead
                        className="min-w-[160px] cursor-pointer select-none"
                        onClick={() => toggleSort("Contacto")}
                      >
                        Contacto {sortIcon("Contacto")}
                      </TableHead>
                      <TableHead
                        className="min-w-[140px] cursor-pointer select-none"
                        onClick={() => toggleSort("Asignado_Nombre")}
                      >
                        Desarrollador {sortIcon("Asignado_Nombre")}
                      </TableHead>
                      <TableHead
                        className="min-w-[210px] cursor-pointer whitespace-nowrap select-none"
                        onClick={() => toggleSort("Tic_Fecha_Llegada")}
                      >
                        Llegada {sortIcon("Tic_Fecha_Llegada")}
                      </TableHead>
                      <TableHead className="w-[280px] whitespace-nowrap text-right">
                        Acciones
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pager.slice.map((t) => (
                      <TableRow
                        key={`${t.Db_Origen || "db"}-${t.Tic_Cod}`}
                        className={cn(
                          "cursor-pointer",
                          t.Tic_Estado === "Nuevo" ? "bg-amber-50/40" : undefined
                        )}
                        onClick={() => abrirDetalle(t)}
                      >
                        <TableCell className="whitespace-nowrap font-mono text-muted-foreground">
                          {t.Tic_Cod}
                          <div
                            className={cn(
                              "text-[10px] font-sans font-bold",
                              t.Db_Origen === "servicios" ? "text-amber-700" : origenEsRelavera(t.Db_Origen) ? "text-violet-700" : "text-sky-700"
                            )}
                          >
                            {origenLabel(t.Db_Origen)}
                          </div>
                        </TableCell>
                        <TableCell className="min-w-[240px]">
                          <div className="font-semibold leading-snug">{t.Tic_Titulo}</div>
                          {t.Tic_Descripcion && (
                            <div className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                              {plainTextFromHtml(t.Tic_Descripcion)}
                            </div>
                          )}
                          {t.Proceso && (
                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              Proceso: {t.Proceso}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge variant={estadoTone(t.Tic_Estado)}>{t.Tic_Estado}</Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <PrioridadBadge prioridad={t.Tic_Prioridad} />
                        </TableCell>
                        <TableCell className="min-w-[160px] text-xs text-muted-foreground">
                          {t.Emp_Nom || "Empresa no indicada"}
                        </TableCell>
                        <TableCell className="min-w-[150px] text-xs">{t.Modulo || "—"}</TableCell>
                        <TableCell className="min-w-[160px] text-xs">
                          <div className="font-medium text-foreground">
                            {t.Enviado_Por || t.Creador_Nombre || "—"}
                          </div>
                          {t.Tic_Tel && (
                            <div className="text-muted-foreground">{t.Tic_Tel}</div>
                          )}
                        </TableCell>
                        <TableCell className="min-w-[140px] whitespace-nowrap text-xs">
                          {t.Asignado_Nombre || (
                            <span className="text-muted-foreground">Sin asignar</span>
                          )}
                        </TableCell>
                        <TableCell className="min-w-[210px] whitespace-nowrap text-xs text-muted-foreground">
                          {fmtWhen(t.Tic_Fecha_Llegada)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex flex-nowrap items-center justify-end gap-1.5 whitespace-nowrap">
                            {puedeAsignar && t.Tic_Estado !== "Cerrado" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="shrink-0"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  abrirAsignar(t);
                                }}
                              >
                                <UserPlus className="size-3.5" />
                                {soloAsignarme ? "Asignarme" : t.Asignado_Usu_Cod ? "Reasignar" : "Asignar"}
                              </Button>
                            )}
                            {puedeAvanzar && t.Tic_Estado === "Asignado" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                className="shrink-0"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void setEstado(t, "En Proceso");
                                }}
                              >
                                En proceso
                              </Button>
                            )}
                            {puedeAbrirAvance(ticketAsTarea(t)) && (
                              <Button
                                type="button"
                                size="sm"
                                variant="success"
                                className="shrink-0"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setAvanceTarea(ticketAsTarea(t));
                                }}
                              >
                                Avance
                              </Button>
                            )}
                            {puedeConvertir && t.Tic_Estado !== "Cerrado" && !(t.Tar_Cod && t.Tar_Cod > 0) && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="shrink-0"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  abrirConvertir(t);
                                }}
                              >
                                <Wrench className="size-3.5" />
                                Convertir a tarea
                              </Button>
                            )}
                            {t.Tar_Cod && t.Tar_Cod > 0 && (
                              <a
                                href={`/tareas?detalle=${t.Tar_Cod}`}
                                className="shrink-0 text-[11px] font-semibold text-brand-navy underline-offset-2 hover:underline"
                                onClick={(e) => e.stopPropagation()}
                              >
                                Tarea #{t.Tar_Cod}
                              </a>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            {!loading && ticketsVisibles.length === 0 && displayMode === "grid" && (
              <div className="rounded-xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
                {vacioMsg}
              </div>
            )}

            {displayMode !== "kanban" && (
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
            )}
        </div>

        {loading && (
          <div className="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-full bg-slate-900 px-4 py-2 text-xs font-semibold text-white shadow-lg">
            <Loader2 className="size-3.5 animate-spin" />
            Cargando tickets...
          </div>
        )}

        <TicketDetalleDialog
          ticket={detalleTarea}
          mios={isMine}
          onClose={() => { setDetalleCod(null); setDetalleDb(null); setLinkedTicket(null); clearDetailLink("db"); }}
          onReabrir={puedeReabrir && detalleTicket ? async () => {
            const reabierto = await setEstado(detalleTicket, "En Proceso", "reabrir");
            if (reabierto) {
              setDetalleCod(null);
              setDetalleDb(null);
              setLinkedTicket(null);
              clearDetailLink("db");
            }
            return reabierto;
          } : undefined}
          onRegistrarAvance={detalleTarea && puedeAbrirAvance(detalleTarea) ? setAvanceTarea : undefined}
          onConvertirTarea={puedeConvertir && detalleTicket ? () => abrirConvertir(detalleTicket) : undefined}
        />
        <AvanceDialog
          tarea={avanceTarea}
          endpoint="/api/tickets"
          extraBody={{ Ses_Dat_Dis: avanceTarea?.Db_Origen || db }}
          asesoresAlCerrar={avanceTarea && puedeCerrarSinAsignar && !avanceTarea.Asignados?.length ? asignables : undefined}
          onClose={() => setAvanceTarea(null)}
          onSaved={async () => {
            setAvanceTarea(null);
            await load();
            if (avanceTarea?.Tic_Cod === detalleCod && detalleDb && avanceTarea.Db_Origen === detalleDb) {
              try {
                const res = await fetch(
                  `/api/tickets?item=${detalleCod}&db=${encodeURIComponent(detalleDb)}${isMine ? "&mios=1" : ""}`
                );
                const body = await res.json();
                if (!res.ok || !body.success) throw new Error(body.message || "No se pudo actualizar el detalle.");
                setLinkedTicket(body.ticket);
              } catch (err) {
                setLinkError(err instanceof Error ? err.message : "No se pudo actualizar el detalle.");
              }
            }
          }}
        />

        <Dialog open={!!convertOpen} onOpenChange={(o) => { if (!o) setConvertOpen(null); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Convertir a tarea</DialogTitle>
              <DialogDescription>
                Ticket #{convertOpen?.Tic_Cod} · {origenLabel(convertOpen?.Db_Origen)} ·{" "}
                {convertOpen?.Tic_Titulo}. La decisión la toma atención al cliente o el encargado.
                Cuando la tarea llegue al 100% de avance, este ticket se resolverá.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              {convertError ? <Alert variant="destructive">{convertError}</Alert> : null}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Prioridad</Label>
                  <Select
                    value={convertPrioridad}
                    onChange={(e) => setConvertPrioridad(e.target.value)}
                    disabled={convertSaving}
                  >
                    {TAR_PRIORIDADES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Complejidad</Label>
                  <Select
                    value={convertComplejidad}
                    onChange={(e) => setConvertComplejidad(e.target.value)}
                    disabled={convertSaving}
                  >
                    {["Baja", "Media", "Alta", "Muy alta"].map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
              <div className="space-y-2">
                <Label>Plazo</Label>
                <Select
                  value={convertPlazo}
                  onChange={(e) => setConvertPlazo(e.target.value as "" | PlazoTarea)}
                  disabled={convertSaving}
                >
                  <option value="">Sin plazo</option>
                  {PLAZOS_TAREA.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </Select>
                <p className="text-xs text-muted-foreground">{ayudaPlazo(convertPlazo)}</p>
              </div>
              <div className="space-y-2">
                <Label>Asignación ({convertPerCods.length})</Label>
                <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border/70 p-2">
                  {asignables.length === 0 ? (
                    <p className="px-2 py-3 text-sm text-muted-foreground">
                      No hay personas del equipo asignables.
                    </p>
                  ) : (
                    asignables.map((a) => {
                      const checked = convertPerCods.includes(a.Per_Cod);
                      return (
                        <label
                          key={a.Per_Cod}
                          className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
                        >
                          <input
                            type="checkbox"
                            className="size-4 accent-sky-700"
                            checked={checked}
                            disabled={convertSaving}
                            onChange={() =>
                              setConvertPerCods((prev) =>
                                prev.includes(a.Per_Cod)
                                  ? prev.filter((x) => x !== a.Per_Cod)
                                  : [...prev, a.Per_Cod]
                              )
                            }
                          />
                          <span>
                            {a.Nombre}
                            {a.Rol === "atencion" ? ` · ${roleLabel(a.Rol)}` : ""}
                            {a.Cedula ? ` · ${a.Cedula}` : ""}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Puedes marcar varias personas. Deja todo sin marcar si la tarea queda sin asignar.
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setConvertOpen(null)} disabled={convertSaving}>
                Cancelar
              </Button>
              <Button type="button" onClick={() => void convertir()} disabled={convertSaving}>
                {convertSaving ? <Loader2 className="animate-spin" /> : <Wrench className="size-4" />}
                Convertir a tarea
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={formOpen}
          onOpenChange={(o) => {
            if (formSaving) return;
            setFormOpen(o);
            if (!o) resetForm();
          }}
        >
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>Nuevo ticket</DialogTitle>
              <DialogDescription>
                Mismo formato que llega por WhatsApp. Este ticket nuevo se guarda en{" "}
                {origenLabel(db)}. La lista muestra EXA, Servicios y Relavera juntos.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              {formError ? <Alert variant="destructive">{formError}</Alert> : null}
              <div className="space-y-2">
                <Label>Enviado por</Label>
                <Input
                  value={formEnviadoPor}
                  onChange={(e) => setFormEnviadoPor(e.target.value)}
                  disabled={formSaving}
                  placeholder="DAYSE PATRICIA LABANDA RUIZ"
                />
              </div>
              <div className="space-y-2">
                <Label>Empresa</Label>
                <Input
                  value={empQuery}
                  onChange={(e) => setEmpQuery(e.target.value)}
                  disabled={formSaving}
                  placeholder="Buscar empresa..."
                />
                <Select
                  value={formEmpCod}
                  onChange={(e) => {
                    const value = e.target.value;
                    setFormEmpCod(value);
                    if (!value) {
                      setFormEmpresa("TODAS EMPRESAS");
                      return;
                    }
                    const found = empresas.find((x) => String(x.Emp_Cod) === value);
                    setFormEmpresa(found?.Emp_Nom || "");
                  }}
                  disabled={formSaving}
                >
                  <option value="">TODAS EMPRESAS</option>
                  {empresas
                    .filter((e) => {
                      const q = empQuery.trim().toLowerCase();
                      if (!q || String(e.Emp_Cod) === formEmpCod) return true;
                      return e.Emp_Nom.toLowerCase().includes(q);
                    })
                    .map((e) => (
                      <option key={e.Emp_Cod} value={e.Emp_Cod}>
                        {e.Emp_Nom}
                      </option>
                    ))}
                </Select>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2 sm:col-span-2">
                  <Label>Módulo</Label>
                  <Select value={formOrgCod} onChange={(e) => setFormOrgCod(e.target.value)} disabled={formSaving}>
                    <option value="">Selecciona un módulo</option>
                    {modulos.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Telefono</Label>
                  <Input
                    value={formTel}
                    onChange={(e) => setFormTel(e.target.value)}
                    disabled={formSaving}
                    placeholder="0939147553"
                    inputMode="tel"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Proceso</Label>
                  <Input
                    value={formProceso}
                    onChange={(e) => setFormProceso(e.target.value)}
                    disabled={formSaving}
                    placeholder="Modificar"
                    list="ticket-procesos"
                  />
                  <datalist id="ticket-procesos">
                    <option value="Modificar" />
                    <option value="Consultar" />
                    <option value="Crear" />
                    <option value="Eliminar" />
                    <option value="Soporte" />
                  </datalist>
                </div>
              </div>
              <div className="space-y-2">
                <Label>Titulo</Label>
                <Input
                  value={formTitulo}
                  onChange={(e) => setFormTitulo(e.target.value)}
                  disabled={formSaving}
                  placeholder="LIBERAS ASIENTOS DE PROVISION"
                />
              </div>
              <div className="space-y-2">
                <Label>Descripcion</Label>
                <RichTextEditor
                  value={formDesc}
                  onChange={setFormDesc}
                  disabled={formSaving}
                  placeholder="Descripcion del problema que reporta el usuario..."
                />
              </div>
              <div className="space-y-2">
                <Label>Prioridad</Label>
                <Select value={formPrio} onChange={(e) => setFormPrio(e.target.value)} disabled={formSaving}>
                  <option>Alta</option>
                  <option>Media</option>
                  <option>Baja</option>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Evidencias / adjuntos</Label>
                <input
                  ref={fotoRef}
                  type="file"
                  accept={EVIDENCIA_ACCEPT}
                  multiple
                  className="hidden"
                  disabled={formSaving}
                  onChange={(e) => {
                    addFotos(e.target.files);
                    e.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full"
                  disabled={formSaving || formFotos.length >= MAX_FOTOS}
                  onClick={() => fotoRef.current?.click()}
                >
                  <ImagePlus className="size-4" />
                  Adjuntar archivos ({formFotos.length}/{MAX_FOTOS})
                </Button>
                {formFotos.length > 0 && (
                  <div className="grid grid-cols-3 gap-2">
                    {formFotos.map((f, i) => (
                      <div
                        key={`${f.name}-${i}`}
                        className="relative overflow-hidden rounded-lg border border-border/70"
                      >
                        {fotoPreviews[i] && f.type.startsWith("image/") ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={fotoPreviews[i]} alt="" className="aspect-square w-full object-cover" />
                        ) : (
                          <div className="flex aspect-square flex-col items-center justify-center gap-1 bg-muted p-2 text-center">
                            <span className="text-[10px] font-bold uppercase text-muted-foreground">
                              {evidenciaLabel(f.name)}
                            </span>
                            <span className="line-clamp-2 text-[10px] font-medium">{f.name}</span>
                          </div>
                        )}
                        <button
                          type="button"
                          className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white"
                          disabled={formSaving}
                          onClick={() => setFormFotos((prev) => prev.filter((_, idx) => idx !== i))}
                          aria-label="Quitar evidencia"
                        >
                          <X className="size-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <p className="text-[11px] text-muted-foreground">{EVIDENCIA_HELP}</p>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setFormOpen(false)} disabled={formSaving}>
                Cancelar
              </Button>
              <Button type="button" onClick={() => void crearTicket()} disabled={formSaving}>
                {formSaving ? <Loader2 className="animate-spin" /> : null}
                Guardar
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={!!assignOpen} onOpenChange={(o) => !o && setAssignOpen(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{soloAsignarme ? "Asignarme el ticket" : "Asignar ticket"}</DialogTitle>
              <DialogDescription>
                #{assignOpen?.Tic_Cod} · {origenLabel(assignOpen?.Db_Origen)} · {assignOpen?.Tic_Titulo}.{" "}
                {soloAsignarme
                  ? "Como desarrollador solo puedes asignarte el ticket a ti mismo."
                  : "Puedes marcar varios del equipo."}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              {assignError ? <Alert variant="destructive">{assignError}</Alert> : null}
              <div className="space-y-2">
                <Label>{soloAsignarme ? "Mi usuario" : `Equipo (${assignUsus.length})`}</Label>
                <div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-border/70 p-2">
                  {asignables.filter((a) => a.Usu_Cod).length === 0 ? (
                    <p className="px-2 py-3 text-sm text-muted-foreground">
                      No hay personas del equipo con usuario EXA.
                    </p>
                  ) : (
                    asignables
                      .filter((a) => a.Usu_Cod)
                      .map((a) => {
                        const checked = assignUsus.includes(a.Usu_Cod!);
                        return (
                          <label
                            key={a.Usu_Cod}
                            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
                          >
                            <input
                              type="checkbox"
                              className="size-4 accent-sky-700"
                              checked={checked}
                              disabled={assignSaving || soloAsignarme}
                              onChange={() => {
                                const id = a.Usu_Cod!;
                                setAssignUsus((prev) =>
                                  prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                                );
                              }}
                            />
                            <span>
                              {a.Nombre}
                              {soloAsignarme ? " · tú" : ""}
                              {!soloAsignarme && a.Rol === "atencion" ? ` · ${roleLabel(a.Rol)}` : ""}
                              {a.Cedula ? ` · ${a.Cedula}` : ""}
                            </span>
                          </label>
                        );
                      })
                  )}
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setAssignOpen(null)} disabled={assignSaving}>
                Cancelar
              </Button>
              <Button type="button" onClick={() => void asignar()} disabled={assignSaving}>
                {assignSaving ? <Loader2 className="animate-spin" /> : <UserPlus />}
                {soloAsignarme ? "Asignarme" : "Asignar"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>
    </>
  );
}
