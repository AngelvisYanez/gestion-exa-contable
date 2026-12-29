import assert from "node:assert/strict";
import { it } from "node:test";
import { diasHasta, resumirPeriodos } from "./monitoreo-inicio";

// 02:00 UTC del 10 todavía es día 9 en Ecuador.
const AHORA = new Date("2026-12-10T02:00:00Z");

it("cuenta los días en hora de Ecuador", () => {
  assert.deepEqual(diasHasta(AHORA, 3), ["2026-12-07", "2026-12-08", "2026-12-09"]);
});

it("compara la semana con la anterior e ignora lo que queda fuera", () => {
  const r = resumirPeriodos(["2026-12-09", "2026-12-09", "2026-12-03", "2026-12-02", "2026-11-26", "2026-11-25", "2026-12-10"], AHORA);
  assert.equal(r.hoy, 2);
  assert.equal(r.semana, 3);
  assert.equal(r.semana_anterior, 2);
  assert.equal(r.dias.length, 7);
  assert.deepEqual(r.dias[0], { fecha: "2026-12-03", n: 1 });
});
