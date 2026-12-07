# -*- coding: utf-8 -*-
"""Filtro de la bandeja de ExaMonitor, sin depender de Flet."""
from __future__ import annotations

from calendar import monthrange
from datetime import date, timedelta


def plazo_tarea(inicio: str | None, fin: str | None, estado: str = "") -> str:
    """Misma regla de plazo que Gestión: 0, hasta 6, o más días."""
    if estado in ("Pausada", "Standby"):
        return "Standby"
    try:
        dias = (date.fromisoformat(str(fin)[:10]) - date.fromisoformat(str(inicio)[:10])).days
    except (TypeError, ValueError):
        return "Sin fechas"
    if dias <= 0:
        return "Diaria"
    if dias <= 6:
        return "Semanal"
    return "Mensual"


def fecha_fin_para_plazo(inicio: str, plazo: str) -> str:
    """Fecha fin de Gestión: hoy, +6 días o mismo día del mes siguiente."""
    base = date.fromisoformat(inicio)
    if plazo == "Diaria":
        fin = base
    elif plazo == "Semanal":
        fin = base + timedelta(days=6)
    elif plazo == "Mensual":
        anio = base.year + (base.month // 12)
        mes = base.month % 12 + 1
        fin = date(anio, mes, min(base.day, monthrange(anio, mes)[1]))
    else:
        raise ValueError("Plazo inválido")
    return fin.isoformat()


def visible_trabajos(tasks, *, es_mesa: bool, bandeja: str, tipo_filtro: str,
                     es_encargado: bool = False, estado_filtro: str = "todos",
                     plazo_filtro: str = "todos") -> list:
    """El encargado consulta el equipo; atención conserva su bandeja de asignación."""
    items = list(tasks or [])
    if es_encargado:
        if bandeja == "asignar":
            items = [t for t in items if t.get("por_asignar")]
    elif es_mesa:
        if bandeja == "asignar":
            items = [t for t in items if t.get("por_asignar")]
        else:
            items = [t for t in items if not t.get("por_asignar")]
    elif bandeja == "creadas":
        items = [t for t in items if t.get("creada_por_mi")]
    elif bandeja == "libres":
        items = [t for t in items if t.get("por_asignar") and not t.get("creada_por_mi")]
    else:
        items = [t for t in items if not t.get("creada_por_mi") and not t.get("por_asignar")]
    if tipo_filtro == "tarea":
        items = [t for t in items if t.get("tipo") != "ticket"]
    elif tipo_filtro == "ticket":
        items = [t for t in items if t.get("tipo") == "ticket"]
    if es_encargado and estado_filtro != "todos":
        items = [t for t in items if str(t.get("Tar_Estado") or "") == estado_filtro]
    if plazo_filtro != "todos":
        items = [t for t in items if t.get("tipo") != "ticket" and
                 plazo_tarea(t.get("Tar_Fecha_Inicio"), t.get("Tar_Fecha_Fin"),
                             t.get("Tar_Estado") or "") == plazo_filtro]
    return items


def trabajos_activos(tasks, *, es_mesa: bool = False) -> list:
    """Telemetría: una tarea del equipo no equivale a una asignación personal."""
    return [t for t in (tasks or []) if not t.get("por_asignar")
            and (not es_mesa or t.get("asignada_a_mi"))]


PLAZOS_ORDEN = ("Diaria", "Semanal", "Mensual", "Standby", "Sin fechas")
PLAZOS_GRUPO = {
    "Diaria": "Para hoy", "Semanal": "Esta semana", "Mensual": "Este mes",
    "Standby": "En pausa", "Sin fechas": "Sin fecha",
}
ORIGENES_ORDEN = ("EXA", "Servicios", "Relavera")
ESTADOS_KANBAN = ("Pendiente", "Asignado", "En Proceso", "Standby", "Finalizada")
SIN_ASIGNAR = "Sin asignar"


def es_ticket(t: dict) -> bool:
    return t.get("tipo") == "ticket"


def plazo_de(t: dict) -> str:
    return plazo_tarea(t.get("Tar_Fecha_Inicio"), t.get("Tar_Fecha_Fin"), t.get("Tar_Estado") or "")


def items_pestana(tasks, pestana: str, sub: str = "asig", *, es_mesa: bool = False) -> list:
    """Qué muestra cada pestaña: tareas propias, del equipo o tickets."""
    items = list(tasks or [])
    if pestana == "equipo":
        return [t for t in items if not es_ticket(t)] if es_mesa else []
    if pestana == "tickets":
        tickets = [t for t in items if es_ticket(t)]
        if sub == "libres":
            return [t for t in tickets if t.get("por_asignar")]
        if sub == "mios":
            return [t for t in tickets if t.get("asignada_a_mi") and not t.get("por_asignar")]
        return [t for t in tickets if not t.get("por_asignar")]
    tareas = [t for t in items if not es_ticket(t)]
    if sub == "creadas":
        return [t for t in tareas if t.get("creada_por_mi")]
    if es_mesa:
        return [t for t in tareas if t.get("asignada_a_mi") and not t.get("por_asignar")]
    return [t for t in tareas if not t.get("por_asignar") and not t.get("creada_por_mi")]


def texto_busqueda(t: dict) -> str:
    partes = (t.get("Tar_Titulo_Plain"), t.get("Tar_Titulo"), t.get("label"), t.get("Empresa"),
              t.get("Asignado"), t.get("Llegada"), t.get("Tar_Cod"), t.get("Tic_Cod"))
    return " ".join(str(p) for p in partes if p).lower()


def filtrar_items(items, *, estado: str = "todos", plazo: str = "todos", texto: str = "",
                  origen: str = "todos") -> list:
    out = list(items or [])
    if estado != "todos":
        out = [t for t in out if str(t.get("Tar_Estado") or "") == estado]
    if plazo != "todos":
        out = [t for t in out if not es_ticket(t) and plazo_de(t) == plazo]
    if origen != "todos":
        out = [t for t in out if origen_grupo(t) == origen]
    buscado = (texto or "").strip().lower()
    if buscado:
        out = [t for t in out if buscado in texto_busqueda(t)]
    return out


def responsables(t: dict) -> list[str]:
    if t.get("por_asignar"):
        return []
    return [n.strip() for n in str(t.get("Asignado") or "").split(",") if n.strip()]


def agrupar_por_responsable(items) -> list[tuple[str, list]]:
    """Sin asignar primero; una tarea compartida aparece con cada responsable."""
    grupos: dict[str, list] = {}
    for t in items or []:
        for nombre in responsables(t) or [SIN_ASIGNAR]:
            grupos.setdefault(nombre, []).append(t)
    orden = sorted((n for n in grupos if n != SIN_ASIGNAR), key=str.lower)
    if SIN_ASIGNAR in grupos:
        orden.insert(0, SIN_ASIGNAR)
    return [(n, grupos[n]) for n in orden]


def agrupar_por_plazo(items) -> list[tuple[str, list]]:
    grupos: dict[str, list] = {}
    for t in items or []:
        grupos.setdefault(plazo_de(t), []).append(t)
    return [(PLAZOS_GRUPO[p], grupos[p]) for p in PLAZOS_ORDEN if p in grupos]


def origen_grupo(t: dict) -> str:
    raw = str(t.get("Db_Origen") or "").strip()
    if raw.lower() == "servicios":
        return "Servicios"
    if raw.lower().startswith("relavera"):
        return "Relavera"
    if not raw or raw.lower() == "exa":
        return "EXA"
    return raw


def agrupar_por_origen(items) -> list[tuple[str, list]]:
    grupos: dict[str, list] = {}
    for t in items or []:
        grupos.setdefault(origen_grupo(t), []).append(t)
    otros = sorted(o for o in grupos if o not in ORIGENES_ORDEN)
    return [(o, grupos[o]) for o in (*ORIGENES_ORDEN, *otros) if o in grupos]


def columna_kanban(t: dict) -> str:
    estado = str(t.get("Tar_Estado") or "")
    if estado == "Pausada":
        return "Standby"
    if estado in ("Finalizado", "Cerrado", "Completada", "Resuelto"):
        return "Finalizada"
    return estado if estado in ESTADOS_KANBAN else "Pendiente"


def avance(t: dict) -> int:
    try:
        return max(0, min(100, int(t.get("Ava_Porcentaje") or 0)))
    except (TypeError, ValueError):
        return 0


def avance_medio(items) -> int:
    items = list(items or [])
    return round(sum(avance(t) for t in items) / len(items)) if items else 0
