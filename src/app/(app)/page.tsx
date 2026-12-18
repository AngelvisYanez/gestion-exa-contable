"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ClipboardList, LayoutGrid, Loader2, Pencil, RefreshCw, Settings2, Ticket } from "lucide-react";
import Topbar from "@/components/layout/Topbar";
import { CustomizeWidgetsDialog } from "@/components/dashboard/customize-dialog";
import { useDashboardPrefs } from "@/components/dashboard/dashboard-grid";
import {
  ActividadWidget,
  AvancePersonaWidget,
  CargaAsignadoWidget,
  CumplimientoWidget,
  EquipoColaWidget,
  ManagerAccesosWidget,
  ManagerKpisWidget,
  OverallWidget,
} from "@/components/dashboard/metric-widgets";
import {
  ApexEstadoWidget,
  ApoyoTareasWidget,
  ComparativaRendimientoWidget,
  RendimientoBarrasWidget,
  RendimientoOndaWidget,
  RendimientoRadarWidget,
} from "@/components/dashboard/apex-widgets";
import {
  AtrasadasDetalleWidget,
  AvanceSinActividadWidget,
  BacklogWidget,
  BasesWidget,
  CargaJustaWidget,
  CicloWidget,
  ComplejidadWidget,
  CreadorEjecutorWidget,
  EsfuerzoWidget,
  HorarioWidget,
  HorasTareaWidget,
  ProcesosWidget,
  PuntualidadWidget,
  ReaperturaWidget,
  StandbyWidget,
} from "@/components/dashboard/metricas-extra-widgets";
import { DateRangeFilter, diaDesdePreset, type DateRangeValue } from "@/components/date-range-filter";
import { hoyFecha } from "@/lib/timezone";
import { DeveloperFilter } from "@/components/developer-filter";
import { useAuth } from "@/contexts/AuthContext";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { useNotifications } from "@/contexts/NotificationsContext";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DevDashboard } from "@/components/dashboard/dev-dashboard";
import { ExportarRendimiento } from "@/components/dashboard/exportar-rendimiento";
import { useTicketsSinAsignar } from "@/hooks/use-tickets-sin-asignar";
import type { DashboardMetrics } from "@/lib/dashboard";

const DashboardGrid = dynamic(
  () => import("@/components/dashboard/dashboard-grid").then((m) => m.DashboardGrid),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
        Cargando dashboard...
      </div>
    ),
  }
);

type Metrics = DashboardMetrics & {
  db: string;
};

export default function HomePage() {
  const { db, user, projects, loading: authLoading } = useAuth();
  const { lastTaskEventAt } = useNotifications();
  const empCod = 96;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [m, setM] = useState<Metrics | null>(null);
  const [rango, setRango] = useState<DateRangeValue>(() => diaDesdePreset("hoy"));
  const [seleccion, setSeleccion] = useState<{ db: string; codigo: number | null } | null>(null);
  const [revision, setRevision] = useState(0);
  const perCod = seleccion?.db === db ? seleccion.codigo : null;
  const datosProyecto = m?.db === db ? m : null;

  const [editMode, setEditMode] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const { prefs, setPrefs, ready } = useDashboardPrefs("manager");

  const isDev = user?.role === "developer";
  const isAtencion = user?.role === "atencion";
  const ticketsSinAsignar = useTicketsSinAsignar(
    !authLoading && !isDev && !isAtencion && hasRolePermission(user, "tickets.ver"),
  );

  useEffect(() => {
    if (authLoading || isDev || isAtencion || !user) return;
    const request = new AbortController();
    const { signal } = request;
    setLoading(true);
    setError("");
    const qs = new URLSearchParams({
      Ses_Dat_Dis: db, Emp_Cod: String(empCod), desde: rango.desde, hasta: rango.hasta,
    });
    if (perCod) qs.set("Per_Cod", String(perCod));
    async function load() {
      try {
        const res = await fetch(`/api/dashboard?${qs}`, { signal });
        const j = await res.json();
        if (signal.aborted) return;
        if (!res.ok || !j.success) throw new Error(j.message || "Error al cargar las métricas");
        const datos: Metrics = j;
        if (datos.db !== db) throw new Error("El proyecto seleccionado no está disponible.");
        setM(datos);
        if (datos.filtro.perCod !== perCod) setSeleccion({ db, codigo: datos.filtro.perCod });
        if (datos.rango.desde !== rango.desde || datos.rango.hasta !== rango.hasta) {
          setRango({ desde: datos.rango.desde, hasta: datos.rango.hasta });
        }
      } catch (e) {
        if (!signal.aborted) setError(e instanceof Error ? e.message : "Error al cargar las métricas");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => request.abort();
  }, [db, empCod, rango.desde, rango.hasta, perCod, isDev, isAtencion, authLoading, user, revision]);

  useEffect(() => {
    if (isDev || isAtencion || authLoading || !lastTaskEventAt) return;
    const t = setTimeout(() => setRevision((n) => n + 1), 500);
    return () => clearTimeout(t);
  }, [lastTaskEventAt, isDev, isAtencion, authLoading]);

  if (authLoading) {
    return (
      <>
        <Topbar title="Dashboard" subtitle="Cargando..." />
        <main className="mx-auto flex w-full min-w-0 max-w-[1400px] lg:max-w-none items-center justify-center px-4 py-24">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </main>
      </>
    );
  }

  if (isDev) {
    return (
      <>
        <Topbar title="Dashboard" subtitle={user?.name || "Tu resumen personal"} />
        <main className="mx-auto w-full min-w-0 max-w-[1400px] lg:max-w-none animate-fade-in px-3 py-4 sm:px-6 sm:py-6">
          <DevDashboard userName={user?.name} />
        </main>
      </>
    );
  }

  if (isAtencion) {
    return (
      <>
        <Topbar title="Atencion al cliente" subtitle={user?.name || "Asignacion"} />
        <main className="mx-auto w-full min-w-0 max-w-3xl lg:max-w-none animate-fade-in space-y-4 px-4 py-6 sm:px-6">
          <p className="text-sm text-brand-gray-600">
            Accede a los modulos habilitados para tu rol. El encargado puede ajustar estos permisos en
            Configuracion &gt; Usuarios.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {hasRolePermission(user, "tareas.ver") &&
            <Link
              href="/tareas"
              className="rounded-xl border border-brand-gray-200 bg-white p-4 transition hover:border-brand-red/40"
            >
              <ClipboardList className="mb-2 size-5 text-brand-red" />
              <p className="font-bold text-brand-gray-900">Tareas</p>
              <p className="text-xs text-brand-gray-500">Gestion de tareas</p>
            </Link>}
            {hasRolePermission(user, "tickets.ver") &&
            <Link
              href="/tickets"
              className="rounded-xl border border-brand-gray-200 bg-white p-4 transition hover:border-brand-red/40"
            >
              <Ticket className="mb-2 size-5 text-brand-red" />
              <p className="font-bold text-brand-gray-900">Tickets</p>
              <p className="text-xs text-brand-gray-500">Bandeja de tickets</p>
            </Link>}
          </div>
        </main>
      </>
    );
  }

  const k = m?.kpis;
  const bounds = datosProyecto?.rango;
  const devs = datosProyecto?.desarrolladores ?? [];
  const selectedDev = devs.find((d) => d.Per_Cod === perCod);
  const datosCoinciden = !!datosProyecto
    && datosProyecto.rango.desde === rango.desde && datosProyecto.rango.hasta === rango.hasta
    && datosProyecto.filtro.perCod === perCod;
  const exportReady = datosCoinciden && !loading && !error;
  const avances = datosCoinciden ? m?.serieEquipo.reduce((total, dia) => total + dia.avances, 0) ?? 0 : 0;
  const cierres = datosCoinciden ? m?.serieEquipo.reduce((total, dia) => total + dia.completadas, 0) ?? 0 : 0;
  const projectName = projects.find((p) => p.dbDis === db || p.id === db)?.name || db;

  const renderWidget = (id: string) => {
    switch (id) {
      case "kpis":
        return <ManagerKpisWidget kpis={k || null} />;
      case "overall":
        return <OverallWidget kpis={k || null} />;
      case "cumplimiento":
        return <CumplimientoWidget kpis={k || null} />;
      case "equipo-cola":
        return (
          <EquipoColaWidget
            online={m?.online ?? null}
            ausente={m?.ausente ?? null}
            offline={m?.offline ?? null}
            sinAsignar={m?.sinAsignar ?? 0}
            ticketsSinAsignar={ticketsSinAsignar}
          />
        );
      case "accesos":
        return <ManagerAccesosWidget ticketsSinAsignar={ticketsSinAsignar} />;
      case "chart-estado":
        return (
          <ApexEstadoWidget
            slices={m?.porEstado || []}
            centerLabel="tareas"
          />
        );
      case "chart-prioridad":
        return (
          <ApexEstadoWidget
            slices={m?.porPrioridad || []}
            centerLabel="prio"
          />
        );
      case "chart-plazo":
        return (
          <ApexEstadoWidget
            slices={m?.porPlazo || []}
            centerLabel="plazo"
          />
        );
      case "actividad":
        return <ActividadWidget />;
      case "rendimiento-onda":
        return <RendimientoOndaWidget serie={m?.serieEquipo || []} />;
      case "rendimiento-barras":
        return <RendimientoBarrasWidget rows={m?.porAsignado || []} />;
      case "rendimiento-radar":
        return <RendimientoRadarWidget rows={m?.porAsignado || []} />;
      case "comparativa-rendimiento":
        return <ComparativaRendimientoWidget rows={m?.porAsignado ?? []} corte={rango.hasta} />;
      case "apoyo-tareas":
        return <ApoyoTareasWidget rows={m?.apoyos || []} />;
      case "carga-asignado":
        return <CargaAsignadoWidget rows={m?.porAsignado || []} />;
      case "avance-persona":
        return <AvancePersonaWidget rows={m?.porAsignado || []} />;
      case "atrasadas-detalle":
        return <AtrasadasDetalleWidget tareas={m?.atrasadasList || []} />;
      case "ciclo":
        return (
          <CicloWidget
            ciclo={
              m?.ciclo || {
                muestra: 0,
                promedio_dias: 0,
                mediana_dias: 0,
                minimo_dias: 0,
                maximo_dias: 0,
                por_plazo: {
                  Diaria: { muestra: 0, promedio_dias: 0 },
                  Semanal: { muestra: 0, promedio_dias: 0 },
                  Mensual: { muestra: 0, promedio_dias: 0 },
                  "Sin fechas": { muestra: 0, promedio_dias: 0 },
                },
              }
            }
          />
        );
      case "puntualidad":
        return (
          <PuntualidadWidget
            puntualidad={
              m?.puntualidad || {
                muestra: 0,
                a_tiempo: 0,
                tarde: 0,
                pct: 0,
                desvio_promedio: 0,
                por_plazo: {
                  Diaria: { muestra: 0, a_tiempo: 0, pct: 0 },
                  Semanal: { muestra: 0, a_tiempo: 0, pct: 0 },
                  Mensual: { muestra: 0, a_tiempo: 0, pct: 0 },
                  "Sin fechas": { muestra: 0, a_tiempo: 0, pct: 0 },
                },
              }
            }
          />
        );
      case "standby":
        return (
          <StandbyWidget
            standby={m?.standby || { total: 0, antiguedad_promedio: 0, tareas: [] }}
          />
        );
      case "backlog":
        return (
          <BacklogWidget
            backlog={
              m?.backlog || {
                abiertas: 0,
                cerradas_rango: 0,
                dias_rango: 1,
                ritmo_dia: 0,
                eta_dias: null,
                eta_fecha: null,
              }
            }
          />
        );
      case "creador-ejecutor":
        return <CreadorEjecutorWidget rows={m?.creadorEjecutor || []} />;
      case "carga-justa":
        return (
          <CargaJustaWidget
            carga={
              m?.cargaJusta || {
                desviacion: 0,
                coeficiente: 0,
                promedio: 0,
                maximo: 0,
                minimo: 0,
                indice: 100,
                personas: [],
              }
            }
          />
        );
      case "reapertura":
        return (
          <ReaperturaWidget
            reapertura={m?.reapertura ?? null}
          />
        );
      case "complejidad":
        return <ComplejidadWidget complejidad={m?.complejidad || { filas: [] }} />;
      case "esfuerzo":
        if (!m?.esfuerzoDisponible) return <p className="text-xs text-muted-foreground">Telemetria no disponible</p>;
        return <EsfuerzoWidget rows={m?.esfuerzo || []} />;
      case "horas-tarea":
        if (!m?.esfuerzoDisponible) return <p className="text-xs text-muted-foreground">Telemetria no disponible</p>;
        return <HorasTareaWidget rows={m?.horasTarea || []} />;
      case "procesos":
        if (!m?.esfuerzoDisponible) return <p className="text-xs text-muted-foreground">Telemetria no disponible</p>;
        return <ProcesosWidget rows={m?.procesos || []} />;
      case "horario":
        if (!m?.esfuerzoDisponible) return <p className="text-xs text-muted-foreground">Telemetria no disponible</p>;
        return <HorarioWidget rows={m?.horario || []} />;
      case "avance-sin-actividad":
        return (
          <AvanceSinActividadWidget
            data={m?.avanceSinActividad ?? null}
          />
        );
      case "bases":
        return <BasesWidget rows={m?.bases || []} />;
      default:
        return null;
    }
  };

  return (
    <>
      <Topbar title="Dashboard" subtitle={user?.name || "Metricas del proyecto"} />
      <main className="mx-auto w-full min-w-0 max-w-[1400px] lg:max-w-none animate-fade-in px-3 py-4 sm:px-6 sm:py-6">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-lg font-bold tracking-tight text-brand-gray-900">
              Resumen operativo
            </h1>
            <p className="text-sm text-muted-foreground">
              {selectedDev?.Nombre || projectName}
            </p>
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            <Button type="button" variant="secondary" className="h-10 flex-1 sm:flex-none" onClick={() => setRevision((n) => n + 1)} disabled={loading}>
              <RefreshCw className={loading ? "animate-spin" : ""} />
              Actualizar
            </Button>
            <Button
              type="button"
              variant={editMode ? "default" : "outline"}
              className="hidden h-10 lg:inline-flex"
              onClick={() => setEditMode((v) => !v)}
            >
              <Pencil />
              {editMode ? "Terminar edicion" : "Editar layout"}
            </Button>
            <Button type="button" variant="secondary" className="h-10 flex-1 sm:flex-none" onClick={() => setCustomizeOpen(true)}>
              <Settings2 />
              <span className="sm:hidden">Widgets</span>
              <span className="hidden sm:inline">Personalizar</span>
            </Button>
          </div>
        </div>

        <div className="mb-4 flex flex-wrap items-center gap-3">
          <DateRangeFilter
            value={rango}
            max={hoyFecha()}
            showPresets
            onChange={setRango}
          />
          {bounds && (
            <Button type="button" variant="outline" size="sm"
              aria-pressed={rango.desde === bounds.min && rango.hasta === bounds.max}
              onClick={() => setRango({ desde: bounds.min, hasta: bounds.max })}>
              Todo
            </Button>
          )}
          <DeveloperFilter
            value={perCod}
            options={devs}
            onChange={(codigo) => setSeleccion({ db, codigo })}
            disabled={!datosProyecto}
          />
          <ExportarRendimiento
            metrics={m}
            proyecto={{ db: m?.db || db, nombre: projectName }}
            disabled={!exportReady}
          />
          {editMode && (
            <Badge variant="info" className="hidden h-9 gap-1 lg:inline-flex">
              <LayoutGrid className="size-3" />
              Arrastra por el encabezado · redimensiona desde la esquina
            </Badge>
          )}
        </div>

        {error && (
          <div className="mb-4">
            <Alert variant="destructive">{error}</Alert>
          </div>
        )}

        {datosCoinciden && !error && (
          <div className="mb-4 space-y-1 text-sm text-muted-foreground">
            <p><strong className="text-foreground">Estado al {rango.hasta}</strong> · {avances} avances registrados y {cierres} cierres del período ({rango.desde} al {rango.hasta}).</p>
            <p className="text-xs">Estado calculado con las fechas y avances disponibles. El desglose usa las asignaciones vigentes.</p>
            {k?.total === 0 && avances === 0 && cierres === 0 && <p>Sin tareas ni actividad de tareas para este período.</p>}
          </div>
        )}

        {exportReady && m?.monitoreo?.telemetria_consultada
          && !m.monitoreo.desarrolladores.some((p) => p.registros > 0) && (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            <p className="min-w-0 flex-1">
              No hay telemetría del {m.rango.desde} al {m.rango.hasta}.
              {m.monitoreo.rango_disponible
                ? ` Hay registros disponibles del ${m.monitoreo.rango_disponible.desde} al ${m.monitoreo.rango_disponible.hasta}.`
                : " No se dispone de un período con registros para esta selección en el proyecto."}
            </p>
            {m.monitoreo.rango_disponible && (
              <Button type="button" variant="outline" size="sm" onClick={() => setRango(m.monitoreo.rango_disponible!)}>
                Ver período con telemetría
              </Button>
            )}
          </div>
        )}

        {ready && datosCoinciden && !error && (
          <DashboardGrid
            role="manager"
            editMode={editMode}
            prefs={prefs}
            onPrefsChange={setPrefs}
            renderWidget={renderWidget}
          />
        )}
        {ready && (!datosCoinciden || error) && prefs.enabled.includes("accesos") && (
          <div className="max-w-xs"><ManagerAccesosWidget ticketsSinAsignar={ticketsSinAsignar} /></div>
        )}

        <CustomizeWidgetsDialog
          role="manager"
          open={customizeOpen}
          onOpenChange={setCustomizeOpen}
          prefs={prefs}
          onPrefsChange={setPrefs}
        />

        {(loading || (!datosCoinciden && !error)) && (
          <div role="status" className="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-full bg-slate-900 px-4 py-2 text-xs font-semibold text-white shadow-lg">
            <Loader2 className="size-3.5 animate-spin" />
            Cargando métricas…
          </div>
        )}
      </main>
    </>
  );
}
