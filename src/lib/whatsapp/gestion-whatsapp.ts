/**
 * Motor WhatsApp WAHA para Gestión (un tenant / un grupo).
 * Adaptado del núcleo de EXA-DESPACHO sin multi-proveedor ni multi-tenant.
 */

export type GestionWhatsappConfig = {
  habilitado: boolean;
  apiUrl: string;
  apiKey: string;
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
  ultimoEnvioPendientes?: string;
  ultimoEnvioCierre?: string;
};

export const DEFAULT_WAHA_URL = (process.env.WAHA_URL || "http://199.89.55.69:32769").trim();
export const DEFAULT_WAHA_API_KEY = (process.env.WAHA_API_KEY || "miclave2026_").trim();
export const DEFAULT_WAHA_SESSION = (
  process.env.WAHA_SESSION ||
  process.env.WAHA_INSTANCE ||
  "gestion"
).trim();

export const DEFAULT_BOT_WEBHOOK_URL = (
  process.env.WHATSAPP_WEBHOOK_URL ||
  `${(process.env.NEXT_PUBLIC_APP_URL || "https://gestion.exacontable.com").replace(/\/+$/, "")}/api/whatsapp/webhook`
).trim();

export const DEFAULT_GESTION_WA_CONFIG: GestionWhatsappConfig = {
  habilitado: false,
  apiUrl: DEFAULT_WAHA_URL,
  apiKey: "",
  instancia: DEFAULT_WAHA_SESSION,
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

export type WhatsappDispatchLogEntry = {
  fecha: string;
  destino: string;
  etiqueta: string;
  ok: boolean;
  omitido?: boolean;
  reintentable?: boolean;
  detalle: string;
};

export type WahaSessionInfo = { name: string; status: string };
export type WahaGroupInfo = { id: string; name: string };

export const WAHA_TEXT_LIMIT = 4000;

export function sanitizeWahaSessionName(nombre?: string | null): string {
  return String(nombre || "")
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, "");
}

function isHHmm(v: unknown): boolean {
  return /^\d{2}:\d{2}$/.test(String(v || ""));
}

export function parseGestionWhatsappConfig(raw: unknown): GestionWhatsappConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_GESTION_WA_CONFIG };
  }
  const r = raw as Record<string, unknown>;
  const rawInst = String(r.instancia || "").trim();
  return {
    habilitado: Boolean(r.habilitado),
    apiUrl: String(r.apiUrl || DEFAULT_WAHA_URL).trim().slice(0, 400),
    apiKey: String(r.apiKey || "").trim().slice(0, 500),
    instancia: sanitizeWahaSessionName(rawInst || DEFAULT_WAHA_SESSION) || DEFAULT_WAHA_SESSION,
    grupoGestion: String(r.grupoGestion || r.grupoDespacho || "").trim().slice(0, 120),
    linkGrupo: String(r.linkGrupo || "").trim().slice(0, 240),
    botActivo: r.botActivo !== false,
    notificarAlCrearTicket: r.notificarAlCrearTicket !== false,
    notificarAlCrearTarea: r.notificarAlCrearTarea !== false,
    notificarAlAsignar: r.notificarAlAsignar !== false,
    reportePendientesActivo: Boolean(r.reportePendientesActivo),
    reportePendientesHora: isHHmm(r.reportePendientesHora)
      ? String(r.reportePendientesHora)
      : "08:30",
    reporteCierreActivo: Boolean(r.reporteCierreActivo),
    reporteCierreHora: isHHmm(r.reporteCierreHora) ? String(r.reporteCierreHora) : "18:00",
    reporteRendimientoActivo: r.reporteRendimientoActivo === true,
    reporteRendimientoHora: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(r.reporteRendimientoHora))
      ? String(r.reporteRendimientoHora)
      : "08:00",
    ultimoEnvioPendientes:
      typeof r.ultimoEnvioPendientes === "string" ? r.ultimoEnvioPendientes : undefined,
    ultimoEnvioCierre: typeof r.ultimoEnvioCierre === "string" ? r.ultimoEnvioCierre : undefined,
  };
}

/** Normaliza destino: conserva JID de grupo (@g.us) o teléfono Ecuador (5939...). */
export function normalizeWhatsappTarget(raw: string | null | undefined): {
  target: string;
  esGrupo: boolean;
} | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.includes("@g.us")) return { target: s, esGrupo: true };
  let digits = s.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10 && digits.startsWith("0")) {
    digits = `593${digits.slice(1)}`;
  } else if (digits.length === 9 && digits.startsWith("9")) {
    digits = `593${digits}`;
  }
  if (digits.length < 10 || digits.length > 20) return null;
  return { target: digits, esGrupo: false };
}

function wahaHeaders(apiKey: string, extra?: Record<string, string>): Record<string, string> {
  const key = (apiKey || DEFAULT_WAHA_API_KEY).trim();
  const h: Record<string, string> = { accept: "application/json", ...(extra || {}) };
  if (key) h["X-Api-Key"] = key;
  return h;
}

function normalizeWahaSessionPayload(
  raw: unknown,
  sessionName: string
): { status: string; me: { id?: string; pushName?: string } | null } {
  let ses: Record<string, unknown> | null = null;
  if (Array.isArray(raw)) {
    const clean = sanitizeWahaSessionName(sessionName);
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (sanitizeWahaSessionName(String(obj.name || "")) === clean) {
        ses = obj;
        break;
      }
    }
  } else if (raw && typeof raw === "object") {
    ses = raw as Record<string, unknown>;
  }
  if (!ses) return { status: "", me: null };
  const engine = ses.engine && typeof ses.engine === "object" ? (ses.engine as Record<string, unknown>) : null;
  const status = String(ses.status || engine?.status || "").trim().toUpperCase();
  const me =
    ses.me && typeof ses.me === "object"
      ? (ses.me as { id?: string; pushName?: string })
      : null;
  return { status, me };
}

export async function sendGestionWhatsappMessage(
  cfg: GestionWhatsappConfig,
  rawTarget: string,
  etiqueta: string,
  mensaje: string
): Promise<WhatsappDispatchLogEntry> {
  const ahora = new Date().toISOString();
  const norm = normalizeWhatsappTarget(rawTarget);
  if (!norm) {
    return {
      fecha: ahora,
      destino: rawTarget || "(vacío)",
      etiqueta,
      ok: false,
      omitido: true,
      detalle: "Número o ID de grupo inválido.",
    };
  }
  if (!cfg.habilitado) {
    return {
      fecha: ahora,
      destino: norm.target,
      etiqueta,
      ok: false,
      omitido: true,
      detalle: "WhatsApp desactivado en la configuración de Gestión.",
    };
  }

  const texto = mensaje
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .trim()
    .slice(0, WAHA_TEXT_LIMIT);
  const effectiveUrl = (cfg.apiUrl || DEFAULT_WAHA_URL).trim();
  const effectiveKey = (cfg.apiKey || DEFAULT_WAHA_API_KEY).trim();
  if (!effectiveUrl) {
    return {
      fecha: ahora,
      destino: norm.target,
      etiqueta,
      ok: false,
      omitido: true,
      detalle: "Falta configurar la URL de WAHA.",
    };
  }

  const base = effectiveUrl.replace(/\/+$/, "");
  const chatId = norm.esGrupo ? norm.target : `${norm.target}@c.us`;
  const sessionName = sanitizeWahaSessionName(cfg.instancia) || DEFAULT_WAHA_SESSION;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);
  try {
    const res = await fetch(`${base}/api/sendText`, {
      method: "POST",
      headers: wahaHeaders(effectiveKey, { "content-type": "application/json" }),
      body: JSON.stringify({ session: sessionName, chatId, text: texto }),
      signal: controller.signal,
    });
    const bodyTxt = res.ok ? "" : (await res.text().catch(() => "")).slice(0, 300);
    return {
      fecha: ahora,
      destino: chatId,
      etiqueta,
      ok: res.ok,
      // Con un error de red, un 408 o un 5xx, WAHA pudo aceptar el mensaje.
      reintentable: res.status >= 400 && res.status < 500 && res.status !== 408,
      detalle: res.ok ? "Enviado por WAHA" : `HTTP ${res.status}: ${bodyTxt}`,
    };
  } catch (err) {
    return {
      fecha: ahora,
      destino: chatId,
      etiqueta,
      ok: false,
      detalle: err instanceof Error ? err.message : "Error de red enviando WhatsApp",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function wahaDiscover(
  apiUrl: string,
  apiKey: string,
  sessionName?: string
): Promise<{ sessions: WahaSessionInfo[]; groups: WahaGroupInfo[]; error?: string }> {
  const base = (apiUrl || DEFAULT_WAHA_URL).trim().replace(/\/+$/, "");
  if (!base) return { sessions: [], groups: [], error: "Ingresa la URL de WAHA primero." };
  const headers = wahaHeaders(apiKey);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const resSess = await fetch(`${base}/api/sessions?all=true`, { headers, signal: controller.signal });
    if (!resSess.ok) {
      const txt = (await resSess.text()).slice(0, 200);
      return {
        sessions: [],
        groups: [],
        error: `Error consultando sesiones WAHA (HTTP ${resSess.status}): ${txt}`,
      };
    }
    const rawSess = (await resSess.json()) as unknown;
    const sessions: WahaSessionInfo[] = Array.isArray(rawSess)
      ? rawSess
          .map((s) => {
            const obj = s as Record<string, unknown>;
            return {
              name: String(obj.name || "").trim(),
              status: String(obj.status || "").trim(),
            };
          })
          .filter((s) => s.name.length > 0)
      : [];

    const activeSession =
      sessionName?.trim() ||
      sessions.find((s) => s.status.toUpperCase() === "WORKING")?.name ||
      sessions[0]?.name ||
      DEFAULT_WAHA_SESSION;

    let groups: WahaGroupInfo[] = [];
    if (activeSession) {
      try {
        const resGrp = await fetch(`${base}/api/${encodeURIComponent(activeSession)}/groups`, {
          headers,
          signal: controller.signal,
        });
        if (resGrp.ok) {
          const rawGrp = (await resGrp.json()) as unknown;
          const arr = Array.isArray(rawGrp)
            ? rawGrp
            : rawGrp && typeof rawGrp === "object"
              ? Object.values(rawGrp as Record<string, unknown>)
              : [];
          groups = arr
            .map((g) => {
              const obj = g as Record<string, unknown>;
              const rawId = obj.id;
              const id =
                typeof rawId === "string"
                  ? rawId
                  : rawId && typeof rawId === "object" && "_serialized" in (rawId as Record<string, unknown>)
                    ? String((rawId as Record<string, unknown>)._serialized || "")
                    : String(obj.JID || obj.jid || "");
              const name = String(obj.name || obj.subject || obj.Name || id).trim();
              return { id: id.trim(), name };
            })
            .filter((g) => g.id.includes("@g.us"))
            .sort((a, b) => a.name.localeCompare(b.name));
        }
      } catch {
        /* sesión aún no lista */
      }
    }
    return { sessions, groups };
  } catch (err) {
    return {
      sessions: [],
      groups: [],
      error: err instanceof Error ? err.message : "No se pudo conectar con WAHA.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function wahaEnsureAndGetQr(
  apiUrl: string,
  apiKey: string,
  sessionName: string
): Promise<{
  status: string;
  me?: { id?: string; pushName?: string } | null;
  qrDataUrl?: string | null;
  error?: string;
}> {
  const base = (apiUrl || DEFAULT_WAHA_URL).trim().replace(/\/+$/, "");
  const session = sanitizeWahaSessionName(sessionName) || DEFAULT_WAHA_SESSION;
  if (!base) return { status: "ERROR", error: "Falta URL del servidor WAHA." };

  const headers = wahaHeaders(apiKey);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    let sessRes = await fetch(`${base}/api/sessions/${encodeURIComponent(session)}`, {
      headers,
      signal: controller.signal,
    });

    if (sessRes.status === 404) {
      await fetch(`${base}/api/sessions`, {
        method: "POST",
        headers: wahaHeaders(apiKey, { "content-type": "application/json" }),
        body: JSON.stringify({ name: session, start: true }),
        signal: controller.signal,
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 1200));
      sessRes = await fetch(`${base}/api/sessions/${encodeURIComponent(session)}`, {
        headers,
        signal: controller.signal,
      });
    }

    let status = "";
    let me: { id?: string; pushName?: string } | null = null;

    if (sessRes.ok) {
      const parsed = normalizeWahaSessionPayload(await sessRes.json().catch(() => null), session);
      status = parsed.status;
      me = parsed.me;
    }

    if (!status) {
      const listRes = await fetch(`${base}/api/sessions?all=true`, {
        headers,
        signal: controller.signal,
      });
      if (listRes.ok) {
        const parsed = normalizeWahaSessionPayload(await listRes.json().catch(() => null), session);
        status = parsed.status;
        me = parsed.me;
      } else if (!sessRes.ok) {
        const txt = (await sessRes.text().catch(() => "")).slice(0, 220);
        return { status: "ERROR", error: `WAHA HTTP ${sessRes.status}: ${txt}` };
      }
    }

    if (!status) {
      return { status: "ERROR", error: `No se pudo obtener el estado de la sesión '${session}' en WAHA.` };
    }

    if (status === "STOPPED" || status === "FAILED") {
      const actionPath = status === "FAILED" ? "restart" : "start";
      await fetch(`${base}/api/sessions/${encodeURIComponent(session)}/${actionPath}`, {
        method: "POST",
        headers,
        signal: controller.signal,
      }).catch(() => {});
      for (let attempt = 0; attempt < 4; attempt++) {
        await new Promise((r) => setTimeout(r, 1500));
        const recheck = await fetch(`${base}/api/sessions/${encodeURIComponent(session)}`, {
          headers,
          signal: controller.signal,
        });
        if (recheck.ok) {
          const parsed = normalizeWahaSessionPayload(await recheck.json().catch(() => null), session);
          if (parsed.status) status = parsed.status;
          if (parsed.me) me = parsed.me;
          if (status === "SCAN_QR_CODE" || status === "WORKING") break;
        }
      }
    }

    if (status === "WORKING") return { status, me, qrDataUrl: null };

    let qrDataUrl: string | null = null;
    try {
      const qrRes = await fetch(`${base}/api/${encodeURIComponent(session)}/auth/qr?format=image`, {
        headers: wahaHeaders(apiKey, { accept: "image/png" }),
        signal: controller.signal,
      });
      if (qrRes.ok) {
        const ct = qrRes.headers.get("content-type") || "";
        if (ct.includes("image/")) {
          const buf = Buffer.from(await qrRes.arrayBuffer());
          qrDataUrl = `data:${ct.split(";")[0]};base64,${buf.toString("base64")}`;
        } else {
          const j = (await qrRes.json().catch(() => null)) as { data?: string; mimetype?: string } | null;
          if (j?.data) qrDataUrl = `data:${j.mimetype || "image/png"};base64,${j.data}`;
        }
      }
    } catch {
      /* QR aún generando */
    }

    return { status, me, qrDataUrl };
  } catch (err) {
    return {
      status: "ERROR",
      error: err instanceof Error ? err.message : "No se pudo conectar con WAHA.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function wahaJoinGroupByLink(
  apiUrl: string,
  apiKey: string,
  sessionName: string,
  inviteLink: string
): Promise<{ ok: boolean; groupId?: string; name?: string; error?: string }> {
  const base = (apiUrl || DEFAULT_WAHA_URL).trim().replace(/\/+$/, "");
  const session = sanitizeWahaSessionName(sessionName) || DEFAULT_WAHA_SESSION;
  const raw = inviteLink.trim();
  if (!base) return { ok: false, error: "Falta URL del servidor WAHA." };
  if (!raw) return { ok: false, error: "Pega el link del grupo de WhatsApp." };

  const match = raw.match(/chat\.whatsapp\.com\/([A-Za-z0-9]+)/i);
  const code = match ? match[1] : raw;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    let groupId = "";
    let name = "";
    try {
      const infoRes = await fetch(
        `${base}/api/${encodeURIComponent(session)}/groups/join-info?code=${encodeURIComponent(code)}`,
        { headers: wahaHeaders(apiKey), signal: controller.signal }
      );
      if (infoRes.ok) {
        const j = (await infoRes.json().catch(() => null)) as Record<string, unknown> | null;
        if (j) {
          const rawId = j.id;
          groupId =
            typeof rawId === "string"
              ? rawId
              : rawId && typeof rawId === "object" && "_serialized" in (rawId as Record<string, unknown>)
                ? String((rawId as Record<string, unknown>)._serialized || "")
                : String(j.JID || j.jid || "");
          name = String(j.subject || j.name || j.Name || "");
        }
      }
    } catch {
      /* seguir con join */
    }

    const joinRes = await fetch(`${base}/api/${encodeURIComponent(session)}/groups/join`, {
      method: "POST",
      headers: wahaHeaders(apiKey, { "content-type": "application/json" }),
      body: JSON.stringify({ code }),
      signal: controller.signal,
    });
    if (joinRes.ok) {
      const j = (await joinRes.json().catch(() => null)) as Record<string, unknown> | null;
      if (j) {
        const rawId = j.id;
        const jid =
          typeof rawId === "string"
            ? rawId
            : rawId && typeof rawId === "object" && "_serialized" in (rawId as Record<string, unknown>)
              ? String((rawId as Record<string, unknown>)._serialized || "")
              : String(j.JID || j.jid || "");
        if (jid) groupId = jid;
      }
    }

    if (groupId && !groupId.includes("@g.us")) groupId = `${groupId}@g.us`;
    if (!groupId) {
      const errTxt = (await joinRes.text().catch(() => "")).slice(0, 220);
      return {
        ok: false,
        error: `No se pudo obtener el ID del grupo (${errTxt || `HTTP ${joinRes.status}`}).`,
      };
    }
    return { ok: true, groupId, name: name || groupId };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Error conectando el grupo en WAHA.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function wahaSessionControl(
  apiUrl: string,
  apiKey: string,
  sessionName: string,
  action: "start" | "stop" | "restart" | "logout" | "delete"
): Promise<{ ok: boolean; status?: string; error?: string }> {
  const base = (apiUrl || DEFAULT_WAHA_URL).trim().replace(/\/+$/, "");
  const session = sanitizeWahaSessionName(sessionName) || DEFAULT_WAHA_SESSION;
  if (!base) return { ok: false, error: "Falta URL del servidor WAHA." };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);
  try {
    let res: Response;
    if (action === "delete") {
      res = await fetch(`${base}/api/sessions/${encodeURIComponent(session)}`, {
        method: "DELETE",
        headers: wahaHeaders(apiKey),
        signal: controller.signal,
      });
    } else if (action === "start") {
      res = await fetch(`${base}/api/sessions/${encodeURIComponent(session)}/start`, {
        method: "POST",
        headers: wahaHeaders(apiKey),
        signal: controller.signal,
      });
      if (res.status === 404) {
        res = await fetch(`${base}/api/sessions`, {
          method: "POST",
          headers: wahaHeaders(apiKey, { "content-type": "application/json" }),
          body: JSON.stringify({ name: session, start: true }),
          signal: controller.signal,
        });
      }
    } else {
      res = await fetch(`${base}/api/sessions/${encodeURIComponent(session)}/${action}`, {
        method: "POST",
        headers: wahaHeaders(apiKey),
        signal: controller.signal,
      });
    }
    if (!res.ok) {
      const txt = (await res.text()).slice(0, 220);
      return { ok: false, error: `WAHA HTTP ${res.status}: ${txt}` };
    }
    const j = (await res.json().catch(() => ({}))) as { status?: string };
    return { ok: true, status: j.status || "OK" };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Error ejecutando acción en WAHA.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function wahaConfigureWebhook(
  apiUrl: string,
  apiKey: string,
  sessionName: string,
  enabled: boolean,
  webhookUrl = DEFAULT_BOT_WEBHOOK_URL
): Promise<{ ok: boolean; error?: string }> {
  const base = (apiUrl || DEFAULT_WAHA_URL).trim().replace(/\/+$/, "");
  const session = sanitizeWahaSessionName(sessionName) || DEFAULT_WAHA_SESSION;
  if (!base) return { ok: false, error: "Falta URL del servidor WAHA." };

  const webhooks = enabled ? [{ url: webhookUrl, events: ["message.any"] }] : [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(`${base}/api/sessions/${encodeURIComponent(session)}`, {
      method: "PUT",
      headers: wahaHeaders(apiKey, { "content-type": "application/json" }),
      body: JSON.stringify({ name: session, config: { webhooks } }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const txt = (await res.text()).slice(0, 220);
      return { ok: false, error: `WAHA HTTP ${res.status}: ${txt}` };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Error configurando webhook en WAHA.",
    };
  } finally {
    clearTimeout(timer);
  }
}
