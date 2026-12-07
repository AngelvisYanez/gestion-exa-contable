"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import Topbar from "@/components/layout/Topbar";

type Project = "relavera" | "ofsercont";
type Mode = "plan" | "agent";
type Message = {
  id?: number;
  role: "user" | "cursor";
  text: string;
  mode?: Mode;
  prUrl?: string;
  authorName?: string;
  createdAt?: string;
};
type Thread = {
  agentId: string;
  runId: string;
  conversationToken: string;
  messages: Message[];
  busy: boolean;
  status: string;
  loaded: boolean;
};

const empty = (): Thread => ({
  agentId: "",
  runId: "",
  conversationToken: "",
  messages: [],
  busy: false,
  status: "",
  loaded: false,
});

function statusLabel(status: string) {
  switch (status) {
    case "CREATING":
      return "Cursor está preparando el entorno…";
    case "RUNNING":
      return "Cursor está analizando el código…";
    default:
      return "Cursor está trabajando…";
  }
}

function formatWhen(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("es-EC", { dateStyle: "short", timeStyle: "short" });
}

export default function PlanDeAccionPage() {
  const [project, setProject] = useState<Project>("relavera");
  const [threads, setThreads] = useState<Record<Project, Thread>>({ relavera: empty(), ofsercont: empty() });
  const [question, setQuestion] = useState("");
  const [mode, setMode] = useState<Mode>("plan");
  const [error, setError] = useState("");
  const [loadingHistory, setLoadingHistory] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const thread = threads[project];

  useEffect(() => {
    let alive = true;
    setLoadingHistory(true);
    setError("");
    void (async () => {
      try {
        const res = await fetch(`/api/config/floorplan/cursor?history=1&project=${project}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || "No se pudo cargar el historial");
        if (!alive) return;
        const messages: Message[] = Array.isArray(data.messages)
          ? data.messages.map((m: {
              id?: number;
              role?: string;
              text?: string;
              mode?: Mode;
              prUrl?: string;
              authorName?: string;
              createdAt?: string;
            }) => ({
              id: m.id,
              role: m.role === "cursor" ? "cursor" : "user",
              text: String(m.text || ""),
              mode: m.mode,
              prUrl: m.prUrl || undefined,
              authorName: m.authorName || undefined,
              createdAt: m.createdAt || undefined,
            }))
          : [];
        setThreads(prev => ({
          ...prev,
          [project]: {
            ...prev[project],
            loaded: true,
            messages,
            agentId: typeof data.agentId === "string" ? data.agentId : prev[project].agentId,
            runId: typeof data.runId === "string" ? data.runId : prev[project].runId,
            conversationToken: typeof data.conversationToken === "string"
              ? data.conversationToken
              : prev[project].conversationToken,
          },
        }));
      } catch (e) {
        if (alive) {
          setError(e instanceof Error ? e.message : "Error al cargar el historial");
          setThreads(prev => ({ ...prev, [project]: { ...prev[project], loaded: true } }));
        }
      } finally {
        if (alive) setLoadingHistory(false);
      }
    })();
    return () => { alive = false; };
  }, [project]);

  useEffect(() => {
    const node = listRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [project, thread.messages.length, thread.busy]);

  useEffect(() => {
    if (!thread.busy || !thread.agentId || !thread.runId || !thread.conversationToken) return;
    let alive = true;
    const poll = async () => {
      try {
        const params = new URLSearchParams({
          agentId: thread.agentId,
          runId: thread.runId,
          conversationToken: thread.conversationToken,
        });
        const res = await fetch(`/api/config/floorplan/cursor?${params}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || "No se pudo consultar Cursor");
        if (!alive) return;
        const status = String(data.status || "RUNNING").toUpperCase();
        if (data.done || ["FINISHED", "ERROR", "CANCELLED", "EXPIRED"].includes(status)) {
          const text = data.result
            || (status === "FINISHED"
              ? "Cursor terminó sin texto de respuesta."
              : `Cursor terminó con estado ${status}.`);
          setThreads(prev => {
            const current = prev[project];
            const already = current.messages.some(m => m.role === "cursor" && m.text === text && !m.id);
            return {
              ...prev,
              [project]: {
                ...current,
                busy: false,
                status: "",
                messages: already
                  ? current.messages
                  : [...current.messages, { role: "cursor", text, prUrl: data.prUrl || undefined, authorName: "Cursor", createdAt: new Date().toISOString() }],
              },
            };
          });
          return;
        }
        setThreads(prev => ({ ...prev, [project]: { ...prev[project], status } }));
      } catch (e) {
        if (!alive) return;
        setError(e instanceof Error ? e.message : "Error al consultar Cursor");
        setThreads(prev => ({ ...prev, [project]: { ...prev[project], busy: false, status: "" } }));
      }
    };
    void poll();
    const timer = setInterval(() => { void poll(); }, 4000);
    return () => { alive = false; clearInterval(timer); };
  }, [project, thread.busy, thread.agentId, thread.runId, thread.conversationToken]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (thread.busy || !question.trim()) return;
    const text = question.trim();
    setQuestion("");
    setError("");
    setThreads(prev => ({
      ...prev,
      [project]: {
        ...prev[project],
        busy: true,
        status: "CREATING",
        messages: [...prev[project].messages, { role: "user", text, mode, createdAt: new Date().toISOString() }],
      },
    }));
    try {
      const res = await fetch("/api/config/floorplan/cursor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project,
          question: text,
          mode,
          agentId: thread.agentId || undefined,
          conversationToken: thread.conversationToken || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "No se pudo enviar el mensaje");
      setThreads(prev => ({
        ...prev,
        [project]: {
          ...prev[project],
          agentId: data.agentId,
          runId: data.runId,
          conversationToken: data.conversationToken,
          status: String(data.status || "CREATING").toUpperCase(),
        },
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al enviar a Cursor");
      setThreads(prev => ({ ...prev, [project]: { ...prev[project], busy: false, status: "" } }));
    }
  }

  return <>
    <Topbar title="Plan de Acción" subtitle="Mapas y chat de proyectos" />
    <main className="flex h-[calc(100vh-6rem)] min-h-[38rem] flex-col gap-3 p-4">
      <div className="flex items-center gap-3">
        <label htmlFor="floorplan-project" className="font-semibold">Proyecto</label>
        <select
          id="floorplan-project"
          className="rounded border bg-background p-2"
          value={project}
          onChange={e => {
            setProject(e.target.value as Project);
            setQuestion("");
            setError("");
          }}
        >
          <option value="relavera">EXA Relavera</option>
          <option value="ofsercont">EXA Ofsercont</option>
        </select>
      </div>
      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <iframe
          key={project}
          title={`Mapa de EXA ${project}`}
          src={`/configuracion/floorplan/mapa?proyecto=${project}`}
          sandbox="allow-scripts allow-downloads"
          className="h-full min-h-[28rem] w-full rounded-lg border bg-background"
        />
        <section aria-label="Chat con Cursor" className="flex min-h-[24rem] flex-col rounded-lg border bg-background shadow-sm">
          <div className="border-b p-3">
            <h2 className="font-semibold">Chat con Cursor</h2>
            <p className="text-xs text-muted-foreground">
              Historial del plan y respuestas en esta misma pantalla.
            </p>
          </div>
          <div ref={listRef} aria-live="polite" className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-sm">
            {loadingHistory && !thread.loaded && (
              <p className="text-muted-foreground">Cargando historial…</p>
            )}
            {thread.loaded && thread.messages.length === 0 && !thread.busy && (
              <p className="text-muted-foreground">Aún no hay consultas en este plan. Escribe la primera pregunta.</p>
            )}
            {thread.messages.map((m, i) => (
              <div key={m.id ?? `${m.role}-${m.createdAt}-${i}`} className={`rounded-lg p-3 ${m.role === "user" ? "bg-brand-red-subtle" : "bg-muted"}`}>
                <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2 text-xs">
                  <span className="font-semibold">
                    {m.role === "user"
                      ? (m.mode === "agent" ? "Corrección solicitada" : "Consulta")
                      : "Cursor"}
                    {m.role === "user" && m.authorName ? ` · ${m.authorName}` : ""}
                  </span>
                  {m.createdAt && <span className="text-muted-foreground">{formatWhen(m.createdAt)}</span>}
                </div>
                <p className="whitespace-pre-wrap break-words">{m.text}</p>
                {m.prUrl && (
                  <a href={m.prUrl} target="_blank" rel="noopener noreferrer" className="mt-2 block font-semibold text-blue-700 underline">
                    Revisar propuesta de cambio
                  </a>
                )}
              </div>
            ))}
            {thread.busy && (
              <p className="text-muted-foreground">{statusLabel(thread.status)}</p>
            )}
          </div>
          <form onSubmit={send} className="space-y-2 border-t p-3">
            <label htmlFor="cursor-mode" className="sr-only">Tipo de mensaje</label>
            <select
              id="cursor-mode"
              value={mode}
              onChange={e => setMode(e.target.value as Mode)}
              className="w-full rounded border bg-background p-2 text-sm"
            >
              <option value="plan">Consultar o planificar</option>
              <option value="agent">Proponer corrección en una rama</option>
            </select>
            <label htmlFor="cursor-question" className="sr-only">Mensaje a Cursor</label>
            <textarea
              id="cursor-question"
              value={question}
              onChange={e => setQuestion(e.target.value)}
              maxLength={4000}
              required
              rows={3}
              placeholder="Pregunta o describe la corrección…"
              className="w-full resize-y rounded border bg-background p-2 text-sm"
            />
            {mode === "agent" && (
              <p className="text-xs text-muted-foreground">
                Cursor podrá modificar una rama y abrir una propuesta. No se fusionará ni desplegará automáticamente.
              </p>
            )}
            {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
            <button disabled={thread.busy || loadingHistory} className="w-full rounded bg-brand-red px-4 py-2 text-white disabled:opacity-50">
              {thread.busy ? "Esperando respuesta…" : "Enviar"}
            </button>
          </form>
        </section>
      </div>
    </main>
  </>;
}
