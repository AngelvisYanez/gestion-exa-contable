"use client";

import { useId, useState } from "react";
import { Select } from "@/components/ui/select";
import {
  ApexDonutChart,
  ApoyoRankingChart,
  TeamBarsChart,
  TeamRadarChart,
  TeamWaveChart,
} from "@/components/charts/apex-team-charts";
import type { ApoyoDev, AssigneeMetric, TeamDayPoint } from "@/lib/dashboard";
import type { Slice } from "@/components/dashboard/metric-widgets";
import { CATEGORIAS_PLAZO, type CategoriaPlazo } from "@/lib/plazo-tarea";
import { APP_LOCALE } from "@/lib/timezone";

const PLAZOS_LABELS: Record<CategoriaPlazo, string> = {
  Diaria: "Diarias",
  Semanal: "Semanales",
  Mensual: "Mensuales",
  "Sin fechas": "Sin fechas",
};

const formatoCumplimiento = new Intl.NumberFormat(APP_LOCALE, {
  style: "percent", maximumFractionDigits: 1,
});

export function RendimientoOndaWidget({ serie }: { serie: TeamDayPoint[] }) {
  const totalAvances = serie.reduce((s, d) => s + d.avances, 0);
  const totalHechas = serie.reduce((s, d) => s + d.completadas, 0);
  const diasConDatos = serie.filter((d) => d.avances > 0 || d.completadas > 0).length;
  return (
    <div className="flex h-full min-h-0 flex-col gap-1 overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <span className="size-2 rounded-full bg-sky-600" />
          <strong className="text-sky-700">{totalAvances}</strong> avances
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="size-2 rounded-full bg-emerald-600" />
          <strong className="text-emerald-700">{totalHechas}</strong> cierres del período
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="size-2 rounded-full bg-red-700" />
          avance promedio del día
        </span>
        <span className="text-muted-foreground/80">
          {diasConDatos ? `${diasConDatos} dia(s) con actividad` : "sin actividad en el rango"}
        </span>
      </div>
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0">
          <TeamWaveChart serie={serie} height="100%" />
        </div>
      </div>
    </div>
  );
}

export function RendimientoBarrasWidget({ rows }: { rows: AssigneeMetric[] }) {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <p className="mb-1 shrink-0 text-[10px] text-muted-foreground">
        Carga por persona · total / hechas / proceso
      </p>
      <div className="min-h-0 flex-1">
        <TeamBarsChart rows={rows} height={250} />
      </div>
    </div>
  );
}

export function RendimientoRadarWidget({ rows }: { rows: AssigneeMetric[] }) {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <p className="mb-1 shrink-0 text-[10px] text-muted-foreground">
        Comparativa relativa (top 5) · carga, cumplim., avance, proceso, pendientes
      </p>
      <div className="min-h-0 flex-1">
        <TeamRadarChart rows={rows} height={260} />
      </div>
    </div>
  );
}

export function ApexEstadoWidget({
  slices,
  centerLabel = "tareas",
}: {
  slices: Slice[];
  centerLabel?: string;
}) {
  return (
    <div className="h-full min-h-0 overflow-hidden">
      <ApexDonutChart slices={slices} height={230} centerLabel={centerLabel} />
    </div>
  );
}

export function ComparativaRendimientoWidget({ rows, corte }: { rows: AssigneeMetric[]; corte: string }) {
  const plazoId = useId();
  const [plazo, setPlazo] = useState<CategoriaPlazo | "todas">("todas");
  const personas = rows.flatMap((row) => {
    const datos = plazo === "todas" ? row : row.porPlazo?.[plazo];
    if (!datos?.total) return [];
    return [{ ...datos, Per_Cod: row.Per_Cod, Nombre: row.Nombre }];
  }).sort((a, b) =>
    b.total - a.total || a.Nombre.localeCompare(b.Nombre, APP_LOCALE) || a.Per_Cod - b.Per_Cod,
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Finalizadas al <time dateTime={corte}>{corte}</time> sobre el total asignado
        </p>
        <div className="flex items-center gap-2 text-xs font-medium">
          <label htmlFor={plazoId}>Plazo</label>
          <Select
            id={plazoId}
            className="w-auto"
            value={plazo}
            onChange={(event) => setPlazo(event.target.value as typeof plazo)}
          >
            <option value="todas">Todas</option>
            {CATEGORIAS_PLAZO.map((categoria) => (
              <option key={categoria} value={categoria}>{PLAZOS_LABELS[categoria]}</option>
            ))}
          </Select>
        </div>
      </div>
      {personas.length ? (
        <ul
          role="list"
          aria-label="Tareas finalizadas por persona"
          tabIndex={0}
          className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-2 focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          {personas.map((persona) => {
            const proporcion = persona.completadas / persona.total;
            return (
              <li key={persona.Per_Cod} className="space-y-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
                  <span className="min-w-0 break-words font-medium">{persona.Nombre}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {persona.completadas} de {persona.total} finalizadas
                    {" · "}
                    <strong className="text-foreground">{formatoCumplimiento.format(proporcion)}</strong>
                  </span>
                </div>
                <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-secondary">
                  <div className="h-full rounded-full bg-emerald-600" style={{ width: `${proporcion * 100}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground">
          Sin tareas asignadas
        </p>
      )}
    </div>
  );
}

/** Ranking de quien mas apoyo en las tareas del rango (apilado por plazo). */
export function ApoyoTareasWidget({ rows }: { rows: ApoyoDev[] }) {
  const total = rows.reduce((s, r) => s + r.total, 0);
  const lider = rows[0];
  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5 overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <span className="size-2 rounded-full bg-amber-500" />
          <strong className="text-foreground">{total}</strong> apoyo(s) registrados
        </span>
        {lider && (
          <span className="inline-flex items-center gap-1">
            <strong className="text-foreground">Mas apoyo:</strong> {lider.Nombre}
            <span className="font-bold text-amber-700">({lider.total})</span>
          </span>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0">
          <ApoyoRankingChart rows={rows} height="100%" />
        </div>
      </div>
    </div>
  );
}
