import assert from "node:assert/strict";
import { it } from "node:test";
import { eventVisibleToSession, type AppEvent } from "./events";
import { notificationTarget } from "./notif-links";
import { contenidoAvanceTarea, leerMenciones, validarMenciones } from "./tarea-menciones";
import { buildAvanceDescripcion } from "./avance-format";

const mention = '<span data-mencion-usuario="25">@María Pérez</span>';

it("reconoce menciones guardadas y excluye texto, ejemplos de código y comentarios", () => {
  const html = `<p>@María <em>${mention}</em></p><!-- ${mention} --><pre>${mention}</pre>`;
  assert.deepEqual(leerMenciones(html).elements.map(({ id }) => id), [25]);
});

it("no reprocesa una mención que ya figuraba en la descripción de la tarea", async () => {
  const actual = `<p>${mention} revisó el avance. ${mention}</p>`;
  const anterior = buildAvanceDescripcion({
    realizado: `<p>${mention}</p>`,
    adjuntos: ["gestion/adjuntos/monitoreo/evidencias/anterior.png"],
  });
  const resultado = await validarMenciones("exa", 10, actual, anterior);
  assert.deepEqual(resultado, { texto: actual, destinatarios: [], lectores: undefined });
  const removida = await validarMenciones("exa", 10, "<p>Descripción nueva</p>", anterior);
  assert.deepEqual(removida, { texto: "<p>Descripción nueva</p>", destinatarios: [], lectores: [] });
});

it("conserva el HTML del avance cuando una imagen o mención queda después del límite legacy", () => {
  const html = `<p>${"a".repeat(4200)}</p><p>${mention}</p><img src="/api/capturas/foto.png">`;
  assert.equal(contenidoAvanceTarea(html), html);
  assert.equal(contenidoAvanceTarea("a".repeat(4200)).length, 4000);
  assert.throws(() => contenidoAvanceTarea(`<p>${"á".repeat(24_001)}</p>`), /demasiado largo/);
});

it("entrega una mención únicamente al usuario destinatario con un enlace a la tarea", () => {
  const event: AppEvent = {
    id: "1", at: "", type: "tarea_mencion", titulo: "Prueba", kind: "tarea",
    tarCod: 40, usuCod: 25, title: "Mención", message: "Te mencionaron.",
  };
  assert.equal(eventVisibleToSession(event, { usuCod: 25, role: "developer" }), true);
  assert.equal(eventVisibleToSession(event, { usuCod: 10, role: "manager", perCod: 25 }), false);
  assert.equal(eventVisibleToSession(event, { usuCod: 20, role: "atencion" }), false);
  assert.equal(eventVisibleToSession({ ...event, usuCod: undefined }, { role: "manager" }), false);
  assert.equal(notificationTarget(event, { role: "developer" })?.href, "/tareas?detalle=40");
});
