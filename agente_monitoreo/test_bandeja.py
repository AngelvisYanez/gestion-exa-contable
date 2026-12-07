# -*- coding: utf-8 -*-
import unittest

from bandeja import (
    agrupar_por_origen, agrupar_por_plazo, agrupar_por_responsable, avance_medio, columna_kanban,
    fecha_fin_para_plazo, filtrar_items, items_pestana, plazo_tarea, trabajos_activos, visible_trabajos,
)


ITEMS = [
    {"Tar_Cod": 1, "tipo": "tarea", "por_asignar": True},
    {"Tar_Cod": 2, "tipo": "ticket", "por_asignar": True},
    {"Tar_Cod": 3, "tipo": "tarea", "por_asignar": False},
    {"Tar_Cod": 4, "tipo": "ticket", "por_asignar": False},
]


class TestBandeja(unittest.TestCase):
    def test_asignar_solo_la_cola(self):
        out = visible_trabajos(ITEMS, es_mesa=True, bandeja="asignar", tipo_filtro="todos")
        self.assertEqual([t["Tar_Cod"] for t in out], [1, 2])

    def test_asignados_solo_lo_propio(self):
        out = visible_trabajos(ITEMS, es_mesa=True, bandeja="asignados", tipo_filtro="todos")
        self.assertEqual([t["Tar_Cod"] for t in out], [3, 4])

    def test_filtro_de_tipo_se_mantiene(self):
        tareas = visible_trabajos(ITEMS, es_mesa=True, bandeja="asignados", tipo_filtro="tarea")
        tickets = visible_trabajos(ITEMS, es_mesa=False, bandeja="asignados", tipo_filtro="ticket")
        self.assertEqual([t["Tar_Cod"] for t in tareas], [3])
        self.assertEqual([t["Tar_Cod"] for t in tickets], [4])

    def test_desarrollador_separa_asignados_y_sin_asignar(self):
        items = ITEMS + [{"Tar_Cod": 5, "tipo": "tarea", "por_asignar": True, "creada_por_mi": True}]
        asignados = visible_trabajos(items, es_mesa=False, bandeja="asignados", tipo_filtro="todos")
        libres = visible_trabajos(items, es_mesa=False, bandeja="libres", tipo_filtro="todos")
        creadas = visible_trabajos(items, es_mesa=False, bandeja="creadas", tipo_filtro="todos")
        self.assertEqual([t["Tar_Cod"] for t in asignados], [3, 4])
        self.assertEqual([t["Tar_Cod"] for t in libres], [1, 2])
        self.assertEqual([t["Tar_Cod"] for t in creadas], [5])

    def test_telemetria_no_ofrece_la_cola(self):
        out = trabajos_activos(ITEMS)
        self.assertEqual([t["Tar_Cod"] for t in out], [3, 4])

    def test_encargado_lista_equipo_y_filtra_estado(self):
        items = [
            {"Tar_Cod": 1, "tipo": "tarea", "por_asignar": True, "Tar_Estado": "Pendiente"},
            {"Tar_Cod": 2, "tipo": "tarea", "por_asignar": False, "Tar_Estado": "En Proceso"},
            {"Tar_Cod": 3, "tipo": "tarea", "por_asignar": False, "Tar_Estado": "Finalizada"},
        ]
        visibles = visible_trabajos(items, es_mesa=True, es_encargado=True,
                                    bandeja="todos", tipo_filtro="todos")
        filtradas = visible_trabajos(items, es_mesa=True, es_encargado=True,
                                     bandeja="todos", tipo_filtro="todos",
                                     estado_filtro="Finalizada")
        self.assertEqual([t["Tar_Cod"] for t in visibles], [1, 2, 3])
        self.assertEqual([t["Tar_Cod"] for t in filtradas], [3])

    def test_trabajo_del_equipo_no_es_asignacion_personal(self):
        items = [
            {"Tar_Cod": 1, "por_asignar": False, "asignada_a_mi": False},
            {"Tar_Cod": 2, "por_asignar": False, "asignada_a_mi": True},
            {"Tar_Cod": 3, "por_asignar": True, "asignada_a_mi": False},
        ]
        self.assertEqual([t["Tar_Cod"] for t in trabajos_activos(items, es_mesa=True)], [2])

    def test_tareas_creadas_sin_asignar_solo_en_su_pestana(self):
        items = ITEMS + [{"Tar_Cod": 5, "tipo": "tarea", "por_asignar": True, "creada_por_mi": True}]
        asignados = visible_trabajos(items, es_mesa=False, bandeja="asignados", tipo_filtro="todos")
        creadas = visible_trabajos(items, es_mesa=False, bandeja="creadas", tipo_filtro="todos")
        self.assertEqual([t["Tar_Cod"] for t in asignados], [3, 4])
        self.assertEqual([t["Tar_Cod"] for t in creadas], [5])
        self.assertNotIn(5, [t["Tar_Cod"] for t in trabajos_activos(items)])

    def test_plazos_coinciden_con_gestion(self):
        self.assertEqual(plazo_tarea("2026-10-20", "2026-10-20"), "Diaria")
        self.assertEqual(plazo_tarea("2026-10-20", "2026-10-26"), "Semanal")
        self.assertEqual(plazo_tarea("2026-10-20", "2026-10-27"), "Mensual")
        self.assertEqual(plazo_tarea("2026-10-20", None, "Pausada"), "Standby")
        self.assertEqual(plazo_tarea(None, None), "Sin fechas")

    def test_filtro_de_plazo_solo_muestra_tareas_del_plazo(self):
        items = [
            {"Tar_Cod": 1, "tipo": "tarea", "Tar_Fecha_Inicio": "2026-10-20", "Tar_Fecha_Fin": "2026-10-20"},
            {"Tar_Cod": 2, "tipo": "tarea", "Tar_Fecha_Inicio": "2026-10-20", "Tar_Fecha_Fin": "2026-10-26"},
            {"Tar_Cod": 3, "tipo": "ticket"},
        ]
        out = visible_trabajos(items, es_mesa=False, bandeja="asignados",
                               tipo_filtro="todos", plazo_filtro="Semanal")
        self.assertEqual([t["Tar_Cod"] for t in out], [2])

    def test_fecha_fin_para_plazo(self):
        self.assertEqual(fecha_fin_para_plazo("2026-10-20", "Diaria"), "2026-10-20")
        self.assertEqual(fecha_fin_para_plazo("2026-10-20", "Semanal"), "2026-10-26")
        self.assertEqual(fecha_fin_para_plazo("2026-01-31", "Mensual"), "2026-02-28")
        self.assertEqual(fecha_fin_para_plazo("2026-12-15", "Mensual"), "2027-01-15")


class TestPestanas(unittest.TestCase):
    EQUIPO = [
        {"Tar_Cod": 1, "tipo": "tarea", "por_asignar": True, "Tar_Estado": "Pendiente"},
        {"Tar_Cod": 2, "tipo": "tarea", "Asignado": "Mora Luis, Torres Ana", "asignada_a_mi": True,
         "Tar_Estado": "En Proceso", "Ava_Porcentaje": 40},
        {"Tar_Cod": 3, "tipo": "tarea", "Asignado": "Torres Ana", "Tar_Estado": "Pausada",
         "Ava_Porcentaje": 80},
        {"Tar_Cod": 4, "tipo": "ticket", "Db_Origen": "servicios", "Tar_Estado": "Asignado"},
        {"Tar_Cod": 5, "tipo": "ticket", "por_asignar": True, "Db_Origen": "relavera_quito"},
        {"Tar_Cod": 6, "tipo": "ticket", "Db_Origen": ""},
    ]

    def test_equipo_solo_tareas_y_solo_para_mesa(self):
        self.assertEqual([t["Tar_Cod"] for t in items_pestana(self.EQUIPO, "equipo", es_mesa=True)], [1, 2, 3])
        self.assertEqual(items_pestana(self.EQUIPO, "equipo", es_mesa=False), [])

    def test_mis_tareas_del_encargado_son_las_suyas(self):
        out = items_pestana(self.EQUIPO, "mias", "asig", es_mesa=True)
        self.assertEqual([t["Tar_Cod"] for t in out], [2])

    def test_mis_tareas_del_desarrollador(self):
        items = ITEMS + [{"Tar_Cod": 5, "tipo": "tarea", "por_asignar": True, "creada_por_mi": True}]
        self.assertEqual([t["Tar_Cod"] for t in items_pestana(items, "mias", "asig")], [3])
        self.assertEqual([t["Tar_Cod"] for t in items_pestana(items, "mias", "creadas")], [5])

    def test_tickets_asignados_y_libres(self):
        self.assertEqual([t["Tar_Cod"] for t in items_pestana(self.EQUIPO, "tickets", "asig")], [4, 6])
        self.assertEqual([t["Tar_Cod"] for t in items_pestana(self.EQUIPO, "tickets", "libres")], [5])

    def test_mis_tickets_del_encargado(self):
        items = self.EQUIPO + [
            {"Tar_Cod": 7, "tipo": "ticket", "asignada_a_mi": True, "Asignado": "Torres Ana"},
            {"Tar_Cod": 8, "tipo": "ticket", "asignada_a_mi": True, "por_asignar": True},
        ]
        self.assertEqual([t["Tar_Cod"] for t in items_pestana(items, "tickets", "mios", es_mesa=True)], [7])
        self.assertEqual([t["Tar_Cod"] for t in items_pestana(items, "tickets", "asig", es_mesa=True)], [4, 6, 7])

    def test_agrupa_por_responsable_con_sin_asignar_primero(self):
        grupos = agrupar_por_responsable(items_pestana(self.EQUIPO, "equipo", es_mesa=True))
        self.assertEqual([(n, [t["Tar_Cod"] for t in it]) for n, it in grupos],
                         [("Sin asignar", [1]), ("Mora Luis", [2]), ("Torres Ana", [2, 3])])
        self.assertEqual(avance_medio(grupos[2][1]), 60)

    def test_agrupa_tickets_por_origen(self):
        grupos = agrupar_por_origen([t for t in self.EQUIPO if t["tipo"] == "ticket"])
        self.assertEqual([(o, [t["Tar_Cod"] for t in it]) for o, it in grupos],
                         [("EXA", [6]), ("Servicios", [4]), ("Relavera", [5])])

    def test_agrupa_por_plazo_en_orden_de_urgencia(self):
        items = [
            {"Tar_Cod": 1, "Tar_Fecha_Inicio": "2026-10-20", "Tar_Fecha_Fin": "2026-10-30"},
            {"Tar_Cod": 2, "Tar_Fecha_Inicio": "2026-10-20", "Tar_Fecha_Fin": "2026-10-20"},
            {"Tar_Cod": 3},
        ]
        self.assertEqual([n for n, _ in agrupar_por_plazo(items)], ["Para hoy", "Este mes", "Sin fecha"])

    def test_filtros_y_busqueda(self):
        out = filtrar_items(self.EQUIPO, estado="Pausada")
        self.assertEqual([t["Tar_Cod"] for t in out], [3])
        out = filtrar_items(self.EQUIPO, texto="mora")
        self.assertEqual([t["Tar_Cod"] for t in out], [2])
        out = filtrar_items(self.EQUIPO, origen="Relavera")
        self.assertEqual([t["Tar_Cod"] for t in out], [5])

    def test_columna_kanban(self):
        self.assertEqual(columna_kanban({"Tar_Estado": "Pausada"}), "Standby")
        self.assertEqual(columna_kanban({"Tar_Estado": "En Proceso"}), "En Proceso")
        self.assertEqual(columna_kanban({"Tar_Estado": "Raro"}), "Pendiente")


if __name__ == "__main__":
    unittest.main()
