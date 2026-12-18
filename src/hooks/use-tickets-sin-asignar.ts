"use client";

import { useEffect, useState } from "react";
import { useNotifications } from "@/contexts/NotificationsContext";

export function useTicketsSinAsignar(enabled: boolean): number | null {
  const { lastTicketEventId } = useNotifications();
  const [total, setTotal] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) {
      setTotal(null);
      return;
    }
    let request: AbortController | undefined;
    async function refresh() {
      if (document.visibilityState !== "visible") return;
      request?.abort();
      const { signal } = (request = new AbortController());
      try {
        const response = await fetch("/api/tickets?resumen=1", { cache: "no-store", signal });
        if (!response.ok) throw new Error("No se pudo consultar la bandeja");
        const data = await response.json();
        const count = data.kpis?.sin_asignar;
        if (!signal.aborted) {
          setTotal(data.success && Number.isSafeInteger(count) && count >= 0 ? count : null);
        }
      } catch {
        if (!signal.aborted) setTotal(null);
      }
    }

    const initial = window.setTimeout(refresh, lastTicketEventId ? 400 : 0);
    const interval = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      request?.abort();
    };
  }, [enabled, lastTicketEventId]);

  return enabled ? total : null;
}
