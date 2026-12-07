"use client";

import dynamic from "next/dynamic";
import { useMemo } from "react";
import type { ApexOptions } from "apexcharts";
import type { ApoyoDev, AssigneeMetric, ComparativaDev, TeamDayPoint } from "@/lib/dashboard";
import { useTheme } from "@/contexts/ThemeContext";

const ReactApexChart = dynamic(() => import("react-apexcharts").then((m) => m.default), {
  ssr: false,
  loading: () => (
    <div className="flex h-full min-h-[180px] items-center justify-center text-xs text-muted-foreground">
      Cargando grafico...
    </div>
  ),
});

const BRAND = {
  red: "#b91c1c",
  sky: "#0284c7",
  emerald: "#059669",
  amber: "#d97706",
  violet: "#7c3aed",
};

function baseChart(dark: boolean): ApexOptions {
  const ink = dark ? "#a8a29e" : "#78716c";
  const grid = dark ? "#3a3a36" : "#e7e5e4";
  return {
    chart: {
      toolbar: { show: false },
      zoom: { enabled: false },
      fontFamily: "inherit",
      animations: { enabled: true, speed: 600 },
      background: "transparent",
      foreColor: ink,
    },
    theme: { mode: dark ? "dark" : "light" },
    grid: {
      borderColor: grid,
      strokeDashArray: 4,
      padding: { left: 8, right: 8, top: 0, bottom: 0 },
    },
    dataLabels: { enabled: false },
    legend: {
      position: "top",
      horizontalAlign: "left",
      fontSize: "11px",
      fontWeight: 600,
      itemMargin: { horizontal: 8, vertical: 0 },
      labels: { colors: ink },
    },
    tooltip: {
      theme: dark ? "dark" : "light",
      style: { fontSize: "12px" },
    },
    xaxis: {
      labels: {
        style: { fontSize: "10px", colors: ink },
        rotate: 0,
        hideOverlappingLabels: true,
      },
      axisBorder: { show: false },
      axisTicks: { show: false },
    },
    yaxis: {
      labels: {
        style: { fontSize: "10px", colors: ink },
        formatter: (v) => `${Math.round(v)}`,
      },
    },
  };
}

function shortName(nombre: string) {
  const parts = nombre.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 2) return parts.join(" ") || "—";
  return `${parts[0]} ${parts[1][0]}.`;
}

/** Onda diaria de actividad y avance del equipo (serie discreta, sin interpolar ceros). */
export function TeamWaveChart({
  serie,
  height = 240,
}: {
  serie: TeamDayPoint[];
  height?: number | string;
}) {
  const { theme } = useTheme();
  const dark = theme === "dark";
  const categories = useMemo(() => serie.map((d) => d.label), [serie]);
  // Dias sin avances: null en % para no dibujar 0% falso ni tender la curva entre picos.
  const series = useMemo(
    () => [
      { name: "Avances", data: serie.map((d) => d.avances) },
      { name: "Completadas", data: serie.map((d) => d.completadas) },
      {
        name: "Avance %",
        data: serie.map((d) => (d.avances > 0 ? d.avance_promedio : null)),
      },
    ],
    [serie]
  );

  const options = useMemo<ApexOptions>(() => {
    const base = baseChart(dark);
    return {
      ...base,
      chart: {
        ...base.chart,
        type: "area",
        sparkline: { enabled: false },
        parentHeightOffset: 0,
        redrawOnParentResize: true,
      },
      colors: [BRAND.sky, BRAND.emerald, BRAND.red],
      legend: { show: false },
      // straight: la serie es por dia; smooth inventaba actividad entre ceros.
      stroke: {
        curve: "straight",
        width: [2.5, 2.5, 2],
        colors: [BRAND.sky, BRAND.emerald, BRAND.red],
      },
      fill: {
        type: ["gradient", "gradient", "solid"],
        gradient: {
          shadeIntensity: 1,
          opacityFrom: 0.4,
          opacityTo: 0.05,
          stops: [0, 90, 100],
        },
        opacity: [0.35, 0.35, 0],
      },
      markers: {
        size: [3, 3, 3],
        hover: { size: 5 },
        strokeWidth: 0,
      },
      xaxis: {
        ...base.xaxis,
        categories,
        tickAmount: Math.min(6, Math.max(2, categories.length - 1)),
      },
      yaxis: [
        {
          seriesName: "Avances",
          min: 0,
          forceNiceScale: true,
          labels: {
            style: { fontSize: "10px", colors: BRAND.sky },
            formatter: (v) => `${Math.round(v)}`,
          },
        },
        {
          seriesName: "Avances",
          show: false,
        },
        {
          seriesName: "Avance %",
          opposite: true,
          min: 0,
          max: 100,
          labels: {
            style: { fontSize: "10px", colors: BRAND.red },
            formatter: (v) => `${Math.round(v)}%`,
          },
        },
      ],
      tooltip: {
        shared: true,
        intersect: false,
        y: {
          formatter: (val, opts) => {
            if (val == null || Number.isNaN(Number(val))) return "—";
            const name = opts?.w?.globals?.seriesNames?.[opts.seriesIndex] || "";
            if (name === "Avance %") return `${val}%`;
            return `${val}`;
          },
        },
      },
    };
  }, [categories, dark]);

  if (!serie.length) {
    return (
      <p className="flex h-full items-center justify-center text-xs text-muted-foreground">
        Sin actividad en el periodo
      </p>
    );
  }

  return (
    <div className="h-full min-h-0 w-full overflow-hidden">
      <ReactApexChart type="area" height={height} series={series} options={options} />
    </div>
  );
}

/** Barras agrupadas: carga y avance por persona. */
export function TeamBarsChart({
  rows,
  height = 240,
}: {
  rows: AssigneeMetric[];
  height?: number;
}) {
  const { theme } = useTheme();
  const dark = theme === "dark";
  const ink = dark ? "#a8a29e" : "#78716c";
  const top = useMemo(() => rows.filter((r) => r.total > 0).slice(0, 8), [rows]);
  const categories = useMemo(() => top.map((r) => shortName(r.Nombre)), [top]);
  const series = useMemo(
    () => [
      { name: "Total", data: top.map((r) => r.total) },
      { name: "Completadas", data: top.map((r) => r.completadas) },
      { name: "En proceso", data: top.map((r) => r.proceso) },
    ],
    [top]
  );

  const options = useMemo<ApexOptions>(() => {
    const base = baseChart(dark);
    return {
      ...base,
      chart: { ...base.chart, type: "bar" },
      colors: [BRAND.sky, BRAND.emerald, BRAND.amber],
      plotOptions: {
        bar: {
          horizontal: false,
          columnWidth: "58%",
          borderRadius: 4,
          borderRadiusApplication: "end",
        },
      },
      xaxis: {
        ...base.xaxis,
        categories,
        labels: {
          style: { fontSize: "10px", colors: ink },
          rotate: categories.length > 5 ? -25 : 0,
          trim: true,
        },
      },
    };
  }, [categories, dark, ink]);

  if (!top.length) {
    return (
      <p className="flex h-full items-center justify-center text-xs text-muted-foreground">
        Sin asignaciones
      </p>
    );
  }

  return (
    <div className="h-full min-h-0 w-full overflow-hidden">
      <ReactApexChart type="bar" height={height} series={series} options={options} />
    </div>
  );
}

/** Radar de rendimiento relativo del equipo. */
export function TeamRadarChart({
  rows,
  height = 260,
}: {
  rows: AssigneeMetric[];
  height?: number;
}) {
  const { theme } = useTheme();
  const dark = theme === "dark";
  const ink = dark ? "#a8a29e" : "#78716c";
  const grid = dark ? "#3a3a36" : "#e7e5e4";
  const top = useMemo(() => rows.filter((r) => r.total > 0).slice(0, 5), [rows]);
  const maxTotal = Math.max(1, ...top.map((r) => r.total));

  const series = useMemo(
    () =>
      top.map((r) => ({
        name: shortName(r.Nombre),
        data: [
          Math.round((r.total / maxTotal) * 100),
          r.cumplimiento,
          r.avance_promedio,
          r.total ? Math.round((r.proceso / r.total) * 100) : 0,
          // Pendientes (antes "Hechas" repetia cumplimiento = completadas/total).
          r.total ? Math.round((r.pendientes / r.total) * 100) : 0,
        ],
      })),
    [top, maxTotal]
  );

  const options = useMemo<ApexOptions>(() => {
    const base = baseChart(dark);
    return {
      ...base,
      chart: { ...base.chart, type: "radar" },
      colors: [BRAND.sky, BRAND.emerald, BRAND.red, BRAND.violet, BRAND.amber],
      stroke: { width: 2 },
      fill: { opacity: 0.18 },
      markers: { size: 3, hover: { size: 5 } },
      xaxis: {
        categories: ["Carga", "Cumplim.", "Avance", "Proceso", "Pendientes"],
        labels: {
          style: {
            fontSize: "10px",
            colors: Array(5).fill(ink) as string[],
          },
        },
      },
      yaxis: {
        show: false,
        min: 0,
        max: 100,
      },
      plotOptions: {
        radar: {
          size: Math.min(110, Math.round(height * 0.38)),
          polygons: {
            strokeColors: grid,
            connectorColors: grid,
            fill: { colors: ["transparent", dark ? "#1c1c1a" : "#f5f5f4"] },
          },
        },
      },
      legend: {
        position: "bottom",
        fontSize: "10px",
        fontWeight: 600,
        itemMargin: { horizontal: 6, vertical: 2 },
      },
      tooltip: {
        y: { formatter: (v) => `${Math.round(v)}%` },
      },
    };
  }, [height, dark, ink, grid]);

  if (!top.length) {
    return (
      <p className="flex h-full items-center justify-center text-xs text-muted-foreground">
        Sin datos de equipo
      </p>
    );
  }

  return (
    <div className="h-full min-h-0 w-full overflow-hidden">
      <ReactApexChart type="radar" height={height} series={series} options={options} />
    </div>
  );
}

/** Donut Apex para estados / prioridad. */
export function ApexDonutChart({
  slices,
  height = 220,
  centerLabel = "total",
}: {
  slices: Array<{ label: string; value: number; color: string }>;
  height?: number;
  centerLabel?: string;
}) {
  const { theme } = useTheme();
  const dark = theme === "dark";
  const series = useMemo(() => slices.map((s) => s.value), [slices]);
  const total = useMemo(() => series.reduce((a, b) => a + b, 0), [series]);

  const options = useMemo<ApexOptions>(() => {
    const base = baseChart(dark);
    return {
      ...base,
      chart: { ...base.chart, type: "donut" },
      labels: slices.map((s) => s.label),
      colors: slices.map((s) => s.color),
      stroke: { width: 2, colors: [dark ? "#1c1c1a" : "#ffffff"] },
      legend: {
        position: "bottom",
        fontSize: "11px",
        fontWeight: 600,
        itemMargin: { horizontal: 6, vertical: 2 },
      },
      plotOptions: {
        pie: {
          donut: {
            size: "68%",
            labels: {
              show: true,
              name: { show: true, fontSize: "11px", offsetY: 14 },
              value: {
                show: true,
                fontSize: "22px",
                fontWeight: 700,
                offsetY: -8,
                formatter: () => `${total}`,
              },
              total: {
                show: true,
                label: centerLabel,
                fontSize: "10px",
                fontWeight: 700,
                color: dark ? "#a8a29e" : "#78716c",
                formatter: () => `${total}`,
              },
            },
          },
        },
      },
      dataLabels: { enabled: false },
    };
  }, [slices, centerLabel, total, dark]);

  if (!slices.length || total === 0) {
    return (
      <p className="flex h-full items-center justify-center text-xs text-muted-foreground">
        Sin datos
      </p>
    );
  }

  return (
    <div className="h-full min-h-0 w-full overflow-hidden">
      <ReactApexChart type="donut" height={height} series={series} options={options} />
    </div>
  );
}

export type ComparativaMetricKey =
  | "cumplimiento"
  | "avance_promedio"
  | "avances_dia"
  | "completadas_dia"
  | "apoyos"
  | "total";

/** Barras agrupadas: rendimiento por desarrollador separado por plazo de tarea. */
export function PlazoComparativaChart({
  rows,
  metric,
  height = 260,
}: {
  rows: ComparativaDev[];
  metric: ComparativaMetricKey;
  height?: number | string;
}) {
  const { theme } = useTheme();
  const dark = theme === "dark";
  const ink = dark ? "#a8a29e" : "#78716c";
  const top = useMemo(() => rows.slice(0, 8), [rows]);
  const categories = useMemo(() => top.map((r) => shortName(r.Nombre)), [top]);
  const isPct = metric === "cumplimiento" || metric === "avance_promedio";
  const series = useMemo(
    () =>
      (["Diaria", "Semanal", "Mensual"] as const)
        .map((plazo) => ({
          name: plazo,
          data: top.map((r) => {
            const c = r.categorias[plazo];
            const v = c ? c[metric] : 0;
            return isPct ? Math.round(v) : Math.round(v * 100) / 100;
          }),
        }))
        .filter((s) => s.data.some((v) => v > 0)),
    [top, metric, isPct]
  );

  const options = useMemo<ApexOptions>(() => {
    const base = baseChart(dark);
    return {
      ...base,
      chart: { ...base.chart, type: "bar" },
      colors: [BRAND.sky, BRAND.violet, BRAND.emerald],
      plotOptions: {
        bar: {
          horizontal: false,
          columnWidth: "62%",
          borderRadius: 3,
          borderRadiusApplication: "end",
        },
      },
      xaxis: {
        ...base.xaxis,
        categories,
        labels: {
          style: { fontSize: "10px", colors: ink },
          rotate: categories.length > 5 ? -25 : 0,
          trim: true,
        },
      },
      yaxis: {
        min: 0,
        forceNiceScale: true,
        labels: {
          style: { fontSize: "10px", colors: ink },
          formatter: (v) => (isPct ? `${Math.round(v)}%` : `${Math.round(v * 100) / 100}`),
        },
      },
      tooltip: {
        shared: true,
        intersect: false,
        y: {
          formatter: (v) => (isPct ? `${Math.round(v)}%` : `${v}`),
        },
      },
    };
  }, [categories, dark, ink, isPct]);

  const vacio = !top.some((r) =>
    (["Diaria", "Semanal", "Mensual"] as const).some((p) => (r.categorias[p]?.[metric] ?? 0) > 0)
  );
  if (vacio) {
    return (
      <p className="flex h-full items-center justify-center text-xs text-muted-foreground">
        Sin datos por plazo en el rango
      </p>
    );
  }

  return (
    <div className="h-full min-h-0 w-full overflow-hidden">
      <ReactApexChart type="bar" height={height} series={series} options={options} />
    </div>
  );
}

/** Ranking horizontal: quien apoyo mas en tareas, apilado por plazo. */
export function ApoyoRankingChart({
  rows,
  height = 260,
}: {
  rows: ApoyoDev[];
  height?: number | string;
}) {
  const { theme } = useTheme();
  const dark = theme === "dark";
  const ink = dark ? "#a8a29e" : "#78716c";
  const top = useMemo(() => [...rows].sort((a, b) => b.total - a.total).slice(0, 8).reverse(), [rows]);
  const categories = useMemo(() => top.map((r) => shortName(r.Nombre)), [top]);
  const series = useMemo(
    () =>
      (["Diaria", "Semanal", "Mensual", "Sin fechas"] as const)
        .map((plazo) => ({
          name: plazo,
          data: top.map((r) => r.categorias[plazo] || 0),
        }))
        .filter((s) => s.data.some((v) => v > 0)),
    [top]
  );

  const options = useMemo<ApexOptions>(() => {
    const base = baseChart(dark);
    return {
      ...base,
      chart: { ...base.chart, type: "bar", stacked: true },
      colors: [BRAND.sky, BRAND.violet, BRAND.emerald, BRAND.amber],
      plotOptions: {
        bar: {
          horizontal: true,
          borderRadius: 3,
          borderRadiusApplication: "end",
          barHeight: "62%",
        },
      },
      xaxis: {
        ...base.xaxis,
        categories,
        labels: { style: { fontSize: "10px", colors: ink } },
      },
      yaxis: {
        labels: { style: { fontSize: "10px", colors: ink } },
      },
      legend: { show: true, position: "top", horizontalAlign: "right", fontSize: "10px" },
      tooltip: { ...base.tooltip, shared: true, intersect: false },
    };
  }, [categories, dark, ink]);

  if (!top.some((r) => r.total > 0)) {
    return (
      <p className="flex h-full items-center justify-center text-xs text-muted-foreground">
        Aun no hay apoyos registrados en las tareas del rango
      </p>
    );
  }

  return (
    <div className="h-full min-h-0 w-full overflow-hidden">
      <ReactApexChart type="bar" height={height} series={series} options={options} />
    </div>
  );
}
