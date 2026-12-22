"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Bot, Loader2, Plus, RefreshCw, Send, Trash2 } from "lucide-react";
import Topbar from "@/components/layout/Topbar";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  ACCION_GUIA_LABEL,
  ACCION_LABEL,
  ORIGEN_LABEL,
  TICKET_AGENTE_ACCIONES,
  TICKET_AGENTE_ACCIONES_GUIA,
  type TicketAgenteAccion,
  type TicketAgenteAccionGuia,
  type TicketAgenteDestino,
  type TicketAgenteModo,
  type TicketAgenteOrigenRegla,
  type TicketAgenteRegla,
} from "@/lib/ticket-agente/types";

type GroupOpt = { id: string; name: string };

type FormState = {
  Reg_Cod?: number;
  nombre: string;
  activa: boolean;
  origen: TicketAgenteOrigenRegla;
  modo: TicketAgenteModo;
  acciones: TicketAgenteAccion[];
  accionGuia: TicketAgenteAccionGuia;
  accionCodigo: TicketAgenteAccion;
  destino: TicketAgenteDestino;
  grupoChatId: string;
  notificarCliente: boolean;
  notificarGuia: boolean;
  destinoGuia: TicketAgenteDestino;
  notificarClienteGuia: boolean;
  umbralCodigo: number;
  contextoGuia: string;
  repoRef: string;
  prioridad: number;
  esGlobal: boolean;
};

const EMPTY: FormState = {
  nombre: "",
  activa: true,
  origen: "todos",
  modo: "manual",
  acciones: ["plantear_solucion"],
  accionGuia: "plantear_guia",
  accionCodigo: "plantear_solucion",
  destino: "equipo",
  grupoChatId: "",
  notificarCliente: false,
  notificarGuia: true,
  destinoGuia: "equipo",
  notificarClienteGuia: false,
  umbralCodigo: 70,
  contextoGuia: "",
  repoRef: "",
  prioridad: 100,
  esGlobal: false,
};

function fromRegla(regla: TicketAgenteRegla): FormState {
  return {
    Reg_Cod: regla.Reg_Cod,
    nombre: regla.Reg_Nombre,
    activa: regla.Reg_Activa,
    origen: regla.Reg_Origen,
    modo: regla.Reg_Modo,
    acciones: regla.Reg_Acciones,
    accionGuia: regla.Reg_Accion_Guia,
    accionCodigo: regla.Reg_Accion_Codigo,
    destino: regla.Reg_Destino,
    grupoChatId: regla.Reg_Grupo_ChatId || "",
    notificarCliente: regla.Reg_Notificar_Cliente,
    notificarGuia: regla.Reg_Notificar_Guia,
    destinoGuia: regla.Reg_Destino_Guia,
    notificarClienteGuia: regla.Reg_Notificar_Cliente_Guia,
    umbralCodigo: regla.Reg_Umbral_Codigo,
    contextoGuia: regla.Reg_Contexto_Guia || "",
    repoRef: regla.Reg_Repo_Ref || "",
    prioridad: regla.Reg_Prioridad,
    esGlobal: regla.Reg_Es_Global,
  };
}

export default function AgenteTicketsConfigPage() {
  const [reglas, setReglas] = useState<TicketAgenteRegla[]>([]);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<GroupOpt[]>([]);
  const [env, setEnv] = useState({ gemini: false, cursor: false, waha: false, cron: false });
  const [grupoFallback, setGrupoFallback] = useState("");

  const editing = Boolean(form.Reg_Cod);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/config/ticket-agente");
      const data = (await res.json()) as {
        success?: boolean;
        message?: string;
        reglas?: TicketAgenteRegla[];
        env?: typeof env;
        whatsapp?: { grupoGestion?: string };
      };
      if (!res.ok || !data.success) throw new Error(data.message || "No se pudo cargar");
      setReglas(data.reglas || []);
      if (data.env) setEnv(data.env);
      setGrupoFallback(data.whatsapp?.grupoGestion || "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error cargando configuración");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const payload = useMemo(
    () => ({
      nombre: form.nombre,
      activa: form.activa,
      origen: form.origen,
      modo: form.modo,
      acciones: form.acciones,
      accionGuia: form.accionGuia,
      accionCodigo: form.accionCodigo,
      destino: form.destino,
      grupoChatId: form.grupoChatId || null,
      notificarCliente: form.notificarCliente,
      notificarGuia: form.notificarGuia,
      destinoGuia: form.destinoGuia,
      notificarClienteGuia: form.notificarClienteGuia,
      umbralCodigo: Number(form.umbralCodigo) || 70,
      contextoGuia: form.contextoGuia || null,
      repoRef: form.repoRef || null,
      prioridad: Number(form.prioridad) || 100,
    }),
    [form]
  );

  async function save() {
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/config/ticket-agente", {
        method: editing ? "PUT" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(editing ? { action: "actualizar", Reg_Cod: form.Reg_Cod, ...payload } : { action: "crear", ...payload }),
      });
      const data = (await res.json()) as { success?: boolean; message?: string };
      if (!res.ok || !data.success) throw new Error(data.message || "No se pudo guardar");
      setMessage(editing ? "Regla actualizada." : "Regla creada.");
      setForm(EMPTY);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al guardar");
    } finally {
      setSaving(false);
    }
  }

  async function toggle(regla: TicketAgenteRegla) {
    setBusy(`toggle-${regla.Reg_Cod}`);
    setError(null);
    try {
      const res = await fetch("/api/config/ticket-agente", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ Reg_Cod: regla.Reg_Cod, activa: !regla.Reg_Activa }),
      });
      const data = (await res.json()) as { success?: boolean; message?: string };
      if (!res.ok || !data.success) throw new Error(data.message || "No se pudo cambiar el estado");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy("");
    }
  }

  async function remove(regla: TicketAgenteRegla) {
    if (regla.Reg_Es_Global) return;
    setBusy(`del-${regla.Reg_Cod}`);
    setError(null);
    try {
      const res = await fetch(`/api/config/ticket-agente?Reg_Cod=${regla.Reg_Cod}`, { method: "DELETE" });
      const data = (await res.json()) as { success?: boolean; message?: string };
      if (!res.ok || !data.success) throw new Error(data.message || "No se pudo eliminar");
      if (form.Reg_Cod === regla.Reg_Cod) setForm(EMPTY);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy("");
    }
  }

  async function descubrir() {
    setBusy("grupos");
    setError(null);
    try {
      const res = await fetch("/api/config/ticket-agente", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "descubrir_grupos" }),
      });
      const data = (await res.json()) as { success?: boolean; message?: string; groups?: GroupOpt[] };
      if (!res.ok || data.success === false) throw new Error(data.message || "No se pudieron listar grupos");
      setGroups(data.groups || []);
      setMessage(`Grupos encontrados: ${(data.groups || []).length}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy("");
    }
  }

  async function probar() {
    setBusy("prueba");
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/config/ticket-agente", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "probar_notificacion",
          destino: form.destino,
          grupoChatId: form.grupoChatId || grupoFallback || null,
        }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        message?: string;
        resultados?: Array<{ destino: string; ok: boolean; detalle: string }>;
      };
      if (!res.ok) throw new Error(data.message || "La prueba falló");
      const resumen = (data.resultados || [])
        .map((r) => `${r.destino}: ${r.ok ? "enviado" : r.detalle}`)
        .join(" · ");
      if (!data.success) throw new Error(resumen || data.message || "Ningún destino recibió el mensaje");
      setMessage(resumen || "Prueba enviada.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy("");
    }
  }

  function toggleAccion(accion: TicketAgenteAccion) {
    setForm((prev) => {
      const has = prev.acciones.includes(accion);
      const acciones = has ? prev.acciones.filter((a) => a !== accion) : [...prev.acciones, accion];
      return { ...prev, acciones: acciones.length ? acciones : prev.acciones };
    });
  }

  if (loading) {
    return (
      <>
        <Topbar title="Agente de tickets" subtitle="Configuracion" />
        <main className="flex items-center justify-center p-12 text-brand-gray-600">
          <Loader2 className="mr-2 size-5 animate-spin" /> Cargando…
        </main>
      </>
    );
  }

  return (
    <>
      <Topbar title="Agente de tickets" subtitle="WhatsApp, IA y repositorios" />
      <main className="mx-auto w-full min-w-0 max-w-5xl animate-fade-in space-y-4 px-4 py-6 sm:px-6">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {message ? <Alert>{message}</Alert> : null}

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bot className="size-5" /> Estado de integraciones
            </CardTitle>
            <CardDescription>
              Las claves viven solo en el servidor. Aquí se indica si están presentes.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2 text-sm">
            <Badge variant={env.gemini ? "success" : "warning"}>Gemini {env.gemini ? "listo" : "sin GEMINI_API_KEY"}</Badge>
            <Badge variant={env.cursor ? "success" : "warning"}>Cursor {env.cursor ? "listo" : "sin CURSOR_API_KEY"}</Badge>
            <Badge variant={env.waha ? "success" : "warning"}>WAHA {env.waha ? "listo" : "sin WAHA_API_KEY"}</Badge>
            <Badge variant={env.cron ? "success" : "muted"}>Cron {env.cron ? "con CRON_SECRET" : "sin CRON_SECRET"}</Badge>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Reglas</CardTitle>
            <CardDescription>
              Cada ticket usa la regla activa más específica según su origen: EXA Ofsercont o EXA Relavera.
              El respaldo global aplica cuando ninguna otra coincide.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nombre</TableHead>
                  <TableHead>Origen</TableHead>
                  <TableHead>Modo</TableHead>
                  <TableHead>Destino</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {reglas.map((regla) => (
                  <TableRow key={regla.Reg_Cod}>
                    <TableCell>
                      <button type="button" className="font-medium hover:underline" onClick={() => setForm(fromRegla(regla))}>
                        {regla.Reg_Nombre}
                      </button>
                      {regla.Reg_Es_Global ? <span className="ml-2 text-xs text-muted-foreground">global</span> : null}
                    </TableCell>
                    <TableCell>{ORIGEN_LABEL[regla.Reg_Origen]}</TableCell>
                    <TableCell>{regla.Reg_Modo === "automatico" ? "Automático" : "Manual"}</TableCell>
                    <TableCell>{regla.Reg_Destino}</TableCell>
                    <TableCell>
                      <Badge variant={regla.Reg_Activa ? "success" : "muted"}>
                        {regla.Reg_Activa ? "Activa" : "Inactiva"}
                      </Badge>
                    </TableCell>
                    <TableCell className="space-x-2 text-right">
                      <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void toggle(regla)}>
                        {regla.Reg_Activa ? "Desactivar" : "Activar"}
                      </Button>
                      {!regla.Reg_Es_Global ? (
                        <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void remove(regla)}>
                          <Trash2 className="size-4" />
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{editing ? "Editar regla" : "Nueva regla"}</CardTitle>
            <CardDescription>
              El repositorio se elige solo: tickets de Ofsercont van a EXA_OFSERCONT_REPO y los de Relavera a
              EXA_RELAVERA_REPO. Puedes sobrescribir la rama, por ejemplo version_newphp8 o desarrollo.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="nombre">Nombre</Label>
                <Input id="nombre" value={form.nombre} onChange={(e) => setForm((f) => ({ ...f, nombre: e.target.value }))} />
              </div>
              <div>
                <Label htmlFor="prioridad">Prioridad (menor = primero)</Label>
                <Input
                  id="prioridad"
                  type="number"
                  value={form.prioridad}
                  disabled={form.esGlobal}
                  onChange={(e) => setForm((f) => ({ ...f, prioridad: Number(e.target.value) }))}
                />
              </div>
              <div>
                <Label>Origen del ticket</Label>
                <Select
                  value={form.origen}
                  disabled={form.esGlobal}
                  onChange={(e) => setForm((f) => ({ ...f, origen: e.target.value as TicketAgenteOrigenRegla }))}
                >
                  <option value="todos">Todos</option>
                  <option value="exa-ofsercont">EXA Ofsercont</option>
                  <option value="exa-relavera">EXA Relavera</option>
                </Select>
              </div>
              <div>
                <Label>Modo</Label>
                <Select value={form.modo} onChange={(e) => setForm((f) => ({ ...f, modo: e.target.value as TicketAgenteModo }))}>
                  <option value="manual">Manual (el usuario elige en el ticket)</option>
                  <option value="automatico">Automático (cron / ticket nuevo)</option>
                </Select>
              </div>
              <div>
                <Label>Destino WhatsApp</Label>
                <Select
                  value={form.destino}
                  onChange={(e) => setForm((f) => ({ ...f, destino: e.target.value as TicketAgenteDestino }))}
                >
                  <option value="equipo">Equipo / encargados</option>
                  <option value="grupo">Grupo vinculado</option>
                  <option value="ambos">Equipo y grupo</option>
                </Select>
              </div>
              <div>
                <Label htmlFor="ref">Rama / ref (opcional)</Label>
                <Input
                  id="ref"
                  value={form.repoRef}
                  onChange={(e) => setForm((f) => ({ ...f, repoRef: e.target.value }))}
                  placeholder="version_newphp8 o desarrollo"
                />
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="grupo">Grupo WAHA (@g.us)</Label>
                <Input
                  id="grupo"
                  value={form.grupoChatId}
                  onChange={(e) => setForm((f) => ({ ...f, grupoChatId: e.target.value }))}
                  placeholder={grupoFallback || "120363…@g.us"}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Si lo dejas vacío se usa el grupo de Configuración → WhatsApp
                  {grupoFallback ? ` (${grupoFallback})` : ""}.
                </p>
              </div>
            </div>

            <div className="space-y-3 rounded-lg border border-border/70 p-3">
              <Label>Si el ticket es guía de uso</Label>
              <p className="text-xs text-muted-foreground">
                Dudas de menú o de cómo usar una opción. En automático nunca se lanza un agente de código.
              </p>
              <Select
                value={form.accionGuia}
                onChange={(e) => setForm((f) => ({ ...f, accionGuia: e.target.value as TicketAgenteAccionGuia }))}
              >
                {TICKET_AGENTE_ACCIONES_GUIA.map((accion) => (
                  <option key={accion} value={accion}>
                    {ACCION_GUIA_LABEL[accion]}
                  </option>
                ))}
              </Select>
              <div>
                <Label>Destino WhatsApp para guías</Label>
                <Select
                  value={form.destinoGuia}
                  onChange={(e) => setForm((f) => ({ ...f, destinoGuia: e.target.value as TicketAgenteDestino }))}
                >
                  <option value="equipo">Equipo / encargados</option>
                  <option value="grupo">Grupo vinculado</option>
                  <option value="ambos">Equipo y grupo</option>
                </Select>
              </div>
              <div className="flex items-center justify-between gap-3">
                <Label>Notificar guías por WhatsApp</Label>
                <Switch checked={form.notificarGuia} onCheckedChange={(v) => setForm((f) => ({ ...f, notificarGuia: v }))} />
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label>Avisar la guía al cliente</Label>
                  <p className="text-xs text-muted-foreground">Desactivado por defecto.</p>
                </div>
                <Switch
                  checked={form.notificarClienteGuia}
                  onCheckedChange={(v) => setForm((f) => ({ ...f, notificarClienteGuia: v }))}
                />
              </div>
            </div>

            <div className="space-y-3 rounded-lg border border-border/70 p-3">
              <Label>Si el ticket es código / error</Label>
              <Select
                value={form.accionCodigo}
                onChange={(e) => setForm((f) => ({ ...f, accionCodigo: e.target.value as TicketAgenteAccion }))}
              >
                {TICKET_AGENTE_ACCIONES.map((accion) => (
                  <option key={accion} value={accion}>
                    {ACCION_LABEL[accion]}
                  </option>
                ))}
              </Select>
              <div>
                <Label htmlFor="umbral">Umbral de certeza para tratarlo como código (0-100)</Label>
                <Input
                  id="umbral"
                  type="number"
                  min={0}
                  max={100}
                  value={form.umbralCodigo}
                  onChange={(e) => setForm((f) => ({ ...f, umbralCodigo: Number(e.target.value) }))}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Si la clasificación de código queda bajo este umbral, el automático genera guía y no toca el repositorio.
                </p>
              </div>
              <div className="space-y-2">
                <Label>Acciones manuales de código habilitadas</Label>
                {TICKET_AGENTE_ACCIONES.map((accion) => (
                  <label key={accion} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-sky-700"
                      checked={form.acciones.includes(accion)}
                      onChange={() => toggleAccion(accion)}
                    />
                    {ACCION_LABEL[accion]}
                  </label>
                ))}
              </div>
            </div>

            <div>
              <Label htmlFor="contexto">Contexto o guías rápidas del sistema</Label>
              <Textarea
                id="contexto"
                value={form.contextoGuia}
                onChange={(e) => setForm((f) => ({ ...f, contextoGuia: e.target.value }))}
                placeholder="Ej. Ofsercont: Contabilidad > Retenciones. Relavera: Inventario > Kardex. No inventar menús que no estén aquí."
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <Label>Regla activa</Label>
              </div>
              <Switch checked={form.activa} onCheckedChange={(v) => setForm((f) => ({ ...f, activa: v }))} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label>Avisar también al cliente (Tic_Tel)</Label>
                <p className="text-xs text-muted-foreground">Desactivado por defecto.</p>
              </div>
              <Switch
                checked={form.notificarCliente}
                onCheckedChange={(v) => setForm((f) => ({ ...f, notificarCliente: v }))}
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void descubrir()}>
                {busy === "grupos" ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                Descubrir grupos
              </Button>
              <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void probar()}>
                {busy === "prueba" ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                Probar notificación WhatsApp
              </Button>
              <Button type="button" variant="ghost" onClick={() => setForm(EMPTY)}>
                <Plus className="size-4" /> Nueva
              </Button>
              <Button type="button" onClick={() => void save()} disabled={saving}>
                {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                Guardar
              </Button>
            </div>

            {groups.length > 0 ? (
              <div className="max-h-48 space-y-1 overflow-y-auto rounded border p-2 text-sm">
                {groups.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className="block w-full rounded px-2 py-1 text-left hover:bg-brand-red-subtle"
                    onClick={() => setForm((f) => ({ ...f, grupoChatId: g.id }))}
                  >
                    <span className="font-medium">{g.name}</span>
                    <span className="ml-2 text-xs text-brand-gray-500">{g.id}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </CardContent>
        </Card>
      </main>
    </>
  );
}
