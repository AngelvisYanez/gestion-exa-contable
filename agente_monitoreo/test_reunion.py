import unittest
from datetime import datetime, timedelta, timezone

from reunion import EstadoReunion

T0 = datetime(2026, 12, 7, 15, 0, tzinfo=timezone.utc)


class TestReunion(unittest.TestCase):
    def test_sin_reunion(self):
        for payload in (None, {}, {"Mon_En_Reunion": 0, "Reu_Inicio": "2026-12-07T15:00:00.000Z"}, {"Mon_En_Reunion": "x"}):
            r = EstadoReunion.desde(payload)
            self.assertFalse(r.activa)
            self.assertEqual(r.minutos(T0), 0)

    def test_lee_el_estado_del_servidor(self):
        r = EstadoReunion.desde({
            "Mon_En_Reunion": 1,
            "Reu_Inicio": "2026-12-07T15:00:00.000Z",
            "Reu_Vence": "2026-12-07T18:00:00.000Z",
        })
        self.assertTrue(r.activa)
        self.assertEqual(r.inicio, T0)
        self.assertEqual(r.vence, T0 + timedelta(hours=3))
        self.assertEqual(r.duracion(T0 + timedelta(minutes=23)), "23 min")
        self.assertEqual(r.duracion(T0 + timedelta(minutes=95)), "1 h 35 min")

    def test_fecha_invalida_no_rompe(self):
        r = EstadoReunion.desde({"Mon_En_Reunion": "1", "Reu_Inicio": "nope"})
        self.assertTrue(r.activa)
        self.assertIsNone(r.inicio)
        self.assertEqual(r.duracion(T0), "0 min")
        self.assertEqual(EstadoReunion.hora_local(None), "--:--")


if __name__ == "__main__":
    unittest.main()
