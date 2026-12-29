# -*- coding: utf-8 -*-
"""
ExaMonitor - Flet UI alineada al panel EXA Tareas.
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sys
import tempfile
import threading
import time
import uuid
from calendar import monthcalendar
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import flet as ft
import requests
import screen_capture  # noqa: F401  (PyInstaller debe empaquetar la captura)

from bandeja import (
    ESTADOS_KANBAN, ORIGENES_ORDEN, SIN_ASIGNAR, agrupar_por_origen, agrupar_por_plazo,
    agrupar_por_responsable, avance, avance_medio, columna_kanban, es_ticket, fecha_fin_para_plazo,
    filtrar_items, items_pestana, plazo_de, plazo_tarea, trabajos_activos,
)
from panel import (
    NIVELES,
    SITUACIONES,
    agrupar_por_proyecto,
    comparacion,
    filtrar_incidencias,
    hace,
)
from reunion import EstadoReunion
from updater import download_executable, write_update_script

from win_shell import (
    clipboard_files,
    consume_input_counts,
    ensure_windows_autostart,
    foreground_window,
    idle_seconds,
    start_input_counter,
)

AGENT_VERSION = "2.15.3-flet"
TAREA_PROYECTOS = {
    "": "Sin proyecto",
    "relavera": "Exa Relavera",
    "ofsercont": "Exa Ofsercont",
    "otro": "Otro",
}
UPDATE_REPO = "AngelvisYanez/gestion-exa-contable"
GITHUB_API_LATEST = f"https://api.github.com/repos/{UPDATE_REPO}/releases/latest"

# Tokens alineados a globals.css / Badge del dashboard EXA
LIGHT = {
    "bg": "#f5f5f3",
    "card": "#ffffff",
    "border": "#dbdbd7",
    "border_soft": "#e8e8e4",
    "text": "#1a1a18",
    "text_muted": "#666663",
    "text_soft": "#5c5c5a",
    "primary": "#9e2525",
    "primary_hover": "#b83030",
    "header_dark": "#000000",
    "muted_bg": "#eeeee9",
    "success_bg": "#d1fae5",
    "success_fg": "#065f46",
    "info_bg": "#e0f2fe",
    "info_fg": "#075985",
    "warn_bg": "#fef3c7",
    "warn_fg": "#92400e",
    "danger_bg": "#fee2e2",
    "danger_fg": "#991b1b",
    "muted_badge_bg": "#f1f5f9",
    "muted_badge_fg": "#334155",
    "ticket_bg": "#fef3c7",
    "ticket_fg": "#92400e",
    "tarea_bg": "#e0f2fe",
    "tarea_fg": "#075985",
    "sky_hover": "#f0f9ff",
    "shadow": "#1a1a180A",
    "shadow_lg": "#1a1a1820",
    "on_primary": "#ffffff",
    "on_primary_soft": "#f3c6c6",
    "on_primary_muted": "#f5d0d0",
}
DARK = {
    "bg": "#121211",
    "card": "#1c1c1a",
    "border": "#343431",
    "border_soft": "#2a2a27",
    "text": "#f3f3ef",
    "text_muted": "#a3a39e",
    "text_soft": "#c8c8c2",
    "primary": "#c44747",
    "primary_hover": "#d45a5a",
    "header_dark": "#0a0a09",
    "muted_bg": "#262624",
    "success_bg": "#064e3b",
    "success_fg": "#a7f3d0",
    "info_bg": "#0c4a6e",
    "info_fg": "#bae6fd",
    "warn_bg": "#78350f",
    "warn_fg": "#fde68a",
    "danger_bg": "#7f1d1d",
    "danger_fg": "#fecaca",
    "muted_badge_bg": "#27272a",
    "muted_badge_fg": "#e4e4e7",
    "ticket_bg": "#78350f",
    "ticket_fg": "#fde68a",
    "tarea_bg": "#0c4a6e",
    "tarea_fg": "#bae6fd",
    "sky_hover": "#1e293b",
    "shadow": "#00000080",
    "shadow_lg": "#00000099",
    "on_primary": "#ffffff",
    "on_primary_soft": "#f3c6c6",
    "on_primary_muted": "#f5d0d0",
}
C = dict(LIGHT)


def apply_palette(mode: str) -> None:
    C.clear()
    C.update(DARK if mode == "dark" else LIGHT)

SERVIDOR_FIJO = "https://gestion.exacontable.com"

DEFAULT_CONFIG = {
    "server_url": SERVIDOR_FIJO,
    "api_path": "/api/monitoreo",
    "db_dis": "exa",
    "identificador": "",
    "cedula": "",
    "poll_interval_seconds": 10,
    "auto_minimize": True,
    "default_interval_minutes": 5,
}


def config_path() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent / "config.json"
    return Path(__file__).resolve().parent / "config.json"


def build_api_url(server: str, api_path: str | None) -> str:
    server = (server or "").rstrip("/")
    path = api_path or "/api/monitoreo"
    if not path.startswith("/"):
        path = "/" + path
    return server + path


def dialog_content_width(window_width: int | float | None, preferred: int) -> int:
    """Deja espacio para los margenes y el padding de AlertDialog."""
    try:
        available = int(window_width or 850) - 96
    except (TypeError, ValueError):
        available = 754
    return max(320, min(preferred, available))


def get_mac() -> str:
    try:
        node = uuid.getnode()
        return ":".join(f"{(node >> ele) & 0xFF:02X}" for ele in range(40, -1, -8))
    except Exception:
        return ""


def estado_etiqueta(estado: str) -> str:
    """En la BD el estado en pausa es 'Pausada'; la app lo muestra como 'Standby'."""
    valor = (estado or "").strip()
    return "Standby" if valor == "Pausada" else valor


def estado_style(estado: str) -> tuple[str, str]:
    # Igual que estadoVariant() del dashboard
    m = {
        "Finalizada": (C["success_bg"], C["success_fg"]),
        "En Proceso": (C["info_bg"], C["info_fg"]),
        "Asignado": (C["muted_bg"], C["text"]),
        "Pendiente": (C["muted_badge_bg"], C["muted_badge_fg"]),
        "Por asignar": (C["warn_bg"], C["warn_fg"]),
        "Pausada": (C["warn_bg"], C["warn_fg"]),
        "Standby": (C["warn_bg"], C["warn_fg"]),
        "Resuelto": (C["success_bg"], C["success_fg"]),
    }
    return m.get(estado or "", (C["muted_badge_bg"], C["muted_badge_fg"]))


def prioridad_style(prioridad: str) -> tuple[str, str]:
    # Igual que prioridadVariant()
    if prioridad == "Alta":
        return C["danger_bg"], C["danger_fg"]
    if prioridad == "Baja":
        return C["muted_badge_bg"], C["muted_badge_fg"]
    return C["warn_bg"], C["warn_fg"]


def selector_proyecto(proyecto: str = "") -> ft.Dropdown:
    return ft.Dropdown(
        label="Proyecto",
        value=proyecto if proyecto in TAREA_PROYECTOS else "",
        expanded_insets=ft.Padding.all(0),
        options=[ft.DropdownOption(key=key, text=nombre) for key, nombre in TAREA_PROYECTOS.items()],
        bgcolor=C["card"],
    )


def complejidad_style(complejidad: str) -> tuple[str, str]:
    c = (complejidad or "").strip()
    if c in ("Muy alta", "Alta"):
        return C["danger_bg"], C["danger_fg"]
    if c == "Baja":
        return C["muted_badge_bg"], C["muted_badge_fg"]
    return C["info_bg"], C["info_fg"]


def plain_text(html: str | None) -> str:
    if not html:
        return ""
    t = re.sub(r"(?is)<br\s*/?>", "\n", str(html))
    t = re.sub(r"(?is)<[^>]+>", " ", t)
    t = (
        t.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", '"')
    )
    return re.sub(r"[ \t]+\n", "\n", re.sub(r"[ \t]{2,}", " ", t)).strip()


def origen_etiqueta(raw: str) -> str:
    s = str(raw or "")
    if s == "servicios":
        return "Servicios"
    if s == "relavera" or s.startswith("relavera"):
        return "Relavera"
    if not s or s == "exa":
        return "EXA"
    return s


def badge(text: str, bg: str, fg: str) -> ft.Container:
    return ft.Container(
        content=ft.Text(text, size=10, weight=ft.FontWeight.W_700, color=fg),
        bgcolor=bg,
        padding=ft.Padding.symmetric(horizontal=7, vertical=3),
        border_radius=6,
    )


def section_label(text: str) -> ft.Text:
    return ft.Text(
        text.upper(),
        size=11,
        weight=ft.FontWeight.W_700,
        color=C["text_muted"],
    )


def meta_row(icon, label: str, value: str | None) -> ft.Control | None:
    v = (value or "").strip()
    if not v or v == "-":
        return None
    return ft.Row(
        [
            ft.Icon(icon, size=16, color=C["text_muted"]),
            ft.Text(f"{label}:", size=12, color=C["text_muted"]),
            ft.Text(v, size=12, weight=ft.FontWeight.W_700, color=C["text"], selectable=True, expand=True),
        ],
        spacing=8,
        vertical_alignment=ft.CrossAxisAlignment.START,
    )


def info_card(*rows: ft.Control) -> ft.Container:
    return ft.Container(
        content=ft.Column(list(rows), spacing=8, tight=True),
        bgcolor=C["card"],
        border=ft.Border.all(1, C["border"]),
        border_radius=12,
        padding=14,
    )


def evidencia_tipo(nombre: str) -> str:
    ext = nombre.rsplit(".", 1)[-1].lower() if "." in (nombre or "") else ""
    return {
        "pdf": "PDF",
        "md": "Markdown",
        "txt": "Texto",
        "csv": "CSV",
        "doc": "Word",
        "docx": "Word",
        "xls": "Excel",
        "xlsx": "Excel",
        "png": "Imagen",
        "jpg": "Imagen",
        "jpeg": "Imagen",
        "webp": "Imagen",
        "gif": "Imagen",
    }.get(ext, ext.upper() or "Archivo")


EVIDENCIA_EXTS = {
    "jpg",
    "jpeg",
    "png",
    "webp",
    "gif",
    "pdf",
    "doc",
    "docx",
    "xls",
    "xlsx",
    "csv",
    "txt",
    "md",
}


def safe_filename(nombre: str) -> str:
    base = Path(nombre or "evidencia").name
    base = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", base).strip(" .") or "evidencia"
    return base[:140]


def desc_box(text: str) -> ft.Container:
    return ft.Container(
        content=ft.Text(
            text or "Sin descripción.",
            size=13,
            color=C["text"],
            selectable=True,
        ),
        bgcolor=C["muted_bg"],
        border_radius=12,
        padding=14,
    )



def _clean_version(v: str) -> str:
    if not v:
        return "0.0.0"
    v = str(v).strip().lower()
    v = v.replace("v", "")
    if "-" in v:
        v = v.split("-", 1)[0]
    if "+" in v:
        v = v.split("+", 1)[0]
    return v

def _version_tuple(v: str):
    try:
        parts = _clean_version(v).split(".")
        nums = []
        for p in parts:
            s = ''
            for c in p:
                if c.isdigit():
                    s += c
            if s == '': s = '0'
            nums.append(int(s))
        while len(nums) < 3:
            nums.append(0)
        return tuple(nums[:4])
    except Exception:
        return (0, 0, 0)

class ExaMonitorApp:
    def __init__(self, page: ft.Page):
        self.page = page
        self.config = dict(DEFAULT_CONFIG)
        self.load_config()
        self.theme_mode = "dark" if str(self.config.get("theme") or "") == "dark" else "light"
        apply_palette(self.theme_mode)
        self.mac_address = get_mac()
        self.dev_data: dict = {}
        self.sesion_monitor = ""
        self.tasks_list: list = []
        self.capacitaciones: list = []
        self.puede_crear_capacitacion = False
        self.puede_gestionar_capacitacion = False
        self.is_authenticated = False
        self.running = True
        self.admin_mon_active = 0
        self.reunion = EstadoReunion()
        self._reunion_ocupado = False
        self.interval_minutes = max(1, int(self.config.get("default_interval_minutes", 5)))
        self.captura_permitida = 1
        self.forzar_bandeja = 1
        self.permitir_salir = 0
        self.selected_tar_cod = 0
        self.selected_tic_cod = 0
        self.selected_tic_db = ""
        self._generacion = 0
        self.puede_tomar_incidencias = False
        self._panel_reiniciar()
        self.inc_situacion = "libre"
        self.inc_nivel = "todos"
        self.inc_proyecto = "todos"
        self._hb_lock = threading.Lock()
        self._act_lock = threading.Lock()
        self._act_samples = 0
        self._act_active = 0
        self._fg_title = "EXA Monitor"
        self._fg_process = "ExaMonitor.exe"
        self.tab_actual = "inicio"
        self._activables: set = set()
        self.sub_mias = "asig"
        self.sub_tickets = ""
        self.vista_equipo = "resp"
        self.grupos_cerrados: set[str] = set()
        self.busqueda = ""
        self.origen_filtro = "todos"
        self.cap_mes = date.today().replace(day=1)
        self.cap_dia = date.today()
        self.cap_proyecto = "todos"
        self.cap_responsable = "todos"
        self.estado_filtro = "todos"
        self.plazo_filtro = "todos"
        self.asignables: list = []
        self.equipo: list = []
        self.permisos_tarea: dict = {}
        self._pending_files: list[str] = []
        self._pending_uploaded_rutas: list[str] = []
        self.file_picker = ft.FilePicker()
        self.tray_icon = None
        self._tray_thread = None
        self._in_tray = False

        ensure_windows_autostart("ExaMonitor")
        start_input_counter()
        self._setup_page()
        self._build()
        self._render()
        try:
            self._check_for_updates(auto=True)
        except Exception:
            pass

    # --- config ---
    def load_config(self):
        path = config_path()
        if path.exists():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    self.config.update(data)
            except Exception:
                pass
        self.config.pop("password", None)
        self.config["server_url"] = SERVIDOR_FIJO

    def save_config(self):
        try:
            clean = {k: v for k, v in self.config.items() if k != "password"}
            config_path().write_text(
                json.dumps(clean, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
            )
        except Exception as e:
            print("save_config:", e)

    def _apply_page_theme(self):
        p = self.page
        dark = self.theme_mode == "dark"
        p.theme_mode = ft.ThemeMode.DARK if dark else ft.ThemeMode.LIGHT
        p.bgcolor = C["bg"]
        scheme = ft.Theme(
            color_scheme_seed=C["primary"],
            font_family="Segoe UI",
        )
        if dark:
            p.dark_theme = scheme
        else:
            p.theme = scheme

    def _theme_button(self, *, on_primary: bool = False) -> ft.IconButton:
        dark = self.theme_mode == "dark"
        return ft.IconButton(
            icon=ft.Icons.LIGHT_MODE if dark else ft.Icons.DARK_MODE,
            icon_color=C["on_primary"] if on_primary else C["text"],
            icon_size=20,
            tooltip="Modo claro" if dark else "Modo oscuro",
            on_click=self._toggle_theme,
        )

    def _toggle_theme(self, _e=None):
        snap = {
            "cedula": self.tf_cedula.value or "",
            "password": self.tf_pass.value or "",
            "error": self.login_error.value or "",
            "error_visible": bool(self.login_error.visible),
            "authed": self.is_authenticated,
            "estado": self.estado_filtro,
            "active_task": self.dd_active_task.value,
            "active_ticket": self.dd_active_ticket.value,
            "plazo": self.plazo_filtro,
        }
        self.theme_mode = "light" if self.theme_mode == "dark" else "dark"
        self.config["theme"] = self.theme_mode
        self.save_config()
        apply_palette(self.theme_mode)
        self._apply_page_theme()
        self._build()
        self._render()
        self.tf_cedula.value = snap["cedula"]
        self.tf_pass.value = snap["password"]
        if snap["authed"]:
            self.estado_filtro = snap["estado"]
            self.plazo_filtro = snap["plazo"]
            self.dd_active_task.value = snap["active_task"]
            self.dd_active_ticket.value = snap["active_ticket"]
            self.selected_tar_cod = int(snap["active_task"] or 0)
            if snap["active_ticket"]:
                self.selected_tic_db, tic = snap["active_ticket"].rsplit(":", 1)
                self.selected_tic_cod = int(tic)
            self._update_ui_after_login()
        else:
            self.login_error.value = snap["error"]
            self.login_error.visible = snap["error_visible"]
            try:
                self.page.update()
            except Exception:
                pass

    def _setup_page(self):
        p = self.page
        p.title = f"EXA Monitor · v{AGENT_VERSION}"
        self._apply_page_theme()
        p.padding = 0
        p.window.width = 850
        p.window.height = 860
        p.window.min_width = 640
        p.window.min_height = 620
        try:
            p.locale = ft.Locale("es", "EC")
        except Exception:
            pass
        try:
            p.window.icon = "favicon.png"
        except Exception:
            pass
        p.window.prevent_close = True
        p.window.on_event = self._on_window_event
        try:
            if self.file_picker not in (p.services or []):
                p.services.append(self.file_picker)
        except Exception:
            pass

    def _on_window_event(self, e: ft.WindowEvent):
        et = getattr(e, "type", None)
        if et == ft.WindowEventType.MINIMIZE:
            self._hide_to_tray()
            return
        if et == ft.WindowEventType.CLOSE:
            if int(self.permitir_salir) != 1 and self.is_authenticated:
                self._hide_to_tray()
                return
            self._quit_app()

    def _hide_to_tray(self):
        """Oculta la ventana y deja el icono en la bandeja (area de notificacion)."""
        try:
            self._ensure_tray()
            self.page.window.skip_task_bar = True
            self.page.window.minimized = False
            self.page.window.visible = False
            self._in_tray = True
            self.page.update()
        except Exception as e:
            print("bandeja:", e)
            try:
                self.page.window.minimized = True
                self.page.update()
            except Exception:
                pass

    def _show_from_tray(self, _icon=None, _item=None):
        def _show():
            try:
                self.page.window.skip_task_bar = False
                self.page.window.visible = True
                self.page.window.minimized = False
                self.page.window.to_front()
                self._in_tray = False
                self.page.update()
            except Exception as e:
                print("restaurar:", e)

        try:
            self.page.run_thread(_show)
        except Exception:
            _show()

    def _tray_image(self):
        from PIL import Image

        for candidate in (
            Path(_assets_dir()) / "favicon.png",
            Path(__file__).resolve().parent / "favicon.png",
        ):
            if candidate.exists():
                try:
                    return Image.open(candidate).convert("RGBA").resize((64, 64))
                except Exception:
                    pass
        return Image.new("RGBA", (64, 64), (158, 37, 37, 255))

    def _ensure_tray(self):
        if self.tray_icon is not None:
            return
        try:
            import pystray
            from pystray import MenuItem as TrayItem
        except Exception as e:
            print("pystray no disponible:", e)
            return

        def run_icon():
            try:
                menu = pystray.Menu(
                    TrayItem("Abrir EXA Monitor", self._show_from_tray, default=True),
                    TrayItem("Salir", lambda i, it: self._quit_app()),
                )
                self.tray_icon = pystray.Icon("ExaMonitor", self._tray_image(), "EXA Monitor", menu)
                self.tray_icon.run()
            except Exception as err:
                print("tray:", err)
                self.tray_icon = None

        self._tray_thread = threading.Thread(target=run_icon, daemon=True)
        self._tray_thread.start()

    def _quit_app(self):
        self.running = False
        try:
            if self.tray_icon is not None:
                self.tray_icon.stop()
        except Exception:
            pass
        try:
            self.page.window.prevent_close = False
            self.page.window.destroy()
        except Exception:
            pass

    def _presencia(self) -> tuple[str, str]:
        """Ventana y programa que se informan; en reunión, nada."""
        if self.reunion.activa:
            return "", ""
        return (self._fg_title or "EXA Monitor")[:250], (self._fg_process or "ExaMonitor.exe")[:95]

    def _sample_activity(self):
        if self.reunion.activa:
            return
        idle = idle_seconds()
        title, proceso = foreground_window()
        with self._act_lock:
            self._act_samples += 1
            if idle < 90:
                self._act_active += 1
            if title:
                self._fg_title = title
            if proceso:
                self._fg_process = proceso

    def _consume_activity(self) -> tuple[int, str, str, int, int]:
        with self._act_lock:
            samples = self._act_samples
            active = self._act_active
            title = self._fg_title or "EXA Monitor"
            proceso = self._fg_process or "ExaMonitor.exe"
            self._act_samples = 0
            self._act_active = 0
        clicks, teclas = consume_input_counts()
        if samples <= 0:
            porc = 0 if idle_seconds() > 120 else 40
        else:
            porc = int(round(100.0 * active / samples))
        if clicks + teclas > 0:
            porc = max(porc, min(100, 20 + clicks + teclas))
        return max(0, min(100, porc)), title[:250], proceso[:95], clicks, teclas

    # --- UI builders ---
    def _card(self, *controls, padding=14) -> ft.Container:
        return ft.Container(
            content=ft.Column(list(controls), spacing=10, tight=True),
            bgcolor=C["card"],
            border=ft.Border.all(1, C["border"]),
            border_radius=12,
            padding=padding,
            shadow=ft.BoxShadow(
                spread_radius=0,
                blur_radius=2,
                color=C["shadow"],
                offset=ft.Offset(0, 1),
            ),
        )

    def _build(self):
        # Topbar
        self.status_chip = ft.Container(
            content=ft.Text("Desconectado", size=11, weight=ft.FontWeight.W_700, color=C["text_muted"]),
            bgcolor=C["border_soft"],
            padding=ft.Padding.symmetric(horizontal=10, vertical=4),
            border_radius=8,
        )
        self.subtitle = ft.Text("Monitoreo · sin sesión", size=11, color=C["text_muted"])
        self.btn_reunion = ft.Container(
            border_radius=8,
            padding=ft.Padding.symmetric(horizontal=10, vertical=5),
            on_click=self._toggle_reunion,
            ink=True,
        )
        self.title_main = ft.Text("EXA Monitor", size=15, weight=ft.FontWeight.BOLD, color=C["text"])

        self.topbar = ft.Container(
            content=ft.Row(
                [
                    ft.Row(
                        [
                            ft.Image(
                                src="exa-icon.png",
                                width=32,
                                height=32,
                                fit=ft.BoxFit.CONTAIN,
                                border_radius=16,
                            ),
                            ft.Column(
                                [
                                    self.title_main,
                                    self.subtitle,
                                ],
                                spacing=0,
                                tight=True,
                            ),
                        ],
                        spacing=12,
                        vertical_alignment=ft.CrossAxisAlignment.CENTER,
                        expand=True,
                    ),
                    ft.Row(
                        [
                            self.btn_reunion,
                            self._theme_button(),
                            ft.Text(f"v{AGENT_VERSION}", size=11, color=C["text_muted"]),
                            self.status_chip,
                        ],
                        spacing=4,
                        vertical_alignment=ft.CrossAxisAlignment.CENTER,
                    ),
                ],
                alignment=ft.MainAxisAlignment.SPACE_BETWEEN,
                vertical_alignment=ft.CrossAxisAlignment.CENTER,
            ),
            bgcolor=C["card"],
            padding=ft.Padding.symmetric(horizontal=16, vertical=10),
            border=ft.Border.only(bottom=ft.BorderSide(1, C["border"])),
            visible=False,
        )

        # Login
        self.tf_cedula = ft.TextField(
            label="Cédula",
            value=self.config.get("cedula") or self.config.get("identificador", ""),
            border_color=C["border"],
            focused_border_color=C["primary"],
            keyboard_type=ft.KeyboardType.NUMBER,
            text_size=13,
            color=C["text"],
            bgcolor=C["card"],
            cursor_color=C["primary"],
            text_style=ft.TextStyle(color=C["text"], size=13),
        )
        self.tf_pass = ft.TextField(
            label="Contraseña",
            password=True,
            can_reveal_password=True,
            keyboard_type=ft.KeyboardType.VISIBLE_PASSWORD,
            capitalization=ft.TextCapitalization.NONE,
            autocorrect=False,
            enable_suggestions=False,
            border_color=C["border"],
            focused_border_color=C["primary"],
            text_size=13,
            color=C["text"],
            bgcolor=C["card"],
            cursor_color=C["primary"],
            text_style=ft.TextStyle(font_family="Segoe UI", size=13, color=C["text"]),
            on_submit=lambda _e: self._start_login(),
        )
        self.btn_login = ft.FilledButton(
            "Iniciar sesión",
            icon=ft.Icons.LOGIN,
            style=ft.ButtonStyle(
                bgcolor=C["primary"],
                color="#ffffff",
                padding=18,
                shape=ft.RoundedRectangleBorder(radius=10),
            ),
            height=48,
            on_click=lambda _e: self._start_login(),
        )
        self.login_error = ft.Text("", size=12, color=C["danger_fg"], visible=False)

        self.login_card = ft.Container(
            content=ft.Column(
                [
                    ft.Container(
                        content=ft.Column(
                            [
                                ft.Row(
                                    [self._theme_button(on_primary=True)],
                                    alignment=ft.MainAxisAlignment.END,
                                ),
                                ft.Text(
                                    "EXA",
                                    size=34,
                                    weight=ft.FontWeight.W_900,
                                    color=C["on_primary"],
                                    font_family="Segoe UI Black",
                                ),
                                ft.Text("Tareas y monitoreo", size=12, color=C["on_primary_soft"]),
                                ft.Text(f"Versión {AGENT_VERSION}", size=11, color=C["on_primary_soft"]),
                                ft.Text("Iniciar sesión", size=24, weight=ft.FontWeight.BOLD, color=C["on_primary"]),
                                ft.Text(
                                    "Usa tu cédula y contraseña de EXA.",
                                    size=12,
                                    color=C["on_primary_muted"],
                                ),
                            ],
                            spacing=8,
                            horizontal_alignment=ft.CrossAxisAlignment.STRETCH,
                        ),
                        bgcolor=C["primary"],
                        padding=ft.Padding.symmetric(horizontal=24, vertical=22),
                        border_radius=ft.BorderRadius.only(top_left=14, top_right=14),
                    ),
                    ft.Container(
                        content=ft.Column(
                            [
                                self.tf_cedula,
                                self.tf_pass,
                                self.login_error,
                                ft.Container(content=self.btn_login, expand=True),
                            ],
                            spacing=12,
                            horizontal_alignment=ft.CrossAxisAlignment.STRETCH,
                        ),
                        padding=22,
                    ),
                ],
                spacing=0,
                tight=True,
                horizontal_alignment=ft.CrossAxisAlignment.STRETCH,
            ),
            width=440,
            bgcolor=C["card"],
            border=ft.Border.all(1, C["border"]),
            border_radius=14,
            clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
            shadow=ft.BoxShadow(
                spread_radius=0,
                blur_radius=24,
                color=C["shadow_lg"],
                offset=ft.Offset(0, 8),
            ),
        )

        # Tools
        self.btn_refresh = ft.OutlinedButton(
            "Actualizar",
            icon=ft.Icons.REFRESH,
            disabled=True,
            style=ft.ButtonStyle(
                color=C["text"],
                side=ft.BorderSide(1, C["border"]),
                shape=ft.RoundedRectangleBorder(radius=10),
                padding=14,
            ),
            on_click=lambda _e: self.page.run_thread(self._manual_refresh),
        )
        self.btn_new_task = ft.FilledButton(
            "Nueva tarea",
            icon=ft.Icons.ADD_TASK,
            visible=False,
            on_click=self._show_new_task_dialog,
        )
        self.kpi_row = ft.Row(spacing=8)

        self.dd_active_task = ft.Dropdown(
            label="Tarea activa",
            hint_text="Selecciona una tarea",
            options=[],
            border_color=C["border"],
            focused_border_color=C["primary"],
            on_select=self._on_active_task_select,
            dense=True,
            expand=True,
        )
        self.dd_active_ticket = ft.Dropdown(
            label="Ticket activo",
            hint_text="Selecciona un ticket",
            options=[],
            border_color=C["border"],
            focused_border_color=C["primary"],
            on_select=self._on_active_ticket_select,
            dense=True,
            expand=True,
        )
        self.lbl_activa_hint = ft.Text("Trabajando en", size=12, weight=ft.FontWeight.W_700, color=C["text"])
        self.card_activa = ft.Container(
            content=ft.Row([
                ft.Icon(ft.Icons.PLAY_CIRCLE_OUTLINE, size=20, color=C["primary"]),
                self.lbl_activa_hint,
                self.dd_active_task,
                self.dd_active_ticket,
            ], spacing=10, vertical_alignment=ft.CrossAxisAlignment.CENTER),
            bgcolor=C["muted_bg"],
            border_radius=10,
            padding=ft.Padding.symmetric(horizontal=12, vertical=8),
        )

        self.lbl_reunion = ft.Text("", size=13, weight=ft.FontWeight.W_700, color=C["warn_fg"])
        self.lbl_reunion_info = ft.Text("", size=11, color=C["warn_fg"])
        self.btn_terminar_reunion = ft.FilledButton(
            "Terminar reunión", icon=ft.Icons.STOP_CIRCLE_OUTLINED,
            on_click=self._toggle_reunion,
            style=ft.ButtonStyle(bgcolor=C["warn_fg"], color=C["warn_bg"],
                                 shape=ft.RoundedRectangleBorder(radius=8)),
        )
        self.banner_reunion = ft.Container(
            content=ft.Row([
                ft.Icon(ft.Icons.GROUPS, size=22, color=C["warn_fg"]),
                ft.Column([self.lbl_reunion, self.lbl_reunion_info], spacing=1, tight=True, expand=True),
                self.btn_terminar_reunion,
            ], spacing=12, vertical_alignment=ft.CrossAxisAlignment.CENTER),
            bgcolor=C["warn_bg"],
            border=ft.Border.all(1, C["warn_fg"]),
            border_radius=10,
            padding=ft.Padding.symmetric(horizontal=14, vertical=10),
            visible=False,
        )

        self.tabs_row = ft.Row(spacing=2, scroll=ft.ScrollMode.AUTO)
        self.tabs_bar = ft.Container(
            content=self.tabs_row,
            border=ft.Border.only(bottom=ft.BorderSide(1, C["border"])),
        )

        self.seg_sub = ft.SegmentedButton(
            selected=["asig"],
            allow_multiple_selection=False,
            segments=[ft.Segment(value="asig", label=ft.Text("Asignadas"))],
            on_change=self._on_sub_change,
            style=ft.ButtonStyle(shape=ft.RoundedRectangleBorder(radius=8)),
        )
        self.seg_vista = ft.SegmentedButton(
            selected=[self.vista_equipo],
            allow_multiple_selection=False,
            segments=[
                ft.Segment(value="resp", label=ft.Text("Por responsable"), icon=ft.Icon(ft.Icons.GROUPS_OUTLINED)),
                ft.Segment(value="kanban", label=ft.Text("Kanban"), icon=ft.Icon(ft.Icons.VIEW_KANBAN_OUTLINED)),
                ft.Segment(value="lista", label=ft.Text("Lista"), icon=ft.Icon(ft.Icons.LIST)),
            ],
            on_change=self._on_vista_change,
            style=ft.ButtonStyle(shape=ft.RoundedRectangleBorder(radius=8)),
        )
        self.tf_buscar = ft.TextField(
            hint_text="Buscar…",
            value=self.busqueda,
            prefix_icon=ft.Icons.SEARCH,
            dense=True,
            text_size=13,
            border_color=C["border"],
            focused_border_color=C["primary"],
            color=C["text"],
            on_change=self._on_buscar_change,
        )
        self.dd_estado = ft.Dropdown(
            label="Estado",
            value="todos",
            options=[ft.DropdownOption(key="todos", text="Todos los estados")],
            dense=True,
            border_color=C["border"],
            focused_border_color=C["primary"],
            on_select=self._on_estado_change,
        )
        self.dd_plazo = ft.Dropdown(
            label="Plazo",
            value="todos",
            options=[ft.DropdownOption(key=k, text=v) for k, v in (
                ("todos", "Todos los plazos"), ("Diaria", "Diaria"),
                ("Semanal", "Semanal"), ("Mensual", "Mensual"),
                ("Standby", "Standby"), ("Sin fechas", "Sin fechas"),
            )],
            dense=True,
            border_color=C["border"],
            focused_border_color=C["primary"],
            on_select=self._on_plazo_change,
        )
        self.dd_origen = ft.Dropdown(
            label="Origen",
            value="todos",
            options=[ft.DropdownOption(key="todos", text="Todos los orígenes")] + [
                ft.DropdownOption(key=o, text=o) for o in ORIGENES_ORDEN
            ],
            dense=True,
            border_color=C["border"],
            focused_border_color=C["primary"],
            on_select=self._on_origen_change,
        )
        self.dd_cap_proyecto = ft.Dropdown(
            label="Proyecto",
            value="todos",
            options=[ft.DropdownOption(key="todos", text="Todos los proyectos")],
            dense=True,
            border_color=C["border"],
            focused_border_color=C["primary"],
            on_select=self._on_cap_proyecto_change,
        )
        self.dd_cap_responsable = ft.Dropdown(
            label="Responsable",
            value="todos",
            options=[ft.DropdownOption(key="todos", text="Todo el equipo")],
            dense=True,
            border_color=C["border"],
            focused_border_color=C["primary"],
            on_select=self._on_cap_responsable_change,
        )
        self.dd_inc_nivel = ft.Dropdown(
            label="Nivel",
            value=self.inc_nivel,
            options=[ft.DropdownOption(key="todos", text="Todos los niveles")] + [
                ft.DropdownOption(key=n, text=n) for n in NIVELES
            ],
            dense=True,
            border_color=C["border"],
            focused_border_color=C["primary"],
            on_select=self._on_inc_nivel_change,
        )
        self.dd_inc_proyecto = ft.Dropdown(
            label="Proyecto",
            value="todos",
            options=[ft.DropdownOption(key="todos", text="Todos los proyectos")],
            dense=True,
            border_color=C["border"],
            focused_border_color=C["primary"],
            on_select=self._on_inc_proyecto_change,
        )
        self.inc_nivel_box = ft.Container(content=self.dd_inc_nivel, width=195)
        self.inc_proyecto_box = ft.Container(content=self.dd_inc_proyecto, width=225)
        self.sub_box = ft.Container(content=self.seg_sub)
        self.vista_box = ft.Container(content=self.seg_vista)
        self.buscar_box = ft.Container(content=self.tf_buscar, width=220)
        self.estado_filtro_box = ft.Container(content=self.dd_estado, width=215)
        self.plazo_filtro_box = ft.Container(content=self.dd_plazo, width=195)
        self.origen_filtro_box = ft.Container(content=self.dd_origen, width=205)
        self.cap_proyecto_box = ft.Container(content=self.dd_cap_proyecto, width=225)
        self.cap_responsable_box = ft.Container(content=self.dd_cap_responsable, width=215)
        self.selector_row = ft.Row([self.sub_box, self.vista_box], wrap=True, spacing=10, run_spacing=8)
        self.filtros_row = ft.Column([
            self.selector_row,
            ft.Row(
                [
                    self.buscar_box, self.estado_filtro_box, self.plazo_filtro_box,
                    self.origen_filtro_box, self.inc_nivel_box, self.inc_proyecto_box, self.cap_proyecto_box, self.cap_responsable_box,
                ],
                wrap=True, spacing=10, run_spacing=8,
                vertical_alignment=ft.CrossAxisAlignment.CENTER,
            ),
        ], spacing=10, tight=True)
        self.contenido = ft.Column(spacing=10)

        self.btn_new_training = ft.FilledButton(
            "Nueva capacitación", icon=ft.Icons.ADD,
            visible=False, on_click=self._abrir_formulario_capacitacion,
        )

        self.workspace = ft.Column(
            [
                self.banner_reunion,
                self.card_activa,
                ft.Row([self.btn_refresh, self.btn_new_task, self.btn_new_training], wrap=True, spacing=10),
                self.tabs_bar,
                self.kpi_row,
                self.filtros_row,
                self.contenido,
            ],
            spacing=12,
            visible=False,
            expand=True,
            scroll=ft.ScrollMode.AUTO,
        )

        self.login_panel = ft.Container(
            content=self.login_card,
            alignment=ft.Alignment.CENTER,
            expand=True,
        )

        self.body = ft.Container(
            content=ft.Column(
                [
                    self.login_panel,
                    self.workspace,
                ],
                spacing=0,
                expand=True,
            ),
            padding=ft.Padding.symmetric(horizontal=20, vertical=16),
            expand=True,
            bgcolor=C["bg"],
        )
    def _render(self):
        self.page.controls.clear()
        self.page.add(
            ft.Column(
                [self.topbar, self.body],
                spacing=0,
                expand=True,
            )
        )
        self.page.update()

    def _set_status(self, text: str, *, ok: bool = False):
        pausa = ok and self.reunion.activa
        if pausa:
            text = "Monitoreo en pausa"
        self.status_chip.content = ft.Text(
            text[:40],
            size=11,
            weight=ft.FontWeight.W_700,
            color=C["warn_fg"] if pausa else C["success_fg"] if ok else C["text_muted"],
        )
        self.status_chip.bgcolor = C["warn_bg"] if pausa else C["success_bg"] if ok else C["border_soft"]
        self.page.update()

    # --- Reunión: pausa el monitoreo; el servidor guarda el estado y lo cierra a las 3 horas ---
    def _render_reunion(self):
        r = self.reunion
        activa = r.activa
        self.btn_reunion.bgcolor = C["primary"] if activa else None
        self.btn_reunion.border = None if activa else ft.Border.all(1, C["border"])
        self.btn_reunion.tooltip = (
            "Terminar la reunión y reanudar el monitoreo" if activa
            else "Iniciar reunión: pausa tu monitoreo (máximo 3 horas)"
        )
        color = C["on_primary"] if activa else C["text"]
        texto = f"En reunión · {r.duracion()}" if activa else "Reunión"
        if self._reunion_ocupado:
            texto = "Terminando..." if activa else "Iniciando..."
        self.btn_reunion.content = ft.Row([
            ft.Icon(ft.Icons.GROUPS if not activa else ft.Icons.CIRCLE, size=16 if not activa else 9, color=color),
            ft.Text(texto, size=12, weight=ft.FontWeight.W_700, color=color),
        ], spacing=6, tight=True, vertical_alignment=ft.CrossAxisAlignment.CENTER)
        self.btn_reunion.disabled = self._reunion_ocupado
        self.banner_reunion.visible = activa
        if activa:
            self.lbl_reunion.value = f"En reunión desde las {r.hora_local(r.inicio)} · {r.duracion()}"
            self.lbl_reunion_info.value = (
                "Tu monitoreo está en pausa: no se registra actividad ni capturas. "
                f"Se reanuda al terminar o a las {r.hora_local(r.vence)} (3 horas)."
            )
        self.btn_terminar_reunion.disabled = self._reunion_ocupado
        self.card_activa.opacity = 0.45 if activa else 1
        self.card_activa.disabled = activa

    def _aplicar_reunion(self, payload: dict | None):
        antes = self.reunion.activa
        self.reunion = EstadoReunion.desde(payload)
        if self.reunion.activa:
            self.admin_mon_active = 0
        elif antes:
            # Lo acumulado durante la reunión no se envía al reanudar.
            self._consume_activity()
            self._fg_title = "EXA Monitor"
            self._fg_process = "ExaMonitor.exe"
        self._render_reunion()

    def _toggle_reunion(self, _e=None):
        if self._reunion_ocupado or not self.is_authenticated:
            return
        self._reunion_ocupado = True
        self._render_reunion()
        self.page.update()
        self.page.run_thread(self._cambiar_reunion, not self.reunion.activa)

    def _cambiar_reunion(self, iniciar: bool):
        error = ""
        try:
            data = self._api_post({
                "accion": "iniciar_reunion" if iniciar else "terminar_reunion",
                "Per_Cod": str(int((self.dev_data or {}).get("Per_Cod") or 0)),
                "mac_address": self.mac_address,
                "version_agente": AGENT_VERSION,
            })
            if data.get("status") == "ok":
                self._aplicar_reunion(data.get("data") or {})
            else:
                error = data.get("mensaje") or "No se pudo cambiar la reunión."
        except Exception as e:
            error = str(e)
        finally:
            self._reunion_ocupado = False
        self._render_reunion()
        if error:
            self._show_info("Reunión", error)
            self._set_status("Error en reunión")
        else:
            self._set_status("Conectado", ok=True)
        if not iniciar and not error:
            # Recupera Mon_Activo de la configuración para que la telemetría siga.
            try:
                self._heartbeat_once(force_ui=False)
            except Exception as e:
                print("heartbeat tras reunión:", e)

    def _show_info(self, title: str, message: str):
        dlg = ft.AlertDialog(
            modal=True,
            title=ft.Text(title),
            content=ft.Text(message),
            actions=[ft.TextButton("OK", on_click=lambda _e: self.page.pop_dialog())],
        )
        self.page.show_dialog(dlg)

    def _start_login(self):
        self.btn_login.disabled = True
        self.btn_login.text = "Autenticando..."
        self.login_error.visible = False
        self.page.update()
        self.page.run_thread(self.action_login)

    # --- pestañas y filtros ---
    def _tab_items(self, tab: str | None = None, sub: str | None = None) -> list:
        tab = tab or self.tab_actual
        if sub is None:
            sub = self._ticket_sub() if tab == "tickets" else self.sub_mias
        return items_pestana(self.tasks_list, tab, sub, es_mesa=self._es_mesa())

    def _ticket_sub(self) -> str:
        """Encargados y atención ven Mis tickets / Del equipo / Sin asignar; el resto Asignados / Sin asignar."""
        validos = ("mios", "asig", "libres") if self._es_mesa() else ("asig", "libres")
        if self.sub_tickets not in validos:
            self.sub_tickets = validos[0]
        return self.sub_tickets

    def _filtered_items(self) -> list:
        return filtrar_items(
            self._tab_items(),
            estado=self.estado_filtro,
            plazo=self.plazo_filtro if self.tab_actual in ("mias", "equipo") else "todos",
            texto=self.busqueda,
            origen=self.origen_filtro if self.tab_actual == "tickets" else "todos",
        )

    def _tabs_disponibles(self) -> list[tuple[str, str, int | None]]:
        tabs = [("inicio", "Inicio", len(self.inicio.get("avisos") or []) if self.inicio else None),
                ("mias", "Mis tareas", len(self._tab_items("mias", "asig")))]
        if self._es_mesa():
            tabs.append(("equipo", "Tareas del equipo", len(self._tab_items("equipo"))))
        tabs.append(("tickets", "Tickets", len(self._tab_items("tickets", "asig"))))
        if self.puede_tomar_incidencias:
            tabs.append(("inc", "Incidencias",
                         None if self.incidencias is None
                         else sum(1 for i in self.incidencias if i.get("situacion") == "libre")))
        programadas = sum(1 for c in self.capacitaciones
                          if str(c.get("Cap_Estado") or "Programada") == "Programada")
        tabs.append(("cap", "Capacitaciones", programadas))
        return tabs

    def _render_tabs(self):
        tabs = self._tabs_disponibles()
        keys = [k for k, _, _ in tabs]
        if self.tab_actual not in keys:
            self.tab_actual = "inicio"
        self.tabs_row.controls = [self._tab_button(k, label, n) for k, label, n in tabs]

    def _tab_button(self, key: str, label: str, count: int | None) -> ft.Control:
        activo = key == self.tab_actual
        return ft.Container(
            content=ft.Row([
                ft.Text(label, size=13, weight=ft.FontWeight.W_700 if activo else ft.FontWeight.W_500,
                        color=C["text"] if activo else C["text_muted"]),
                *([
                    ft.Container(
                        content=ft.Text(str(count), size=11, weight=ft.FontWeight.W_700,
                                        color=C["primary"] if activo else C["text_muted"]),
                        bgcolor=C["muted_bg"], border_radius=8,
                        padding=ft.Padding.symmetric(horizontal=6, vertical=1),
                    ),
                ] if count is not None else []),
            ], spacing=6, tight=True),
            padding=ft.Padding.symmetric(horizontal=12, vertical=9),
            border=ft.Border.only(bottom=ft.BorderSide(2, C["primary"] if activo else ft.Colors.TRANSPARENT)),
            ink=True,
            on_click=lambda _e, k=key: self._set_tab(k),
        )

    def _set_tab(self, tab: str):
        if tab == self.tab_actual:
            return
        self.tab_actual = tab
        self.estado_filtro = "todos"
        self._refresh_tasks_ui()
        self._cargar_panel()

    def _on_sub_change(self, e: ft.ControlEvent):
        selected = list(e.control.selected or [])
        if not selected:
            return
        if self.tab_actual == "inc":
            self.inc_situacion = str(selected[0])
        elif self.tab_actual == "tickets":
            self.sub_tickets = str(selected[0])
        else:
            self.sub_mias = str(selected[0])
        self.estado_filtro = "todos"
        self._refresh_tasks_ui()

    def _on_vista_change(self, e: ft.ControlEvent):
        selected = list(e.control.selected or [])
        if selected:
            self.vista_equipo = str(selected[0])
            self._refresh_tasks_ui()

    def _on_buscar_change(self, e: ft.ControlEvent):
        self.busqueda = str(e.control.value or "")
        self._refresh_tasks_ui()

    def _on_estado_change(self, e: ft.ControlEvent):
        self.estado_filtro = str(e.control.value or "todos")
        self._refresh_tasks_ui()

    def _on_plazo_change(self, e: ft.ControlEvent):
        self.plazo_filtro = str(e.control.value or "todos")
        self._refresh_tasks_ui()

    def _on_origen_change(self, e: ft.ControlEvent):
        self.origen_filtro = str(e.control.value or "todos")
        self._refresh_tasks_ui()

    def _on_cap_proyecto_change(self, e: ft.ControlEvent):
        self.cap_proyecto = str(e.control.value or "todos")
        self._refresh_tasks_ui()

    def _on_cap_responsable_change(self, e: ft.ControlEvent):
        self.cap_responsable = str(e.control.value or "todos")
        self._refresh_tasks_ui()

    def _toggle_grupo(self, clave: str):
        if clave in self.grupos_cerrados:
            self.grupos_cerrados.discard(clave)
        else:
            self.grupos_cerrados.add(clave)
        self._refresh_tasks_ui()

    def _on_active_task_select(self, e: ft.ControlEvent):
        self.selected_tar_cod = int(e.control.value or 0)
        self._refresh_tasks_ui()

    def _on_active_ticket_select(self, e: ft.ControlEvent):
        value = str(e.control.value or "")
        if value:
            self.selected_tic_db, tic = value.rsplit(":", 1)
            self.selected_tic_cod = int(tic)
        else:
            self.selected_tic_cod = 0
            self.selected_tic_db = ""
        self._refresh_tasks_ui()

    # --- piezas de las listas ---
    MAX_FILAS = 120

    def _metric_card(self, value, label: str, *, accent: bool = False) -> ft.Container:
        return ft.Container(
            content=ft.Column([
                ft.Text(label, size=11, color=C["text_muted"]),
                ft.Text(str(value), size=18, weight=ft.FontWeight.BOLD,
                        color=C["primary"] if accent else C["text"]),
            ], spacing=2, tight=True),
            bgcolor=C["muted_bg"],
            border_radius=10,
            padding=ft.Padding.symmetric(horizontal=12, vertical=8),
            expand=True,
        )

    @staticmethod
    def _plazo_badge(plazo: str) -> ft.Container:
        colores = {
            "Diaria": (C["info_bg"], C["info_fg"]),
            "Semanal": (C["muted_bg"], C["text"]),
            "Mensual": (C["success_bg"], C["success_fg"]),
            "Standby": (C["warn_bg"], C["warn_fg"]),
        }
        bg, fg = colores.get(plazo, (C["muted_bg"], C["text_muted"]))
        return badge(plazo, bg, fg)

    @staticmethod
    def _progreso(pct: int, width: int = 100) -> ft.Control:
        return ft.Container(
            content=ft.Row([
                ft.ProgressBar(
                    value=pct / 100.0,
                    color=C["success_fg"] if pct >= 100 else C["primary"],
                    bgcolor=C["border_soft"], bar_height=6, border_radius=4, expand=True,
                ),
                ft.Text(f"{pct}%", size=11, weight=ft.FontWeight.BOLD, color=C["text"], width=34,
                        text_align=ft.TextAlign.RIGHT),
            ], spacing=6, vertical_alignment=ft.CrossAxisAlignment.CENTER),
            width=width,
        )

    @staticmethod
    def _clave_item(t: dict) -> tuple:
        if es_ticket(t):
            return ("ticket", str(t.get("Db_Origen") or ""), int(t.get("Tic_Cod") or t.get("Tar_Cod") or 0))
        return ("tarea", "", int(t.get("Tar_Cod") or 0))

    def _es_activo(self, t: dict) -> bool:
        tipo, db, cod = self._clave_item(t)
        if tipo == "ticket":
            return self.selected_tic_cod == cod and self.selected_tic_db == db
        return self.selected_tar_cod == cod

    def _activar_desde_lista(self, t: dict):
        tipo, db, cod = self._clave_item(t)
        self._activate_task(cod, tipo, db)
        self._refresh_tasks_ui()

    def _fila(self, t: dict, *, con_responsable: bool = False) -> ft.Control:
        ticket = es_ticket(t)
        cod = int(t.get("Tar_Cod") or t.get("Tic_Cod") or 0)
        db = str(t.get("Db_Origen") or "")
        tipo = "ticket" if ticket else "tarea"
        estado = t.get("Tar_Estado") or ""
        ebg, efg = estado_style(estado)
        titulo = t.get("Tar_Titulo_Plain") or t.get("Tar_Titulo") or t.get("label") or f"#{cod}"
        meta = [str(t.get("Empresa") or "").strip()]
        if ticket:
            meta.append(str(t.get("Llegada") or "").strip())
            asignado_el = str(t.get("Fecha_Asignacion") or "").strip()[:16].replace("T", " ")
            if asignado_el:
                meta.append(f"asignado {asignado_el}")
            vinculada = int(t.get("Tar_Cod_Vinculado") or 0)
            if vinculada:
                meta.append(f"Tarea #{vinculada}")
        else:
            fin = str(t.get("Tar_Fecha_Fin") or "")[:10]
            if fin:
                meta.append(f"Fin {fin}")
        if con_responsable:
            meta.append(str(t.get("Asignado") or "").strip() or SIN_ASIGNAR)

        activo = self._es_activo(t)
        accion: ft.Control | None = None
        if activo:
            accion = badge("Activo" if ticket else "Activa", C["danger_bg"], C["danger_fg"])
        elif self._clave_item(t) in self._activables:
            accion = ft.TextButton("Activar", on_click=lambda _e, item=t: self._activar_desde_lista(item),
                                   style=ft.ButtonStyle(color=C["primary"], padding=6))
        elif ticket and t.get("por_asignar") and not self._es_mesa():
            accion = ft.TextButton("Tomar", on_click=lambda _e, c=cod, d=db: self._open_item(c, "ticket", d),
                                   style=ft.ButtonStyle(color=C["primary"], padding=6))

        return ft.Container(
            content=ft.Row([
                ft.Text(f"#{cod}", size=11, color=C["text_muted"], font_family="Consolas", width=48),
                ft.Column([
                    ft.Text(titulo, size=13, weight=ft.FontWeight.W_700, color=C["text"],
                            max_lines=1, overflow=ft.TextOverflow.ELLIPSIS),
                    ft.Text(" · ".join(p for p in meta if p) or " ", size=11, color=C["text_muted"],
                            max_lines=1, overflow=ft.TextOverflow.ELLIPSIS),
                ], spacing=2, tight=True, expand=True),
                ft.Container(content=badge(estado_etiqueta(estado) or "—", ebg, efg), width=96),
                ft.Container(content=None if ticket else self._plazo_badge(plazo_de(t)), width=76),
                self._progreso(avance(t)),
                ft.Container(content=accion, width=78, alignment=ft.Alignment.CENTER_RIGHT),
            ], spacing=8, vertical_alignment=ft.CrossAxisAlignment.CENTER),
            padding=ft.Padding.symmetric(horizontal=10, vertical=8),
            bgcolor=C["sky_hover"] if activo else None,
            border=ft.Border.only(top=ft.BorderSide(1, C["border_soft"])),
            ink=True,
            on_click=lambda _e, c=cod, tp=tipo, d=db: self._open_item(c, tp, d),
        )

    def _cabecera_lista(self, *, tickets: bool = False) -> ft.Control:
        def h(texto: str, width: int | None = None, expand: bool = False) -> ft.Text:
            return ft.Text(texto, size=11, weight=ft.FontWeight.W_700, color=C["text_muted"],
                           width=width, expand=expand)

        return ft.Container(
            content=ft.Row([
                h("#", 48), h("Ticket" if tickets else "Tarea", expand=True), h("Estado", 96),
                h("" if tickets else "Plazo", 76), h("Avance", 100), h("", 78),
            ], spacing=8),
            bgcolor=C["muted_bg"],
            padding=ft.Padding.symmetric(horizontal=10, vertical=6),
        )

    def _filas(self, items: list, **kw) -> list[ft.Control]:
        filas = [self._fila(t, **kw) for t in items[:self.MAX_FILAS]]
        if len(items) > self.MAX_FILAS:
            filas.append(ft.Container(
                content=ft.Text(f"Se muestran {self.MAX_FILAS} de {len(items)}. Usa la búsqueda o los filtros.",
                                size=11, color=C["text_muted"]),
                padding=10,
            ))
        return filas

    def _grupo(self, clave: str, encabezado: ft.Control, items: list, *, tickets: bool = False,
               con_responsable: bool = False) -> ft.Control:
        cerrado = clave in self.grupos_cerrados
        cuerpo = [] if cerrado else [
            self._cabecera_lista(tickets=tickets),
            *self._filas(items, con_responsable=con_responsable),
        ]
        return ft.Container(
            content=ft.Column([
                ft.Container(
                    content=ft.Row([
                        ft.Icon(ft.Icons.CHEVRON_RIGHT if cerrado else ft.Icons.EXPAND_MORE,
                                size=18, color=C["text_muted"]),
                        encabezado,
                    ], spacing=8, vertical_alignment=ft.CrossAxisAlignment.CENTER),
                    padding=ft.Padding.symmetric(horizontal=12, vertical=9),
                    ink=True,
                    on_click=lambda _e, k=clave: self._toggle_grupo(k),
                ),
                *cuerpo,
            ], spacing=0, tight=True),
            bgcolor=C["card"],
            border=ft.Border.all(1, C["border"]),
            border_radius=12,
            clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
        )

    @staticmethod
    def _encabezado_simple(nombre: str, n: int, extra: ft.Control | None = None) -> ft.Control:
        return ft.Row([
            ft.Text(nombre, size=13, weight=ft.FontWeight.W_700, color=C["text"]),
            ft.Text(str(n), size=12, color=C["text_muted"]),
            *([extra] if extra else []),
        ], spacing=8, expand=True, vertical_alignment=ft.CrossAxisAlignment.CENTER)

    def _encabezado_responsable(self, nombre: str, items: list) -> ft.Control:
        sin_asignar = nombre == SIN_ASIGNAR
        iniciales = "".join(p[0] for p in nombre.split()[:2]).upper() or "?"
        if sin_asignar:
            sub = "Abre una tarea para asignarla"
            iniciales = "?"
        else:
            en_proceso = sum(1 for t in items if columna_kanban(t) == "En Proceso")
            pausa = sum(1 for t in items if columna_kanban(t) == "Standby")
            sub = f"{en_proceso} en proceso" + (f" · {pausa} en standby" if pausa else "")
        return ft.Row([
            ft.Container(
                content=ft.Text(iniciales, size=11, weight=ft.FontWeight.W_700,
                                color=C["warn_fg"] if sin_asignar else C["tarea_fg"]),
                width=30, height=30, border_radius=15, alignment=ft.Alignment.CENTER,
                bgcolor=C["warn_bg"] if sin_asignar else C["tarea_bg"],
            ),
            ft.Column([
                ft.Row([
                    ft.Text(nombre, size=13, weight=ft.FontWeight.W_700, color=C["text"]),
                    ft.Text(f"{len(items)} tarea{'s' if len(items) != 1 else ''}", size=12, color=C["text_muted"]),
                ], spacing=8),
                ft.Text(sub, size=11, color=C["text_muted"]),
            ], spacing=1, tight=True, expand=True),
            *([] if sin_asignar else [self._progreso(avance_medio(items), width=130)]),
        ], spacing=10, expand=True, vertical_alignment=ft.CrossAxisAlignment.CENTER)

    def _vacio(self, texto: str) -> ft.Control:
        return ft.Container(
            content=ft.Text(texto, color=C["text_muted"], size=12),
            padding=24,
            alignment=ft.Alignment.CENTER,
            bgcolor=C["card"],
            border=ft.Border.all(1, C["border"]),
            border_radius=12,
        )

    def _kanban_card(self, t: dict) -> ft.Control:
        cod = int(t.get("Tar_Cod") or 0)
        titulo = t.get("Tar_Titulo_Plain") or t.get("Tar_Titulo") or f"#{cod}"
        activo = self._es_activo(t)
        return ft.Container(
            content=ft.Column([
                ft.Text(f"#{cod}", size=10, color=C["text_muted"], font_family="Consolas"),
                ft.Text(titulo, size=12, weight=ft.FontWeight.W_700, color=C["text"],
                        max_lines=3, overflow=ft.TextOverflow.ELLIPSIS),
                ft.Text(str(t.get("Asignado") or "").strip() or SIN_ASIGNAR, size=11, color=C["text_muted"],
                        max_lines=1, overflow=ft.TextOverflow.ELLIPSIS),
                self._progreso(avance(t), width=None),
            ], spacing=4, tight=True),
            bgcolor=C["sky_hover"] if activo else C["card"],
            border=ft.Border.all(2 if activo else 1, C["primary"] if activo else C["border"]),
            border_radius=8,
            padding=8,
            ink=True,
            on_click=lambda _e, c=cod: self._open_item(c, "tarea"),
        )

    def _kanban(self, items: list) -> ft.Control:
        limite = 40
        columnas = []
        for estado in ESTADOS_KANBAN:
            its = [t for t in items if columna_kanban(t) == estado]
            cards = [self._kanban_card(t) for t in its[:limite]]
            if len(its) > limite:
                cards.append(ft.Text(f"y {len(its) - limite} más", size=11, color=C["text_muted"]))
            columnas.append(ft.Container(
                content=ft.Column([
                    ft.Row([
                        ft.Text(estado, size=12, weight=ft.FontWeight.W_700, color=C["text"]),
                        ft.Text(str(len(its)), size=11, color=C["text_muted"]),
                    ], spacing=6),
                    *cards,
                ], spacing=6, tight=True),
                bgcolor=C["muted_bg"],
                border_radius=10,
                padding=8,
                expand=True,
            ))
        return ft.Row(columnas, spacing=8, vertical_alignment=ft.CrossAxisAlignment.START)

    # --- capacitaciones ---
    MESES = ("enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
             "agosto", "septiembre", "octubre", "noviembre", "diciembre")

    @staticmethod
    def _cap_inicio(item: dict) -> datetime | None:
        try:
            return datetime.fromisoformat(str(item.get("Cap_Inicio") or "").replace("Z", "+00:00")).astimezone()
        except ValueError:
            return None

    def _caps_filtradas(self) -> list:
        out = []
        for c in self.capacitaciones:
            if self.cap_proyecto != "todos" and str(c.get("Cap_Proyecto") or "") != self.cap_proyecto:
                continue
            if self.cap_responsable != "todos" and str(c.get("Cap_Responsable_Nombre") or "") != self.cap_responsable:
                continue
            if self._cap_inicio(c):
                out.append(c)
        return out

    def _actualizar_filtros_cap(self):
        proyectos = sorted({(str(c.get("Cap_Proyecto") or ""),
                             str(c.get("Cap_Proyecto_Nombre") or c.get("Cap_Proyecto") or ""))
                            for c in self.capacitaciones if c.get("Cap_Proyecto")}, key=lambda p: p[1])
        self.dd_cap_proyecto.options = [ft.DropdownOption(key="todos", text="Todos los proyectos")] + [
            ft.DropdownOption(key=k, text=v) for k, v in proyectos]
        if self.cap_proyecto not in {k for k, _ in proyectos}:
            self.cap_proyecto = "todos"
        self.dd_cap_proyecto.value = self.cap_proyecto
        nombres = sorted({str(c.get("Cap_Responsable_Nombre") or "") for c in self.capacitaciones
                          if c.get("Cap_Responsable_Nombre")}, key=str.lower)
        self.dd_cap_responsable.options = [ft.DropdownOption(key="todos", text="Todo el equipo")] + [
            ft.DropdownOption(key=n, text=n) for n in nombres]
        if self.cap_responsable not in nombres:
            self.cap_responsable = "todos"
        self.dd_cap_responsable.value = self.cap_responsable

    def _mover_mes(self, delta: int):
        mes = self.cap_mes.month - 1 + delta
        self.cap_mes = date(self.cap_mes.year + mes // 12, mes % 12 + 1, 1)
        hoy = date.today()
        self.cap_dia = hoy if (hoy.year, hoy.month) == (self.cap_mes.year, self.cap_mes.month) else self.cap_mes
        self._refresh_tasks_ui()

    def _ir_a_hoy(self):
        self.cap_dia = date.today()
        self.cap_mes = self.cap_dia.replace(day=1)
        self._refresh_tasks_ui()

    def _elegir_dia(self, dia: date):
        self.cap_dia = dia
        self._refresh_tasks_ui()

    def _kpis_capacitaciones(self, caps: list) -> list[ft.Control]:
        hoy = date.today()
        fin_semana = hoy + timedelta(days=6)
        prog = [c for c in caps if str(c.get("Cap_Estado") or "Programada") == "Programada"]
        return [
            self._metric_card(sum(1 for c in caps if self._cap_inicio(c).date() == hoy), "Hoy", accent=True),
            self._metric_card(sum(1 for c in prog if hoy <= self._cap_inicio(c).date() <= fin_semana), "Próximos 7 días"),
            self._metric_card(len(prog), "Programadas"),
            self._metric_card(sum(1 for c in caps if str(c.get("Cap_Estado") or "") == "Finalizada"), "Finalizadas"),
        ]

    def _acciones_capacitacion(self, item: dict) -> ft.Control:
        async def editar(e, c=item):
            await self._abrir_formulario_capacitacion(e, c)

        estilo = ft.ButtonStyle(padding=ft.Padding.symmetric(horizontal=6, vertical=0))
        return ft.Row([
            ft.TextButton("Editar", icon=ft.Icons.EDIT_OUTLINED, on_click=editar,
                          style=ft.ButtonStyle(padding=estilo.padding, color=C["text"])),
            ft.TextButton("Eliminar", icon=ft.Icons.DELETE_OUTLINE,
                          on_click=lambda _e, c=item: self._confirmar_eliminar_capacitacion(c),
                          style=ft.ButtonStyle(padding=estilo.padding, color=C["danger_fg"])),
        ], spacing=0)

    def _vista_capacitaciones(self, caps: list) -> list[ft.Control]:
        por_dia: dict[date, list] = {}
        for c in caps:
            por_dia.setdefault(self._cap_inicio(c).date(), []).append(c)
        hoy = date.today()

        def celda(dia: int) -> ft.Control:
            if not dia:
                return ft.Container(expand=True, height=54)
            fecha = date(self.cap_mes.year, self.cap_mes.month, dia)
            n = len(por_dia.get(fecha, []))
            elegido = fecha == self.cap_dia
            return ft.Container(
                content=ft.Column([
                    ft.Text(str(dia), size=12, color=C["text"],
                            weight=ft.FontWeight.BOLD if fecha == hoy else ft.FontWeight.W_400),
                    *([badge(f"{n} ses.", C["danger_bg"], C["danger_fg"])]
                      if n else []),
                ], spacing=3, tight=True),
                expand=True,
                height=54,
                padding=4,
                border=ft.Border.all(2 if elegido else 1, C["primary"] if elegido else C["border_soft"]),
                border_radius=6,
                bgcolor=C["sky_hover"] if elegido else None,
                ink=True,
                on_click=lambda _e, f=fecha: self._elegir_dia(f),
            )

        semanas = monthcalendar(self.cap_mes.year, self.cap_mes.month)
        calendario = ft.Container(
            content=ft.Column([
                ft.Row([
                    ft.IconButton(icon=ft.Icons.CHEVRON_LEFT, tooltip="Mes anterior", icon_color=C["text"],
                                  on_click=lambda _e: self._mover_mes(-1)),
                    ft.Text(f"{self.MESES[self.cap_mes.month - 1].capitalize()} {self.cap_mes.year}",
                            size=14, weight=ft.FontWeight.BOLD, color=C["text"], expand=True,
                            text_align=ft.TextAlign.CENTER),
                    ft.TextButton("Hoy", on_click=lambda _e: self._ir_a_hoy()),
                    ft.IconButton(icon=ft.Icons.CHEVRON_RIGHT, tooltip="Mes siguiente", icon_color=C["text"],
                                  on_click=lambda _e: self._mover_mes(1)),
                ], vertical_alignment=ft.CrossAxisAlignment.CENTER),
                ft.Row([ft.Text(d, size=11, color=C["text_muted"], expand=True, text_align=ft.TextAlign.CENTER)
                        for d in ("Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom")], spacing=4),
                *[ft.Row([celda(d) for d in semana], spacing=4) for semana in semanas],
            ], spacing=4, tight=True),
            bgcolor=C["card"],
            border=ft.Border.all(1, C["border"]),
            border_radius=12,
            padding=10,
            expand=True,
        )

        del_dia = sorted(por_dia.get(self.cap_dia, []), key=lambda c: self._cap_inicio(c))
        tarjetas: list[ft.Control] = []
        for c in del_dia:
            estado = str(c.get("Cap_Estado") or "Programada")
            ebg, efg = (C["success_bg"], C["success_fg"]) if estado == "Finalizada" else (C["info_bg"], C["info_fg"])
            tarjetas.append(ft.Container(
                content=ft.Column([
                    ft.Text(f"{self._cap_inicio(c).strftime('%H:%M')} · {c.get('Cap_Titulo') or 'Capacitación'}",
                            size=12, weight=ft.FontWeight.W_700, color=C["text"]),
                    ft.Text(f"{c.get('Cap_Proyecto_Nombre') or c.get('Cap_Proyecto') or ''}"
                            f" · {c.get('Cap_Responsable_Nombre') or 'Sin responsable'}",
                            size=11, color=C["text_soft"]),
                    ft.Text(f"{c.get('Cap_Empresa') or ''} · {c.get('Cap_Cliente') or ''}"
                            f" · {c.get('Cap_Duracion_Min') or 0} min", size=11, color=C["text_muted"]),
                    badge(estado, ebg, efg),
                    *([self._acciones_capacitacion(c)] if self.puede_gestionar_capacitacion else []),
                ], spacing=3, tight=True),
                border=ft.Border.all(1, C["border"]),
                border_radius=8,
                padding=8,
            ))
        detalle = ft.Container(
            content=ft.Column([
                ft.Row([
                    ft.Icon(ft.Icons.CALENDAR_MONTH, size=16, color=C["text_muted"]),
                    ft.Text(f"{self.cap_dia.day} de {self.MESES[self.cap_dia.month - 1]}",
                            size=13, weight=ft.FontWeight.BOLD, color=C["text"]),
                ], spacing=6),
                *(tarjetas or [ft.Text("Sin capacitaciones este día.", size=12, color=C["text_muted"])]),
            ], spacing=8, tight=True),
            bgcolor=C["card"],
            border=ft.Border.all(1, C["border"]),
            border_radius=12,
            padding=10,
            width=250,
        )
        return [ft.Row([calendario, detalle], spacing=10, vertical_alignment=ft.CrossAxisAlignment.START)]

    def _activate_task(self, cod: int, tipo: str = "tarea", db: str = ""):
        if tipo == "ticket":
            self.selected_tic_cod = int(cod or 0)
            self.selected_tic_db = db or ""
            self.dd_active_ticket.value = f"{self.selected_tic_db}:{self.selected_tic_cod}"
        else:
            self.selected_tar_cod = int(cod or 0)
            self.dd_active_task.value = str(self.selected_tar_cod)
        self._set_status(f"Trabajando en #{cod}", ok=True)
        try:
            self.page.update()
        except Exception as err:
            print("activar:", err)

    def _open_item(self, cod: int, tipo: str, db: str = ""):
        try:
            item = next(
                (
                    t
                    for t in self.tasks_list
                    if int(t.get("Tar_Cod") or 0) == int(cod)
                    and ("ticket" if t.get("tipo") == "ticket" else "tarea") == tipo
                    and (tipo != "ticket" or not db or str(t.get("Db_Origen") or "") == db)
                ),
                None,
            )
            if item is not None and (not item.get("por_asignar")
                                     and (not self._es_mesa() or item.get("asignada_a_mi"))):
                self._activate_task(cod, tipo, db)
        except Exception as err:
            print("abrir:", err)
        self._set_status("Cargando detalle...")
        self.page.run_thread(lambda: self._load_detalle(cod, tipo, db))

    def _media_url(self, path: str) -> str:
        if not path:
            return ""
        if path.startswith("http://") or path.startswith("https://"):
            return path
        base = (self.config.get("server_url") or "").rstrip("/")
        if not path.startswith("/"):
            path = "/" + path
        return base + path

    sesion_monitor = ""

    def _api_post(self, data: dict, timeout: int = 20, files=None) -> dict:
        url = build_api_url(self.config.get("server_url"), self.config.get("api_path"))
        token = self.sesion_monitor
        headers = {"X-Exa-Monitor-Session": token} if token else None
        resp = requests.post(url, data=data, files=files, headers=headers, timeout=timeout)
        payload = resp.json()
        # Una respuesta tardía de la sesión anterior no cierra la actual.
        if token and token == self.sesion_monitor and getattr(resp, "status_code", 200) == 401:
            if (payload.get("data") or {}).get("sesion_vencida"):
                self._sesion_vencida()
        return payload

    def _headers_media(self, url: str) -> dict | None:
        base = (self.config.get("server_url") or "").rstrip("/")
        if self.sesion_monitor and base and url.startswith(base + "/"):
            return {"X-Exa-Monitor-Session": self.sesion_monitor}
        return None

    def _sesion_vencida(self):
        """Vuelve al inicio de sesión; los hilos de la sesión anterior terminan solos."""
        if not self.is_authenticated:
            return
        self.is_authenticated = False
        self.sesion_monitor = ""
        self._generacion += 1
        self.admin_mon_active = 0
        self.reunion = EstadoReunion()
        self.tasks_list = []
        self._panel_reiniciar()
        self.tab_actual = "inicio"
        self.tf_cedula.disabled = False
        self.tf_pass.disabled = False
        self.btn_login.disabled = False
        self.btn_login.text = "Iniciar sesión"
        self.btn_refresh.disabled = True
        self.login_error.value = "Tu sesión venció. Vuelve a iniciar sesión para seguir."
        self.login_error.visible = True
        self.login_panel.visible = True
        self.topbar.visible = False
        self.workspace.visible = False
        self.page.update()
        if self._in_tray:
            self._show_from_tray()

    def _load_detalle(self, cod: int, tipo: str, db: str = ""):
        try:
            per = int((self.dev_data or {}).get("Per_Cod") or 0)
            body = {
                "accion": "detalle_trabajo",
                "Per_Cod": str(per),
                "Tar_Cod": str(cod),
                "Tic_Cod": str(cod),
                "tipo": tipo,
                "mac_address": self.mac_address,
                "version_agente": AGENT_VERSION,
            }
            if db:
                body["Db_Origen"] = db
            data = self._api_post(body)
            if data.get("status") != "ok":
                self._show_info("Detalle", data.get("mensaje") or "No se pudo cargar.")
                self._set_status("Error al cargar")
                return
            payload = data.get("data") or {}
            self._show_detalle_dialog(payload)
            self._set_status(f"Detalle #{cod}", ok=True)
        except Exception as e:
            self._show_info("Detalle", str(e))
            self._set_status("Error al cargar")

    def _fetch_media(self, url: str, dest: Path) -> Path:
        dest.parent.mkdir(parents=True, exist_ok=True)
        resp = requests.get(url, headers=self._headers_media(url), timeout=60)
        resp.raise_for_status()
        dest.write_bytes(resp.content)
        return dest

    def _descargar_evidencia(self, url: str, nombre: str):
        try:
            dest_dir = Path.home() / "Downloads"
            dest = dest_dir / safe_filename(nombre)
            if dest.exists():
                dest = dest_dir / f"{dest.stem}_{int(time.time())}{dest.suffix}"
            self._fetch_media(url, dest)
            self._set_status(f"Descargado: {dest.name}", ok=True)
        except Exception as e:
            self._show_info("Descarga", str(e))

    def _ver_documento(self, url: str, nombre: str):
        try:
            dest = Path(tempfile.gettempdir()) / "examontor" / safe_filename(nombre)
            self._fetch_media(url, dest)
            os.startfile(str(dest))
            self._set_status(f"Abierto: {dest.name}", ok=True)
        except Exception as e:
            self._show_info("Evidencia", str(e))

    def _preview_imagen(self, url: str, nombre: str):
        def close_preview(_e=None):
            self.page.pop_dialog()

        def do_download(_e=None):
            self.page.run_thread(lambda: self._descargar_evidencia(url, nombre))

        dlg = ft.AlertDialog(
            modal=True,
            bgcolor=C["card"],
            shape=ft.RoundedRectangleBorder(radius=12),
            title=ft.Row(
                [
                    ft.Text(nombre, size=14, weight=ft.FontWeight.W_600, color=C["text"], expand=True),
                    ft.IconButton(
                        icon=ft.Icons.CLOSE,
                        icon_color=C["text_muted"],
                        tooltip="Cerrar",
                        on_click=close_preview,
                    ),
                ],
                vertical_alignment=ft.CrossAxisAlignment.CENTER,
            ),
            content=ft.Container(
                content=ft.Image(src=url, fit=ft.BoxFit.CONTAIN),
                width=dialog_content_width(self.page.window.width, 640),
                height=420,
                bgcolor=C["muted_bg"],
                border_radius=10,
                alignment=ft.Alignment.CENTER,
                clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
            ),
            actions=[
                ft.OutlinedButton(
                    "Descargar",
                    icon=ft.Icons.DOWNLOAD,
                    on_click=do_download,
                    style=ft.ButtonStyle(
                        color=C["text"],
                        side=ft.BorderSide(1, C["border"]),
                        shape=ft.RoundedRectangleBorder(radius=8),
                    ),
                ),
                ft.TextButton("Cerrar", on_click=close_preview, style=ft.ButtonStyle(color=C["text_muted"])),
            ],
            actions_alignment=ft.MainAxisAlignment.END,
        )
        self.page.show_dialog(dlg)

    def _evidencia_tile(self, ev: dict) -> ft.Control:
        url = self._media_url(ev.get("url") or "")
        nombre = ev.get("nombre") or "evidencia"
        es_imagen = bool(ev.get("esImagen"))
        tipo = evidencia_tipo(nombre)

        def ver(_e=None):
            if not url:
                return
            if es_imagen:
                self._preview_imagen(url, nombre)
            else:
                self.page.run_thread(lambda: self._ver_documento(url, nombre))

        def descargar(_e=None):
            if not url:
                return
            self.page.run_thread(lambda: self._descargar_evidencia(url, nombre))

        acciones = ft.Row(
            [
                ft.TextButton(
                    "Ver",
                    icon=ft.Icons.VISIBILITY_OUTLINED,
                    on_click=ver,
                    style=ft.ButtonStyle(color=C["primary"], padding=ft.Padding.symmetric(horizontal=4, vertical=0)),
                ),
                ft.TextButton(
                    "Descargar",
                    icon=ft.Icons.DOWNLOAD,
                    on_click=descargar,
                    style=ft.ButtonStyle(color=C["text"], padding=ft.Padding.symmetric(horizontal=4, vertical=0)),
                ),
            ],
            spacing=0,
        )

        if es_imagen and url:
            return ft.Container(
                width=200,
                border=ft.Border.all(1, C["border"]),
                border_radius=10,
                clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
                bgcolor=C["card"],
                content=ft.Column(
                    [
                        ft.Container(
                            content=ft.Image(src=url, height=110, width=200, fit=ft.BoxFit.COVER),
                            on_click=ver,
                            height=110,
                        ),
                        ft.Container(content=acciones, padding=ft.Padding.symmetric(horizontal=4, vertical=2)),
                    ],
                    spacing=0,
                    tight=True,
                ),
            )

        return ft.Container(
            width=220,
            padding=10,
            bgcolor=C["muted_bg"],
            border=ft.Border.all(1, C["border"]),
            border_radius=10,
            content=ft.Column(
                [
                    ft.Row(
                        [
                            ft.Icon(ft.Icons.INSERT_DRIVE_FILE_OUTLINED, size=22, color=C["text_muted"]),
                            ft.Column(
                                [
                                    ft.Text(tipo, size=9, weight=ft.FontWeight.W_700, color=C["text_muted"]),
                                    ft.Text(nombre, size=11, color=C["text"], max_lines=2, overflow=ft.TextOverflow.ELLIPSIS),
                                ],
                                spacing=0,
                                expand=True,
                            ),
                        ],
                        spacing=8,
                        vertical_alignment=ft.CrossAxisAlignment.CENTER,
                    ),
                    acciones,
                ],
                spacing=4,
                tight=True,
            ),
        )

    def _show_new_task_dialog(self, _e=None):
        if not self.permisos_tarea.get("crear"):
            return
        inicio = datetime.now(timezone(timedelta(hours=-5))).date().isoformat()
        estado_form = {"standby": False}
        titulo = ft.TextField(label="Título de la tarea *", autofocus=True,
                              hint_text="¿Qué hay que hacer?", border_color=C["border"],
                              bgcolor=C["card"])
        seleccion = {"start": 0, "end": 0}

        def on_descripcion_selection(e):
            s = getattr(e, "selection", None)
            if s is not None:
                seleccion["start"] = int(getattr(s, "start", 0) or 0)
                seleccion["end"] = int(getattr(s, "end", 0) or 0)

        descripcion = ft.TextField(
            multiline=True, min_lines=4, max_lines=7,
            hint_text="Describe la tarea. Selecciona texto para darle formato.",
            border=ft.InputBorder.NONE,
            content_padding=ft.Padding.symmetric(horizontal=12, vertical=10),
            on_selection_change=on_descripcion_selection,
        )

        def envolver(abre: str, cierra: str):
            def aplicar(_ev=None):
                valor = descripcion.value or ""
                a = max(0, min(seleccion["start"], len(valor)))
                b = max(0, min(seleccion["end"], len(valor)))
                if a > b:
                    a, b = b, a
                descripcion.value = valor[:a] + abre + valor[a:b] + cierra + valor[b:]
                self.page.update()
            return aplicar

        def formato(icon, texto: str, abre: str, cierra: str):
            return ft.IconButton(icon=icon, tooltip=texto, icon_size=17,
                                 icon_color=C["text"], on_click=envolver(abre, cierra))

        editor_descripcion = ft.Container(
            content=ft.Column([
                ft.Container(
                    content=ft.Row([
                        formato(ft.Icons.FORMAT_BOLD, "Negrita", "<strong>", "</strong>"),
                        formato(ft.Icons.FORMAT_ITALIC, "Cursiva", "<em>", "</em>"),
                        formato(ft.Icons.FORMAT_UNDERLINED, "Subrayado", "<u>", "</u>"),
                        formato(ft.Icons.TITLE, "Encabezado", "<h2>", "</h2>"),
                        formato(ft.Icons.FORMAT_LIST_BULLETED, "Lista", "<ul><li>", "</li></ul>"),
                        formato(ft.Icons.FORMAT_LIST_NUMBERED, "Lista numerada", "<ol><li>", "</li></ol>"),
                        formato(ft.Icons.LINK, "Enlace", '<a href="https://">', "</a>"),
                    ], spacing=0, wrap=True),
                    bgcolor=C["muted_bg"],
                    border=ft.Border.only(bottom=ft.BorderSide(1, C["border"])),
                    padding=ft.Padding.symmetric(horizontal=4, vertical=0),
                ),
                descripcion,
            ], spacing=0, tight=True),
            border=ft.Border.all(1, C["border"]),
            border_radius=10,
            clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
            bgcolor=C["card"],
        )
        proyecto = selector_proyecto()
        prioridad = ft.Dropdown(label="Prioridad", value="Media", expanded_insets=ft.Padding.all(0), options=[
            ft.DropdownOption(key=v, text=v) for v in ("Alta", "Media", "Baja")
        ], bgcolor=C["card"])
        complejidad = ft.Dropdown(label="Complejidad", value="Media", expanded_insets=ft.Padding.all(0), options=[
            ft.DropdownOption(key=v, text=v) for v in ("Baja", "Media", "Alta", "Muy alta")
        ], bgcolor=C["card"])
        fecha_fin = ft.TextField(label="Fecha límite", hint_text="AAAA-MM-DD · opcional",
                                  border_color=C["border"], bgcolor=C["card"])
        plazo_hint = ft.Text("Elige un plazo o escribe una fecha de fin.", size=11, color=C["text_muted"])
        plazo = ft.SegmentedButton(
            segments=[ft.Segment(value=v, label=ft.Text(v)) for v in
                      ("Diaria", "Semanal", "Mensual", "Standby")],
            selected=[], allow_empty_selection=True, show_selected_icon=False,
        )

        def actualizar_plazo(_ev=None):
            fin = (fecha_fin.value or "").strip()
            if fin:
                estado_form["standby"] = False
                categoria = plazo_tarea(inicio, fin)
                plazo.selected = [categoria] if categoria in ("Diaria", "Semanal", "Mensual") else []
                plazo_hint.value = f"Inicio {inicio} · Plazo {categoria}"
            elif estado_form["standby"]:
                plazo.selected = ["Standby"]
                plazo_hint.value = "La tarea quedará en pausa y sin fecha de fin."
            else:
                plazo.selected = []
                plazo_hint.value = "Sin fecha límite. También puedes elegir Standby."
            self.page.update()

        def elegir_plazo(e):
            seleccionados = list(e.control.selected or [])
            elegido = str(seleccionados[0]) if seleccionados else ""
            if elegido == "Standby":
                estado_form["standby"] = True
                fecha_fin.value = ""
            elif elegido:
                estado_form["standby"] = False
                fecha_fin.value = fecha_fin_para_plazo(inicio, elegido)
            actualizar_plazo()

        plazo.on_change = elegir_plazo
        fecha_fin.on_change = actualizar_plazo
        asignables = self.asignables if self.permisos_tarea.get("asignar") else []
        asignar = ft.Dropdown(label="Responsable", value="", expanded_insets=ft.Padding.all(0), options=[
            ft.DropdownOption(key="", text="Sin asignar"),
            *[
                ft.DropdownOption(key=str(p.get("Per_Cod")), text=p.get("Nombre") or "Sin nombre")
                for p in asignables if p.get("Per_Cod")
            ],
        ], bgcolor=C["card"])
        archivos: list[str] = []
        creado = {"cod": 0}
        label_files = ft.Text("Sin archivos adjuntos", size=11, color=C["text_muted"])
        files_chips = ft.Row(wrap=True, spacing=6, run_spacing=6)
        error = ft.Text("", size=12, color=C["danger_fg"], visible=False)
        progreso = ft.ProgressBar(value=0, visible=False)
        estado_upload = ft.Text("", size=11, color=C["text_muted"], visible=False)
        guardar = ft.FilledButton("Crear tarea", icon=ft.Icons.ADD_TASK,
                                  style=ft.ButtonStyle(bgcolor=C["primary"], color="#ffffff"))
        btn_files = ft.OutlinedButton("Adjuntar archivos", icon=ft.Icons.ATTACH_FILE,
                                      style=ft.ButtonStyle(color=C["text"],
                                                           side=ft.BorderSide(1, C["border"])))

        def actualizar_archivos():
            label_files.value = f"{len(archivos)} archivo(s)" if archivos else "Sin archivos adjuntos"
            files_chips.controls = [
                ft.Container(
                    content=ft.Row([
                        ft.Icon(ft.Icons.INSERT_DRIVE_FILE_OUTLINED, size=14, color=C["text_muted"]),
                        ft.Text(Path(ruta).name, size=11, color=C["text"],
                                max_lines=1, overflow=ft.TextOverflow.ELLIPSIS, width=145),
                        ft.IconButton(icon=ft.Icons.CLOSE, icon_size=14,
                                      tooltip="Quitar archivo", icon_color=C["text_muted"],
                                      on_click=lambda _ev, r=ruta: quitar_archivo(r)),
                    ], spacing=3),
                    bgcolor=C["muted_bg"], border_radius=8,
                    padding=ft.Padding.only(left=8, right=2),
                ) for ruta in archivos
            ]
            self.page.update()

        def quitar_archivo(ruta: str):
            if ruta in archivos:
                archivos.remove(ruta)
                actualizar_archivos()

        def mostrar_error(msg: str, *, desplazar: bool = False):
            error.value = msg
            error.visible = True
            self.page.update()
            if desplazar:
                self.page.run_task(dialog.content.scroll_to, offset=0)

        def cerrar(_ev=None):
            if not guardar.disabled:
                self.page.pop_dialog()

        def seccion(icono, nombre: str, ayuda: str, *controles) -> ft.Container:
            return ft.Container(
                content=ft.Column([
                    ft.Row([
                        ft.Icon(icono, size=18, color=C["primary"]),
                        ft.Column([
                            ft.Text(nombre, size=14, weight=ft.FontWeight.BOLD, color=C["text"]),
                            ft.Text(ayuda, size=11, color=C["text_muted"]),
                        ], spacing=1, tight=True, expand=True),
                    ], spacing=9, vertical_alignment=ft.CrossAxisAlignment.START),
                    *controles,
                ], spacing=11, tight=True,
                   horizontal_alignment=ft.CrossAxisAlignment.STRETCH),
                bgcolor=C["muted_bg"],
                border_radius=12,
                padding=14,
            )

        dialog = ft.AlertDialog(
            modal=True,
            bgcolor=C["card"],
            shape=ft.RoundedRectangleBorder(radius=16),
            title=ft.Row([
                ft.Container(content=ft.Icon(ft.Icons.ADD_TASK, color=C["primary"], size=22),
                             bgcolor=C["muted_bg"], padding=10, border_radius=10),
                ft.Column([
                    ft.Text("Nueva tarea", size=19, weight=ft.FontWeight.BOLD, color=C["text"]),
                    ft.Text("Define el trabajo, el plazo y la persona responsable.",
                            size=11, color=C["text_muted"]),
                ], spacing=1, tight=True, expand=True),
                ft.IconButton(icon=ft.Icons.CLOSE, tooltip="Cerrar", icon_color=C["text_muted"],
                              on_click=cerrar),
            ], spacing=12),
            content=ft.Column(
                [
                    error,
                    seccion(ft.Icons.DESCRIPTION_OUTLINED, "Datos principales",
                            "Describe el resultado esperado y su importancia.",
                            titulo,
                            ft.Text("Descripción", size=12, weight=ft.FontWeight.W_600, color=C["text"]),
                            editor_descripcion,
                            proyecto,
                            ft.Row([
                                ft.Container(content=prioridad, expand=True),
                                ft.Container(content=complejidad, expand=True),
                            ], spacing=12)),
                    seccion(ft.Icons.CALENDAR_MONTH, "Planificación",
                            "Elige un plazo rápido o define una fecha límite.",
                            plazo,
                            ft.Row([
                                ft.Container(content=fecha_fin, expand=True),
                                ft.IconButton(icon=ft.Icons.CALENDAR_MONTH, tooltip="Elegir fecha",
                                              icon_color=C["primary"],
                                              on_click=lambda _ev: self.page.run_task(abrir_calendario)),
                                ft.IconButton(icon=ft.Icons.CLOSE, tooltip="Quitar fecha",
                                              icon_color=C["text_muted"],
                                              on_click=lambda _ev: limpiar_fecha()),
                            ], spacing=4),
                            plazo_hint),
                    *([seccion(ft.Icons.PERSON_OUTLINE, "Responsable",
                               "Puedes asignarla ahora o dejarla sin asignar.", asignar)]
                      if self.permisos_tarea.get("asignar") else []),
                    *([seccion(ft.Icons.ATTACH_FILE, "Archivos de contexto",
                               "Adjunta documentos que ayuden a empezar.",
                               ft.Row([btn_files, label_files], wrap=True, spacing=10),
                               files_chips)]
                      if self.permisos_tarea.get("editar") else []),
                    progreso,
                    estado_upload,
                ],
                width=dialog_content_width(self.page.window.width, 620),
                height=max(300, min(600, int(self.page.window.height or 860) - 175)),
                scroll=ft.ScrollMode.AUTO,
                spacing=12, horizontal_alignment=ft.CrossAxisAlignment.STRETCH,
            ),
            actions=[ft.TextButton("Cancelar", on_click=cerrar), guardar],
            actions_alignment=ft.MainAxisAlignment.END,
        )

        def limpiar_fecha():
            fecha_fin.value = ""
            estado_form["standby"] = False
            actualizar_plazo()

        def fecha_elegida(e):
            valor = e.control.value
            if valor:
                fecha_fin.value = valor.date().isoformat() if isinstance(valor, datetime) else valor.isoformat()
                estado_form["standby"] = False
                actualizar_plazo()

        def volver_del_calendario(_ev=None):
            self.page.show_dialog(dialog)

        calendario = ft.DatePicker(
            value=date.fromisoformat(inicio),
            first_date=date(2000, 1, 1), last_date=date(2100, 12, 31),
            help_text="Fecha fin de la tarea", cancel_text="Cancelar", confirm_text="Elegir",
            on_change=fecha_elegida, on_dismiss=volver_del_calendario,
        )

        async def abrir_calendario():
            self.page.pop_dialog()
            for _ in range(50):
                if dialog not in self.page._dialogs.controls:
                    break
                await asyncio.sleep(0.05)
            try:
                calendario.value = date.fromisoformat((fecha_fin.value or "").strip())
            except ValueError:
                calendario.value = date.fromisoformat(inicio)
            self.page.show_dialog(calendario)

        async def elegir_archivos(_ev=None):
            btn_files.disabled = True
            self.page.pop_dialog()
            for _ in range(50):
                if dialog not in self.page._dialogs.controls:
                    break
                await asyncio.sleep(0.05)
            try:
                picked = await self.file_picker.pick_files(
                    dialog_title="Adjuntos de la nueva tarea",
                    allow_multiple=True,
                    file_type=ft.FilePickerFileType.ANY,
                )
                for item in picked or []:
                    path = getattr(item, "path", None)
                    if not path:
                        continue
                    file = Path(path)
                    if file.suffix.lower().lstrip(".") not in EVIDENCIA_EXTS:
                        mostrar_error(f"Formato no permitido: {file.name}")
                    elif file.stat().st_size > 12 * 1024 * 1024:
                        mostrar_error(f"{file.name} supera 12 MB.")
                    elif path not in archivos:
                        archivos.append(path)
                actualizar_archivos()
            except Exception as exc:
                mostrar_error(str(exc))
            finally:
                btn_files.disabled = False
                self.page.show_dialog(dialog)
                self.page.update()

        def crear(_ev=None):
            if not creado["cod"] and not (titulo.value or "").strip():
                mostrar_error("El título es obligatorio.", desplazar=True)
                return
            fin = (fecha_fin.value or "").strip()
            if estado_form["standby"]:
                fin = ""
            if not creado["cod"] and fin:
                try:
                    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", fin):
                        raise ValueError("formato")
                    date.fromisoformat(fin)
                except ValueError:
                    mostrar_error("Usa una fecha válida en formato AAAA-MM-DD.", desplazar=True)
                    return
            guardar.disabled = True
            guardar.text = "Guardando..."
            error.visible = False
            self.page.update()

            def job():
                try:
                    per = int((self.dev_data or {}).get("Per_Cod") or 0)
                    if not creado["cod"]:
                        body = {
                            "accion": "crear_tarea", "Per_Cod": str(per),
                            "titulo": (titulo.value or "").strip(),
                            "descripcion": descripcion.value or "",
                            "prioridad": prioridad.value or "Media",
                            "complejidad": complejidad.value or "Media",
                            "proyecto": proyecto.value or "",
                            "fechaInicio": inicio,
                            "fechaFin": fin,
                            "estado": "Standby" if estado_form["standby"] else "Pendiente",
                            "perCodAsignar": asignar.value or "",
                            "version_agente": AGENT_VERSION,
                        }
                        result = self._api_post(body)
                        if result.get("status") != "ok":
                            raise RuntimeError(result.get("mensaje") or "No se pudo crear la tarea.")
                        payload = result.get("data") or {}
                        creado["cod"] = int((payload.get("tarea") or {}).get("Tar_Cod") or 0)
                        if not creado["cod"]:
                            raise RuntimeError("No se recibió el número de la tarea creada.")
                        for field in (titulo, descripcion, proyecto, prioridad, complejidad, fecha_fin, asignar, plazo):
                            field.disabled = True
                        btn_files.disabled = True
                        self._apply_task_list(payload)
                    total_files = len(archivos)
                    subidos = 0
                    if total_files:
                        progreso.value = 0
                        progreso.visible = True
                        estado_upload.value = f"Subiendo evidencias 0/{total_files}..."
                        estado_upload.visible = True
                        self.page.update()
                    while archivos:
                        batch = archivos[:10]
                        self._upload_evidencias(
                            creado["cod"], "tarea", batch, vincular_descripcion=True
                        )
                        del archivos[:len(batch)]
                        subidos += len(batch)
                        if total_files:
                            progreso.value = subidos / total_files
                            estado_upload.value = f"Subiendo evidencias {subidos}/{total_files}..."
                            self.page.update()
                    if total_files:
                        progreso.value = 1
                        estado_upload.value = "Evidencias subidas."
                        self.page.update()
                    if self._es_mesa():
                        self.tab_actual = "equipo"
                    else:
                        self.tab_actual, self.sub_mias = "mias", "creadas"
                    self._refresh_tasks_ui()
                    self.page.pop_dialog()
                    self._show_info("Tarea creada", f"Tarea #{creado['cod']} creada correctamente.")
                except Exception as exc:
                    suffix = f" La tarea #{creado['cod']} ya existe; puedes reintentar los adjuntos." if creado["cod"] else ""
                    mostrar_error(str(exc) + suffix, desplazar=True)
                    guardar.disabled = False
                    guardar.text = "Reintentar adjuntos" if creado["cod"] else "Crear tarea"
                    self.page.update()

            self.page.run_thread(job)

        btn_files.on_click = elegir_archivos
        guardar.on_click = crear
        self.page.show_dialog(dialog)

    def _show_detalle_dialog(self, payload: dict):
        trabajo = payload.get("trabajo") or {}
        evidencias = payload.get("evidencias") or []
        avances = payload.get("avances") or []
        tipo = payload.get("tipo") or "tarea"
        cod = int(trabajo.get("Cod") or 0)
        db_origen = str(trabajo.get("Db_Origen") or "")
        puede_avance = bool(trabajo.get("puede_registrar_avance"))
        puede_estado = bool(trabajo.get("puede_cambiar_estado"))
        puede_asignar = bool(trabajo.get("puede_asignar"))
        pct_actual = int(trabajo.get("Ava_Porcentaje") or 0)
        estado = trabajo.get("Estado") or ""
        tar_vinculada = int(trabajo.get("Tar_Cod_Vinculado") or 0) if tipo == "ticket" else 0

        ebg, efg = estado_style(estado)
        prio = trabajo.get("Prioridad") or "Media"
        pbg, pfg = prioridad_style(prio)
        badges = [
            badge(
                "Ticket" if tipo == "ticket" else "Tarea",
                C["ticket_bg"] if tipo == "ticket" else C["tarea_bg"],
                C["ticket_fg"] if tipo == "ticket" else C["tarea_fg"],
            ),
            ft.Text(f"#{cod}", size=12, color=C["text_muted"], font_family="Consolas"),
            badge(estado_etiqueta(estado) or "-", ebg, efg),
            badge(prio, pbg, pfg),
        ]
        if tipo == "ticket" and db_origen:
            badges.append(badge(origen_etiqueta(db_origen) or "EXA", C["muted_bg"], C["text"]))
        if tipo == "tarea":
            plazo = plazo_tarea(trabajo.get("Fecha_Inicio"), trabajo.get("Fecha_Fin"), estado)
            badges.append(badge(plazo, C["info_bg"], C["info_fg"]))
        proyecto_actual = str(trabajo.get("Proyecto") or "")
        etiqueta_proyecto = ft.Text(size=11, weight=ft.FontWeight.W_600, color=C["info_fg"])
        proyecto_badge = ft.Container(
            content=etiqueta_proyecto,
            bgcolor=C["info_bg"],
            padding=ft.Padding.symmetric(horizontal=8, vertical=4),
            border_radius=8,
        )

        def mostrar_proyecto(valor: str):
            etiqueta_proyecto.value = f"Proyecto: {TAREA_PROYECTOS.get(valor, TAREA_PROYECTOS[''])}"
            proyecto_badge.visible = bool(valor)

        if tipo == "tarea":
            mostrar_proyecto(proyecto_actual)
            badges.append(proyecto_badge)
        if trabajo.get("Complejidad"):
            cbg, cfg = complejidad_style(str(trabajo.get("Complejidad")))
            badges.append(badge(f"Complejidad: {trabajo.get('Complejidad')}", cbg, cfg))

        close_btn = ft.IconButton(
            icon=ft.Icons.CLOSE,
            icon_color=C["text_muted"],
            tooltip="Cerrar",
            icon_size=20,
        )
        header_bits: list[ft.Control] = [
            ft.Row(
                [
                    ft.Row(badges, spacing=6, wrap=True, expand=True),
                    close_btn,
                ],
                vertical_alignment=ft.CrossAxisAlignment.START,
            ),
            ft.Text(
                trabajo.get("Titulo") or f"#{cod}",
                size=20,
                weight=ft.FontWeight.BOLD,
                color=C["text"],
            ),
        ]
        if estado != "Por asignar":
            header_bits.append(
                ft.Row(
                    [
                        ft.ProgressBar(
                            value=max(0, min(1, pct_actual / 100.0)),
                            color=C["primary"],
                            bgcolor=C["border_soft"],
                            bar_height=10,
                            border_radius=6,
                            expand=True,
                        ),
                        ft.Text(
                            f"{pct_actual}%",
                            size=18,
                            weight=ft.FontWeight.BOLD,
                            color=C["text"],
                            width=48,
                            text_align=ft.TextAlign.RIGHT,
                        ),
                    ],
                    spacing=12,
                    vertical_alignment=ft.CrossAxisAlignment.CENTER,
                )
            )
        header = ft.Container(
            content=ft.Column(header_bits, spacing=8, tight=True),
            width=dialog_content_width(self.page.window.width, 620),
            padding=ft.Padding.only(bottom=4),
            border=ft.Border.only(bottom=ft.BorderSide(1, C["border_soft"])),
        )

        evid_controls = [self._evidencia_tile(ev) for ev in evidencias[:12] if ev.get("url")]

        body_cols: list[ft.Control] = []

        if tipo == "ticket":
            rows = [
                x
                for x in [
                    meta_row(ft.Icons.PERSON_OUTLINE, "Enviado por", trabajo.get("Enviado_Por")),
                    meta_row(ft.Icons.BUSINESS, "Empresa", trabajo.get("Empresa")),
                    meta_row(ft.Icons.PHONE_OUTLINED, "Teléfono", trabajo.get("Telefono")),
                    meta_row(ft.Icons.HANDYMAN_OUTLINED, "Proceso", trabajo.get("Proceso")),
                    meta_row(ft.Icons.PERSON_OUTLINE, "Asignado", trabajo.get("Asignado_Nombre")),
                    meta_row(
                        ft.Icons.CALENDAR_TODAY,
                        "Asignado el",
                        str(trabajo.get("Fecha_Asignacion") or "")[:16].replace("T", " ") or None,
                    ),
                    meta_row(
                        ft.Icons.TASK_ALT,
                        "Convertido a tarea",
                        f"#{tar_vinculada} · se resuelve cuando la tarea llegue al 100%" if tar_vinculada else None,
                    ),
                ]
                if x is not None
            ]
            if rows:
                body_cols.append(info_card(*rows))
        else:
            fecha_fin = str(trabajo.get("Fecha_Fin") or "")[:10]
            rows = [
                x
                for x in [
                    meta_row(ft.Icons.PERSON_OUTLINE, "Creada por", trabajo.get("Creador")),
                    meta_row(ft.Icons.VOLUNTEER_ACTIVISM, "Apoyo", trabajo.get("Apoyo")),
                    meta_row(
                        ft.Icons.CALENDAR_TODAY,
                        "Fecha de fin",
                        "Sin fecha (Standby)" if estado in ("Pausada", "Standby") and not fecha_fin else fecha_fin or None,
                    ),
                ]
                if x is not None
            ]
            if rows:
                body_cols.append(info_card(*rows))

        body_cols.extend(
            [
                section_label("Descripcion"),
                desc_box(plain_text(trabajo.get("Descripcion"))),
            ]
        )

        if tipo == "tarea" and trabajo.get("puede_editar_proyecto"):
            proyecto_input = selector_proyecto(proyecto_actual)
            proyecto_estado = ft.Text(size=11, visible=False)
            guardar_proyecto = ft.Button("Guardar proyecto", disabled=True)
            editar_proyecto = ft.TextButton("Editar proyecto")
            proyecto_editor = ft.Column(
                [proyecto_input, ft.Row([guardar_proyecto, proyecto_estado], wrap=True)],
                visible=False,
            )

            def abrir_proyecto(_event):
                proyecto_editor.visible = not proyecto_editor.visible
                editar_proyecto.content = "Cerrar edición" if proyecto_editor.visible else "Editar proyecto"
                self.page.update()

            def cambio_proyecto(_event):
                guardar_proyecto.disabled = (proyecto_input.value or "") == proyecto_actual
                proyecto_estado.visible = False
                self.page.update()

            def confirmar_proyecto(_event):
                valor = proyecto_input.value or ""
                guardar_proyecto.disabled = True
                proyecto_input.disabled = True
                proyecto_estado.visible = False
                self.page.update()

                def job():
                    nonlocal proyecto_actual
                    try:
                        res = self._api_post({
                            "accion": "editar_proyecto_tarea",
                            "Tar_Cod": str(cod),
                            "proyecto": valor,
                        })
                        if res.get("status") != "ok":
                            raise RuntimeError(res.get("mensaje") or "No se pudo guardar el proyecto.")
                        proyecto_actual = valor
                        mostrar_proyecto(valor)
                        proyecto_estado.value = "Proyecto guardado."
                        proyecto_estado.color = C["success_fg"]
                    except Exception as exc:
                        proyecto_estado.value = str(exc)
                        proyecto_estado.color = C["danger_fg"]
                    finally:
                        proyecto_input.disabled = False
                        guardar_proyecto.disabled = valor == proyecto_actual
                        proyecto_estado.visible = True
                        if not editor_state["closed"]:
                            self.page.update()

                self.page.run_thread(job)

            editar_proyecto.on_click = abrir_proyecto
            proyecto_input.on_select = cambio_proyecto
            guardar_proyecto.on_click = confirmar_proyecto
            body_cols.extend([editar_proyecto, proyecto_editor])

        tickets_vinculados = payload.get("tickets_vinculados") or []
        if tipo == "tarea" and tickets_vinculados:
            body_cols.append(section_label("Tickets vinculados"))
            body_cols.append(
                info_card(
                    *[
                        ft.Row(
                            [
                                ft.Icon(ft.Icons.CONFIRMATION_NUMBER_OUTLINED, size=16, color=C["ticket_fg"]),
                                ft.Text(
                                    f"#{t.get('Tic_Cod')}",
                                    size=12,
                                    weight=ft.FontWeight.W_700,
                                    color=C["text"],
                                    font_family="Consolas",
                                ),
                                ft.Text(
                                    (t.get("Titulo") or "Sin título")[:80],
                                    size=12,
                                    color=C["text"],
                                    expand=True,
                                ),
                                badge(
                                    str(t.get("Estado") or "Sin estado"),
                                    C["muted_bg"],
                                    C["text"],
                                ),
                            ],
                            spacing=8,
                            vertical_alignment=ft.CrossAxisAlignment.CENTER,
                        )
                        for t in tickets_vinculados[:6]
                    ]
                )
            )

        if evid_controls:
            body_cols.append(section_label("Evidencias"))
            body_cols.append(ft.Row(evid_controls, wrap=True, spacing=8, run_spacing=8))

        if avances:
            body_cols.append(section_label("Avances"))
            for a in avances[:5]:
                body_cols.append(
                    ft.Container(
                        content=ft.Column(
                            [
                                ft.Row(
                                    [
                                        badge(f"{a.get('Ava_Porcentaje', 0)}%", C["success_bg"], C["success_fg"]),
                                        ft.Text(
                                            (a.get("Autor") or "")[:40],
                                            size=11,
                                            color=C["text_muted"],
                                        ),
                                    ],
                                    spacing=8,
                                ),
                                ft.Text(
                                    (plain_text(a.get("realizado"))[:220]) or "Sin nota",
                                    size=12,
                                    color=C["text"],
                                ),
                                ft.Row(
                                    [
                                        self._evidencia_tile(ev)
                                        for ev in (a.get("adjuntos") or [])[:4]
                                        if isinstance(ev, dict) and ev.get("url")
                                    ],
                                    wrap=True,
                                    spacing=8,
                                )
                                if a.get("adjuntos")
                                else ft.Container(),
                            ],
                            spacing=6,
                            tight=True,
                        ),
                        border=ft.Border.only(left=ft.BorderSide(2, C["primary"])),
                        padding=ft.Padding.only(left=12, top=4, bottom=4, right=4),
                    )
                )

        lbl_pct = ft.Text(
            f"{pct_actual}%",
            size=22,
            weight=ft.FontWeight.W_700,
            color=C["text"],
        )
        lbl_delta = ft.Text(f"igual que {pct_actual}%", size=11, color=C["text_muted"])
        lbl_resolucion = ft.Text(
            (
                f"Ticket convertido en la tarea #{tar_vinculada}: el 100% se registra en la tarea, no aquí."
                if tar_vinculada
                else "Al registrar 100%, el ticket quedará resuelto y se podrá notificar al cliente."
            ),
            size=11,
            color="#92400e",
            visible=tipo == "ticket" and pct_actual == 100,
        )
        slider_pct = ft.Slider(
            min=0,
            max=100,
            divisions=100,
            round=0,
            value=float(max(0, min(100, pct_actual))),
            label="{value}%",
            active_color="#059669",
            inactive_color=C["border"],
            thumb_color="#059669",
            expand=True,
        )

        def pct_actual_slider() -> int:
            try:
                return int(round(float(slider_pct.value if slider_pct.value is not None else 0)))
            except Exception:
                return 0

        def pintar_pct(_e=None):
            v = pct_actual_slider()
            d = v - pct_actual
            lbl_pct.value = f"{v}%"
            lbl_resolucion.visible = tipo == "ticket" and v == 100
            if d > 0:
                lbl_delta.value = f"+{d} vs {pct_actual}%"
                lbl_delta.color = C["success_fg"]
            elif d < 0:
                lbl_delta.value = f"{d} vs {pct_actual}%"
                lbl_delta.color = C["danger_fg"]
            else:
                lbl_delta.value = f"igual que {pct_actual}%"
                lbl_delta.color = C["text_muted"]
            self.page.update()

        def fijar_pct(nuevo: int):
            slider_pct.value = float(max(0, min(100, nuevo)))
            pintar_pct()

        slider_pct.on_change = pintar_pct

        def chip_pct(texto: str, nuevo: int) -> ft.Control:
            return ft.OutlinedButton(
                texto,
                style=ft.ButtonStyle(
                    color=C["text"],
                    padding=ft.Padding.symmetric(horizontal=10, vertical=0),
                    side=ft.BorderSide(1, C["border"]),
                    shape=ft.RoundedRectangleBorder(radius=8),
                    text_style=ft.TextStyle(size=12, weight=ft.FontWeight.W_600),
                ),
                on_click=lambda _e, n=nuevo: fijar_pct(pct_actual_slider() + n if n < 100 else 100),
            )

        barra_avance = ft.Container(
            content=ft.Column(
                [
                    ft.Row(
                        [
                            ft.Text("Porcentaje de avance", size=12, weight=ft.FontWeight.W_700, color=C["text"]),
                            ft.Column(
                                [lbl_pct, lbl_delta],
                                spacing=0,
                                horizontal_alignment=ft.CrossAxisAlignment.END,
                                tight=True,
                            ),
                        ],
                        alignment=ft.MainAxisAlignment.SPACE_BETWEEN,
                        vertical_alignment=ft.CrossAxisAlignment.CENTER,
                    ),
                    slider_pct,
                    ft.Row(
                        [
                            chip_pct("+5%", 5),
                            chip_pct("+10%", 10),
                            chip_pct("+25%", 25),
                            chip_pct("100%", 100),
                        ],
                        spacing=6,
                        wrap=True,
                    ),
                    lbl_resolucion,
                ],
                spacing=4,
                tight=True,
            ),
            bgcolor=C["muted_bg"],
            border=ft.Border.all(1, C["border"]),
            border_radius=10,
            padding=ft.Padding.only(left=12, right=12, top=10, bottom=8),
        )

        self._pasted_rutas = []
        editor_state = {"focused": False, "uploading": False, "closed": False}

        def pegar_portapapeles(_e=None):
            if editor_state["uploading"] or editor_state["closed"]:
                return
            paths = []
            rejected = []
            for pth in clipboard_files():
                try:
                    ext = Path(pth).suffix.lower().lstrip(".")
                    valid = ext in EVIDENCIA_EXTS and 0 < Path(pth).stat().st_size <= 12 * 1024 * 1024
                except OSError:
                    valid = False
                if not valid:
                    rejected.append(Path(pth).name)
                    continue
                paths.append(pth)
            if len(paths) + len(self._pending_files) + len(self._pasted_rutas) > 10:
                lbl_avance_err.value = "Máximo 10 archivos por avance."
                lbl_avance_err.visible = True
                self.page.update()
                return
            if not paths:
                if rejected:
                    lbl_avance_err.value = "Archivo no permitido o superior a 12 MB."
                    lbl_avance_err.visible = True
                    self.page.update()
                return
            lbl_avance_err.visible = False
            editor_state["uploading"] = True
            btn_guardar.disabled = True
            lbl_files.value = "Adjuntando archivos pegados..."
            self.page.update()

            def job():
                try:
                    rutas = self._upload_evidencias(
                        cod, tipo, paths, db_origen, vincular=tipo != "ticket"
                    )
                    if editor_state["closed"]:
                        return
                    for ruta in rutas:
                        if ruta not in self._pasted_rutas:
                            self._pasted_rutas.append(ruta)
                    bits = []
                    for ruta in rutas:
                        nombre = Path(ruta).name
                        rel = ruta[len("gestion/adjuntos/") :] if ruta.startswith("gestion/adjuntos/") else ruta
                        url = self._media_url("/api/capturas/" + rel)
                        if Path(nombre).suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif"}:
                            bits.append(f'<img src="{url}" alt="{nombre}">')
                        else:
                            bits.append(f'<a href="{url}">{nombre}</a>')
                    actual = tf_realizado.value or ""
                    tf_realizado.value = (actual + ("\n" if actual else "") + "\n".join(bits)).strip()
                    refresh_files_label()
                except Exception as err:
                    lbl_avance_err.value = str(err)
                    lbl_avance_err.visible = True
                    self.page.update()
                finally:
                    editor_state["uploading"] = False
                    btn_guardar.disabled = False
                    refresh_files_label()

            self.page.run_thread(job)

        sel_editor = {"start": 0, "end": 0}

        def on_sel(e):
            s = getattr(e, "selection", None)
            if s is None:
                return
            sel_editor["start"] = int(getattr(s, "start", 0) or 0)
            sel_editor["end"] = int(getattr(s, "end", 0) or 0)

        tf_realizado = ft.TextField(
            multiline=True,
            min_lines=4,
            max_lines=7,
            hint_text="Describe lo que avanzaste. Selecciona texto y usa la barra de formato.",
            border=ft.InputBorder.NONE,
            content_padding=ft.Padding.symmetric(horizontal=12, vertical=10),
            text_size=13,
            on_selection_change=on_sel,
            on_focus=lambda _e: editor_state.__setitem__("focused", True),
            on_blur=lambda _e: editor_state.__setitem__("focused", False),
        )

        def envolver(abre: str, cierra: str):
            def _(_e):
                text = tf_realizado.value or ""
                a = max(0, min(sel_editor["start"], len(text)))
                b = max(0, min(sel_editor["end"], len(text)))
                if a > b:
                    a, b = b, a
                medio = text[a:b] if a != b else ""
                tf_realizado.value = text[:a] + abre + medio + cierra + text[b:]
                self.page.update()

            return _

        def btn_fmt(icon, tip: str, abre: str, cierra: str) -> ft.Control:
            return ft.IconButton(
                icon=icon,
                tooltip=tip,
                icon_size=16,
                icon_color=C["text"],
                style=ft.ButtonStyle(
                    padding=4,
                    shape=ft.RoundedRectangleBorder(radius=6),
                ),
                on_click=envolver(abre, cierra),
            )

        editor = ft.Container(
            content=ft.Column(
                [
                    ft.Container(
                        content=ft.Row(
                            [
                                btn_fmt(ft.Icons.FORMAT_BOLD, "Negrita", "<strong>", "</strong>"),
                                btn_fmt(ft.Icons.FORMAT_ITALIC, "Cursiva", "<em>", "</em>"),
                                btn_fmt(ft.Icons.FORMAT_UNDERLINED, "Subrayado", "<u>", "</u>"),
                                btn_fmt(ft.Icons.FORMAT_LIST_BULLETED, "Lista", "<ul><li>", "</li></ul>"),
                                ft.IconButton(
                                    icon=ft.Icons.CONTENT_PASTE,
                                    tooltip="Pegar imagen o documento",
                                    icon_size=16,
                                    icon_color=C["text"],
                                    on_click=pegar_portapapeles,
                                ),
                            ],
                            spacing=0,
                        ),
                        bgcolor=C["muted_bg"],
                        border=ft.Border.only(bottom=ft.BorderSide(1, C["border"])),
                        padding=ft.Padding.symmetric(horizontal=4, vertical=0),
                    ),
                    tf_realizado,
                ],
                spacing=0,
                tight=True,
            ),
            border=ft.Border.all(1, C["border"]),
            border_radius=10,
            clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
            bgcolor=C["card"],
        )
        lbl_avance_err = ft.Text("", size=12, color=C["danger_fg"], visible=False)
        lbl_files = ft.Text("Ningún archivo seleccionado", size=11, color=C["text_muted"])
        btn_pick = ft.OutlinedButton(
            "Adjuntar evidencias",
            icon=ft.Icons.ATTACH_FILE,
            style=ft.ButtonStyle(
                color=C["text"],
                side=ft.BorderSide(1, C["border"]),
                shape=ft.RoundedRectangleBorder(radius=8),
            ),
        )
        btn_guardar = ft.FilledButton(
            "Registrar avance",
            icon=ft.Icons.TRENDING_UP,
            style=ft.ButtonStyle(
                bgcolor="#059669",
                color="#ffffff",
                shape=ft.RoundedRectangleBorder(radius=8),
            ),
        )
        btn_en_proceso = ft.OutlinedButton(
            "En proceso",
            icon=ft.Icons.PLAY_ARROW,
            visible=puede_estado and estado != "En Proceso" and estado != "Finalizada",
            style=ft.ButtonStyle(
                color=C["info_fg"],
                side=ft.BorderSide(1, C["border"]),
                shape=ft.RoundedRectangleBorder(radius=8),
            ),
        )
        btn_resuelto = ft.FilledButton(
            "Marcar resuelto",
            icon=ft.Icons.CHECK,
            visible=False,
            style=ft.ButtonStyle(
                bgcolor="#059669",
                color="#ffffff",
                shape=ft.RoundedRectangleBorder(radius=8),
            ),
        )
        btn_solo_ev = ft.OutlinedButton(
            "Subir evidencias",
            icon=ft.Icons.CLOUD_UPLOAD,
            visible=bool(trabajo.get("puede_subir_evidencia")),
            style=ft.ButtonStyle(
                color=C["text"],
                side=ft.BorderSide(1, C["border"]),
                shape=ft.RoundedRectangleBorder(radius=8),
            ),
        )

        self._pending_files = []
        self._pending_uploaded_rutas = []

        apoyo_dd = None
        tf_standby = None
        if tipo == "tarea":
            opciones_apoyo = []
            for persona in (self.equipo or self.asignables or []):
                pc = persona.get("Per_Cod")
                if pc and str(pc) != str((self.dev_data or {}).get("Per_Cod") or ""):
                    opciones_apoyo.append(ft.DropdownOption(key=str(pc), text=persona.get("Nombre") or "Sin nombre"))
            if opciones_apoyo:
                apoyo_dd = ft.Dropdown(
                    label="¿Quién ayudó? (opcional)",
                    value="",
                    options=[ft.DropdownOption(key="", text="Ninguno")] + opciones_apoyo,
                )
            tf_standby = ft.TextField(
                label="¿La tarea quedó en standby? (motivo, opcional)",
                hint_text="Ej.: falta la validación del cliente para continuar.",
                multiline=True,
                min_lines=2,
                max_lines=3,
            )

        def refresh_files_label():
            if self._pending_files or self._pasted_rutas:
                names = [Path(p).name for p in self._pending_files]
                lbl_files.value = f"{len(names) + len(self._pasted_rutas)} archivo(s) adjunto(s)"
                if names:
                    lbl_files.value += ": " + ", ".join(names[:3])
                if len(names) > 3:
                    lbl_files.value += "..."
            else:
                lbl_files.value = "Ningún archivo seleccionado"
            self.page.update()

        dlg_ref: dict = {}

        async def _ocultar_dialogo():
            dlg = dlg_ref.get("dlg")
            if dlg is None or not dlg.open:
                return
            self.page.pop_dialog()
            for _ in range(50):
                if dlg not in self.page._dialogs.controls:
                    return
                await asyncio.sleep(0.05)

        def _mostrar_dialogo():
            dlg = dlg_ref.get("dlg")
            if dlg is None:
                return
            if dlg in self.page._dialogs.controls:
                if not dlg.open:
                    dlg.open = True
                    self.page.update()
                return
            self.page.show_dialog(dlg)

        async def pick_files(_e=None):
            reabrir = bool(dlg_ref.get("dlg") and dlg_ref["dlg"].open)
            btn_pick.disabled = True
            self.page.update()
            try:
                # El dialogo modal tapa el selector nativo de Windows.
                if reabrir:
                    await _ocultar_dialogo()
                try:
                    files = await self.file_picker.pick_files(
                        dialog_title="Evidencias",
                        allow_multiple=True,
                        file_type=ft.FilePickerFileType.ANY,
                    )
                except TypeError:
                    files = []
                paths = []
                rejected = []
                for f in files or []:
                    pth = getattr(f, "path", None)
                    if not pth:
                        continue
                    ext = Path(pth).suffix.lower().lstrip(".")
                    if ext not in EVIDENCIA_EXTS or Path(pth).stat().st_size > 12 * 1024 * 1024:
                        rejected.append(Path(pth).name)
                        continue
                    paths.append(pth)
                if len(paths) + len(self._pasted_rutas) > 10:
                    lbl_avance_err.value = "Máximo 10 archivos por avance."
                    lbl_avance_err.visible = True
                    paths = []
                self._pending_files = paths
                refresh_files_label()
                if rejected and not paths:
                    lbl_avance_err.value = (
                        "Ese tipo de archivo no se puede adjuntar. "
                        "Usa imagen, PDF, Word, Excel o texto."
                    )
                    lbl_avance_err.visible = True
                elif rejected:
                    lbl_avance_err.value = (
                        "Se omitieron archivos no permitidos: " + ", ".join(rejected[:3])
                    )
                    lbl_avance_err.visible = True
                else:
                    lbl_avance_err.visible = False
                self.page.update()
            except Exception as err:
                print("pick_files:", err)
                lbl_avance_err.value = "No se pudo abrir el selector de archivos."
                lbl_avance_err.visible = True
                self.page.update()
            finally:
                btn_pick.disabled = False
                if reabrir:
                    _mostrar_dialogo()
                self.page.update()

        btn_pick.on_click = pick_files

        checks_ase: list[tuple] = []
        btn_asignar = None
        lista_equipo = None
        # El desarrollador solo puede asignarse un ticket libre a si mismo.
        solo_yo = not self._es_mesa()
        texto_asignar = ("Asignarme el ticket" if solo_yo
                         else "Asignar tarea" if tipo == "tarea" else "Asignar ticket")
        if puede_asignar:
            opciones = payload.get("asignables") or self.asignables or []
            filas = []
            for persona in opciones:
                if tipo == "tarea":
                    if not persona.get("Per_Cod"):
                        continue
                elif not persona.get("Usu_Cod"):
                    continue
                cb = ft.Checkbox(
                    label=(persona.get("Nombre") or "Sin nombre")[:80],
                    value=solo_yo,
                    disabled=solo_yo,
                )
                checks_ase.append((cb, persona))
                filas.append(cb)
            lista_equipo = (
                ft.Column(
                    filas,
                    spacing=2,
                    scroll=ft.ScrollMode.AUTO,
                    height=min(220, 36 * max(1, len(filas))),
                )
                if filas
                else ft.Text(
                    "No hay desarrolladores en el equipo.", size=12, color=C["text_muted"]
                )
            )
            btn_asignar = ft.FilledButton(
                texto_asignar,
                icon=ft.Icons.PERSON_ADD_ALT,
                style=ft.ButtonStyle(
                    bgcolor=C["primary"],
                    color="#ffffff",
                    shape=ft.RoundedRectangleBorder(radius=8),
                ),
            )

        fila_adjuntar = ft.Row(
            [btn_pick, lbl_files],
            spacing=10,
            wrap=True,
            vertical_alignment=ft.CrossAxisAlignment.CENTER,
        )

        if puede_avance:
            avance_controls = [
                section_label("Registrar avance"),
                barra_avance,
                editor,
            ]
            if tipo == "tarea" and apoyo_dd is not None:
                avance_controls.append(apoyo_dd)
            if tipo == "tarea" and tf_standby is not None:
                avance_controls.append(tf_standby)
                avance_controls.append(
                    ft.Text(
                        "Si escribes un motivo, la tarea pasa a Standby y queda sin fecha de fin. "
                        "Un avance posterior la reanuda.",
                        size=11,
                        color=C["text_muted"],
                    )
                )
            avance_controls.extend([
                fila_adjuntar,
                lbl_avance_err,
                ft.Row([btn_guardar], alignment=ft.MainAxisAlignment.END),
            ])
            body_cols.append(
                ft.Container(
                    content=ft.Column(
                        avance_controls,
                        spacing=8,
                        tight=True,
                        horizontal_alignment=ft.CrossAxisAlignment.STRETCH,
                    ),
                    bgcolor=C["card"],
                    border=ft.Border.all(1, C["border"]),
                    border_radius=12,
                    padding=14,
                )
            )
        elif puede_asignar and btn_asignar is not None and lista_equipo is not None:
            body_cols.append(
                info_card(
                    section_label("Asignar"),
                    ft.Text(
                        "Como desarrollador solo puedes asignarte el ticket a ti mismo."
                        if solo_yo else "Puedes marcar varias personas del equipo.",
                        size=12,
                        color=C["text_muted"],
                    ),
                    lista_equipo,
                    lbl_avance_err,
                    ft.Row([btn_asignar], alignment=ft.MainAxisAlignment.END),
                )
            )
        elif trabajo.get("puede_subir_evidencia"):
            body_cols.append(
                info_card(
                    section_label("Adjuntar"),
                    fila_adjuntar,
                    lbl_avance_err,
                )
            )

        body_cols.insert(0, header)

        alto = 560
        try:
            alto = max(420, min(640, int(self.page.window.height or 820) - 200))
        except Exception:
            pass

        content = ft.Column(
            body_cols,
            spacing=14,
            scroll=ft.ScrollMode.AUTO,
            width=dialog_content_width(self.page.window.width, 620),
            height=alto,
        )

        prev_keys = self.page.on_keyboard_event

        def on_key(e):
            key = str(getattr(e, "key", "") or "").lower()
            if editor_state["focused"] and bool(getattr(e, "ctrl", False)) and key in ("v", "keyv"):
                pegar_portapapeles()
            if prev_keys:
                prev_keys(e)

        self.page.on_keyboard_event = on_key

        def close_dlg(_e=None):
            if editor_state["uploading"]:
                return
            editor_state["closed"] = True
            self._pending_files = []
            self._pending_uploaded_rutas = []
            self._pasted_rutas = []
            self.page.on_keyboard_event = prev_keys
            self.page.pop_dialog()

        close_btn.on_click = close_dlg

        def do_save(_e):
            if editor_state["uploading"]:
                return
            pct = pct_actual_slider()
            realizado = (tf_realizado.value or "").strip()
            if not plain_text(realizado):
                lbl_avance_err.value = "Describe lo que avanzaste."
                lbl_avance_err.visible = True
                self.page.update()
                return
            if tipo == "tarea" and apoyo_dd is not None:
                try:
                    apoyo_dd.value = apoyo_dd.value or ""
                except Exception:
                    pass
            btn_guardar.disabled = True
            btn_guardar.text = "Guardando..."
            lbl_avance_err.visible = False
            self.page.update()
            files = list(self._pending_files)
            def on_fail():
                btn_guardar.disabled = False
                btn_guardar.text = "Registrar avance"
                btn_pick.disabled = bool(self._pending_uploaded_rutas)
                self.page.update()
            self.page.run_thread(
                lambda: self._registrar_avance(
                    cod, pct, realizado, files, close_dlg, tipo, db_origen, on_fail,
                    apoyo_per_cod=(apoyo_dd.value or "") if tipo == "tarea" and apoyo_dd is not None else "",
                    standby=(tf_standby.value or "").strip() if tipo == "tarea" and tf_standby is not None else "",
                )
            )

        def do_ticket_estado(nuevo: str):
            btn_en_proceso.disabled = True
            btn_resuelto.disabled = True
            lbl_avance_err.visible = False
            self.page.update()
            files = list(self._pending_files)
            self.page.run_thread(lambda: self._actualizar_ticket(cod, nuevo, files, close_dlg, db_origen))

        async def do_solo_evidencias(_e):
            if not self._pending_files:
                await pick_files()
            if not self._pending_files:
                if not lbl_avance_err.visible:
                    lbl_avance_err.value = "Selecciona al menos un archivo."
                    lbl_avance_err.visible = True
                    self.page.update()
                return
            btn_solo_ev.disabled = True
            self.page.update()
            files = list(self._pending_files)
            self.page.run_thread(lambda: self._solo_subir_evidencias(
                cod, tipo, files, close_dlg, db_origen,
                vincular_descripcion=bool(trabajo.get("es_creador")) and not puede_avance,
            ))

        btn_guardar.on_click = do_save
        btn_en_proceso.on_click = lambda _e: do_ticket_estado("En Proceso")
        btn_resuelto.on_click = lambda _e: do_ticket_estado("Resuelto")
        btn_solo_ev.on_click = do_solo_evidencias

        def do_asignar(_e):
            if btn_asignar is None:
                return
            personas = [persona for cb, persona in checks_ase if cb.value]
            if not personas:
                lbl_avance_err.value = "Elige al menos una persona."
                lbl_avance_err.visible = True
                self.page.update()
                return
            btn_asignar.disabled = True
            btn_asignar.text = "Asignando..."
            lbl_avance_err.visible = False
            self.page.update()
            self.page.run_thread(
                lambda: self._asignar_personas(
                    tipo, cod, personas, close_dlg, btn_asignar, db_origen, texto_asignar
                )
            )

        if btn_asignar is not None:
            btn_asignar.on_click = do_asignar

        footer = [
            ft.TextButton(
                "Cerrar",
                on_click=close_dlg,
                style=ft.ButtonStyle(color=C["text_muted"]),
            ),
        ]
        if tipo == "ticket" and (puede_asignar or puede_estado):
            btn_trabajar = ft.FilledButton(
                "Estoy trabajando en este",
                icon=ft.Icons.PLAY_ARROW,
                style=ft.ButtonStyle(
                    bgcolor=C["primary"],
                    color="#ffffff",
                    shape=ft.RoundedRectangleBorder(radius=8),
                ),
            )

            def do_trabajar(_e, tomar=puede_asignar):
                btn_trabajar.disabled = True
                btn_trabajar.text = "Marcando..."
                self.page.update()
                self.page.run_thread(
                    lambda: self._marcar_trabajando(cod, db_origen, tomar, close_dlg, btn_trabajar)
                )

            btn_trabajar.on_click = do_trabajar
            footer.append(btn_trabajar)
        if puede_estado:
            footer.append(btn_en_proceso)
        if trabajo.get("puede_subir_evidencia") and not puede_avance:
            footer.append(btn_solo_ev)

        dlg = ft.AlertDialog(
            modal=True,
            bgcolor=C["card"],
            shape=ft.RoundedRectangleBorder(radius=12),
            title=None,
            content=content,
            actions=footer,
            actions_alignment=ft.MainAxisAlignment.END,
            action_button_padding=8,
        )
        dlg_ref["dlg"] = dlg
        self.page.show_dialog(dlg)

    def _upload_evidencias(
        self, cod: int, tipo: str, file_paths: list[str], db: str = "", vincular: bool = True,
        vincular_descripcion: bool = False,
    ) -> list[str]:
        if not file_paths:
            return []
        per = int((self.dev_data or {}).get("Per_Cod") or 0)
        data = {
            "accion": "subir_evidencia",
            "Per_Cod": str(per),
            "mac_address": self.mac_address,
            "version_agente": AGENT_VERSION,
        }
        if tipo == "ticket":
            data["Tic_Cod"] = str(cod)
            if db:
                data["Db_Origen"] = db
            if not vincular:
                data["vincular"] = "0"
        else:
            data["Tar_Cod"] = str(cod)
            if vincular_descripcion:
                data["vincular_descripcion"] = "1"
        files_payload = []
        opened = []
        try:
            for path in file_paths[:10]:
                fh = open(path, "rb")
                opened.append(fh)
                files_payload.append(("files", (Path(path).name, fh)))
            payload = self._api_post(data, timeout=60, files=files_payload)
        finally:
            for fh in opened:
                try:
                    fh.close()
                except Exception:
                    pass
        if payload.get("status") != "ok":
            raise RuntimeError(payload.get("mensaje") or "No se pudieron subir evidencias.")
        return [a.get("ruta") for a in (payload.get("data") or {}).get("adjuntos") or [] if a.get("ruta")]

    def _apply_task_list(self, payload: dict):
        if payload.get("mis_tareas") is not None or payload.get("tareas") is not None:
            self.tasks_list = payload.get("mis_tareas") or payload.get("tareas") or []
            self._refresh_tasks_ui()

    def _asignar_personas(self, tipo: str, cod: int, personas: list, on_ok, btn=None, db: str = "", texto_btn: str = "Asignar"):
        def fallo(msg: str):
            if btn is not None:
                btn.disabled = False
                btn.text = texto_btn
            self._show_info("Asignar", msg)

        try:
            per = int((self.dev_data or {}).get("Per_Cod") or 0)
            if tipo == "ticket":
                asignados = [
                    {
                        "Usu_Cod": int(p.get("Usu_Cod") or 0),
                        "Per_Cod": int(p.get("Per_Cod") or 0),
                    }
                    for p in personas
                    if int(p.get("Usu_Cod") or 0) > 0
                ]
                if not asignados:
                    fallo("Elige una persona con usuario EXA.")
                    return
                primero = asignados[0]
                data = self._api_post(
                    {
                        "accion": "asignar_ticket",
                        "Per_Cod": str(per),
                        "Tic_Cod": str(cod),
                        "Db_Origen": db,
                        "Usu_Cod": str(primero["Usu_Cod"]),
                        "Usu_Cods": ",".join(str(a["Usu_Cod"]) for a in asignados),
                        "asignados": json.dumps(asignados, separators=(",", ":")),
                        "mac_address": self.mac_address,
                        "version_agente": AGENT_VERSION,
                    }
                )
                titulo = "Ticket asignado"
            else:
                per_cods = [int(p.get("Per_Cod") or 0) for p in personas if int(p.get("Per_Cod") or 0) > 0]
                if not per_cods:
                    fallo("Elige al menos una persona del equipo.")
                    return
                data = self._api_post(
                    {
                        "accion": "asignar_tarea",
                        "Per_Cod": str(per),
                        "Tar_Cod": str(cod),
                        "Per_Cods": ",".join(str(n) for n in per_cods),
                        "mac_address": self.mac_address,
                        "version_agente": AGENT_VERSION,
                    }
                )
                titulo = "Tarea asignada"
            if data.get("status") != "ok":
                fallo(data.get("mensaje") or "No se pudo asignar.")
                return
            payload = data.get("data") or {}
            if payload.get("asignables") is not None:
                self.asignables = payload.get("asignables") or []
            self._apply_task_list(payload)
            try:
                on_ok()
            except Exception:
                pass
            nombre = payload.get("Asignado_Nombre") or "el equipo"
            self._show_info(titulo, f"#{cod} → {nombre}.")
            self._set_status(f"Asignado #{cod}", ok=True)
        except Exception as e:
            fallo(str(e))

    def _asignar_ticket(self, tic_cod: int, usu_cod: int, on_ok, btn=None, db: str = ""):
        def fallo(msg: str):
            if btn is not None:
                btn.disabled = False
                btn.text = "Asignar ticket"
            self._show_info("Asignar", msg)

        try:
            per = int((self.dev_data or {}).get("Per_Cod") or 0)
            data = self._api_post(
                {
                    "accion": "asignar_ticket",
                    "Per_Cod": str(per),
                    "Tic_Cod": str(tic_cod),
                    "Usu_Cod": str(usu_cod),
                    "Db_Origen": db,
                    "mac_address": self.mac_address,
                    "version_agente": AGENT_VERSION,
                }
            )
            if data.get("status") != "ok":
                fallo(data.get("mensaje") or "No se pudo asignar.")
                return
            payload = data.get("data") or {}
            if payload.get("asignables") is not None:
                self.asignables = payload.get("asignables") or []
            self._apply_task_list(payload)
            try:
                on_ok()
            except Exception:
                pass
            nombre = payload.get("Asignado_Nombre") or "el desarrollador"
            self._show_info("Ticket asignado", f"Ticket #{tic_cod} → {nombre}.")
            self._set_status(f"Asignado #{tic_cod}", ok=True)
        except Exception as e:
            fallo(str(e))

    def _marcar_trabajando(self, tic_cod: int, db: str, tomar: bool, on_ok, btn=None):
        self._activate_task(tic_cod, "ticket", db)

        def fallo(msg: str):
            if btn is not None:
                btn.disabled = False
                btn.text = "Estoy trabajando en este"
            self._show_info("Ticket", msg)

        try:
            if tomar:
                usu = int((self.dev_data or {}).get("Usu_Cod") or 0)
                if usu <= 0:
                    fallo("Tu usuario EXA no está vinculado. No se puede tomar el ticket.")
                    return
                data = self._api_post(
                    {
                        "accion": "asignar_ticket",
                        "Per_Cod": str(int((self.dev_data or {}).get("Per_Cod") or 0)),
                        "Tic_Cod": str(tic_cod),
                        "Usu_Cod": str(usu),
                        "Db_Origen": db,
                        "mac_address": self.mac_address,
                        "version_agente": AGENT_VERSION,
                    }
                )
                if data.get("status") != "ok":
                    fallo(data.get("mensaje") or "No se pudo tomar el ticket.")
                    return
                self._apply_task_list(data.get("data") or {})
            per = int((self.dev_data or {}).get("Per_Cod") or 0)
            data = self._api_post(
                {
                    "accion": "cambiar_estado_ticket",
                    "Per_Cod": str(per),
                    "Tic_Cod": str(tic_cod),
                    "Db_Origen": db,
                    "estado": "En Proceso",
                    "mac_address": self.mac_address,
                    "version_agente": AGENT_VERSION,
                }
            )
            if data.get("status") != "ok":
                fallo(data.get("mensaje") or "No se pudo marcar el ticket.")
                return
            self._apply_task_list(data.get("data") or {})
            try:
                on_ok()
            except Exception:
                pass
            self._show_info(
                "En proceso",
                f"Ticket #{tic_cod} quedó marcado. El seguimiento lo va a asociar a ese ticket.",
            )
            self._set_status(f"Trabajando en #{tic_cod}", ok=True)
        except Exception as e:
            fallo(str(e))

    def _registrar_avance(
        self,
        tar_cod: int,
        porcentaje: int,
        realizado: str,
        file_paths: list[str],
        on_ok,
        tipo: str = "tarea",
        db: str = "",
        on_fail=None,
        apoyo_per_cod: str = "",
        standby: str = "",
    ):
        try:
            es_ticket = tipo == "ticket"
            if file_paths and not self._pending_uploaded_rutas:
                self._pending_uploaded_rutas = self._upload_evidencias(
                    tar_cod, tipo, file_paths, db, vincular=not es_ticket
                )
            rutas = list(self._pending_uploaded_rutas)
            for ruta in list(getattr(self, "_pasted_rutas", []) or []):
                if ruta and ruta not in rutas:
                    rutas.append(ruta)
            per = int((self.dev_data or {}).get("Per_Cod") or 0)
            body = {
                "accion": "registrar_avance_ticket" if es_ticket else "registrar_avance",
                "Per_Cod": str(per),
                "porcentaje": str(max(0, min(100, porcentaje))),
                "realizado": realizado,
                "adjuntos": json.dumps(rutas),
                "mac_address": self.mac_address,
                "version_agente": AGENT_VERSION,
            }
            if es_ticket:
                body["Tic_Cod"] = str(tar_cod)
                if db:
                    body["Db_Origen"] = db
            else:
                body["Tar_Cod"] = str(tar_cod)
                if apoyo_per_cod and str(apoyo_per_cod).strip():
                    body["apoyoPerCod"] = str(apoyo_per_cod).strip()
                if standby and str(standby).strip():
                    body["standby"] = str(standby).strip()
            data = self._api_post(body)
            if data.get("status") != "ok":
                self._show_info("Avance", data.get("mensaje") or "No se pudo registrar.")
                if on_fail:
                    on_fail()
                return
            self._pasted_rutas = []
            self._pending_uploaded_rutas = []
            payload = data.get("data") or {}
            self._apply_task_list(payload)
            if payload.get("mis_tareas") is None and payload.get("tareas") is None:
                try:
                    refreshed = self._api_post({
                        "accion": "check_status",
                        "Per_Cod": str(per),
                        "mac_address": self.mac_address,
                        "version_agente": AGENT_VERSION,
                    })
                    if refreshed.get("status") == "ok":
                        self._apply_task_list(refreshed.get("data") or {})
                except Exception:
                    pass  # El avance ya se guardo; la proxima sincronizacion refrescara la bandeja.
            try:
                on_ok()
            except Exception:
                pass
            self._show_info("Avance", f"Registrado al {payload.get('porcentaje', porcentaje)}%.")
            self._set_status(f"Avance #{tar_cod}", ok=True)
        except Exception as e:
            self._show_info("Avance", str(e))
            if on_fail:
                on_fail()

    def _solo_subir_evidencias(
        self, cod: int, tipo: str, file_paths: list[str], on_ok, db: str = "",
        vincular_descripcion: bool = False,
    ):
        try:
            rutas = self._upload_evidencias(
                cod, tipo, file_paths, db, vincular_descripcion=vincular_descripcion
            )
            try:
                on_ok()
            except Exception:
                pass
            self._show_info("Evidencias", f"Se subieron {len(rutas)} archivo(s).")
            self._set_status(f"Evidencias #{cod}", ok=True)
            self.page.run_thread(lambda: self._load_detalle(cod, tipo, db))
        except Exception as e:
            self._show_info("Evidencias", str(e))

    def _actualizar_ticket(self, tic_cod: int, estado: str, file_paths: list[str], on_ok, db: str = ""):
        try:
            if file_paths:
                self._upload_evidencias(tic_cod, "ticket", file_paths, db)
            per = int((self.dev_data or {}).get("Per_Cod") or 0)
            data = self._api_post(
                {
                    "accion": "cambiar_estado_ticket",
                    "Per_Cod": str(per),
                    "Tic_Cod": str(tic_cod),
                    "Db_Origen": db,
                    "estado": estado,
                    "mac_address": self.mac_address,
                    "version_agente": AGENT_VERSION,
                }
            )
            if data.get("status") != "ok":
                self._show_info("Ticket", data.get("mensaje") or "No se pudo actualizar.")
                return
            payload = data.get("data") or {}
            self._apply_task_list(payload)
            try:
                on_ok()
            except Exception:
                pass
            self._show_info("Ticket", f"Ticket #{tic_cod} → {payload.get('estado') or estado}.")
            self._set_status(f"Ticket #{tic_cod}", ok=True)
        except Exception as e:
            self._show_info("Ticket", str(e))

    def _refresh_tasks_ui(self):
        activos = trabajos_activos(self.tasks_list, es_mesa=self._es_mesa())
        self._activables = {self._clave_item(t) for t in activos}
        tareas_activas = [t for t in activos if not es_ticket(t)]
        tickets_activos = [t for t in activos if es_ticket(t)]
        self.dd_active_task.options = [ft.DropdownOption(key="", text="Ninguna tarea")] + [
            ft.DropdownOption(
                key=str(t.get("Tar_Cod")),
                text=(t.get("label") or t.get("Tar_Titulo") or f"#{t.get('Tar_Cod')}")[:100],
            ) for t in tareas_activas
        ]
        self.dd_active_ticket.options = [ft.DropdownOption(key="", text="Ningún ticket")] + [
            ft.DropdownOption(
                key=f"{t.get('Db_Origen') or ''}:{t.get('Tic_Cod') or t.get('Tar_Cod')}",
                text=(t.get("label") or t.get("Tar_Titulo") or f"#{t.get('Tic_Cod')}")[:100],
            ) for t in tickets_activos
        ]
        task_keys = {str(t.get("Tar_Cod")) for t in tareas_activas}
        ticket_keys = {f"{t.get('Db_Origen') or ''}:{t.get('Tic_Cod') or t.get('Tar_Cod')}" for t in tickets_activos}
        if str(self.selected_tar_cod) not in task_keys:
            self.selected_tar_cod = 0
        if f"{self.selected_tic_db}:{self.selected_tic_cod}" not in ticket_keys:
            self.selected_tic_cod = 0
            self.selected_tic_db = ""
        self.dd_active_task.value = str(self.selected_tar_cod) if self.selected_tar_cod else ""
        self.dd_active_ticket.value = (
            f"{self.selected_tic_db}:{self.selected_tic_cod}" if self.selected_tic_cod else ""
        )

        self._render_tabs()
        tab = self.tab_actual
        mesa = self._es_mesa()
        self.sub_box.visible = tab in ("mias", "tickets", "inc")
        if tab == "mias":
            self.seg_sub.segments = [
                ft.Segment(value="asig", label=ft.Text("Asignadas a mí"), icon=ft.Icon(ft.Icons.ASSIGNMENT_IND)),
                ft.Segment(value="creadas", label=ft.Text("Creadas por mí"), icon=ft.Icon(ft.Icons.EDIT_NOTE)),
            ]
            self.seg_sub.selected = [self.sub_mias]
        elif tab == "tickets":
            sub = self._ticket_sub()
            n = {k: len(self._tab_items("tickets", k)) for k in ("mios", "asig", "libres")}
            self.seg_sub.segments = ([
                ft.Segment(value="mios", label=ft.Text(f"Mis tickets ({n['mios']})"),
                           icon=ft.Icon(ft.Icons.PERSON_OUTLINE)),
            ] if mesa else []) + [
                ft.Segment(value="asig", label=ft.Text(f"{'Del equipo' if mesa else 'Asignados'} ({n['asig']})"),
                           icon=ft.Icon(ft.Icons.GROUPS_OUTLINED if mesa else ft.Icons.ASSIGNMENT_IND)),
                ft.Segment(value="libres", label=ft.Text(f"Sin asignar ({n['libres']})"),
                           icon=ft.Icon(ft.Icons.INBOX_OUTLINED)),
            ]
            self.seg_sub.selected = [sub]
        elif tab == "inc":
            self.seg_sub.segments = [
                ft.Segment(value=k, label=ft.Text(
                    f"{nombre} ({sum(1 for i in self.incidencias or [] if i.get('situacion') == k)})"))
                for k, nombre in SITUACIONES
            ]
            self.seg_sub.selected = [self.inc_situacion]
        self.seg_vista.selected = [self.vista_equipo]
        self.filtros_row.visible = tab != "inicio"
        self.buscar_box.visible = tab != "cap"
        self.estado_filtro_box.visible = tab in ("mias", "equipo", "tickets")
        self.inc_nivel_box.visible = tab == "inc"
        self.inc_proyecto_box.visible = tab == "inc"
        self.plazo_filtro_box.visible = tab in ("mias", "equipo")
        self.origen_filtro_box.visible = tab == "tickets"
        self.vista_box.visible = tab == "equipo"
        self.selector_row.visible = tab != "cap"
        self.cap_proyecto_box.visible = tab == "cap"
        self.cap_responsable_box.visible = tab == "cap" and mesa
        self.btn_new_task.visible = bool(self.permisos_tarea.get("crear")) and tab not in ("cap", "inc")
        self.btn_new_training.visible = self.puede_crear_capacitacion and tab == "cap"
        self.tf_buscar.hint_text = {"tickets": "Buscar ticket o cliente…", "inc": "Buscar incidencia…"}.get(tab, "Buscar tarea…")
        self.dd_plazo.value = self.plazo_filtro
        self.dd_origen.value = self.origen_filtro

        if tab in self.PANEL_SEGUNDOS:
            # El heartbeat pasa por aquí cada 10 s: solo se repinta si algo cambió.
            clave = (tab, id(self.contenido), self._panel_en[tab], self.panel_error[tab], self.inc_situacion,
                     self.inc_nivel, self.inc_proyecto, self.busqueda, frozenset(self.grupos_cerrados))
            if clave != self._panel_pintado:
                if tab == "inicio":
                    self.kpi_row.controls = self._kpis_inicio()
                    self.contenido.controls = self._vista_inicio()
                else:
                    self._render_incidencias()
                self._panel_pintado = clave
            self.page.update()
            return
        self._panel_pintado = None

        if tab == "cap":
            self._actualizar_filtros_cap()
            caps = self._caps_filtradas()
            self.kpi_row.controls = self._kpis_capacitaciones(caps)
            self.contenido.controls = self._vista_capacitaciones(caps)
            self.page.update()
            return

        base = self._tab_items()
        estados = sorted({str(t.get("Tar_Estado") or "").strip() for t in base if t.get("Tar_Estado")})
        self.dd_estado.options = [ft.DropdownOption(key="todos", text="Todos los estados")] + [
            ft.DropdownOption(key=e, text=estado_etiqueta(e)) for e in estados
        ]
        if self.estado_filtro not in estados:
            self.estado_filtro = "todos"
        self.dd_estado.value = self.estado_filtro
        items = self._filtered_items()
        abiertas = [t for t in items if columna_kanban(t) != "Finalizada"]
        para_hoy = sum(1 for t in abiertas if not es_ticket(t) and plazo_de(t) == "Diaria")
        en_proceso = sum(1 for t in items if columna_kanban(t) == "En Proceso")

        if tab == "tickets":
            libres = len(self._tab_items("tickets", "libres"))
            self.kpi_row.controls = [
                self._metric_card(len(items), {"libres": "Sin asignar", "mios": "Mis tickets"}.get(
                    self.sub_tickets, "Del equipo" if mesa else "Asignados")),
                self._metric_card(en_proceso, "En proceso"),
                self._metric_card(libres, "Sin asignar en total", accent=True),
                self._metric_card(sum(1 for t in items if t.get("Tar_Cod_Vinculado")), "Con tarea vinculada"),
            ]
            grupos = agrupar_por_origen(items)
            self.contenido.controls = [
                self._grupo(f"tickets:{self.sub_tickets}:{origen}", self._encabezado_simple(origen, len(its)),
                            its, tickets=True, con_responsable=mesa and self.sub_tickets == "asig")
                for origen, its in grupos
            ] or [self._vacio("No hay tickets sin asignar." if self.sub_tickets == "libres"
                              else "No hay tickets en este filtro.")]
        elif tab == "equipo":
            self.kpi_row.controls = [
                self._metric_card(sum(1 for t in items if t.get("por_asignar")), "Sin asignar", accent=True),
                self._metric_card(en_proceso, "En proceso"),
                self._metric_card(para_hoy, "Para hoy"),
                self._metric_card(f"{avance_medio(abiertas)}%", "Avance medio"),
            ]
            if not items:
                self.contenido.controls = [self._vacio("No hay tareas del equipo en este filtro.")]
            elif self.vista_equipo == "kanban":
                self.contenido.controls = [self._kanban(items)]
            elif self.vista_equipo == "lista":
                self.contenido.controls = [ft.Container(
                    content=ft.Column([self._cabecera_lista(), *self._filas(items, con_responsable=True)],
                                      spacing=0, tight=True),
                    bgcolor=C["card"], border=ft.Border.all(1, C["border"]), border_radius=12,
                    clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
                )]
            else:
                self.contenido.controls = [
                    self._grupo(f"equipo:{nombre}", self._encabezado_responsable(nombre, its), its)
                    for nombre, its in agrupar_por_responsable(items)
                ]
        else:
            self.kpi_row.controls = [
                self._metric_card(len(items), "Creadas por mí" if self.sub_mias == "creadas" else "Asignadas"),
                self._metric_card(en_proceso, "En proceso"),
                self._metric_card(para_hoy, "Para hoy", accent=True),
                self._metric_card(f"{avance_medio(abiertas)}%", "Avance medio"),
            ]
            self.contenido.controls = [
                self._grupo(f"mias:{self.sub_mias}:{nombre}", self._encabezado_simple(nombre, len(its)), its)
                for nombre, its in agrupar_por_plazo(items)
            ] or [self._vacio("No has creado tareas en este filtro." if self.sub_mias == "creadas"
                              else "No tienes tareas en este filtro.")]
        self.page.update()

    # --- Inicio e Incidencias: se piden al abrir la pestaña, no en cada heartbeat ---
    MAX_INCIDENCIAS = 40
    PANEL_SEGUNDOS = {"inicio": 300, "inc": 180}

    def _panel_reiniciar(self):
        self.inicio: dict | None = None
        self.incidencias: list | None = None
        self.inc_total = 0
        self._panel_pintado: tuple | None = None
        self.panel_error = {"inicio": "", "inc": ""}
        self._panel_en = {"inicio": 0.0, "inc": 0.0}
        self._panel_cargando: set[str] = set()

    def _cargar_panel(self, tab: str | None = None, forzar: bool = False):
        tab = tab or self.tab_actual
        if tab not in self.PANEL_SEGUNDOS or tab in self._panel_cargando or not self.is_authenticated:
            return
        if not forzar and time.monotonic() - self._panel_en[tab] < self.PANEL_SEGUNDOS[tab] and self._panel_en[tab]:
            return
        self._panel_cargando.add(tab)
        self.page.run_thread(self._pedir_panel, tab, self._generacion)

    def _pedir_panel(self, tab: str, generacion: int):
        error = ""
        data: dict = {}
        try:
            data = self._api_post({
                "accion": "inicio" if tab == "inicio" else "incidencias",
                "version_agente": AGENT_VERSION,
            }, timeout=60)
            if data.get("status") != "ok":
                error = data.get("mensaje") or "No se pudo cargar."
        except Exception as e:
            print("panel:", tab, e)
            error = "No hay conexión con Gestión."
        if generacion != self._generacion:
            return
        self._panel_cargando.discard(tab)
        self._panel_en[tab] = time.monotonic()
        self.panel_error[tab] = error
        if not error:
            payload = data.get("data") or {}
            if tab == "inicio":
                self.inicio = payload
            else:
                self.incidencias = payload.get("incidencias") or []
                self.inc_total = int(payload.get("total") or 0)
        self._refresh_tasks_ui()

    def _estado_panel(self, tab: str) -> ft.Control:
        if not self.panel_error[tab]:
            return self._vacio("Cargando…")
        return ft.Container(
            content=ft.Column([
                ft.Text(self.panel_error[tab], size=12, color=C["text"]),
                ft.OutlinedButton("Reintentar", icon=ft.Icons.REFRESH,
                                  on_click=lambda _e: self._cargar_panel(tab, forzar=True)),
            ], spacing=10, tight=True, horizontal_alignment=ft.CrossAxisAlignment.CENTER),
            padding=24, alignment=ft.Alignment.CENTER, bgcolor=C["card"],
            border=ft.Border.all(1, C["border"]), border_radius=12,
        )

    def _seccion(self, titulo: str, controles: list, extra: str = "") -> ft.Container:
        return ft.Container(
            content=ft.Column([
                ft.Row([
                    ft.Text(titulo, size=13, weight=ft.FontWeight.BOLD, color=C["text"], expand=True),
                    ft.Text(extra, size=11, color=C["text_muted"]),
                ]),
                *controles,
            ], spacing=8, tight=True),
            bgcolor=C["card"], border=ft.Border.all(1, C["border"]), border_radius=12, padding=12,
        )

    def _kpis_inicio(self) -> list[ft.Control]:
        r = (self.inicio or {}).get("rendimiento")
        if not r:
            return []
        actividad = r.get("actividad_semana")
        return [
            self._metric_card(r["avances"]["semana"], "Avances en 7 días"),
            self._metric_card(r["finalizadas"]["semana"], "Finalizadas en 7 días"),
            self._metric_card(r.get("abiertas", 0), "Tareas abiertas"),
            self._metric_card(r.get("atrasadas", 0), "Atrasadas", accent=bool(r.get("atrasadas"))),
            self._metric_card("—" if actividad is None else f"{actividad}%", "Actividad media"),
        ]

    def _barras_semana(self, r: dict) -> ft.Control:
        dias = r["avances"]["dias"]
        cerradas = {d["fecha"]: d["n"] for d in r["finalizadas"]["dias"]}
        tope = max([1, *(d["n"] for d in dias), *cerradas.values()])
        nombres = ("Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom")

        def barra(n: int, color: str) -> ft.Control:
            return ft.Column([
                ft.Text(str(n) if n else "", size=10, color=C["text_muted"]),
                ft.Container(width=16, height=max(2, round(56 * n / tope)), bgcolor=color if n else C["border"],
                             border_radius=ft.BorderRadius.only(top_left=3, top_right=3)),
            ], spacing=2, tight=True, horizontal_alignment=ft.CrossAxisAlignment.CENTER)

        def dia(d: dict) -> ft.Control:
            f = date.fromisoformat(d["fecha"])
            return ft.Column([
                ft.Container(content=ft.Row([barra(d["n"], C["primary"]), barra(cerradas.get(d["fecha"], 0), C["success_fg"])],
                                            spacing=3, alignment=ft.MainAxisAlignment.CENTER,
                                            vertical_alignment=ft.CrossAxisAlignment.END),
                             height=76, alignment=ft.Alignment.BOTTOM_CENTER),
                ft.Text(f"{nombres[f.weekday()]} {f.day}", size=11, color=C["text_muted"]),
            ], spacing=4, tight=True, expand=True, horizontal_alignment=ft.CrossAxisAlignment.CENTER)

        def leyenda(color: str, nombre: str, datos: dict) -> ft.Control:
            return ft.Row([
                ft.Container(width=10, height=10, bgcolor=color, border_radius=2),
                ft.Text(f"{nombre}: {datos['semana']} · {comparacion(datos['semana'], datos['semana_anterior'])}",
                        size=11, color=C["text_soft"]),
            ], spacing=6, tight=True)

        return ft.Column([
            ft.Row([leyenda(C["primary"], "Avances", r["avances"]),
                    leyenda(C["success_fg"], "Finalizadas", r["finalizadas"])], wrap=True, spacing=18, run_spacing=4),
            ft.Row([dia(d) for d in dias], spacing=4),
        ], spacing=8, tight=True)

    def _linea_inicio(self, icono, color: str, titulo: str, detalle: str, cuando: str, abrir) -> ft.Control:
        return ft.Container(
            content=ft.Row([
                ft.Icon(icono, size=18, color=color),
                ft.Column([
                    ft.Text(titulo, size=12, weight=ft.FontWeight.W_700, color=C["text"],
                            max_lines=1, overflow=ft.TextOverflow.ELLIPSIS),
                    ft.Text(detalle or " ", size=11, color=C["text_muted"], max_lines=2,
                            overflow=ft.TextOverflow.ELLIPSIS),
                ], spacing=2, tight=True, expand=True),
                ft.Text(cuando, size=11, color=C["text_muted"]),
            ], spacing=10, vertical_alignment=ft.CrossAxisAlignment.CENTER),
            padding=ft.Padding.symmetric(horizontal=6, vertical=7),
            border=ft.Border.only(top=ft.BorderSide(1, C["border_soft"])),
            ink=True,
            on_click=lambda _e: abrir(),
        )

    def _vista_inicio(self) -> list[ft.Control]:
        if not self.inicio:
            return [self._estado_panel("inicio")]
        iconos = {
            "atrasada": (ft.Icons.EVENT_BUSY, C["danger_fg"]),
            "vence_hoy": (ft.Icons.TODAY, C["warn_fg"]),
            "asignacion": (ft.Icons.ASSIGNMENT_IND, C["info_fg"]),
            "avance_equipo": (ft.Icons.CHAT_BUBBLE_OUTLINE, C["text_muted"]),
        }
        avisos = []
        for a in self.inicio.get("avisos") or []:
            icono, color = iconos.get(a.get("tipo"), (ft.Icons.NOTIFICATIONS_NONE, C["text_muted"]))
            avisos.append(self._linea_inicio(
                icono, color, f"#{a['cod']} · {a['titulo']}", a.get("detalle") or "", hace(a.get("fecha")),
                lambda c=int(a["cod"]): self._open_item(c, "tarea")))
        acciones = []
        for a in self.inicio.get("recientes") or []:
            ticket = a.get("tipo") == "avance_ticket"
            titulo = a["titulo"] if ticket else f"#{a['cod']} · {a['titulo']}"
            acciones.append(self._linea_inicio(
                ft.Icons.CONFIRMATION_NUMBER_OUTLINED if ticket else ft.Icons.TRENDING_UP, C["text_muted"], titulo,
                f"{a.get('porcentaje') or 0}%" + (f" · {a['detalle']}" if a.get("detalle") else ""), hace(a.get("fecha")),
                lambda c=int(a["cod"]), t="ticket" if ticket else "tarea", d=a.get("db") or "": self._open_item(c, t, d)))
        nada = lambda texto: [ft.Text(texto, size=12, color=C["text_muted"])]
        aviso_error = ([ft.Text(f"{self.panel_error['inicio']} Se muestran los últimos datos.", size=11, color=C["warn_fg"])]
                       if self.panel_error["inicio"] else [])
        return [
            *aviso_error,
            self._seccion("Notificaciones", avisos or nada("Sin novedades: no tienes vencimientos ni asignaciones recientes.")),
            self._seccion("Mi rendimiento", [self._barras_semana(self.inicio["rendimiento"])], "Últimos 7 días"),
            self._seccion("Lo último que hice", acciones or nada("No registraste avances en los últimos 14 días."), "Últimos 14 días"),
        ]

    def _on_inc_nivel_change(self, e: ft.ControlEvent):
        self.inc_nivel = str(e.control.value or "todos")
        self._refresh_tasks_ui()

    def _on_inc_proyecto_change(self, e: ft.ControlEvent):
        self.inc_proyecto = str(e.control.value or "todos")
        self._refresh_tasks_ui()

    @staticmethod
    def _nivel_badge(nivel: str) -> ft.Container:
        bg, fg = {
            "Fatal": (C["danger_bg"], C["danger_fg"]),
            "Error": (C["danger_bg"], C["danger_fg"]),
            "Warning": (C["warn_bg"], C["warn_fg"]),
        }.get(nivel, (C["muted_badge_bg"], C["muted_badge_fg"]))
        return badge(nivel or "—", bg, fg)

    def _render_incidencias(self):
        todas = self.incidencias
        if todas is None:
            self.kpi_row.controls = []
            self.contenido.controls = [self._estado_panel("inc")]
            return
        proyectos = sorted({(str(i.get("Proyecto") or ""), str(i.get("Proyecto_Nombre") or "")) for i in todas if i.get("Proyecto")})
        self.dd_inc_proyecto.options = [ft.DropdownOption(key="todos", text="Todos los proyectos")] + [
            ft.DropdownOption(key=k, text=n) for k, n in proyectos
        ]
        if self.inc_proyecto not in {k for k, _ in proyectos}:
            self.inc_proyecto = "todos"
        self.dd_inc_proyecto.value = self.inc_proyecto
        self.dd_inc_nivel.value = self.inc_nivel
        items = filtrar_incidencias(todas, situacion=self.inc_situacion, nivel=self.inc_nivel,
                                    proyecto=self.inc_proyecto, texto=self.busqueda)
        libres = [i for i in todas if i.get("situacion") == "libre"]
        self.kpi_row.controls = [
            self._metric_card(len(libres), "Sin tomar", accent=True),
            self._metric_card(sum(1 for i in libres if i.get("Nivel") in ("Fatal", "Error")), "Graves sin tomar"),
            self._metric_card(sum(1 for i in todas if i.get("situacion") == "mia"), "Mías"),
            self._metric_card(sum(int(i.get("Ocurrencias") or 0) for i in items), "Repeticiones"),
        ]
        vacios = {"libre": "No hay incidencias sin tomar en este filtro.", "mia": "No has tomado incidencias.",
                  "tomada": "El equipo no tiene incidencias en este filtro.", "cerrada": "No hay incidencias cerradas en este filtro."}
        controles: list[ft.Control] = []
        if self.panel_error["inc"]:
            controles.append(ft.Text(f"{self.panel_error['inc']} Se muestran los últimos datos.", size=11, color=C["warn_fg"]))
        if self.inc_total > len(todas):
            controles.append(ft.Text(f"Se cargaron {len(todas)} de {self.inc_total}: las tomadas y las más graves primero.",
                                     size=11, color=C["text_muted"]))
        for nombre, lista in agrupar_por_proyecto(items):
            clave = f"inc:{nombre}"
            cerrado = clave in self.grupos_cerrados
            filas = [] if cerrado else [self._fila_incidencia(i) for i in lista[:self.MAX_INCIDENCIAS]]
            if not cerrado and len(lista) > self.MAX_INCIDENCIAS:
                filas.append(ft.Container(ft.Text(
                    f"Se muestran {self.MAX_INCIDENCIAS} de {len(lista)}. Usa la búsqueda o los filtros.",
                    size=11, color=C["text_muted"]), padding=10))
            niveles = " · ".join(f"{n} {sum(1 for i in lista if i.get('Nivel') == n)}" for n in NIVELES
                                 if any(i.get("Nivel") == n for i in lista))
            controles.append(ft.Container(
                content=ft.Column([
                    ft.Container(
                        content=ft.Row([
                            ft.Icon(ft.Icons.CHEVRON_RIGHT if cerrado else ft.Icons.EXPAND_MORE, size=18, color=C["text_muted"]),
                            self._encabezado_simple(nombre, len(lista), ft.Text(niveles, size=11, color=C["text_muted"])),
                        ], spacing=8, vertical_alignment=ft.CrossAxisAlignment.CENTER),
                        padding=ft.Padding.symmetric(horizontal=12, vertical=9), ink=True,
                        on_click=lambda _e, k=clave: self._toggle_grupo(k),
                    ),
                    *filas,
                ], spacing=0, tight=True),
                bgcolor=C["card"], border=ft.Border.all(1, C["border"]), border_radius=12,
                clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
            ))
        self.contenido.controls = controles if items else [*controles, self._vacio(vacios[self.inc_situacion])]

    def _fila_incidencia(self, i: dict) -> ft.Control:
        archivo = str(i.get("Archivo") or "").replace("\\", "/").split("/")[-1]
        veces = int(i.get("Ocurrencias") or 0)
        empresas = int(i.get("Empresas") or 0)
        meta = [
            f"{archivo}:{i['Linea']}" if archivo and i.get("Linea") else archivo,
            f"{veces} {'vez' if veces == 1 else 'veces'}",
            f"última {hace(i.get('Ultima_Vez'))}" if hace(i.get("Ultima_Vez")) else "",
            f"{empresas} {'empresa' if empresas == 1 else 'empresas'}" if empresas else "",
        ]
        libre = i.get("situacion") == "libre"
        if libre:
            lado: ft.Control = ft.TextButton("Tomar", on_click=lambda _e, x=i: self._confirmar_tomar(x),
                                             style=ft.ButtonStyle(color=C["primary"], padding=6))
        else:
            lado = ft.Column([
                ft.Text(str(i.get("Responsable") or i.get("Estado") or ""), size=11, color=C["text_soft"],
                        max_lines=1, overflow=ft.TextOverflow.ELLIPSIS),
                ft.Text(f"Tarea #{i['Tar_Cod']} · {i.get('Tar_Estado') or ''}" if i.get("Tar_Cod") else "", size=11,
                        color=C["text_muted"], max_lines=1, overflow=ft.TextOverflow.ELLIPSIS),
            ], spacing=2, tight=True)
        return ft.Container(
            content=ft.Row([
                ft.Container(self._nivel_badge(str(i.get("Nivel") or "")), width=64),
                ft.Column([
                    ft.Text(str(i.get("Titulo") or f"Incidencia {i['Inc_Cod']}"), size=13, weight=ft.FontWeight.W_700,
                            color=C["text"], max_lines=2, overflow=ft.TextOverflow.ELLIPSIS),
                    ft.Text(" · ".join(m for m in meta if m), size=11, color=C["text_muted"],
                            max_lines=1, overflow=ft.TextOverflow.ELLIPSIS),
                ], spacing=2, tight=True, expand=True),
                ft.Container(lado, width=78 if libre else 170, alignment=ft.Alignment.CENTER_RIGHT if libre else None),
            ], spacing=8, vertical_alignment=ft.CrossAxisAlignment.CENTER),
            padding=ft.Padding.symmetric(horizontal=10, vertical=8),
            border=ft.Border.only(top=ft.BorderSide(1, C["border_soft"])),
            ink=True,
            on_click=lambda _e, x=i: self._abrir_incidencia(x),
        )

    def _abrir_incidencia(self, item: dict):
        self._set_status("Cargando incidencia...")
        self.page.run_thread(self._cargar_incidencia, item)

    def _cargar_incidencia(self, item: dict):
        try:
            data = self._api_post({"accion": "detalle_incidencia", "Inc_Cod": str(item["Inc_Cod"]),
                                   "version_agente": AGENT_VERSION}, timeout=60)
            if data.get("status") != "ok":
                raise RuntimeError(data.get("mensaje") or "No se pudo cargar la incidencia.")
            self._mostrar_incidencia(data.get("data") or {})
            self._set_status("Conectado", ok=True)
        except Exception as e:
            self._set_status("Error al cargar")
            self._show_info("Incidencia", str(e))

    def _mostrar_incidencia(self, d: dict):
        def dato(nombre: str, valor) -> ft.Control:
            return ft.Row([ft.Text(nombre, size=12, color=C["text_muted"], width=120),
                           ft.Text(str(valor), size=12, color=C["text"], expand=True, selectable=True)],
                          vertical_alignment=ft.CrossAxisAlignment.START)

        def bloque(titulo: str, texto: str) -> list[ft.Control]:
            return [ft.Text(titulo, size=12, weight=ft.FontWeight.BOLD, color=C["text"]),
                    ft.Container(ft.Text(texto, size=12, color=C["text"], selectable=True, font_family="Consolas"),
                                 bgcolor=C["muted_bg"], border_radius=8, padding=10)]

        archivo = str(d.get("Archivo") or "")
        cuerpo: list[ft.Control] = [
            ft.Row([self._nivel_badge(str(d.get("Nivel") or "")),
                    badge(str(d.get("Proyecto_Nombre") or "Sin proyecto"), C["muted_bg"], C["text"]),
                    badge(str(d.get("Estado") or ""), C["info_bg"], C["info_fg"])], spacing=6, wrap=True),
            *([dato("Archivo", f"{archivo}:{d['Linea']}" if d.get("Linea") else archivo)] if archivo else []),
            dato("Se repitió", f"{d.get('Ocurrencias') or 0} veces · última {hace(d.get('Ultima_Vez')) or 'sin fecha'}"),
            dato("Primera vez", hace(d.get("Primera_Vez")) or "Sin fecha"),
            dato("Responsable", d.get("Responsable") or "Nadie la ha tomado"),
            *([dato("Tarea", f"#{d['Tar_Cod']} · {d.get('Tar_Estado') or ''}")] if d.get("Tar_Cod") else []),
            *([dato("Empresas", ", ".join(f"{e['nombre']} ({e['registros']})" for e in d["Empresas_Detalle"]))]
              if d.get("Empresas_Detalle") else []),
            *bloque("Mensaje del error", str(d.get("Mensaje") or "Sin mensaje")),
            *(bloque("Solución propuesta", str(d["Solucion"])) if d.get("Solucion") else []),
        ]
        if d.get("Eventos"):
            cuerpo.append(ft.Text("Historial", size=12, weight=ft.FontWeight.BOLD, color=C["text"]))
            cuerpo += [ft.Text(f"{hace(e.get('fecha'))} · {e.get('detalle') or e.get('tipo')}", size=11,
                               color=C["text_soft"], selectable=True) for e in d["Eventos"]]
        acciones: list[ft.Control] = [ft.TextButton("Cerrar", on_click=lambda _e: self.page.pop_dialog())]

        def abrir_tarea(_e):
            self.page.pop_dialog()
            self._open_item(int(d["Tar_Cod"]), "tarea")

        def tomar(_e):
            self.page.pop_dialog()
            self._confirmar_tomar(d)

        if d.get("situacion") == "mia" and d.get("Tar_Cod"):
            acciones.append(ft.FilledButton("Abrir mi tarea", on_click=abrir_tarea))
        elif d.get("situacion") == "libre":
            acciones.append(ft.FilledButton("Tomar incidencia", on_click=tomar))
        self.page.show_dialog(ft.AlertDialog(
            modal=True, bgcolor=C["card"], shape=ft.RoundedRectangleBorder(radius=12),
            title=ft.Text(str(d.get("Titulo") or "Incidencia"), size=15, color=C["text"], max_lines=3,
                          overflow=ft.TextOverflow.ELLIPSIS),
            content=ft.Container(
                content=ft.Column(cuerpo, spacing=8, scroll=ft.ScrollMode.AUTO),
                width=dialog_content_width(self.page.window.width, 640), height=430),
            actions=acciones,
        ))

    def _confirmar_tomar(self, item: dict):
        error = ft.Text(visible=False, color=C["danger_fg"], size=12)
        cancelar = ft.TextButton("Cancelar", on_click=lambda _e: self.page.pop_dialog())

        async def tomar(_e):
            if boton.disabled:
                return
            boton.disabled = cancelar.disabled = True
            error.visible = False
            self.page.update()
            try:
                data = await asyncio.to_thread(self._api_post, {
                    "accion": "tomar_incidencia", "Inc_Cod": str(item["Inc_Cod"]), "version_agente": AGENT_VERSION,
                }, 60)
            except Exception as e:
                print("tomar incidencia:", e)
                data = {"mensaje": "No hay conexión con Gestión. Revisa la lista antes de reintentar."}
            if data.get("status") != "ok":
                error.value = data.get("mensaje") or "No se pudo tomar la incidencia."
                error.visible = True
                boton.disabled = cancelar.disabled = False
                self.page.update()
                self._cargar_panel("inc", forzar=True)
                return
            self.page.pop_dialog()
            self.inc_situacion = "mia"
            self._panel_en["inicio"] = 0.0
            self._apply_task_list(data.get("data") or {})
            self._set_status(data.get("mensaje") or "Incidencia tomada", ok=True)
            self._cargar_panel("inc", forzar=True)

        boton = ft.FilledButton("Tomar incidencia", on_click=tomar)
        self.page.show_dialog(ft.AlertDialog(
            modal=True, bgcolor=C["card"], shape=ft.RoundedRectangleBorder(radius=12),
            title=ft.Text("Tomar incidencia", color=C["text"]),
            content=ft.Column([
                ft.Text(str(item.get("Titulo") or ""), color=C["text"], size=13, weight=ft.FontWeight.W_700,
                        max_lines=3, overflow=ft.TextOverflow.ELLIPSIS),
                ft.Text("Quedará asignada a ti como tarea y el equipo verá que la tienes.", color=C["text"], size=13),
                error,
            ], tight=True, width=dialog_content_width(self.page.window.width, 420)),
            actions=[cancelar, boton],
        ))

    def _apply_notificaciones(self, payload: dict):
        for n in payload.get("notificaciones") or []:
            titulo = (n.get("titulo") or n.get("title") or "Nueva asignacion").strip()
            msg = (n.get("mensaje") or n.get("message") or "").strip()
            if msg:
                self._show_info(titulo, msg)
                self._set_status(titulo[:36], ok=True)

    def _es_mesa(self) -> bool:
        return str((self.dev_data or {}).get("Rol") or "") in ("atencion", "manager")

    def _es_encargado(self) -> bool:
        return str((self.dev_data or {}).get("Rol") or "") == "manager"

    def _apply_rol_ui(self):
        if self._es_encargado():
            self.title_main.value = "Tareas del equipo"
        elif self._es_mesa():
            self.title_main.value = "Bandeja"
        else:
            self.title_main.value = "Mis tareas"

    async def _abrir_formulario_capacitacion(self, _e, item: dict | None = None):
        if self.btn_new_training.disabled:
            return
        self.btn_new_training.disabled = True
        self.page.update()
        try:
            result = await asyncio.to_thread(self._api_post, {"accion": "opciones_capacitacion"})
            if result.get("status") != "ok":
                self._show_info("Editar capacitación" if item else "Nueva capacitación",
                                result.get("mensaje") or "No se pudo cargar el formulario.")
                return
            self._mostrar_formulario_capacitacion(result.get("data") or {}, item)
        except Exception as err:
            print("formulario de capacitación:", err)
            self._show_info("Editar capacitación" if item else "Nueva capacitación", "No se pudo cargar el formulario.")
        finally:
            self.btn_new_training.disabled = False
            self.page.update()

    def _mostrar_formulario_capacitacion(self, opciones: dict, item: dict | None = None):
        proyectos = opciones.get("proyectos") or []
        puede_delegar = bool(opciones.get("puede_delegar"))
        miembros = opciones.get("miembros") or []
        editando = item is not None
        inicio_original = self._cap_inicio(item) if editando else None
        proyecto_inicial = str(item.get("Cap_Proyecto") or "") if editando else ""
        if proyecto_inicial not in {str(p["id"]) for p in proyectos}:
            proyecto_inicial = proyectos[0]["id"] if proyectos else None
        responsable_inicial = str(item.get("Cap_Responsable_Per_Cod") or "") if editando else ""
        if responsable_inicial not in {str(m["Per_Cod"]) for m in miembros}:
            responsable_inicial = None
        proyecto = ft.Dropdown(
            label="Proyecto", value=proyecto_inicial,
            options=[ft.DropdownOption(key=p["id"], text=p["nombre"]) for p in proyectos],
        )
        responsable = ft.Dropdown(
            label="Quién hace la capacitación",
            value=responsable_inicial,
            hint_text="Selecciona un miembro" if miembros else "Sin miembros disponibles",
            options=[ft.DropdownOption(key=str(m["Per_Cod"]), text=m["Nombre"]) for m in miembros],
            disabled=not miembros,
        )
        responsable_propio = ft.TextField(
            label="Responsable", value=opciones.get("responsable_propio") or "Tú", read_only=True,
        )
        titulo = ft.TextField(label="Título", max_length=255,
                              value=str(item.get("Cap_Titulo") or "") if editando else "")
        empresa = ft.TextField(label="Empresa", max_length=180,
                               value=str(item.get("Cap_Empresa") or "") if editando else "")
        cliente = ft.TextField(label="Cliente", max_length=180,
                               value=str(item.get("Cap_Cliente") or "") if editando else "")
        fecha = ft.TextField(label="Fecha (AAAA-MM-DD)",
                             value=(inicio_original.date() if inicio_original else date.today()).isoformat())
        hora = ft.TextField(label="Hora local (HH:MM)",
                            value=inicio_original.strftime("%H:%M") if inicio_original else "09:00")
        duracion = ft.TextField(label="Duración en minutos", keyboard_type=ft.KeyboardType.NUMBER,
                                value=str(item.get("Cap_Duracion_Min") or 60) if editando else "60")
        error = ft.Text(visible=False, color=C["danger_fg"])
        cancelar = ft.TextButton("Cancelar", on_click=lambda _e: self.page.pop_dialog())
        puede_guardar = bool(proyectos) and (not puede_delegar or bool(miembros)) and (not editando or puede_delegar)

        def mostrar_error(mensaje):
            error.value = mensaje
            error.visible = True
            self.page.update()

        async def guardar_capacitacion(_e):
            if guardar.disabled:
                return
            campos = {"titulo": titulo.value.strip(), "empresa": empresa.value.strip(), "cliente": cliente.value.strip()}
            if not all(campos.values()):
                mostrar_error("Completa título, empresa y cliente.")
                return
            if not proyecto.value or (puede_delegar and not responsable.value):
                mostrar_error("Selecciona el proyecto y el responsable.")
                return
            try:
                inicio = datetime.strptime(f"{fecha.value.strip()} {hora.value.strip()}", "%Y-%m-%d %H:%M")
                minutos = int(duracion.value.strip())
                if not 1 <= minutos <= 10080:
                    raise ValueError()
            except ValueError:
                mostrar_error("Indica una fecha y hora válidas y una duración de 1 a 10080 minutos.")
                return
            # Si no se tocó la fecha, se conserva la original (con sus segundos).
            if inicio_original and inicio.strftime("%Y-%m-%d %H:%M") == inicio_original.strftime("%Y-%m-%d %H:%M"):
                inicio_iso = inicio_original.astimezone(timezone.utc).isoformat()
            else:
                inicio_iso = inicio.astimezone(timezone.utc).isoformat()

            guardar.disabled = cancelar.disabled = True
            error.visible = False
            self.page.update()
            datos = {
                "accion": "editar_capacitacion" if editando else "crear_capacitacion", **campos,
                "proyecto": proyecto.value,
                "responsablePerCod": responsable.value or "",
                "inicio": inicio_iso,
                "duracionMin": str(minutos),
            }
            if editando:
                datos["id"] = str(item.get("Cap_Cod") or "")
            try:
                result = await asyncio.to_thread(self._api_post, datos)
            except Exception as err:
                print("guardar capacitación:", err)
                guardar.disabled = cancelar.disabled = False
                mostrar_error("No se pudo confirmar el guardado. Actualiza la lista y revisa la capacitación.")
                return
            if result.get("status") != "ok":
                guardar.disabled = cancelar.disabled = False
                mostrar_error(result.get("mensaje") or (
                    "No se pudo actualizar la capacitación." if editando else "No se pudo programar la capacitación."))
                return

            self.page.pop_dialog()
            if editando:
                self.cap_dia = inicio.date()
                self.cap_mes = self.cap_dia.replace(day=1)
            self._show_info("Capacitación actualizada" if editando else "Capacitación programada", campos["titulo"])
            self.page.run_thread(self._manual_refresh)

        guardar = ft.FilledButton("Guardar cambios" if editando else "Guardar capacitación",
                                  disabled=not puede_guardar, on_click=guardar_capacitacion)
        self.page.show_dialog(ft.AlertDialog(
            modal=True,
            bgcolor=C["card"],
            title=ft.Text("Editar capacitación" if editando else "Nueva capacitación"),
            content=ft.Column([
                proyecto, responsable if puede_delegar else responsable_propio,
                titulo, empresa, cliente,
                ft.Row([ft.Container(content=fecha, expand=True), ft.Container(content=hora, expand=True)]),
                duracion, error,
            ], width=dialog_content_width(self.page.window.width, 480), tight=True,
                scroll=ft.ScrollMode.AUTO, horizontal_alignment=ft.CrossAxisAlignment.STRETCH),
            actions=[cancelar, guardar],
        ))

    def _confirmar_eliminar_capacitacion(self, item: dict):
        nombre = str(item.get("Cap_Titulo") or "Capacitación")
        error = ft.Text(visible=False, color=C["danger_fg"], size=12)
        cancelar = ft.TextButton("Cancelar", on_click=lambda _e: self.page.pop_dialog())

        async def eliminar(_e):
            if eliminar_btn.disabled:
                return
            eliminar_btn.disabled = cancelar.disabled = True
            eliminar_btn.text = "Eliminando…"
            error.visible = False
            self.page.update()
            try:
                result = await asyncio.to_thread(self._api_post, {
                    "accion": "eliminar_capacitacion", "id": str(item.get("Cap_Cod") or ""),
                })
            except Exception as err:
                print("eliminar capacitación:", err)
                result = {"mensaje": "No se pudo confirmar la eliminación. Actualiza la lista y revisa la capacitación."}
            if result.get("status") != "ok":
                eliminar_btn.disabled = cancelar.disabled = False
                eliminar_btn.text = "Eliminar capacitación"
                error.value = result.get("mensaje") or "No se pudo eliminar la capacitación."
                error.visible = True
                self.page.update()
                return
            self.page.pop_dialog()
            self.capacitaciones = [c for c in self.capacitaciones if c.get("Cap_Cod") != item.get("Cap_Cod")]
            self._refresh_tasks_ui()
            self._show_info("Capacitación eliminada", nombre)
            self.page.run_thread(self._manual_refresh)

        eliminar_btn = ft.FilledButton(
            "Eliminar capacitación", icon=ft.Icons.DELETE_OUTLINE, on_click=eliminar,
            style=ft.ButtonStyle(bgcolor=C["danger_fg"], color=C["on_primary"]),
        )
        self.page.show_dialog(ft.AlertDialog(
            modal=True,
            bgcolor=C["card"],
            title=ft.Text("Eliminar capacitación"),
            content=ft.Column([
                ft.Text(f"¿Quieres eliminar definitivamente «{nombre}»? No se puede deshacer.", color=C["text"]),
                error,
            ], tight=True, width=dialog_content_width(self.page.window.width, 420)),
            actions=[cancelar, eliminar_btn],
        ))

    def _update_ui_after_login(self):
        name = (self.dev_data or {}).get("Nombre") or "Desarrollador"
        self.subtitle.value = name
        self._apply_rol_ui()
        self._set_status("Conectado", ok=True)
        self.btn_login.text = "Sesión activa"
        self.btn_login.disabled = True
        self.btn_refresh.disabled = False
        self.tf_cedula.disabled = True
        self.tf_pass.disabled = True
        self.login_panel.visible = False
        self.topbar.visible = True
        self.workspace.visible = True
        self._render_reunion()
        self._refresh_tasks_ui()
        self.page.update()

    # --- API ---
    def action_login(self):
        server = SERVIDOR_FIJO.rstrip("/")
        cedula = (self.tf_cedula.value or "").strip()
        password = self.tf_pass.value or ""
        if not cedula or not password:
            self.login_error.value = "Ingresa cédula y contraseña de EXA."
            self.login_error.visible = True
            self.btn_login.disabled = False
            self.btn_login.text = "Iniciar sesión"
            self.page.update()
            return

        self.config["server_url"] = server
        self.config["cedula"] = cedula
        self.config["identificador"] = cedula
        self.config.pop("password", None)
        self.save_config()

        try:
            url = build_api_url(server, self.config.get("api_path"))
            resp = requests.post(
                url,
                data={
                    "accion": "login",
                    "cedula": cedula,
                    "password": password,
                    "identificador": cedula,
                    "Ses_Dat_Dis": self.config.get("db_dis", "exa"),
                    "mac_address": self.mac_address,
                    "version_agente": AGENT_VERSION,
                },
                timeout=12,
            )
            try:
                data = resp.json()
            except ValueError:
                body = (resp.text or "").strip().replace("\n", " ")[:180]
                raise RuntimeError(
                    f"HTTP {resp.status_code}: {body or 'respuesta vacia del servidor'}"
                )
            if data.get("status") == "ok":
                payload = data.get("data", {}) or {}
                dev = payload.get("desarrollador", {}) or {}
                tasks = payload.get("mis_tareas") or payload.get("tareas") or []
                self.sesion_monitor = payload.get("sesion_monitor") or ""
                self.dev_data = dev
                self.tasks_list = tasks
                self.capacitaciones = payload.get("capacitaciones") or []
                self.puede_crear_capacitacion = bool(payload.get("puede_crear_capacitacion"))
                self.puede_gestionar_capacitacion = bool(payload.get("puede_gestionar_capacitacion"))
                self.puede_tomar_incidencias = bool(payload.get("puede_tomar_incidencias"))
                self.asignables = payload.get("asignables") or []
                self.equipo = payload.get("equipo") or self.asignables or []
                self.permisos_tarea = payload.get("permisos_tarea") or {}
                self.is_authenticated = True
                if dev.get("Db_Dis"):
                    self.config["db_dis"] = str(dev.get("Db_Dis"))
                    self.save_config()
                self.admin_mon_active = int(dev.get("Mon_Activo", 0))
                self.reunion = EstadoReunion.desde(dev)
                self.interval_minutes = max(1, int(dev.get("Mon_Intervalo_Minutos", 5)))
                self.captura_permitida = int(dev.get("Mon_Captura_Pantalla", 1))
                self.forzar_bandeja = int(dev.get("Mon_Forzar_Bandeja", 1))
                self.permitir_salir = int(dev.get("Mon_Permitir_Salir", 0))
                self.tf_pass.value = ""
                self.login_error.visible = False
                self._panel_reiniciar()
                self._update_ui_after_login()
                self._apply_notificaciones(payload)
                self._start_background_workers()
                self._cargar_panel()
            else:
                msg = data.get("mensaje", "Error de autenticación.")
                self.login_error.value = msg
                self.login_error.visible = True
                self.btn_login.disabled = False
                self.btn_login.text = "Iniciar sesión"
                self._set_status("Error de sesión")
                self.page.update()
        except Exception as e:
            self.login_error.value = str(e)
            self.login_error.visible = True
            self.btn_login.disabled = False
            self.btn_login.text = "Iniciar sesión"
            self._set_status("Error de sesión")
            self.page.update()

    def _manual_refresh(self):
        if self.is_authenticated:
            self._heartbeat_once(force_ui=True)

    def _start_background_workers(self):
        self._generacion += 1
        for hilo in (self._heartbeat_loop, self._telemetria_loop, self._activity_loop):
            threading.Thread(target=hilo, args=(self._generacion,), daemon=True).start()

    def _despertar_ui(self):
        """Los cambios hechos desde un hilo propio esperan a que el bucle de Flet despierte."""
        async def nada():
            pass
        try:
            self.page.run_task(nada)
        except Exception as e:
            print("despertar ui:", e)

    def _vigente(self, generacion: int) -> bool:
        return self.running and self.is_authenticated and generacion == self._generacion

    def _activity_loop(self, generacion: int):
        while self._vigente(generacion):
            try:
                self._sample_activity()
            except Exception as e:
                print("actividad:", e)
            time.sleep(20)

    def _heartbeat_loop(self, generacion: int):
        while self._vigente(generacion):
            try:
                self._heartbeat_once(force_ui=False)
            except Exception as e:
                print("heartbeat:", e)
            self._despertar_ui()
            time.sleep(max(5, int(self.config.get("poll_interval_seconds", 10))))

    def _heartbeat_once(self, force_ui: bool):
        with self._hb_lock:
            per = int((self.dev_data or {}).get("Per_Cod") or 0)
            if per <= 0:
                return
            generacion = self._generacion
            ventana, proceso = self._presencia()
            data = self._api_post({
                "accion": "heartbeat",
                "Per_Cod": str(per),
                "ventana_activa": ventana,
                "proceso_activo": proceso,
                "es_ide": "0",
                "mac_address": self.mac_address,
                "version_agente": AGENT_VERSION,
            }, timeout=12)
            if data.get("status") != "ok" or generacion != self._generacion:
                return
            payload = data.get("data", {}) or {}
            if payload.get("sesion_monitor"):
                self.sesion_monitor = payload["sesion_monitor"]
            self.admin_mon_active = int(payload.get("Mon_Activo", self.admin_mon_active))
            reunion_antes = self.reunion.activa
            self.interval_minutes = max(1, int(payload.get("Mon_Intervalo_Minutos", self.interval_minutes)))
            self.captura_permitida = int(payload.get("Mon_Captura_Pantalla", self.captura_permitida))
            self.forzar_bandeja = int(payload.get("Mon_Forzar_Bandeja", self.forzar_bandeja))
            self.permitir_salir = int(payload.get("Mon_Permitir_Salir", self.permitir_salir))
            self.tasks_list = payload.get("mis_tareas") or payload.get("tareas") or []
            self.capacitaciones = payload.get("capacitaciones") or []
            self.puede_crear_capacitacion = bool(payload.get("puede_crear_capacitacion"))
            self.puede_gestionar_capacitacion = bool(payload.get("puede_gestionar_capacitacion"))
            self.puede_tomar_incidencias = bool(payload.get("puede_tomar_incidencias"))
            if payload.get("Rol") and isinstance(self.dev_data, dict):
                self.dev_data["Rol"] = payload.get("Rol")
            if payload.get("permisos_tarea") is not None:
                self.permisos_tarea = payload.get("permisos_tarea") or {}
                self._apply_rol_ui()
            if payload.get("asignables") is not None:
                self.asignables = payload.get("asignables") or []
            if payload.get("equipo") is not None:
                self.equipo = payload.get("equipo") or self.asignables or []
            notes = list(payload.get("notificaciones") or [])
            try:
                self._aplicar_reunion(payload)
                if reunion_antes != self.reunion.activa:
                    self._set_status("Conectado", ok=True)
                self._apply_rol_ui()
                self._refresh_tasks_ui()
                self._cargar_panel(forzar=force_ui)
                if force_ui:
                    self._set_status(f"{len(self.tasks_list)} Asignaciones", ok=True)
                for n in notes:
                    titulo = (n.get("titulo") or "Nueva asignacion").strip()
                    msg = (n.get("mensaje") or "").strip()
                    if msg:
                        self._show_info(titulo, msg)
            except Exception as err:
                print("ui refresh:", err)

    def _telemetria_loop(self, generacion: int):
        while self._vigente(generacion):
            try:
                if int(self.admin_mon_active) == 1:
                    self._subir_telemetria()
            except Exception as e:
                print("telemetria:", e)
            self._despertar_ui()
            time.sleep(max(60, int(self.interval_minutes) * 60))

    def _subir_telemetria(self):
        per = int((self.dev_data or {}).get("Per_Cod") or 0)
        if per <= 0:
            return
        porc, ventana, proceso, clicks, teclas = self._consume_activity()
        data = {
            "accion": "subir_telemetria",
            "Per_Cod": str(per),
            "Tar_Cod": str(self.selected_tar_cod or ""),
            "Tic_Cod": str(self.selected_tic_cod or ""),
            "Db_Origen": self.selected_tic_db or "",
            "clicks": str(clicks),
            "teclas": str(teclas),
            "segundos_activos": str(max(30, int(self.interval_minutes) * 30)),
            "porc_actividad": str(porc),
            "ventana_activa": ventana,
            "proceso_activo": proceso,
            "es_ide": "1" if any(x in proceso.lower() for x in ("code", "cursor", "devenv", "idea", "pycharm")) else "0",
            "lineas_estimadas": "0",
            "mac_address": self.mac_address,
            "version_agente": AGENT_VERSION,
        }
        files = None
        if int(self.captura_permitida) == 1:
            try:
                from screen_capture import screenshot_multipart

                shot = screenshot_multipart("screenshot")
                if shot:
                    files = {"screenshot": shot[1]}
            except Exception as e:
                print("captura pantalla:", e)
        try:
            payload = self._api_post(data, timeout=45, files=files)
            if payload.get("status") == "ok":
                info = payload.get("data") or {}
                if files and not info.get("captura_guardada"):
                    print("telemetria ok pero captura_guardada=false")
            elif payload.get("mensaje"):
                print("telemetria:", payload.get("mensaje"))
        except Exception as e:
            print("telemetria post:", e)



    def _close_update_dialog(self, e=None):
        try:
            self.page.pop_dialog()
        except Exception:
            pass

    def _set_update_error(self, msg):
        try:
            if getattr(self, "_upd_text", None) is not None:
                self._upd_text.value = msg
            if getattr(self, "_upd_guardar", None) is not None:
                self._upd_guardar.disabled = False
            self.page.update()
        except Exception:
            pass

    def _start_update(self, e=None):
        try:
            if getattr(self, "_upd_guardar", None) is not None:
                self._upd_guardar.disabled = True
        except Exception:
            pass
        if getattr(self, "_upd_progress", None) is not None:
            self._upd_progress.visible = True
        if getattr(self, "_upd_text", None) is not None:
            self._upd_text.value = "Descargando actualizaci\u00f3n..."
        try:
            self.page.update()
        except Exception:
            pass
        threading.Thread(target=self._apply_update, daemon=True).start()

    def _apply_update(self):
        info = getattr(self, "_upd_info", {}) or {}
        url = info.get("download_url")
        if not url:
            self._set_update_error("No se encontr\u00f3 el archivo de descarga.")
            return
        try:
            import subprocess
            if not getattr(sys, "frozen", False):
                import webbrowser
                webbrowser.open(url)
                self._set_update_error("Modo desarrollo: abriendo descarga en el navegador.")
                return
            tmpdir = Path(tempfile.mkdtemp(prefix="examonitor-update-"))
            new_path = tmpdir / "ExaMonitor.new.exe"
            with requests.get(
                url,
                stream=True,
                timeout=180,
                headers={"User-Agent": f"ExaMonitor/{_clean_version(AGENT_VERSION)}"},
            ) as r:
                r.raise_for_status()
                def progress(value):
                    if getattr(self, "_upd_progress", None) is not None:
                        self._upd_progress.value = value
                        try:
                            self.page.update()
                        except Exception:
                            pass

                sha256 = download_executable(r, new_path, progress)
            script = write_update_script(tmpdir, Path(sys.executable), new_path, sha256, os.getpid())
            subprocess.Popen(
                ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            self._quit_app()
            os._exit(0)
        except Exception as ex:
            self._set_update_error(f"Error al actualizar: {ex}")

    def _check_for_updates(self, auto=True):
        def _worker():
            try:
                headers = {
                    "User-Agent": f"ExaMonitor/{_clean_version(AGENT_VERSION)}",
                    "Accept": "application/vnd.github+json",
                }
                with requests.get(GITHUB_API_LATEST, headers=headers, timeout=15) as r:
                    if r.status_code != 200:
                        return
                    data = r.json()
                tag = data.get("tag_name") or data.get("name") or ""
                if not tag:
                    return
                if _version_tuple(tag) <= _version_tuple(AGENT_VERSION):
                    return
                assets = data.get("assets") or []
                url_d = None
                for a in assets:
                    n = (a.get("name") or "").lower()
                    if n.endswith(".exe") and "examonitor" in n:
                        url_d = a.get("browser_download_url")
                        break
                if not url_d:
                    return
                self._show_update_dialog({"version": _clean_version(tag), "download_url": url_d})
            except Exception:
                pass
        threading.Thread(target=_worker, daemon=True).start()

    def _show_update_dialog(self, info):
        ver = info.get("version")
        self._upd_info = info
        self._upd_progress = ft.ProgressBar(value=0, width=380, visible=False)
        self._upd_text = ft.Text("Hay una nueva versi\u00f3n disponible.", size=12)
        self._upd_guardar = ft.FilledButton(
            "Actualizar ahora",
            icon=ft.Icons.SYSTEM_UPDATE_ALT,
            on_click=self._start_update,
            style=ft.ButtonStyle(
                bgcolor=C["primary"],
                color="#ffffff",
                shape=ft.RoundedRectangleBorder(radius=8),
            ),
        )
        dlg = ft.AlertDialog(
            modal=True,
            bgcolor=C["card"],
            shape=ft.RoundedRectangleBorder(radius=12),
            title=ft.Text(f"Nueva versi\u00f3n v{ver}"),
            content=ft.Column(
                [
                    ft.Text(f"Se detect\u00f3 la versi\u00f3n v{ver}. \u00bfDeseas actualizar ExaMonitor ahora?"),
                    self._upd_progress,
                    self._upd_text,
                ],
                tight=True,
                spacing=10,
                width=400,
            ),
            actions=[
                ft.TextButton("M\u00e1s tarde", on_click=self._close_update_dialog),
                self._upd_guardar,
            ],
            actions_alignment=ft.MainAxisAlignment.END,
        )
        self.page.show_dialog(dlg)

def main(page: ft.Page):
    ExaMonitorApp(page)


def _assets_dir() -> str:
    if getattr(sys, "frozen", False):
        base = Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
        candidate = base / "assets"
        if candidate.exists():
            return str(candidate)
        beside = Path(sys.executable).resolve().parent / "assets"
        if beside.exists():
            return str(beside)
    return str(Path(__file__).resolve().parent / "assets")


if __name__ == "__main__":
    ft.run(main, assets_dir=_assets_dir())
