# -*- coding: utf-8 -*-
"""Inicio e Incidencias de ExaMonitor: filtros y textos, sin depender de Flet."""
from __future__ import annotations

from datetime import datetime, timezone

NIVELES = ("Fatal", "Error", "Warning", "Notice")
SITUACIONES = (("libre", "Sin tomar"), ("mia", "Mías"), ("tomada", "Del equipo"), ("cerrada", "Cerradas"))


def _fecha(valor) -> datetime | None:
    try:
        d = datetime.fromisoformat(str(valor).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def hace(valor, ahora: datetime | None = None) -> str:
    """Tiempo transcurrido en palabras cortas; vacío si no hay fecha."""
    d = _fecha(valor)
    if not d:
        return ""
    minutos = int(((ahora or datetime.now(timezone.utc)) - d).total_seconds() // 60)
    if minutos < 1:
        return "ahora"
    if minutos < 60:
        return f"hace {minutos} min"
    if minutos < 60 * 24:
        return f"hace {minutos // 60} h"
    dias = minutos // (60 * 24)
    return "hace 1 día" if dias == 1 else f"hace {dias} días"


def comparacion(actual, anterior) -> str:
    diferencia = int(actual or 0) - int(anterior or 0)
    if diferencia == 0:
        return "igual que la anterior"
    return f"{abs(diferencia)} {'más' if diferencia > 0 else 'menos'} que la anterior"


def filtrar_incidencias(incidencias, *, situacion: str, nivel: str = "todos",
                        proyecto: str = "todos", texto: str = "") -> list:
    q = texto.strip().lower()
    out = []
    for i in incidencias or []:
        if i.get("situacion") != situacion:
            continue
        if nivel != "todos" and i.get("Nivel") != nivel:
            continue
        if proyecto != "todos" and str(i.get("Proyecto") or "") != proyecto:
            continue
        if q and q not in " ".join(str(i.get(k) or "") for k in (
                "Inc_Cod", "Titulo", "Archivo", "Proyecto_Nombre", "Responsable", "Tar_Cod")).lower():
            continue
        out.append(i)
    return out


def agrupar_por_proyecto(incidencias) -> list[tuple[str, list]]:
    """Primero el proyecto con más errores graves; dentro, lo más grave y reciente."""
    grupos: dict[str, list] = {}
    for i in incidencias:
        grupos.setdefault(str(i.get("Proyecto_Nombre") or "Sin proyecto"), []).append(i)

    def rango(i) -> int:
        nivel = i.get("Nivel")
        return NIVELES.index(nivel) if nivel in NIVELES else len(NIVELES)

    for lista in grupos.values():
        lista.sort(key=lambda i: str(i.get("Ultima_Vez") or ""), reverse=True)
        lista.sort(key=rango)
    return sorted(grupos.items(), key=lambda g: (-sum(1 for i in g[1] if rango(i) < 2), -len(g[1]), g[0]))
