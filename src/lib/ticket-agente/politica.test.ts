import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  accionAutomaticaParaTicket,
  accionesManualesSegunCategoria,
  categoriaEfectiva,
  puedeLanzarCodigoAutomatico,
} from "./politica";
import type { TicketAgenteClasificacion, TicketAgenteRegla } from "./types";

function regla(partial: Partial<TicketAgenteRegla> = {}): TicketAgenteRegla {
  return {
    Reg_Cod: 1,
    Reg_Nombre: "Regla",
    Reg_Activa: true,
    Reg_Origen: "todos",
    Reg_Modo: "automatico",
    Reg_Acciones: ["plantear_solucion", "lanzar_agente_codigo", "resolver_automaticamente"],
    Reg_Accion_Guia: "plantear_guia",
    Reg_Accion_Codigo: "resolver_automaticamente",
    Reg_Destino: "equipo",
    Reg_Grupo_ChatId: null,
    Reg_Notificar_Cliente: false,
    Reg_Notificar_Guia: true,
    Reg_Destino_Guia: "ambos",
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

function clasif(partial: Partial<TicketAgenteClasificacion>): TicketAgenteClasificacion {
  return {
    categoria: "codigo",
    confianza: 0.9,
    motivo: "prueba",
    fuente: "heuristica",
    reclasificadaManual: false,
    ...partial,
  };
}

describe("política por tipo de ticket", () => {
  it("nunca autoriza agente de código automático para guía de uso", () => {
    const guia = clasif({ categoria: "guia_uso", confianza: 0.95 });
    assert.equal(puedeLanzarCodigoAutomatico(guia, regla()), false);
    assert.equal(accionAutomaticaParaTicket(regla(), guia), "plantear_guia");
  });

  it("trata como guía un código con certeza bajo el umbral", () => {
    const baja = clasif({ categoria: "codigo", confianza: 0.4 });
    assert.equal(categoriaEfectiva(baja, regla({ Reg_Umbral_Codigo: 70 })), "guia_uso");
    assert.equal(puedeLanzarCodigoAutomatico(baja, regla()), false);
    assert.equal(accionAutomaticaParaTicket(regla({ Reg_Accion_Guia: "solo_notificar" }), baja), "solo_notificar");
  });

  it("usa la acción de código configurada cuando la clasificación es codigo con certeza alta", () => {
    const codigo = clasif({ categoria: "codigo", confianza: 0.88 });
    assert.equal(puedeLanzarCodigoAutomatico(codigo, regla()), true);
    assert.equal(accionAutomaticaParaTicket(regla(), codigo), "resolver_automaticamente");
    assert.deepEqual(accionesManualesSegunCategoria(regla(), "guia_uso"), [
      "plantear_guia",
      "solo_notificar",
      "reenviar_whatsapp",
    ]);
  });
});
