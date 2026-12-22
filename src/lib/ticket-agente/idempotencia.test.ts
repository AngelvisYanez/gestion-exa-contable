import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accionesAutomaticasPendientes, debeOmitirEjecucionAutomatica } from "./idempotencia";

const ticket = { ticCod: 42, db: "exa" };

describe("idempotencia del modo automático", () => {
  it("omite una acción ya exitosa o en curso para el mismo ticket", () => {
    assert.equal(
      debeOmitirEjecucionAutomatica(
        [{ Tic_Cod: 42, Tic_Db: "exa", Eje_Accion: "plantear_solucion", Eje_Estado: "ok", Eje_Modo: "automatico" }],
        ticket,
        "plantear_solucion"
      ),
      true
    );
    assert.equal(
      debeOmitirEjecucionAutomatica(
        [{ Tic_Cod: 42, Tic_Db: "exa", Eje_Accion: "plantear_solucion", Eje_Estado: "en_curso", Eje_Modo: "automatico" }],
        ticket,
        "plantear_solucion"
      ),
      true
    );
  });

  it("permite reintentar si la ejecución anterior falló y no mezcla tickets", () => {
    assert.equal(
      debeOmitirEjecucionAutomatica(
        [{ Tic_Cod: 42, Tic_Db: "exa", Eje_Accion: "plantear_solucion", Eje_Estado: "error", Eje_Modo: "automatico" }],
        ticket,
        "plantear_solucion"
      ),
      false
    );
    assert.equal(
      debeOmitirEjecucionAutomatica(
        [{ Tic_Cod: 99, Tic_Db: "exa", Eje_Accion: "plantear_solucion", Eje_Estado: "ok", Eje_Modo: "automatico" }],
        ticket,
        "plantear_solucion"
      ),
      false
    );
  });

  it("deja pendientes solo las acciones que aún no corrieron", () => {
    const pendientes = accionesAutomaticasPendientes(
      ["plantear_solucion", "lanzar_agente_codigo"],
      [{ Tic_Cod: 42, Tic_Db: "exa", Eje_Accion: "plantear_solucion", Eje_Estado: "ok", Eje_Modo: "automatico" }],
      ticket
    );
    assert.deepEqual(pendientes, ["lanzar_agente_codigo"]);
  });
});
