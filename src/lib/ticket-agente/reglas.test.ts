import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectarOrigenTicket, repoParaOrigen } from "./origen";
import { elegirReglaAplicable, parseAcciones, reglaAplicaAOrigen } from "./reglas";
import type { TicketAgenteRegla } from "./types";

function regla(partial: Partial<TicketAgenteRegla> & Pick<TicketAgenteRegla, "Reg_Cod">): TicketAgenteRegla {
  return {
    Reg_Nombre: "Regla",
    Reg_Activa: true,
    Reg_Origen: "todos",
    Reg_Modo: "manual",
    Reg_Acciones: ["plantear_solucion"],
    Reg_Accion_Guia: "plantear_guia",
    Reg_Accion_Codigo: "plantear_solucion",
    Reg_Destino: "equipo",
    Reg_Grupo_ChatId: null,
    Reg_Notificar_Cliente: false,
    Reg_Notificar_Guia: true,
    Reg_Destino_Guia: "equipo",
    Reg_Notificar_Cliente_Guia: false,
    Reg_Umbral_Codigo: 70,
    Reg_Contexto_Guia: null,
    Reg_Repo_Ref: null,
    Reg_Prioridad: 100,
    Reg_Es_Global: false,
    Reg_Creado: null,
    Reg_Actualizado: null,
    ...partial,
  };
}

describe("origen y matching de reglas del agente de tickets", () => {
  it("detecta Relavera por la base y Ofsercont para el resto", () => {
    assert.equal(detectarOrigenTicket("relavera"), "exa-relavera");
    assert.equal(detectarOrigenTicket("relavera_empresa"), "exa-relavera");
    assert.equal(detectarOrigenTicket("exa"), "exa-ofsercont");
    assert.equal(detectarOrigenTicket("servicios"), "exa-ofsercont");
  });

  it("elige el repositorio y la rama según el origen, con override de ref", () => {
    const prevOfs = process.env.EXA_ERP_CURSOR_REF;
    const prevRel = process.env.EXA_RELAVERA_CURSOR_REF;
    delete process.env.EXA_ERP_CURSOR_REF;
    process.env.EXA_RELAVERA_CURSOR_REF = "desarrollo";
    try {
      // Los tickets de EXA/Servicios van al ERP de producción, como en Incidencias.
      assert.equal(repoParaOrigen("exa-ofsercont").startingRef, "server_php8");
      assert.equal(repoParaOrigen("exa-ofsercont").proyecto, "erp");
      assert.equal(repoParaOrigen("exa-relavera").startingRef, "desarrollo");
      assert.equal(repoParaOrigen("exa-relavera", "version_newphp8").startingRef, "version_newphp8");
    } finally {
      if (prevOfs === undefined) delete process.env.EXA_ERP_CURSOR_REF;
      else process.env.EXA_ERP_CURSOR_REF = prevOfs;
      if (prevRel === undefined) delete process.env.EXA_RELAVERA_CURSOR_REF;
      else process.env.EXA_RELAVERA_CURSOR_REF = prevRel;
    }
  });

  it("prioriza la regla del origen sobre todos y el respaldo global", () => {
    const reglas = [
      regla({ Reg_Cod: 1, Reg_Es_Global: true, Reg_Origen: "todos", Reg_Prioridad: 1000 }),
      regla({ Reg_Cod: 2, Reg_Origen: "todos", Reg_Prioridad: 50 }),
      regla({ Reg_Cod: 3, Reg_Origen: "exa-relavera", Reg_Prioridad: 80 }),
      regla({ Reg_Cod: 4, Reg_Origen: "exa-ofsercont", Reg_Activa: false }),
    ];
    assert.equal(elegirReglaAplicable(reglas, "exa-relavera")?.Reg_Cod, 3);
    assert.equal(elegirReglaAplicable(reglas, "exa-ofsercont")?.Reg_Cod, 2);
    assert.equal(reglaAplicaAOrigen(reglas[3], "exa-ofsercont"), false);
  });

  it("parsea acciones únicas y descarta valores desconocidos", () => {
    assert.deepEqual(parseAcciones("plantear_solucion,foo,lanzar_agente_codigo,plantear_solucion"), [
      "plantear_solucion",
      "lanzar_agente_codigo",
    ]);
  });
});
