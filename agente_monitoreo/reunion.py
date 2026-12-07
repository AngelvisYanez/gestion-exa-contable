"""Estado de la reunión que pausa el monitoreo (lo decide el servidor)."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone

REUNION_MAX_MINUTOS = 180


def _fecha(valor) -> datetime | None:
    if not valor:
        return None
    try:
        d = datetime.fromisoformat(str(valor).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


@dataclass(frozen=True)
class EstadoReunion:
    activa: bool = False
    inicio: datetime | None = None
    vence: datetime | None = None

    @classmethod
    def desde(cls, payload: dict | None) -> "EstadoReunion":
        """Lee Mon_En_Reunion / Reu_Inicio / Reu_Vence del heartbeat, login o acción."""
        p = payload or {}
        try:
            activa = int(p.get("Mon_En_Reunion") or 0) == 1
        except (TypeError, ValueError):
            activa = False
        if not activa:
            return cls()
        return cls(True, _fecha(p.get("Reu_Inicio")), _fecha(p.get("Reu_Vence")))

    def minutos(self, ahora: datetime | None = None) -> int:
        if not self.activa or not self.inicio:
            return 0
        ahora = ahora or datetime.now(timezone.utc)
        return max(0, int((ahora - self.inicio).total_seconds() // 60))

    def duracion(self, ahora: datetime | None = None) -> str:
        m = self.minutos(ahora)
        return f"{m} min" if m < 60 else f"{m // 60} h {m % 60:02d} min"

    @staticmethod
    def hora_local(d: datetime | None) -> str:
        return d.astimezone().strftime("%H:%M") if d else "--:--"
