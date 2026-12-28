"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ImagePlus, Loader2, Plus, RefreshCw, Search, X } from "lucide-react";
import Topbar from "@/components/layout/Topbar";
import { KanbanBoard, type KanbanEstado } from "@/components/dashboard/kanban-board";
import type { Tarea } from "@/components/dashboard/types";
import { PaginationBar, FilterBar, ViewModeToggle, useResponsiveListView, type ListViewMode } from "@/components/list-controls";
import { EstadoBadge, PlazoBadge, PrioridadBadge, fmtDate } from "@/components/status-badges";
import { PlazoSelector } from "@/components/tareas/plazo-selector";
import { useAuth } from "@/contexts/AuthContext";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { roleLabel } from "@/lib/auth/users";
import { useNotifications } from "@/contexts/NotificationsContext";
import { usePagination } from "@/hooks/use-pagination";
import { TAREA_PROYECTOS, type TareaProyecto } from "@/lib/tarea-proyectos";
import { hoyFecha } from "@/lib/timezone";
import {
  DateRangeFilter,
  TICKET_FECHA_PRESETS,
  detectTicketFechaPreset,
  rangoTicketsPreset,
  type DateRangeValue,
} from "@/components/date-range-filter";
import { Alert } from "@/components/ui/alert";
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
import { DatePicker } from "@/components/ui/date-picker";
import { Progress } from "@/components/ui/progress";
import { Select } from "@/components/ui/select";
import { RichTextEditor } from "@/components/ui/rich-text-editor";
import { adjuntosEnEditor, fuenteMenciones, subirAdjuntoEditor, type AdjuntoEditor } from "@/components/tareas/adjuntos-editor";
import { plainTextFromHtml } from "@/components/ui/rich-text";
import { AvanceDialog } from "@/components/tareas/avance-dialog";
import { TareaProyectoSelect } from "@/components/tareas/tarea-proyecto-select";
import { TareaDetalleDialog } from "@/components/tareas/tarea-detalle-dialog";
import { TicketVinculadoChip } from "@/components/tareas/ticket-vinculado-chip";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { DETAIL_LINK_EVENT, clearDetailLink, detailIdFromSearch } from "@/lib/detail-link";
import {
  EVIDENCIA_ACCEPT,
  EVIDENCIA_HELP,
  EVIDENCIA_MAX_BYTES,
  evidenciaLabel,
  isAllowedEvidenciaFile,
} from "@/lib/evidencia-files";

export default function TareasPage() {
  const { user } = useAuth();
  const db = "exa";
  const { lastTaskEventAt } = useNotifications();
  const empCod = 96;
  const isDeveloper = user?.role === "developer";
  const canCreate = hasRolePermission(user, "tareas.crear");
  const canAssign = hasRolePermission(user, "tareas.asignar");
  const canEdit = hasRolePermission(user, "tareas.editar");
  const canAvance = hasRolePermission(user, "tareas.avance");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [tareas, setTareas] = useState<Tarea[]>([]);
  const [filtroEstado, setFiltroEstado] = useState("todos");
  const [filtroUsuario, setFiltroUsuario] = useState("");
  const [filtroPlazo, setFiltroPlazo] = useState("todos");
  const [filtroProyecto, setFiltroProyecto] = useState<"todos" | "sin" | TareaProyecto>("todos");
  const [q, setQ] = useState("");
  const [rango, setRango] = useState<DateRangeValue>(() => rangoTicketsPreset("hoy"));
  const [todasLasFechas, setTodasLasFechas] = useState(true);
  const [viewMode, setViewMode] = useState<ListViewMode>("kanban");
  const displayMode = useResponsiveListView(viewMode);
  const pager = usePagination(tareas, { resetKey: `${filtroEstado}|${filtroUsuario}|${filtroPlazo}|${filtroProyecto}|${q}|${todasLasFechas ? "todas" : `${rango.desde}|${rango.hasta}`}` });

  const [formOpen, setFormOpen] = useState(false);
  const [formTitulo, setFormTitulo] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formPrio, setFormPrio] = useState("Media");
  const [formProyecto, setFormProyecto] = useState<TareaProyecto | null>(null);
  const [formComplejidad, setFormComplejidad] = useState("Media");
  const [formFin, setFormFin] = useState("");
  const [formStandby, setFormStandby] = useState(false);
  const [formPer, setFormPer] = useState("");
  const [formError, setFormError] = useState("");
  const [formSaving, setFormSaving] = useState(false);
  const [formUploads, setFormUploads] = useState(0);
  const [formFotos, setFormFotos] = useState<File[]>([]);
  const pastedAttachments = useRef(new Map<string, AdjuntoEditor>());
  const manualAttachments = useRef(new WeakMap<File, AdjuntoEditor>());
  const [cols, setCols] = useState<Array<{ Per_Cod: number; Nombre: string; Rol?: string }>>([]);
  const fotoRef = useRef<HTMLInputElement>(null);
  const loadRequest = useRef(0);

  const fotoPreviews = useMemo(
    () => formFotos.map((f) => URL.createObjectURL(f)),
    [formFotos]
  );
  useEffect(() => () => fotoPreviews.forEach((u) => URL.revokeObjectURL(u)), [fotoPreviews]);

  const [avanceCod, setAvanceCod] = useState<number | null>(null);
  const [detalleCod, setDetalleCod] = useState<number | null>(null);
  const [linkedTarea, setLinkedTarea] = useState<Tarea | null>(null);
  const [linkError, setLinkError] = useState("");
  const [detalleReload, setDetalleReload] = useState(0);
  const avanceOpen = tareas.find((t) => t.Tar_Cod === avanceCod) ?? null;
  const detalleOpen = (linkedTarea?.Tar_Cod === detalleCod ? linkedTarea : null)
    ?? tareas.find((t) => t.Tar_Cod === detalleCod) ?? null;

  useEffect(() => {
    let controller: AbortController | null = null;
    // Se ejecuta al montar y cada vez que una notificación cambia ?detalle= sin recargar.
    const openFromUrl = () => {
      const raw = new URLSearchParams(window.location.search).get("detalle");
      if (raw === null) return;
      setLinkError("");
      const id = detailIdFromSearch(window.location.search);
      if (id === null) {
        setLinkError("El enlace de la tarea no es válido.");
        return;
      }
      controller?.abort();
      const current = new AbortController();
      controller = current;
      fetch(`/api/tareas?detalle=${id}`, { signal: current.signal })
        .then(async (res) => {
          const body = await res.json();
          if (!res.ok || !body.success) throw new Error(body.message || "No se pudo abrir la tarea.");
          return body;
        })
        .then((body) => {
          setLinkedTarea({ ...body.tarea, Asignados: body.asignados || [] });
          setDetalleCod(id);
        })
        .catch((error) => {
          if (!current.signal.aborted) setLinkError(error instanceof Error ? error.message : "No se pudo abrir la tarea.");
        });
    };
    openFromUrl();
    window.addEventListener(DETAIL_LINK_EVENT, openFromUrl);
    return () => {
      controller?.abort();
      window.removeEventListener(DETAIL_LINK_EVENT, openFromUrl);
    };
  }, []);

  const loadTareas = useCallback(async () => {
    const request = ++loadRequest.current;
    setLoading(true);
    setError("");
    try {
      const fechas = todasLasFechas
        ? ""
        : `&desde=${encodeURIComponent(rango.desde)}&hasta=${encodeURIComponent(rango.hasta)}`;
      const url = `/api/tareas?Ses_Dat_Dis=${encodeURIComponent(db)}&Emp_Cod=${empCod}&estado=${encodeURIComponent(filtroEstado)}&plazo=${encodeURIComponent(filtroPlazo)}&proyecto=${encodeURIComponent(filtroProyecto)}&Per_Cod=${encodeURIComponent(filtroUsuario)}&q=${encodeURIComponent(q)}${fechas}`;
      const res = await fetch(url);
      const j = await res.json();
      if (!j.success) throw new Error(j.message || "Error al cargar tareas");
      if (request === loadRequest.current) setTareas(j.tareas || []);
    } catch (e) {
      if (request === loadRequest.current) setError(e instanceof Error ? e.message : "Error");
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, [db, empCod, filtroEstado, filtroPlazo, filtroProyecto, filtroUsuario, q, todasLasFechas, rango]);

  useEffect(() => {
    void loadTareas();
  }, [loadTareas]);

  useEffect(() => {
    if (!lastTaskEventAt) return;
    const t = setTimeout(() => void loadTareas(), 400);
    return () => clearTimeout(t);
  }, [lastTaskEventAt, loadTareas]);

  const resetForm = () => {
    setFormTitulo("");
    setFormDesc("");
    setFormPrio("Media");
    setFormProyecto(null);
    setFormComplejidad("Media");
    setFormFin("");
    setFormStandby(false);
    setFormPer("");
    setFormFotos([]);
    setFormUploads(0);
    pastedAttachments.current = new Map();
    manualAttachments.current = new WeakMap();
    setFormError("");
  };

  const addFotos = (list: FileList | null) => {
    if (!list) return;
    const next = [...formFotos];
    let rejected = false;
    for (const f of Array.from(list)) {
      if (f.size > EVIDENCIA_MAX_BYTES) {
        setFormError(`"${f.name}" supera ${Math.round(EVIDENCIA_MAX_BYTES / (1024 * 1024))} MB.`);
        rejected = true;
        continue;
      }
      if (!isAllowedEvidenciaFile(f)) {
        setFormError(`"${f.name}": formato no permitido.`);
        rejected = true;
        continue;
      }
      next.push(f);
    }
    if (!rejected) setFormError("");
    setFormFotos(next);
  };

  const loadCols = useCallback(async () => {
    const res = await fetch(
      `/api/devs?view=colaboradores&asignables=1&Ses_Dat_Dis=${encodeURIComponent(db)}`
    );
    const j = await res.json();
    if (j.success) setCols(j.colaboradores || []);
  }, [db]);

  useEffect(() => {
    void loadCols().catch(() => {});
  }, [loadCols]);

  const crearTarea = async () => {
    if (formUploads) return;
    if (!formTitulo.trim()) {
      setFormError("El titulo es obligatorio.");
      return;
    }
    setFormSaving(true);
    setFormError("");
    try {
      const adjuntosTemporales = adjuntosEnEditor(formDesc, pastedAttachments.current.values());
      for (const file of formFotos) {
        let adjunto = manualAttachments.current.get(file);
        if (!adjunto) {
          adjunto = await subirAdjuntoEditor(file);
          manualAttachments.current.set(file, adjunto);
        }
        adjuntosTemporales.push(adjunto.ruta);
      }
      const res = await fetch("/api/tareas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          Ses_Dat_Dis: db,
          empCod,
          titulo: formTitulo,
          descripcion: formDesc,
          adjuntosTemporales,
          prioridad: formPrio,
          complejidad: formComplejidad,
          proyecto: formProyecto,
          fechaFin: formFin || null,
          ...(formStandby ? { estado: "Standby" } : {}),
          ...(canAssign ? { perCodAsignar: formPer ? Number(formPer) : undefined } : {}),
        }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.message || "No se pudo crear");

      resetForm();
      setFormOpen(false);
      await loadTareas();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Error al crear la tarea");
    } finally {
      setFormSaving(false);
    }
  };

  const openAvance = (t: Tarea) => setAvanceCod(t.Tar_Cod);
  const openDetalle = (t: Tarea) => setDetalleCod(t.Tar_Cod);

  const moveEstado = async (t: Tarea, estado: KanbanEstado) => {
    setTareas((prev) =>
      prev.map((row) =>
        row.Tar_Cod === t.Tar_Cod
          ? {
              ...row,
              Tar_Estado: estado,
              ...(estado === "Finalizada" ? { Ava_Porcentaje: Math.max(row.Ava_Porcentaje || 0, 100) } : {}),
            }
          : row
      )
    );
    try {
      const res = await fetch("/api/tareas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update",
          Ses_Dat_Dis: db,
          Tar_Cod: t.Tar_Cod,
          estado,
        }),
      });
      const j = await res.json();
      if (!j.success) throw new Error(j.message || "No se pudo cambiar el estado");
      await loadTareas();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al mover tarea");
      await loadTareas();
    }
  };

  return (
    <>
      <Topbar title="Tareas" subtitle={isDeveloper ? "Creadas por ti" : "Asignaciones y seguimiento"} showDbSelector={false} />
      <main className="flex min-h-[calc(100dvh-3.5rem)] w-full min-w-0 flex-col sm:h-[calc(100dvh-3.5rem)] sm:min-h-0 sm:overflow-hidden">
        <div className="mx-auto flex min-h-0 w-full min-w-0 max-w-[1400px] lg:max-w-none flex-1 flex-col px-4 py-3 sm:px-6 sm:py-4">
        <FilterBar className="mb-3">
          <div className="relative w-full min-w-0 sm:w-[240px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-9 min-h-0 pl-9 text-sm"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Buscar tarea..."
            />
          </div>
          <Select
            value={filtroEstado}
            onChange={(e) => setFiltroEstado(e.target.value)}
            wrapperClassName="w-full sm:w-[180px]"
            className="h-9 min-h-0 w-full py-0 text-sm"
          >
            <option value="todos">Todos los estados</option>
            <option value="Pendiente">Pendiente</option>
            <option value="Asignado">Asignado</option>
            <option value="En Proceso">En Proceso</option>
            <option value="Standby">Standby</option>
            <option value="Finalizada">Finalizada</option>
          </Select>
          <Select
            aria-label="Filtrar por usuario asignado"
            value={filtroUsuario}
            onChange={(e) => setFiltroUsuario(e.target.value)}
            wrapperClassName="w-full sm:w-[200px]"
            className="h-9 min-h-0 w-full py-0 text-sm"
          >
            <option value="">Todos los usuarios</option>
            {cols.map((c) => (
              <option key={c.Per_Cod} value={c.Per_Cod}>{c.Nombre}</option>
            ))}
          </Select>
          <Select
            aria-label="Filtrar por plazo"
            value={filtroPlazo}
            onChange={(e) => setFiltroPlazo(e.target.value)}
            wrapperClassName="w-full sm:w-[170px]"
            className="h-9 min-h-0 w-full py-0 text-sm"
          >
            <option value="todos">Todos los plazos</option>
            <option value="Diaria">Diaria (1 día)</option>
            <option value="Semanal">Semanal (hasta 7 días)</option>
            <option value="Mensual">Mensual (+1 semana)</option>
            <option value="Standby">Standby (en pausa)</option>
            <option value="Sin fechas">Sin fechas</option>
          </Select>
          <div
            role="group"
            aria-label="Filtrar por proyecto"
            className="flex h-9 max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-border/70 bg-muted/40 px-1 shadow-sm"
          >
            {([
              ["todos", "Todos"],
              ...Object.entries(TAREA_PROYECTOS),
              ["sin", "Sin proyecto"],
            ] as Array<[typeof filtroProyecto, string]>).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filtroProyecto === id}
                onClick={() => setFiltroProyecto(id)}
                className={cn(
                  "min-h-11 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-bold transition-colors sm:min-h-0",
                  filtroProyecto === id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex h-9 max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-border/70 bg-muted/40 px-1 shadow-sm">
            <button
              type="button"
              onClick={() => setTodasLasFechas(true)}
              className={cn(
                "min-h-11 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-bold transition-colors sm:min-h-0",
                todasLasFechas ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              )}
            >
              Todas
            </button>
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
                    "min-h-11 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-bold transition-colors sm:min-h-0",
                    activo ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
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
          />
          <ViewModeToggle value={viewMode} onChange={setViewMode} withKanban />
          <Button
            type="button"
            variant="secondary"
            className="h-9"
            onClick={() => void loadTareas()}
            disabled={loading}
          >
            <RefreshCw className={loading ? "animate-spin" : ""} />
            Actualizar
          </Button>
          {canCreate && <Button
            type="button"
            className="h-9"
            onClick={async () => {
              resetForm();
              if (canAssign) await loadCols();
              setFormOpen(true);
            }}
          >
            <Plus />
            Nueva tarea
          </Button>}
        </FilterBar>

        {error && (
          <div className="mb-4 shrink-0">
            <Alert variant="destructive">{error}</Alert>
          </div>
        )}
        {linkError && (
          <div className="mb-4 shrink-0">
            <Alert variant="destructive">{linkError}</Alert>
          </div>
        )}

        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm max-sm:flex-none",
            displayMode === "kanban" ? "p-2 sm:p-3" : "p-3 sm:p-4"
          )}
        >
          {displayMode === "kanban" ? (
            <KanbanBoard
              tareas={tareas}
              loading={loading}
              onAvance={canAvance ? openAvance : undefined}
              onMoveEstado={moveEstado}
              canMoveEstado={(t, estado) => canAvance && (!isDeveloper || estado !== "Asignado" || t.Asignados.length > 0)}
              onOpen={openDetalle}
              className="h-[min(68dvh,38rem)] min-h-[20rem] flex-none sm:h-auto sm:min-h-0 sm:flex-1"
            />
          ) : displayMode === "grid" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 overflow-y-auto max-sm:overflow-visible">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {pager.slice.map((t) => (
                  <div
                    key={t.Tar_Cod}
                    role="button"
                    tabIndex={0}
                    onClick={() => openDetalle(t)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openDetalle(t);
                      }
                    }}
                    className="cursor-pointer rounded-xl border border-border/70 bg-background p-3.5 text-left shadow-sm transition-colors hover:border-primary/30 hover:bg-accent/40"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[11px] text-muted-foreground">#{t.Tar_Cod}</span>
                        <TicketVinculadoChip tickets={t.Tickets_Vinculados} />
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        <PlazoBadge inicio={t.Tar_Fecha_Inicio} fin={t.Tar_Fecha_Fin} estado={t.Tar_Estado} />
                        <PrioridadBadge prioridad={t.Tar_Prioridad} />
                      </span>
                    </div>
                    <div className="line-clamp-2 text-sm font-bold">{t.Tar_Titulo}</div>
                    {t.Tar_Proyecto && (
                      <div className="mt-1 text-xs text-muted-foreground">{TAREA_PROYECTOS[t.Tar_Proyecto]}</div>
                    )}
                    {t.Tar_Descripcion && (
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                        {plainTextFromHtml(t.Tar_Descripcion)}
                      </p>
                    )}
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <EstadoBadge estado={t.Tar_Estado} />
                      <span className="text-[11px] text-muted-foreground">Fin {fmtDate(t.Tar_Fecha_Fin)}</span>
                    </div>
                    <div className="mt-2 text-[11px] text-muted-foreground">
                      {t.Asignados.length
                        ? t.Asignados.map((a) => a.Nombre).join(", ")
                        : "Sin asignar"}
                    </div>
                    <div className="mt-3 flex items-center gap-2">
                      <Progress value={Math.min(100, t.Ava_Porcentaje || 0)} className="h-2 flex-1" />
                      <span className="text-xs font-bold tabular-nums">{t.Ava_Porcentaje || 0}%</span>
                    </div>
                    {canAvance && <div className="mt-3">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="w-full"
                        onClick={(e) => {
                          e.stopPropagation();
                          openAvance(t);
                        }}
                      >
                        Registrar avance
                      </Button>
                    </div>}
                  </div>
                ))}
              </div>
              {!loading && tareas.length === 0 && (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  No hay tareas en esta BD / filtro.
                </p>
              )}
              </div>
              <PaginationBar
                className="shrink-0"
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
          ) : (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div className="flex min-h-0 min-w-0 flex-1 flex-col [&>div]:min-h-0 [&>div]:flex-1">
                <Table className="min-w-[860px]">
                  <TableHeader className="sticky top-0 z-10 bg-muted/90 backdrop-blur-sm">
                    <TableRow className="border-border hover:bg-transparent">
                      <TableHead className="w-16 whitespace-nowrap">#</TableHead>
                      <TableHead className="min-w-[220px]">Tarea</TableHead>
                      <TableHead className="min-w-[140px]">Asignados</TableHead>
                      <TableHead className="w-[100px] whitespace-nowrap">Prioridad</TableHead>
                      <TableHead className="w-[120px] whitespace-nowrap">Estado</TableHead>
                      <TableHead className="w-[110px] whitespace-nowrap">Fin</TableHead>
                      <TableHead className="w-[140px] whitespace-nowrap">Avance</TableHead>
                      <TableHead className="w-[110px] whitespace-nowrap text-right">
                        Acciones
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pager.slice.map((t) => (
                      <TableRow key={t.Tar_Cod} className="cursor-pointer" onClick={() => openDetalle(t)}>
                        <TableCell className="whitespace-nowrap font-mono text-muted-foreground">
                          {t.Tar_Cod}
                        </TableCell>
                        <TableCell className="min-w-[260px]">
                          <div className="font-semibold leading-snug">{t.Tar_Titulo}</div>
                          {t.Tar_Proyecto && (
                            <div className="mt-1 text-xs text-muted-foreground">{TAREA_PROYECTOS[t.Tar_Proyecto]}</div>
                          )}
                          <TicketVinculadoChip tickets={t.Tickets_Vinculados} className="mt-1" />
                          {t.Tar_Descripcion && (
                            <div className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                              {plainTextFromHtml(t.Tar_Descripcion)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="min-w-[160px] text-xs text-muted-foreground">
                          {t.Asignados.length
                            ? t.Asignados.map((a) => a.Nombre).join(", ")
                            : "Sin asignar"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <PrioridadBadge prioridad={t.Tar_Prioridad} />
                            <PlazoBadge inicio={t.Tar_Fecha_Inicio} fin={t.Tar_Fecha_Fin} estado={t.Tar_Estado} />
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <EstadoBadge estado={t.Tar_Estado} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {fmtDate(t.Tar_Fecha_Fin)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <div className="flex min-w-[120px] items-center gap-2">
                            <Progress value={Math.min(100, t.Ava_Porcentaje || 0)} className="h-2 w-20" />
                            <span className="text-xs font-bold tabular-nums">{t.Ava_Porcentaje || 0}%</span>
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex flex-nowrap items-center justify-end gap-1.5 whitespace-nowrap">
                            {canAvance && <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="shrink-0"
                              onClick={(e) => {
                                e.stopPropagation();
                                openAvance(t);
                              }}
                            >
                              Avance
                            </Button>}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                    {!loading && tareas.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={8} className="py-10 text-center text-muted-foreground">
                          No hay tareas en esta BD / filtro.
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
              <PaginationBar
                className="shrink-0"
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
        </div>
        </div>

        {loading && (
          <div className="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-full bg-slate-900 px-4 py-2 text-xs font-semibold text-white shadow-lg">
            <Loader2 className="size-3.5 animate-spin" />
            Cargando...
          </div>
        )}

        <Dialog
          open={formOpen}
          onOpenChange={(open) => {
            if (!open && formSaving) return;
            setFormOpen(open);
            if (!open) {
              resetForm();
            }
          }}
        >
          <DialogContent className="max-h-[92dvh] max-w-lg overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Nueva tarea</DialogTitle>
              <DialogDescription>
                Crea e indica complejidad.
                {canAssign && " Opcionalmente asigna a un miembro del equipo."}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              {formError ? <Alert variant="destructive">{formError}</Alert> : null}
              <div className="space-y-2">
                <Label>Titulo</Label>
                <Input
                  placeholder="Titulo"
                  value={formTitulo}
                  onChange={(e) => {
                    setFormTitulo(e.target.value);
                    if (formError) setFormError("");
                  }}
                  disabled={formSaving}
                />
              </div>
              <div className="space-y-2">
                <Label>Descripcion</Label>
                <RichTextEditor
                  value={formDesc}
                  onChange={setFormDesc}
                  disabled={formSaving}
                  placeholder="Describe la tarea, pega archivos o escribe @ para mencionar a alguien."
                  mentionSource={fuenteMenciones()}
                  uploadFile={async (file) => {
                    const attachments = pastedAttachments.current;
                    const adjunto = await subirAdjuntoEditor(file);
                    attachments.set(adjunto.ruta, adjunto);
                    return adjunto;
                  }}
                  onUploadStateChange={setFormUploads}
                />
              </div>
              <TareaProyectoSelect
                id="nueva-tarea-proyecto"
                value={formProyecto}
                onChange={setFormProyecto}
                disabled={formSaving}
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Prioridad</Label>
                  <Select value={formPrio} onChange={(e) => setFormPrio(e.target.value)} disabled={formSaving}>
                    <option>Alta</option>
                    <option>Media</option>
                    <option>Baja</option>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Complejidad</Label>
                  <Select
                    value={formComplejidad}
                    onChange={(e) => setFormComplejidad(e.target.value)}
                    disabled={formSaving}
                  >
                    <option>Baja</option>
                    <option>Media</option>
                    <option>Alta</option>
                    <option>Muy alta</option>
                  </Select>
                </div>
              </div>
              <div className="space-y-2">
                <Label>Plazo de la tarea</Label>
                <PlazoSelector
                  inicio={hoyFecha()}
                  fechaFin={formFin}
                  enStandby={formStandby}
                  disabled={formSaving}
                  onSelect={(plazo, fin) => {
                    setFormFin(fin);
                    // Standby: la tarea nace en pausa y sin fecha de fin.
                    setFormStandby(plazo === "Standby");
                  }}
                />
                <Label className="mt-2 block">Fecha fin</Label>
                <DatePicker
                  value={formFin}
                  onChange={(v) => {
                    setFormFin(v);
                    if (v) setFormStandby(false);
                  }}
                  disabled={formSaving}
                  allowClear
                  placeholder="Sin fecha limite"
                />
                {formFin && (
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-muted-foreground">Plazo:</span>
                    <PlazoBadge inicio={hoyFecha()} fin={formFin} estado={formStandby ? "Standby" : null} />
                  </div>
                )}
              </div>
              {canAssign && <div className="space-y-2">
                <Label>Asignar a (equipo)</Label>
                <Select value={formPer} onChange={(e) => setFormPer(e.target.value)} disabled={formSaving}>
                  <option value="">Sin asignar</option>
                  {cols.map((c) => (
                    <option key={c.Per_Cod} value={c.Per_Cod}>
                      {c.Nombre}
                      {c.Rol === "atencion" ? ` · ${roleLabel(c.Rol)}` : ""}
                    </option>
                  ))}
                </Select>
              </div>}
              {canEdit && <div className="space-y-2">
                <Label>Archivos adjuntos (descripcion)</Label>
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
                  disabled={formSaving}
                  onClick={() => fotoRef.current?.click()}
                >
                  <ImagePlus className="size-4" />
                  Adjuntar archivos
                  {formFotos.length > 0 ? ` (${formFotos.length})` : ""}
                </Button>
                {formFotos.length > 0 && (
                  <div className="grid grid-cols-3 gap-2">
                    {formFotos.map((f, i) => (
                      <div key={`${f.name}-${i}`} className="relative overflow-hidden rounded-lg border border-border/70">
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
                          aria-label="Quitar archivo"
                        >
                          <X className="size-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <p className="text-[11px] text-muted-foreground">
                  Sin limite de cantidad · {EVIDENCIA_HELP}
                </p>
              </div>}
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => { resetForm(); setFormOpen(false); }} disabled={formSaving}>
                Cancelar
              </Button>
              <Button type="button" onClick={() => void crearTarea()} disabled={formSaving || formUploads > 0}>
                {formSaving ? (
                  <>
                    <Loader2 className="animate-spin" />
                    Guardando...
                  </>
                ) : (
                  "Guardar"
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <TareaDetalleDialog
          tarea={detalleOpen}
          detailUrl={(cod) => `/api/tareas?Ses_Dat_Dis=${encodeURIComponent(db)}&detalle=${cod}`}
          onClose={() => { setDetalleCod(null); setLinkedTarea(null); clearDetailLink(); }}
          onRegistrarAvance={openAvance}
          editExtraBody={{ Ses_Dat_Dis: db }}
          onSaved={async () => {
            await loadTareas();
            setDetalleReload((n) => n + 1);
          }}
          reloadKey={detalleReload}
        />

        <AvanceDialog
          tarea={avanceOpen}
          endpoint="/api/tareas"
          extraBody={{ Ses_Dat_Dis: db }}
          requireDescripcion={false}
          onClose={() => setAvanceCod(null)}
          onSaved={async () => {
            await loadTareas();
            setDetalleReload((n) => n + 1);
          }}
        />
      </main>
    </>
  );
}
