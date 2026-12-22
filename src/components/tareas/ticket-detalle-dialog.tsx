"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Camera,
  FileText,
  History,
  Loader2,
  Paperclip,
  Ticket,
  Wrench,
} from "lucide-react";
import type { Tarea } from "@/components/dashboard/types";
import { EstadoBadge, PrioridadBadge, fmtDate } from "@/components/status-badges";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DatePicker } from "@/components/ui/date-picker";
import { plainTextFromHtml, RichTextHtml } from "@/components/ui/rich-text";
import { useAuth } from "@/contexts/AuthContext";
import { hasRolePermission } from "@/lib/auth/role-permissions";
import { fmtFechaHoraZona } from "@/lib/timezone";
import { cn } from "@/lib/utils";
import { evidenciaLabel } from "@/lib/evidencia-files";
import { AdjuntoPreviewDialog, esPdfAdjunto, type AdjuntoPreview } from "@/components/tareas/adjunto-preview-dialog";
import { ShareMenu, type CompartirEstado } from "@/components/tareas/share-menu";
import { ticketDetailUrl } from "@/lib/detail-link";
import { TicketAgentePanel } from "@/components/tareas/ticket-agente-panel";
import { TicketDiagnosticoPanel } from "@/components/tareas/ticket-diagnostico-panel";

type AvanceTicket = {
  Ava_Cod: number;
  Ava_Porcentaje: number;
  Ava_Fecha: string | null;
  Autor: string | null;
  realizado: string;
  adjuntos: Array<{ ruta: string; url: string; nombre: string; esImagen: boolean }>;
};

type Props = {
  ticket: Tarea | null;
  onClose: () => void;
  onReabrir?: () => Promise<boolean>;
  onRegistrarAvance?: (t: Tarea) => void;
  onConvertirTarea?: (t: Tarea) => void;
  mios?: boolean;
};

const CAPTURA_DIAS = [1, 3, 7, 15, 30, 90] as const;

type CapItem = { Tel_Cod: number; Per_Cod: number; Fecha: string; Url: string };

function textoParaCompartir(ticket: Tarea, avances: AvanceTicket[]) {
  const lineas = [
    `Ticket #${ticket.Tic_Cod ?? ticket.Tar_Cod}: ${ticket.Tar_Titulo}`,
    `Estado: ${ticket.Tar_Estado}`,
    `Prioridad: ${ticket.Tar_Prioridad}`,
    `Llegada: ${fmtDate(ticket.Tar_Fecha_Inicio)}`,
    `Avance: ${ticket.Ava_Porcentaje || 0}%`,
    `Asignado: ${ticket.Asignados?.map((a) => a.Nombre).join(", ") || "Sin asignar"}`,
  ];
  if (ticket.Fecha_Asignacion) lineas.push(`Asignado el: ${fmtFechaHoraZona(ticket.Fecha_Asignacion)}`);
  if (ticket.Tar_Fecha_Culminacion) lineas.push(`Cierre: ${fmtDate(ticket.Tar_Fecha_Culminacion)}`);
  if (ticket.Enviado_Por) lineas.push(`Enviado por: ${ticket.Enviado_Por}`);
  if (ticket.Creador_Nombre && ticket.Creador_Nombre !== ticket.Enviado_Por) {
    lineas.push(`Creado por: ${ticket.Creador_Nombre}`);
  }
  if (ticket.Emp_Nom) lineas.push(`Empresa: ${ticket.Emp_Nom}`);
  if (ticket.Tic_Tel) lineas.push(`Teléfono: ${ticket.Tic_Tel}`);
  if (ticket.Proceso) lineas.push(`Proceso: ${ticket.Proceso}`);
  if (ticket.Modulo) lineas.push(`Módulo: ${ticket.Modulo}`);

  const descripcion = plainTextFromHtml(ticket.Tar_Descripcion);
  if (descripcion) lineas.push(`\nDescripción:\n${descripcion}`);
  if (avances.length) {
    lineas.push("\nAvances:");
    for (const avance of avances) {
      const encabezado = [`${avance.Ava_Porcentaje}%`, avance.Autor, avance.Ava_Fecha && fmtFechaHoraZona(avance.Ava_Fecha)]
        .filter(Boolean)
        .join(" · ");
      lineas.push(`- ${encabezado}`);
      const realizado = plainTextFromHtml(avance.realizado);
      if (realizado) lineas.push(`  ${realizado}`);
      for (const archivo of avance.adjuntos) {
        lineas.push(`  Adjunto: ${archivo.nombre} (${new URL(archivo.url, window.location.origin).href})`);
      }
    }
  }
  if (ticket.Evidencias?.length) {
    lineas.push("\nEvidencias:");
    for (const archivo of ticket.Evidencias) {
      lineas.push(`- ${archivo.nombre}: ${new URL(archivo.url, window.location.origin).href}`);
    }
  }
  if (ticket.Adjuntos_Exa?.length) {
    lineas.push("\nArchivos del cliente (EXA):");
    for (const archivo of ticket.Adjuntos_Exa) {
      lineas.push(`- ${archivo.nombre}: ${new URL(archivo.url, window.location.origin).href}`);
    }
  }
  if (ticket.Tic_Obs && ticket.Tic_Obs !== "N/A" && ticket.Tic_Obs !== ticket.Proceso) {
    lineas.push(`\nObservaciones:\n${ticket.Tic_Obs}`);
  }
  return lineas.join("\n");
}

export function TicketDetalleDialog({ ticket, onClose, onReabrir, onRegistrarAvance, onConvertirTarea, mios = false }: Props) {
  const { db, user } = useAuth();
  const [reabriendo, setReabriendo] = useState(false);
  const [errorReabrir, setErrorReabrir] = useState("");
  // Las capturas se ven con el permiso de monitoreo, no por rol.
  const isManager = hasRolePermission(user, "monitoreo.ver");
  const open = !!ticket && ticket.tipo === "ticket";
  const cerrado = ticket?.Tar_Estado === "Finalizada";
  const ticCod = ticket?.Tic_Cod ?? ticket?.Tar_Cod ?? 0;
  const tareaVinculada = ticket?.Tar_Cod_Vinculado ?? 0;
  const [tab, setTab] = useState("detalle");
  const scrollBody = useRef<HTMLDivElement>(null);
  const [capturasDias, setCapturasDias] = useState<(typeof CAPTURA_DIAS)[number] | "rango" | "todo">(
    30
  );
  const [rangoDesde, setRangoDesde] = useState("");
  const [rangoHasta, setRangoHasta] = useState("");
  const [capturas, setCapturas] = useState<CapItem[]>([]);
  const [resumen, setResumen] = useState<{
    minutos_activos: number;
    capturas: number;
    primera_actividad: string | null;
    ultima_actividad: string | null;
  } | null>(null);
  const [loadingCap, setLoadingCap] = useState(false);
  const [preview, setPreview] = useState<AdjuntoPreview | null>(null);
  const [avances, setAvances] = useState<AvanceTicket[]>([]);
  const [avancesKey, setAvancesKey] = useState("");
  const [compartirEstado, setCompartirEstado] = useState<CompartirEstado>(null);
  const ticketKey = `${ticket?.Db_Origen || db}:${ticCod}`;
  useEffect(() => {
    setErrorReabrir("");
    setTab("detalle");
    setPreview(null);
  }, [ticketKey]);
  const avancesActuales = avancesKey === ticketKey ? avances : [];
  const avanceCierre = cerrado && avancesActuales.find((avance) => avance.Ava_Porcentaje >= 100);
  const evidenciasSolucion = ticket?.Adjuntos_Exa?.filter((archivo) => archivo.tipo === "solucion") ?? [];

  const textoCompartir = () => ticket ? textoParaCompartir(ticket, avancesActuales) : "";

  const timeline = useMemo(() => {
    if (!ticket) return [];
    const items: Array<{ key: string; label: string; detail: string; at?: string | null }> = [];
    if (ticket.Tar_Fecha_Inicio) {
      items.push({
        key: "llegada",
        label: "Llegada",
        detail: "Ticket registrado en el sistema",
        at: ticket.Tar_Fecha_Inicio,
      });
    }
    if (ticket.Asignados?.length) {
      items.push({
        key: "asignacion",
        label: "Asignación",
        detail: `Asignado a ${ticket.Asignados.map((a) => a.Nombre).join(", ")}`,
        at: ticket.Fecha_Asignacion || ticket.Ava_Ultima_Fecha || ticket.Tar_Fecha_Inicio,
      });
    }
    if (ticket.Tar_Estado === "En Proceso") {
      items.push({
        key: "proceso",
        label: "En proceso",
        detail: "El ticket está en atención",
        at: ticket.Ava_Ultima_Fecha,
      });
    }
    if (cerrado && ticket.Tar_Fecha_Culminacion) {
      items.push({
        key: "cierre",
        label: "Resuelto",
        detail: "Ticket marcado como finalizado",
        at: ticket.Tar_Fecha_Culminacion,
      });
    }
    return items;
  }, [ticket, cerrado]);

  useEffect(() => {
    if (!open || !ticCod) return;
    let cancel = false;
    setAvancesKey("");
    const sp = new URLSearchParams({
      historial: String(ticCod),
      Ses_Dat_Dis: db,
    });
    if (ticket?.Db_Origen) sp.set("Db_Origen", ticket.Db_Origen);
    fetch(`/api/tickets?${sp}`)
      .then((r) => r.json())
      .then((j) => {
        if (!cancel && j.success) {
          setAvances(j.avances || []);
          setAvancesKey(ticketKey);
        }
      })
      .catch(() => {
        if (!cancel) {
          setAvances([]);
          setAvancesKey("");
        }
      });
    return () => {
      cancel = true;
    };
  }, [open, ticCod, db, ticket?.Db_Origen, ticket?.Ava_Porcentaje, ticket?.Tar_Estado, ticketKey]);

  useEffect(() => {
    if (!open || !isManager || !ticCod || tab !== "capturas") return;
    let cancel = false;
    setLoadingCap(true);
    const sp = new URLSearchParams({
      Ses_Dat_Dis: db,
      detalle: String(ticCod),
    });
    if (capturasDias === "rango" && rangoDesde) {
      sp.set("capturas_desde", rangoDesde);
      if (rangoHasta) sp.set("capturas_hasta", rangoHasta);
    } else if (capturasDias === "todo") {
      sp.set("capturas_dias", "365");
    } else {
      sp.set("capturas_dias", String(capturasDias));
    }
    fetch(`/api/tickets?${sp}`)
      .then((r) => r.json())
      .then((j) => {
        if (cancel) return;
        if (!j.success) throw new Error(j.message || "Error");
        setCapturas(j.capturas || []);
        setResumen(j.resumen || null);
      })
      .catch(() => {
        if (!cancel) {
          setCapturas([]);
          setResumen(null);
        }
      })
      .finally(() => !cancel && setLoadingCap(false));
    return () => {
      cancel = true;
    };
  }, [open, isManager, ticCod, tab, capturasDias, rangoDesde, rangoHasta, db]);

  const datos = [
    { etiqueta: "Empresa", valor: ticket?.Emp_Nom, anchoCompleto: true },
    { etiqueta: "Responsables", valor: ticket?.Asignados?.map((a) => a.Nombre).join(", ") || "Sin asignar", anchoCompleto: true },
    { etiqueta: "Llegada", valor: ticket?.Tar_Fecha_Inicio && fmtFechaHoraZona(ticket.Tar_Fecha_Inicio) },
    { etiqueta: "Asignado el", valor: ticket?.Fecha_Asignacion && fmtFechaHoraZona(ticket.Fecha_Asignacion) },
    { etiqueta: "Cierre", valor: ticket?.Tar_Fecha_Culminacion && fmtFechaHoraZona(ticket.Tar_Fecha_Culminacion) },
    { etiqueta: "Enviado por", valor: ticket?.Enviado_Por },
    { etiqueta: "Creado por", valor: ticket?.Creador_Nombre !== ticket?.Enviado_Por ? ticket?.Creador_Nombre : null },
    { etiqueta: "Teléfono", valor: ticket?.Tic_Tel },
    { etiqueta: "Proceso", valor: ticket?.Proceso },
    { etiqueta: "Módulo", valor: ticket?.Modulo },
  ];
  const porcentaje = ticket?.Ava_Porcentaje ?? 0;

  function cerrarDetalle() {
    setCompartirEstado(null);
    setPreview(null);
    setTab("detalle");
    onClose();
  }

  return (
    <Dialog open={open} onOpenChange={(visible) => { if (!visible) cerrarDetalle(); }}>
      <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-[1120px] sm:p-0">
        <div className="shrink-0 border-b border-border/60 px-4 pb-3 pt-4 sm:px-6 sm:pb-4 sm:pt-5">
          <DialogHeader className="space-y-2 text-left">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800">
                <Ticket className="size-3.5" />
                Ticket #{ticCod}
              </span>
              <PrioridadBadge prioridad={ticket?.Tar_Prioridad ?? "Media"} />
              <EstadoBadge estado={ticket?.Tar_Estado ?? ""} />
            </div>
            <DialogTitle className="break-words text-xl leading-snug sm:text-2xl">{ticket?.Tar_Titulo}</DialogTitle>
            <DialogDescription className="sr-only">Detalle del ticket</DialogDescription>
          </DialogHeader>
        </div>

        <Tabs
          className="flex min-h-0 flex-1 flex-col"
          value={tab}
          onValueChange={(value) => {
            setTab(value);
            if (scrollBody.current) scrollBody.current.scrollTop = 0;
          }}
        >
          <div className="shrink-0 border-b border-border/60 px-4 py-2 sm:px-6">
            <TabsList
              aria-label="Secciones del ticket"
              className={cn(
                "grid h-auto grid-cols-2 gap-1 overflow-visible sm:max-w-2xl",
                isManager ? "sm:grid-cols-5" : "sm:grid-cols-4"
              )}
            >
              <TabsTrigger value="detalle" className="min-w-0 gap-1.5 px-2">
                <FileText className="hidden size-4 shrink-0 sm:block" />
                Detalle
              </TabsTrigger>
              {ticCod > 0 && (
                <TabsTrigger value="agente" className="min-w-0 gap-1.5 px-2">
                  <Bot className="hidden size-4 shrink-0 sm:block" />
                  Agente
                </TabsTrigger>
              )}
              <TabsTrigger value="diagnostico" className="whitespace-normal text-center text-xs sm:text-sm">
                Diagnóstico y solución
              </TabsTrigger>
              <TabsTrigger value="timeline" className="min-w-0 gap-1.5 px-2">
                <History className="hidden size-4 shrink-0 sm:block" />
                Historial
              </TabsTrigger>
              {isManager && (
                <TabsTrigger value="capturas" className="min-w-0 gap-1.5 px-2">
                  <Camera className="hidden size-4 shrink-0 sm:block" />
                  Capturas
                </TabsTrigger>
              )}
            </TabsList>
          </div>

          <div ref={scrollBody} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-5">
            <TabsContent value="detalle" className="mt-0 space-y-6">
              <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_minmax(15rem,0.53fr)]">
                <section className="min-w-0 rounded-xl border border-border/70 p-4 sm:p-5">
                  <h3 className="mb-2 text-base font-semibold">Descripción</h3>
                  <RichTextHtml
                    html={ticket?.Tar_Descripcion}
                    className="break-words text-base leading-relaxed [&_img]:max-w-full"
                    empty="Sin descripción."
                  />
                </section>

                <section className="min-w-0 space-y-4 rounded-xl border border-border/70 bg-muted/30 p-4">
                  <div>
                    <h3 className="text-base font-semibold">Datos del ticket</h3>
                    <div className="mt-2 flex items-center justify-between gap-3 text-sm">
                      <span className="text-muted-foreground">Avance</span>
                      <strong className="tabular-nums">{porcentaje}%</strong>
                    </div>
                    <progress
                      aria-label="Avance del ticket"
                      value={porcentaje}
                      max={100}
                      className="mt-1 block h-2 w-full overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:bg-emerald-600 [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-emerald-600"
                    />
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-1 lg:grid-cols-2">
                    {datos.map(({ etiqueta, valor, anchoCompleto }) => valor && (
                      <div key={etiqueta} className={cn("min-w-0", anchoCompleto && "col-span-full")}>
                        <dt className="text-sm text-muted-foreground">{etiqueta}</dt>
                        <dd className="break-words text-sm font-medium">{valor}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              </div>

              {(ticket?.Adjuntos_Exa?.length ?? 0) > 0 && (
                <section>
                  <h3 className="mb-2 flex items-center gap-2 text-base font-semibold">
                    <Paperclip className="size-3.5" />
                    Archivos del cliente (EXA)
                  </h3>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {ticket!.Adjuntos_Exa!.map((f) =>
                      f.esImagen ? (
                        <button
                          key={f.ruta}
                          type="button"
                          title={f.nombre}
                          onClick={() => setPreview({ url: f.url, nombre: f.nombre, tipo: "imagen" })}
                          className="overflow-hidden rounded-lg border border-border/70"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={f.url} alt={f.nombre} className="aspect-video w-full object-cover" />
                        </button>
                      ) : esPdfAdjunto(f) ? (
                        <button
                          key={f.ruta}
                          type="button"
                          onClick={() => setPreview({ url: f.url, nombre: f.nombre, tipo: "pdf" })}
                          className="flex min-h-28 min-w-0 flex-col items-center justify-center gap-1 rounded-lg border border-border/70 bg-muted/40 p-3 text-center text-sm font-medium hover:bg-muted"
                        >
                          <FileText className="size-5 text-muted-foreground" />
                          <span className="text-xs font-semibold uppercase text-muted-foreground">
                            {f.tipo === "solucion" ? "Solución · PDF" : "PDF"}
                          </span>
                          <span className="max-w-full break-words">{f.nombre}</span>
                        </button>
                      ) : (
                        <a
                          key={f.ruta}
                          href={f.url}
                          target="_blank"
                          rel="noreferrer"
                          download
                          className="flex min-h-28 min-w-0 flex-col items-center justify-center gap-1 rounded-lg border border-border/70 bg-muted/40 p-3 text-center text-sm font-medium hover:bg-muted"
                        >
                          <FileText className="size-5 text-muted-foreground" />
                          <span className="text-xs font-semibold uppercase text-muted-foreground">
                            {f.tipo === "solucion" ? "Solución" : evidenciaLabel(f.nombre)}
                          </span>
                          <span className="max-w-full break-words">{f.nombre}</span>
                        </a>
                      )
                    )}
                  </div>
                </section>
              )}

              {avancesActuales.length > 0 && (
                <section className="space-y-2">
                  <h3 className="text-base font-semibold">
                    Avances
                  </h3>
                  {avancesActuales.map((a) => (
                    <article key={a.Ava_Cod} className="rounded-xl border border-border/70 p-4">
                      <div className="flex flex-wrap items-baseline gap-2 text-sm">
                        <strong className="tabular-nums">{a.Ava_Porcentaje}%</strong>
                        <span className="font-semibold">{a.Autor || "Sin nombre"}</span>
                        {a.Ava_Fecha && (
                          <span className="text-muted-foreground">{fmtFechaHoraZona(a.Ava_Fecha)}</span>
                        )}
                      </div>
                      {a.realizado && (
                        <div className="mt-2">
                          <RichTextHtml html={a.realizado} />
                        </div>
                      )}
                      {a.adjuntos.length > 0 && (
                        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                          {a.adjuntos.map((f) =>
                            f.esImagen ? (
                              <button
                                key={f.ruta}
                                type="button"
                                title={f.nombre}
                                onClick={() => setPreview({ url: f.url, nombre: f.nombre, tipo: "imagen" })}
                                className="overflow-hidden rounded-lg border"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={f.url} alt={f.nombre} className="aspect-video w-full object-cover" />
                              </button>
                            ) : esPdfAdjunto(f) ? (
                              <button
                                key={f.ruta}
                                type="button"
                                onClick={() => setPreview({ url: f.url, nombre: f.nombre, tipo: "pdf" })}
                                className="flex min-w-0 items-center gap-2 rounded-lg border p-3 text-left text-sm"
                              >
                                <FileText className="size-4 shrink-0" />
                                <span className="max-w-full break-words">{f.nombre}</span>
                              </button>
                            ) : (
                              <a
                                key={f.ruta}
                                href={f.url}
                                target="_blank"
                                rel="noreferrer"
                                className="flex items-center gap-2 rounded-lg border px-2 py-2 text-[11px]"
                              >
                                <FileText className="size-4 shrink-0" />
                                <span className="max-w-full break-words">{f.nombre}</span>
                              </a>
                            )
                          )}
                        </div>
                      )}
                    </article>
                  ))}
                </section>
              )}

              {(ticket?.Evidencias?.length ?? 0) > 0 && (
                <section>
                  <h3 className="mb-2 text-base font-semibold">
                    Evidencias
                  </h3>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {ticket!.Evidencias!.map((f) =>
                      f.esImagen ? (
                        <button
                          key={f.ruta}
                          type="button"
                          title={f.nombre}
                          onClick={() => setPreview({ url: f.url, nombre: f.nombre, tipo: "imagen" })}
                          className="overflow-hidden rounded-lg border border-border/70"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={f.url} alt={f.nombre} className="aspect-video w-full object-cover" />
                        </button>
                      ) : esPdfAdjunto(f) ? (
                        <button
                          key={f.ruta}
                          type="button"
                          onClick={() => setPreview({ url: f.url, nombre: f.nombre, tipo: "pdf" })}
                          className="flex min-h-28 min-w-0 flex-col items-center justify-center gap-1 rounded-lg border border-border/70 bg-muted/40 p-3 text-center text-sm font-medium hover:bg-muted"
                        >
                          <FileText className="size-5 text-muted-foreground" />
                          <span className="text-xs font-semibold uppercase text-muted-foreground">PDF</span>
                          <span className="max-w-full break-words">{f.nombre}</span>
                        </button>
                      ) : (
                        <a
                          key={f.ruta}
                          href={f.url}
                          target="_blank"
                          rel="noreferrer"
                          download
                          className="flex min-h-28 min-w-0 flex-col items-center justify-center gap-1 rounded-lg border border-border/70 bg-muted/40 p-3 text-center text-sm font-medium hover:bg-muted"
                        >
                          <FileText className="size-5 text-muted-foreground" />
                          <span className="text-xs font-semibold uppercase text-muted-foreground">
                            {evidenciaLabel(f.nombre)}
                          </span>
                          <span className="max-w-full break-words">{f.nombre}</span>
                        </a>
                      )
                    )}
                  </div>
                </section>
              )}

              {ticket?.Tic_Obs && ticket.Tic_Obs !== "N/A" && ticket.Tic_Obs !== ticket.Proceso && (
                <section>
                  <h3 className="mb-2 text-base font-semibold">
                    Observaciones
                  </h3>
                  <p className="whitespace-pre-wrap break-words rounded-xl bg-muted/40 p-4 text-base leading-relaxed">
                    {ticket.Tic_Obs}
                  </p>
                </section>
              )}
            </TabsContent>

            {ticCod > 0 && (
              <TabsContent value="agente" forceMount className="mt-0 data-[state=inactive]:hidden">
                <TicketAgentePanel key={ticketKey} ticCod={ticCod} dbOrigen={ticket?.Db_Origen || db} />
              </TabsContent>
            )}

            <TabsContent value="diagnostico" className="mt-4 space-y-4">
              {ticket?.Db_Origen && (
                <TicketDiagnosticoPanel key={ticketKey} id={ticCod} origen={ticket.Db_Origen} mios={mios} />
              )}
              <section className="space-y-2 rounded-xl border border-border/70 p-3">
                <h3 className="text-sm font-semibold">Solución aplicada</h3>
                {tareaVinculada > 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Consulta la solución en la{" "}
                    <a className="font-medium underline" href={`/tareas?detalle=${tareaVinculada}`}>tarea #{tareaVinculada}</a>.
                  </p>
                ) : avanceCierre ? (
                  <>
                    <p className="text-xs text-muted-foreground">
                      {avanceCierre.Autor}{avanceCierre.Ava_Fecha && ` · ${fmtFechaHoraZona(avanceCierre.Ava_Fecha)}`}
                    </p>
                    <RichTextHtml html={avanceCierre.realizado} />
                    {avanceCierre.adjuntos.map((archivo) => (
                      <a key={archivo.ruta} href={archivo.url} target="_blank" rel="noreferrer"
                        className="block break-words text-sm underline">{archivo.nombre}</a>
                    ))}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {cerrado ? "No hay un avance de cierre registrado en Gestión." :
                      "Registra la corrección realizada y sus evidencias en el avance de cierre al 100 %."}
                  </p>
                )}
                {evidenciasSolucion.length > 0 && (
                  <ul className="space-y-1 text-sm">
                    {evidenciasSolucion.map((archivo) => (
                      <li key={archivo.ruta}>
                        <a href={archivo.url} target="_blank" rel="noreferrer"
                          className="break-words underline">{archivo.nombre}</a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </TabsContent>

            <TabsContent value="timeline" className="mt-0">
              {timeline.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border/70 py-10 text-center text-sm text-muted-foreground">
                  Sin eventos registrados.
                </p>
              ) : (
                <ol className="relative space-y-3 border-l-2 border-border/70 pl-4">
                  {timeline.map((ev) => (
                    <li key={ev.key} className="relative">
                      <span className="absolute -left-[23px] top-1 size-3 rounded-full border-2 border-background bg-amber-500" />
                      <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                        <strong>{ev.label}</strong>
                        {ev.at && <span className="text-muted-foreground">{fmtDate(ev.at)}</span>}
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">{ev.detail}</p>
                    </li>
                  ))}
                </ol>
              )}
            </TabsContent>

            {isManager && (
              <TabsContent value="capturas" className="mt-0 space-y-3">
                <p className="text-[11px] text-muted-foreground">
                  Screenshots ligados a este ticket (ExaMonitor). Usa el rango para verificar si se
                  trabajo en la asignacion.
                </p>
                {resumen && (
                  <p className="text-[11px] text-muted-foreground">
                    Tiempo activo: <strong>{resumen.minutos_activos} min</strong> ·{" "}
                    {resumen.capturas} capturas totales
                    {resumen.primera_actividad
                      ? ` · desde ${fmtFechaHoraZona(resumen.primera_actividad)}`
                      : ""}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex flex-wrap rounded-lg border border-border bg-muted/40 p-0.5">
                    {CAPTURA_DIAS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setCapturasDias(d)}
                        className={cn(
                          "rounded-md px-2 py-1 text-xs font-bold",
                          capturasDias === d
                            ? "bg-background shadow-sm"
                            : "text-muted-foreground"
                        )}
                      >
                        {d}d
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setCapturasDias("todo")}
                      className={cn(
                        "rounded-md px-2 py-1 text-xs font-bold",
                        capturasDias === "todo"
                          ? "bg-background shadow-sm"
                          : "text-muted-foreground"
                      )}
                    >
                      Todo
                    </button>
                    <button
                      type="button"
                      onClick={() => setCapturasDias("rango")}
                      className={cn(
                        "rounded-md px-2 py-1 text-xs font-bold",
                        capturasDias === "rango"
                          ? "bg-background shadow-sm"
                          : "text-muted-foreground"
                      )}
                    >
                      Rango
                    </button>
                  </div>
                  {loadingCap && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
                </div>
                {capturasDias === "rango" && (
                  <div className="flex flex-wrap gap-2">
                    <DatePicker
                      size="sm"
                      className="w-[158px]"
                      value={rangoDesde}
                      max={rangoHasta || undefined}
                      onChange={setRangoDesde}
                    />
                    <DatePicker
                      size="sm"
                      className="w-[158px]"
                      value={rangoHasta}
                      min={rangoDesde || undefined}
                      onChange={setRangoHasta}
                    />
                  </div>
                )}
                {!loadingCap && capturas.length === 0 && (
                  <p className="rounded-lg border border-dashed border-border/70 py-8 text-center text-xs text-muted-foreground">
                    Sin capturas en el periodo. El asignado debe seleccionar este ticket en
                    ExaMonitor.
                  </p>
                )}
                <div className="grid grid-cols-2 gap-2">
                  {capturas.map((c) => (
                    <button
                      key={c.Tel_Cod}
                      type="button"
                      className="overflow-hidden rounded-md border border-border/70 text-left"
                      onClick={() => setPreview({ url: c.Url, nombre: `Captura ${fmtFechaHoraZona(c.Fecha)}`, tipo: "imagen" })}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={c.Url} alt="" className="aspect-video w-full object-cover" />
                      <span className="block px-1.5 py-1 text-[10px] text-muted-foreground">
                        {fmtFechaHoraZona(c.Fecha)}
                      </span>
                    </button>
                  ))}
                </div>
              </TabsContent>
            )}
          </div>
        </Tabs>

        <div className="shrink-0 border-t border-border/60 px-4 py-2 sm:px-6 sm:py-3">
          <span
            aria-live="polite"
            className={cn("mb-2 block text-xs text-muted-foreground", !compartirEstado && "sr-only")}
          >
            {compartirEstado === "error" ? "No se pudo copiar o compartir el detalle." : compartirEstado === "copiado" ? "Detalle copiado." : ""}
          </span>
          {errorReabrir && <p role="alert" className="mb-2 text-sm text-destructive">{errorReabrir}</p>}
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end">
            <ShareMenu title={`Ticket #${ticCod}: ${ticket?.Tar_Titulo ?? ""}`} getText={textoCompartir} getUrl={() => ticketDetailUrl(window.location.origin, ticCod, ticket!.Db_Origen || db)} onStatus={setCompartirEstado} disabled={!ticket} />
            <Button type="button" variant="ghost" className="w-full sm:w-auto" onClick={cerrarDetalle}>
              Cerrar
            </Button>
            {ticket && onConvertirTarea && !cerrado && tareaVinculada <= 0 && (
              <Button
                type="button"
                variant="outline"
                className="w-full px-2 sm:w-auto sm:px-4"
                onClick={() => onConvertirTarea(ticket)}
              >
                <Wrench className="size-4" />
                Convertir a tarea
              </Button>
            )}
            {ticket && onReabrir && cerrado && (
              <Button type="button" disabled={reabriendo} onClick={async () => {
                setErrorReabrir("");
                setReabriendo(true);
                try {
                  if (!(await onReabrir())) setErrorReabrir("No se pudo reabrir el ticket. Actualiza la bandeja e inténtalo de nuevo.");
                } finally {
                  setReabriendo(false);
                }
              }}>
                Reabrir ticket
              </Button>
            )}
            {ticket && onRegistrarAvance && !cerrado && (
              <Button
                type="button"
                variant="success"
                className={cn("w-full px-2 sm:w-auto sm:px-4", (!onConvertirTarea || tareaVinculada > 0) && "col-span-2")}
                onClick={() => onRegistrarAvance(ticket)}
              >
                Registrar avance
              </Button>
            )}
            {ticket && tareaVinculada > 0 && (
              <p className="col-span-2 text-xs text-muted-foreground sm:order-first sm:mr-auto">
                Vinculado a la tarea{" "}
                <a
                  href={`/tareas?detalle=${tareaVinculada}`}
                  className="font-semibold text-brand-navy underline-offset-2 hover:underline"
                >
                  #{tareaVinculada}
                </a>
                . Al llegar al 100% se resuelve este ticket.
              </p>
            )}
          </div>
        </div>
      </DialogContent>

      <AdjuntoPreviewDialog archivo={preview} onClose={() => setPreview(null)} />
    </Dialog>
  );
}
