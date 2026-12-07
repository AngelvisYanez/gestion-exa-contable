import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth/session";
import { hasAnyRolePermission } from "@/lib/auth/role-permissions";
import { signPayload, unsignPayload } from "@/lib/auth/crypto";
import {
  addPlanChatMessage,
  latestPlanThread,
  listPlanChatMessages,
  type PlanMode,
  type PlanProject,
} from "@/lib/plan-accion-chat";

export const dynamic = "force-dynamic";
type Project = PlanProject;
type Mode = PlanMode;
const usage = new Map<number, { count: number; until: number }>();
const LIMIT = 5;
const WINDOW_MS = 60 * 60 * 1000;
const agentIdPattern = /^bc-[a-zA-Z0-9-]+$/;
const runIdPattern = /^run-[a-zA-Z0-9-]+$/;
const TERMINAL = new Set(["FINISHED", "ERROR", "CANCELLED", "EXPIRED"]);

async function authorize(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session || !hasAnyRolePermission(session, ["plan_accion.ver", "configuracion.administrar"])) return null;
  return session;
}
function authSecret() {
  return process.env.AUTH_SECRET || "exa-tareas-dev-secret-change-me";
}
function authHeader(key: string) {
  return `Basic ${Buffer.from(`${key}:`).toString("base64")}`;
}
function projectRepo(project: Project) {
  return project === "relavera"
    ? { url: process.env.EXA_RELAVERA_REPO || "https://gitlab.com/exacontable/exa-relavera.git", startingRef: process.env.EXA_RELAVERA_CURSOR_REF || "desarrollo" }
    : { url: process.env.EXA_OFSERCONT_REPO || "https://gitlab.com/exacontable/exa-ofsercont", startingRef: process.env.EXA_OFSERCONT_CURSOR_REF || "copia_server" };
}
function error(message: string, status: number) {
  return NextResponse.json({ message }, { status });
}
function isAllowedOrigin(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  if (origin === req.nextUrl.origin) return true;
  const publicUrl = (process.env.PUBLIC_APP_URL || "").trim().replace(/\/$/, "");
  return Boolean(publicUrl) && origin === publicUrl;
}
async function issueConversationToken(agentId: string, project: Project, usuCod: number) {
  return signPayload(`${agentId}:${project}:${usuCod}`, authSecret());
}
async function readConversationToken(token: string, agentId: string, project: Project | null, usuCod: number) {
  const payload = await unsignPayload(token, authSecret());
  if (!payload) return null;
  const [id, proj, owner] = payload.split(":");
  if (id !== agentId || Number(owner) !== usuCod) return null;
  if (project && proj !== project) return null;
  if (proj !== "relavera" && proj !== "ofsercont") return null;
  return proj as Project;
}

export async function POST(req: NextRequest) {
  const session = await authorize(req);
  if (!session) return error("Acceso no autorizado", 403);
  if (!isAllowedOrigin(req)) return error("Origen no permitido", 403);
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json") return error("Formato no permitido", 415);
  if (Number(req.headers.get("content-length") || 0) > 5000) return error("Solicitud demasiado grande", 413);
  const key = process.env.CURSOR_API_KEY?.trim();
  if (!key) return error("Cursor no está configurado", 503);
  const body = await req.json().catch(() => null);
  const project = body?.project as Project;
  const mode = body?.mode as Mode;
  const prompt = typeof body?.question === "string" ? body.question.trim() : "";
  if (project !== "relavera" && project !== "ofsercont") return error("Proyecto no válido", 400);
  if (mode !== "plan" && mode !== "agent") return error("Acción no válida", 400);
  if (!prompt || prompt.length > 4000) return error("Escribe hasta 4000 caracteres", 400);
  const now = Date.now();
  const current = usage.get(session.usuCod);
  const state = current && current.until > now ? current : { count: 0, until: now + WINDOW_MS };
  if (state.count >= LIMIT) return error("Límite de cinco mensajes por hora alcanzado", 429);
  const agentId = typeof body?.agentId === "string" ? body.agentId : "";
  const conversationToken = typeof body?.conversationToken === "string" ? body.conversationToken : "";
  if (agentId) {
    if (!agentIdPattern.test(agentId) || !conversationToken) return error("Conversación no autorizada", 403);
    const owned = await readConversationToken(conversationToken, agentId, project, session.usuCod);
    if (!owned) return error("Conversación no autorizada", 403);
  }
  state.count++;
  usage.set(session.usuCod, state);
  const instruction = mode === "plan"
    ? "Responde en español. Investiga el código y cita rutas concretas. Solo explica o planifica: no cambies archivos. No leas secretos ni archivos .env."
    : "Responde en español. Implementa la corrección solicitada en una rama nueva, agrega pruebas pertinentes y abre una propuesta para revisión humana. No fusiones ni despliegues. No leas secretos ni archivos .env.";
  try {
    const endpoint = agentId ? `https://api.cursor.com/v1/agents/${agentId}/runs` : "https://api.cursor.com/v1/agents";
    const data = agentId
      ? { prompt: { text: `${instruction}\n\nSolicitud del usuario: ${prompt}` }, mode }
      : {
          name: `Plan de Acción EXA ${project}`,
          prompt: { text: `${instruction}\n\nSolicitud del usuario: ${prompt}` },
          repos: [projectRepo(project)],
          mode,
          workOnCurrentBranch: false,
          autoCreatePR: mode === "agent",
        };
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: authHeader(key), "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(30000),
    });
    if (response.status === 409) return error("Cursor sigue trabajando en el mensaje anterior", 409);
    if (!response.ok) return error(`Cursor rechazó la solicitud (HTTP ${response.status})`, 502);
    const result = await response.json();
    const id = agentId || result.agent?.id;
    const runId = result.run?.id;
    if (typeof id !== "string" || !agentIdPattern.test(id) || typeof runId !== "string" || !runIdPattern.test(runId)) {
      return error("Respuesta inesperada de Cursor", 502);
    }
    const token = conversationToken || await issueConversationToken(id, project, session.usuCod);
    try {
      await addPlanChatMessage({
        project,
        usuCod: session.usuCod,
        authorName: session.name,
        role: "user",
        mode,
        text: prompt,
        agentId: id,
        runId,
      });
    } catch {
      // El historial no debe bloquear la respuesta de Cursor.
    }
    return NextResponse.json({
      agentId: id,
      runId,
      conversationToken: token,
      status: String(result.run?.status || "CREATING"),
    });
  } catch {
    return error("No se pudo conectar con Cursor", 502);
  }
}

export async function GET(req: NextRequest) {
  const session = await authorize(req);
  if (!session) return error("Acceso no autorizado", 403);

  const historyProject = req.nextUrl.searchParams.get("project") || "";
  if (req.nextUrl.searchParams.get("history") === "1") {
    if (historyProject !== "relavera" && historyProject !== "ofsercont") return error("Proyecto no válido", 400);
    const messages = await listPlanChatMessages(historyProject);
    const latest = await latestPlanThread(historyProject, session.usuCod);
    const conversationToken = latest?.agentId
      ? await issueConversationToken(latest.agentId, historyProject, session.usuCod)
      : "";
    return NextResponse.json({
      messages,
      agentId: latest?.agentId || "",
      runId: latest?.runId || "",
      conversationToken,
    });
  }

  const key = process.env.CURSOR_API_KEY?.trim();
  if (!key) return error("Cursor no está configurado", 503);
  const agentId = req.nextUrl.searchParams.get("agentId") || "";
  const runId = req.nextUrl.searchParams.get("runId") || "";
  const conversationToken = req.nextUrl.searchParams.get("conversationToken") || "";
  if (!agentIdPattern.test(agentId) || !runIdPattern.test(runId) || !conversationToken) {
    return error("Conversación no autorizada", 403);
  }
  const owned = await readConversationToken(conversationToken, agentId, null, session.usuCod);
  if (!owned) return error("Conversación no autorizada", 403);
  try {
    const response = await fetch(`https://api.cursor.com/v1/agents/${agentId}/runs/${runId}`, {
      headers: { Authorization: authHeader(key) },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return error(`Cursor no respondió (HTTP ${response.status})`, 502);
    const run = await response.json();
    const status = String(run.status || "RUNNING").toUpperCase();
    const result = typeof run.result === "string" ? run.result.slice(0, 30000) : "";
    const proposal = Array.isArray(run.git?.branches)
      ? run.git.branches.find((branch: { prUrl?: string }) => typeof branch.prUrl === "string")?.prUrl
      : undefined;
    const prUrl = typeof proposal === "string" && /^https:\/\/(github\.com|gitlab\.com)\//.test(proposal) ? proposal : null;
    if (TERMINAL.has(status)) {
      try {
        await addPlanChatMessage({
          project: owned,
          usuCod: session.usuCod,
          authorName: "Cursor",
          role: "cursor",
          text: result || (status === "FINISHED" ? "Cursor terminó sin texto de respuesta." : `Cursor terminó con estado ${status}.`),
          prUrl,
          agentId,
          runId,
        });
      } catch {
        // El historial no debe bloquear la respuesta de Cursor.
      }
    }
    return NextResponse.json({
      status,
      done: TERMINAL.has(status),
      result,
      prUrl,
    });
  } catch {
    return error("No se pudo consultar el progreso de Cursor", 502);
  }
}
