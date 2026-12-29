"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { EXAMONITOR_UPDATE_DOWNLOAD, EXAMONITOR_VERSION } from "@/lib/examonitor-release";

export function ExaMonitorUpdateDialog() {
  const { loading, user } = useAuth();
  const [open, setOpen] = useState(false);
  const storageKey = user ? `examonitor-update-${EXAMONITOR_VERSION}-${user.perCod || user.username}` : null;

  useEffect(() => {
    if (loading || !storageKey) return;
    try {
      setOpen(localStorage.getItem(storageKey) !== "seen");
    } catch {
      setOpen(true);
    }
  }, [loading, storageKey]);

  function dismiss() {
    setOpen(false);
    if (!storageKey) return;
    try {
      localStorage.setItem(storageKey, "seen");
    } catch {
      // El cierre también funciona si el navegador bloquea el almacenamiento.
    }
  }

  return (
    <Dialog open={open && !!storageKey} onOpenChange={(nextOpen) => !nextOpen && dismiss()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Nueva versión de ExaMonitor {EXAMONITOR_VERSION}</DialogTitle>
          <DialogDescription>Consulta tu actividad y las incidencias de tus proyectos desde ExaMonitor.</DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-2 pl-5 text-sm">
          <li>En Inicio ves tus notificaciones, el rendimiento de los últimos 7 días y tu actividad reciente.</li>
          <li>En Incidencias puedes consultar las incidencias por proyecto y abrir su detalle.</li>
          <li>Al seleccionar «Tomar», se crea una tarea en Gestión y se te asigna automáticamente.</li>
        </ul>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={dismiss}>Ahora no</Button>
          <Button asChild>
            <a href={EXAMONITOR_UPDATE_DOWNLOAD} onClick={dismiss}>
              <Download className="size-4" aria-hidden="true" />
              Descargar para Windows
            </a>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
