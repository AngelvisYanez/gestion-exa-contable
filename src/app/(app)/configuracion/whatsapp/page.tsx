"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, MessageCircle, QrCode, RefreshCw, Send } from "lucide-react";
import Topbar from "@/components/layout/Topbar";
import { Alert } from "@/components/ui/alert";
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
import { Switch } from "@/components/ui/switch";

type WaConfig = {
  habilitado: boolean;
  apiUrl: string;
  apiKey: string;
  hasApiKey?: boolean;
  instancia: string;
  grupoGestion: string;
  linkGrupo: string;
  botActivo: boolean;
  notificarAlCrearTicket: boolean;
  notificarAlCrearTarea: boolean;
  notificarAlAsignar: boolean;
  reportePendientesActivo: boolean;
  reportePendientesHora: string;
  reporteCierreActivo: boolean;
  reporteCierreHora: string;
  reporteRendimientoActivo: boolean;
  reporteRendimientoHora: string;
};

type GroupOpt = { id: string; name: string };

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  if (!text.trim()) {
    throw new Error(`El servidor respondió ${res.status} sin contenido.`);
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`Respuesta no JSON (${res.status}).`);
  }
}

const EMPTY: WaConfig = {
  habilitado: false,
  apiUrl: "",
  apiKey: "",
  instancia: "gestion",
  grupoGestion: "",
  linkGrupo: "",
  botActivo: true,
  notificarAlCrearTicket: true,
  notificarAlCrearTarea: true,
  notificarAlAsignar: true,
  reportePendientesActivo: false,
  reportePendientesHora: "08:30",
  reporteCierreActivo: false,
  reporteCierreHora: "18:00",
  reporteRendimientoActivo: false,
  reporteRendimientoHora: "08:00",
};

export default function WhatsappConfigPage() {
  const [cfg, setCfg] = useState<WaConfig>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("");
  const [groups, setGroups] = useState<GroupOpt[]>([]);
  const [webhookUrl, setWebhookUrl] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/whatsapp/config");
      const data = await readJson(res);
      if (!res.ok || !data.success) throw new Error(String(data.message || "No se pudo cargar"));
      setCfg({ ...EMPTY, ...(data.config as WaConfig) });
      setWebhookUrl(String((data.defaults as { webhookUrl?: string } | undefined)?.webhookUrl || ""));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error cargando config");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/whatsapp/config", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(cfg),
      });
      const data = await readJson(res);
      if (!res.ok || !data.success) throw new Error(String(data.message || "No se pudo guardar"));
      setCfg({ ...EMPTY, ...(data.config as WaConfig) });
      setMessage("Configuración guardada.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al guardar");
    } finally {
      setSaving(false);
    }
  }

  async function postAction(action: string, extra: Record<string, unknown> = {}) {
    setBusy(action);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/whatsapp/config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action,
          apiUrl: cfg.apiUrl,
          apiKey: cfg.apiKey,
          instancia: cfg.instancia,
          linkGrupo: cfg.linkGrupo,
          ...extra,
        }),
      });
      const data = await readJson(res);
      if (!res.ok || data.success === false) {
        throw new Error(String(data.message || data.error || data.detalle || "Acción fallida"));
      }
      if (action === "waha_qr") {
        setStatus(String(data.status || ""));
        setQr(typeof data.qrDataUrl === "string" ? data.qrDataUrl : null);
        setMessage(data.status === "WORKING" ? "Sesión conectada." : `Estado: ${String(data.status || "")}`);
      } else if (action === "waha_discover") {
        const groups = Array.isArray(data.groups) ? (data.groups as GroupOpt[]) : [];
        const sessions = Array.isArray(data.sessions) ? data.sessions : [];
        setGroups(groups);
        setMessage(`Sesiones: ${sessions.length} · Grupos: ${groups.length}`);
      } else if (action === "waha_join_group" && data.groupId) {
        setCfg((c) => ({ ...c, grupoGestion: String(data.groupId) }));
        setMessage(`Grupo vinculado: ${String(data.name || data.groupId)}`);
      } else {
        setMessage(String(data.detalle || data.message || data.status || "OK"));
      }
      return data;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
      return null;
    } finally {
      setBusy("");
    }
  }

  if (loading) {
    return (
      <>
        <Topbar title="WhatsApp" subtitle="Configuracion" />
        <main className="flex items-center justify-center p-12 text-brand-gray-600">
          <Loader2 className="mr-2 size-5 animate-spin" /> Cargando…
        </main>
      </>
    );
  }

  return (
    <>
      <Topbar title="WhatsApp" subtitle="WAHA · notificaciones y bot" />
      <main className="mx-auto w-full min-w-0 max-w-4xl animate-fade-in space-y-4 px-4 py-6 sm:px-6">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {message ? <Alert>{message}</Alert> : null}

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <MessageCircle className="size-5" /> Conexión WAHA
            </CardTitle>
            <CardDescription>
              Misma infraestructura que Despacho/OFSERCONT. Sesión fija de Gestión y un grupo
              interno.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label>Habilitar WhatsApp</Label>
                <p className="text-xs text-brand-gray-500">Activa envíos al grupo y al bot.</p>
              </div>
              <Switch
                checked={cfg.habilitado}
                onCheckedChange={(v) => setCfg((c) => ({ ...c, habilitado: v }))}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="apiUrl">URL WAHA</Label>
                <Input
                  id="apiUrl"
                  value={cfg.apiUrl}
                  onChange={(e) => setCfg((c) => ({ ...c, apiUrl: e.target.value }))}
                  placeholder="http://199.89.55.69:32769"
                />
              </div>
              <div>
                <Label htmlFor="apiKey">API Key</Label>
                <Input
                  id="apiKey"
                  type="password"
                  value={cfg.apiKey}
                  onChange={(e) => setCfg((c) => ({ ...c, apiKey: e.target.value }))}
                  placeholder={cfg.hasApiKey ? "•••••••• (env o guardada)" : "Opcional si va en .env"}
                />
              </div>
              <div>
                <Label htmlFor="instancia">Sesión</Label>
                <Input
                  id="instancia"
                  value={cfg.instancia}
                  onChange={(e) => setCfg((c) => ({ ...c, instancia: e.target.value }))}
                />
              </div>
              <div>
                <Label htmlFor="grupo">Grupo (@g.us)</Label>
                <Input
                  id="grupo"
                  value={cfg.grupoGestion}
                  onChange={(e) => setCfg((c) => ({ ...c, grupoGestion: e.target.value }))}
                  placeholder="120363…@g.us"
                />
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="link">Link de invitación</Label>
                <Input
                  id="link"
                  value={cfg.linkGrupo}
                  onChange={(e) => setCfg((c) => ({ ...c, linkGrupo: e.target.value }))}
                  placeholder="https://chat.whatsapp.com/…"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void postAction("waha_qr")}
              >
                {busy === "waha_qr" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <QrCode className="size-4" />
                )}
                QR / estado
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void postAction("waha_discover")}
              >
                {busy === "waha_discover" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <RefreshCw className="size-4" />
                )}
                Descubrir grupos
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busy) || !cfg.linkGrupo}
                onClick={() => void postAction("waha_join_group")}
              >
                Unir al grupo
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void postAction("sync_bot_webhook")}
              >
                Sync webhook bot
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void postAction("enviar_prueba")}
              >
                {busy === "enviar_prueba" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Send className="size-4" />
                )}
                Mensaje de prueba
              </Button>
            </div>

            {status ? (
              <p className="text-sm text-brand-gray-600">
                Estado sesión: <strong>{status}</strong>
                {webhookUrl ? (
                  <>
                    {" "}
                    · Webhook: <code className="text-xs">{webhookUrl}</code>
                  </>
                ) : null}
              </p>
            ) : null}
            {qr ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qr} alt="QR WAHA" className="mx-auto max-w-[240px] rounded border" />
            ) : null}
            {groups.length > 0 ? (
              <div className="max-h-48 space-y-1 overflow-y-auto rounded border p-2 text-sm">
                {groups.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className="block w-full rounded px-2 py-1 text-left hover:bg-brand-red-subtle"
                    onClick={() => setCfg((c) => ({ ...c, grupoGestion: g.id }))}
                  >
                    <span className="font-medium">{g.name}</span>
                    <span className="ml-2 text-xs text-brand-gray-500">{g.id}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Bot y notificaciones</CardTitle>
            <CardDescription>
              En el grupo escribe <strong>bot</strong> para el menú. Las notificaciones salen al
              crear/asignar tarea o ticket.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {(
              [
                ["botActivo", "Bot interactivo en el grupo"],
                ["notificarAlCrearTarea", "Avisar al crear tarea"],
                ["notificarAlCrearTicket", "Avisar al crear ticket"],
                ["notificarAlAsignar", "Avisar al asignar"],
                ["reportePendientesActivo", "Reporte matutino de pendientes"],
                ["reporteCierreActivo", "Resumen de cierre del día"],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="flex items-center justify-between gap-3">
                <Label>{label}</Label>
                <Switch
                  checked={Boolean(cfg[key])}
                  onCheckedChange={(v) => setCfg((c) => ({ ...c, [key]: v }))}
                />
              </div>
            ))}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="hPen">Hora pendientes</Label>
                <Input
                  id="hPen"
                  value={cfg.reportePendientesHora}
                  onChange={(e) =>
                    setCfg((c) => ({ ...c, reportePendientesHora: e.target.value }))
                  }
                />
              </div>
              <div>
                <Label htmlFor="hCie">Hora cierre</Label>
                <Input
                  id="hCie"
                  value={cfg.reporteCierreHora}
                  onChange={(e) => setCfg((c) => ({ ...c, reporteCierreHora: e.target.value }))}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void postAction("enviar_reporte", { tipo: "pendientes" })}
              >
                Enviar pendientes ahora
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void postAction("enviar_reporte", { tipo: "cierre" })}
              >
                Enviar cierre ahora
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Rendimiento diario</CardTitle>
            <CardDescription>
              Cada encargado activo recibe por WhatsApp privado la comparativa de avances y
              tareas finalizadas de ayer y anteayer, por desarrollador.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="rendimientoActivo">Enviar reporte diario</Label>
              <Switch
                id="rendimientoActivo"
                checked={cfg.reporteRendimientoActivo}
                onCheckedChange={(v) => setCfg((c) => ({ ...c, reporteRendimientoActivo: v }))}
              />
            </div>
            <div className="max-w-64">
              <Label htmlFor="hRendimiento">Hora de envío (Ecuador)</Label>
              <Input
                id="hRendimiento"
                type="time"
                value={cfg.reporteRendimientoHora}
                onChange={(e) => setCfg((c) => ({ ...c, reporteRendimientoHora: e.target.value }))}
              />
            </div>
          </CardContent>
        </Card>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => void load()} disabled={saving}>
            Recargar
          </Button>
          <Button type="button" onClick={() => void save()} disabled={saving}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            Guardar
          </Button>
        </div>
      </main>
    </>
  );
}
