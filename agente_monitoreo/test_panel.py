import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

from exa_agent import ExaMonitorApp
from panel import agrupar_por_proyecto, comparacion, filtrar_incidencias, hace
from reunion import EstadoReunion

T0 = datetime(2026, 12, 29, 15, 0, tzinfo=timezone.utc)


def inc(cod, situacion="libre", nivel="Error", proyecto="erp", **extra):
    return {"Inc_Cod": cod, "situacion": situacion, "Nivel": nivel, "Proyecto": proyecto,
            "Proyecto_Nombre": proyecto.upper(), "Titulo": f"Falla {cod}", **extra}


class TestTextos(unittest.TestCase):
    def test_hace(self):
        for minutos, texto in ((0, "ahora"), (5, "hace 5 min"), (125, "hace 2 h"), (1500, "hace 1 día"), (4400, "hace 3 días")):
            self.assertEqual(hace((T0 - timedelta(minutes=minutos)).isoformat(), T0), texto)
        self.assertEqual(hace(None, T0), "")

    def test_comparacion(self):
        self.assertEqual(comparacion(5, 3), "2 más que la anterior")
        self.assertEqual(comparacion(1, 3), "2 menos que la anterior")
        self.assertEqual(comparacion(3, 3), "igual que la anterior")


class TestIncidencias(unittest.TestCase):
    def test_filtra(self):
        lista = [inc(1), inc(2, "mia"), inc(3, nivel="Fatal"), inc(4, proyecto="ati", Archivo="ventas.php")]
        cods = lambda **k: [i["Inc_Cod"] for i in filtrar_incidencias(lista, situacion="libre", **k)]
        self.assertEqual(cods(), [1, 3, 4])
        self.assertEqual(cods(nivel="Fatal"), [3])
        self.assertEqual(cods(proyecto="ati"), [4])
        self.assertEqual(cods(texto="VENTAS"), [4])

    def test_agrupa_lo_grave_primero(self):
        grupos = agrupar_por_proyecto([
            inc(1, nivel="Notice", proyecto="ati"), inc(2, nivel="Notice", proyecto="ati"),
            inc(3, Ultima_Vez="2026-12-01"), inc(4, Ultima_Vez="2026-12-20"), inc(5, nivel="Fatal", Ultima_Vez="2026-11-01"),
        ])
        self.assertEqual([g[0] for g in grupos], ["ERP", "ATI"])
        self.assertEqual([i["Inc_Cod"] for i in grupos[0][1]], [5, 4, 3])


class TestSesion(unittest.TestCase):
    def app(self):
        app = object.__new__(ExaMonitorApp)
        app.config = {"server_url": "https://example.test", "api_path": "/api/monitoreo"}
        app.sesion_monitor = "token-1"
        app.cerrada = 0
        app._sesion_vencida = lambda: setattr(app, "cerrada", app.cerrada + 1)
        return app

    def test_envia_la_sesion_en_cualquier_accion(self):
        app = self.app()
        with patch("exa_agent.requests.post", return_value=Mock(status_code=200, json=lambda: {"status": "ok"})) as post:
            app._api_post({"accion": "heartbeat"})
        self.assertEqual(post.call_args.kwargs["headers"], {"X-Exa-Monitor-Session": "token-1"})

    def test_solo_la_sesion_vigente_se_cierra(self):
        app = self.app()
        vencida = Mock(status_code=401, json=lambda: {"status": "error", "data": {"sesion_vencida": True}})
        with patch("exa_agent.requests.post", return_value=vencida):
            app._api_post({"accion": "inicio"})
            self.assertEqual(app.cerrada, 1)

        def renueva(*_a, **_k):
            app.sesion_monitor = "token-2"
            return vencida

        with patch("exa_agent.requests.post", side_effect=renueva):
            app._api_post({"accion": "inicio"})
        self.assertEqual(app.cerrada, 1)

    def test_no_envia_la_sesion_a_otros_servidores(self):
        app = self.app()
        self.assertTrue(app._headers_media("https://example.test/api/capturas/x.jpg"))
        self.assertIsNone(app._headers_media("https://example.test.otro.com/x.jpg"))

    def test_en_reunion_no_toma_ventana_ni_actividad(self):
        app = self.app()
        app.reunion = EstadoReunion(True, T0, None)
        with patch("exa_agent.foreground_window", side_effect=AssertionError("no debe leerse")):
            app._sample_activity()
        self.assertEqual(app._presencia(), ("", ""))


if __name__ == "__main__":
    unittest.main()
