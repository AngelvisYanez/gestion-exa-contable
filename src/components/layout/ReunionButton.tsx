"use client";

import { useCallback, useEffect, useState } from "react";
import { Users } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";

type Estado = { Mon_En_Reunion: 0 | 1; Reu_Inicio: string | null; Reu_Vence: string | null };

const SIN_REUNION: Estado = { Mon_En_Reunion: 0, Reu_Inicio: null, Reu_Vence: null };

function transcurrido(inicio: string | null, ahora: number) {
  if (!inicio) return "";
  const min = Math.max(0, Math.floor((ahora - new Date(inicio).getTime()) / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
}

/** Pausa el monitoreo de la persona conectada mientras está en una reunión. */
export function ReunionButton() {
  const { user } = useAuth();
  const [estado, setEstado] = useState<Estado>(SIN_REUNION);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState("");
  const [ahora, setAhora] = useState(() => Date.now());
  const habilitado = Boolean(user?.perCod && user.perCod > 0);

  const consultar = useCallback(async () => {
    try {
      const r = await fetch("/api/reunion", { cache: "no-store" });
      const j = await r.json();
      if (j?.success) setEstado(j);
    } catch {
      /* la próxima consulta lo reintenta */
    }
  }, []);

  useEffect(() => {
    if (!habilitado) return;
    void consultar();
    // Refleja también lo que se haga desde ExaMonitor o el cierre automático a las 3 horas.
    const id = window.setInterval(consultar, 30_000);
    return () => window.clearInterval(id);
  }, [habilitado, consultar]);

  useEffect(() => {
    if (!estado.Mon_En_Reunion) return;
    setAhora(Date.now());
    const id = window.setInterval(() => setAhora(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, [estado.Mon_En_Reunion]);

  if (!habilitado) return null;

  const enReunion = estado.Mon_En_Reunion === 1;

  const alternar = async () => {
    setOcupado(true);
    setError("");
    try {
      const r = await fetch("/api/reunion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion: enReunion ? "terminar" : "iniciar" }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.success) throw new Error(j?.message || "No se pudo cambiar la reunión.");
      setEstado(j);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cambiar la reunión.");
    } finally {
      setOcupado(false);
    }
  };

  const vence = estado.Reu_Vence
    ? new Date(estado.Reu_Vence).toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit" })
    : "";
  const titulo = error
    ? error
    : enReunion
      ? `Monitoreo en pausa. Toca para terminar la reunión (se reanuda sola a las ${vence}).`
      : "Iniciar reunión: pausa tu monitoreo hasta que la termines (máximo 3 horas).";

  return (
    <button
      type="button"
      onClick={alternar}
      disabled={ocupado}
      title={titulo}
      aria-pressed={enReunion}
      className={
        enReunion
          ? "inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-lg bg-brand-red px-2 text-xs font-semibold text-white transition-colors hover:bg-brand-red/90 disabled:opacity-60 sm:px-3"
          : `inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-xs font-semibold transition-colors disabled:opacity-60 sm:px-3 ${
              error
                ? "border-brand-red/40 text-brand-red hover:bg-brand-red-subtle"
                : "border-brand-gray-200 text-brand-gray-700 hover:bg-brand-gray-100 hover:text-brand-gray-900"
            }`
      }
    >
      {enReunion ? (
        <span className="relative flex size-2 shrink-0">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-white/70" />
          <span className="relative inline-flex size-2 rounded-full bg-white" />
        </span>
      ) : (
        <Users className="size-4 shrink-0" strokeWidth={1.8} />
      )}
      <span className={enReunion ? "" : "hidden sm:inline"}>
        {enReunion ? `En reunión · ${transcurrido(estado.Reu_Inicio, ahora)}` : "Reunión"}
      </span>
    </button>
  );
}
