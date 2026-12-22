import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clasificarTicketHeuristico } from "./clasificacion";

describe("clasificación heurística guia_uso vs codigo", () => {
  it("marca como guía una duda de menú o de cómo usar una opción", () => {
    const result = clasificarTicketHeuristico({
      Tic_Titulo: "No encuentro dónde está la opción de retenciones",
      Tic_Descripcion: "¿Cómo uso el menú de configuración? Necesito una guía paso a paso.",
      Proceso: "Consultar",
      Modulo: "Contabilidad",
    });
    assert.equal(result.categoria, "guia_uso");
    assert.equal(result.fuente, "heuristica");
    assert.ok(result.confianza >= 0.55);
  });

  it("marca como código un error o fallo técnico", () => {
    const result = clasificarTicketHeuristico({
      Tic_Titulo: "Error fatal al guardar factura",
      Tic_Descripcion: "Sale excepción PHP y no graba. Pantalla en blanco.",
      Proceso: "Crear",
      Modulo: "Facturación",
    });
    assert.equal(result.categoria, "codigo");
  });

  it("ante duda trata el ticket como guía para no tocar código", () => {
    const result = clasificarTicketHeuristico({
      Tic_Titulo: "Consulta del cliente",
      Tic_Descripcion: "Revisar por favor",
      Proceso: null,
      Modulo: null,
    });
    assert.equal(result.categoria, "guia_uso");
    assert.ok(result.confianza < 0.5);
  });
});
