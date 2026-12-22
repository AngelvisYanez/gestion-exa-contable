import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { seleccionarDestinatariosWhatsapp } from "./destinatarios";

const equipo = [
  { nombre: "Encargado", telefono: "0991112233" },
  { nombre: "Sin teléfono", telefono: null },
  { nombre: "Duplicado", telefono: "593991112233" },
];

describe("destinatarios WhatsApp del agente de tickets", () => {
  it("envía solo al equipo cuando el destino es equipo", () => {
    const dest = seleccionarDestinatariosWhatsapp({
      destino: "equipo",
      grupoChatId: "120363000@g.us",
      equipo,
    });
    assert.equal(dest.length, 1);
    assert.equal(dest[0]?.tipo, "equipo");
  });

  it("usa el grupo de la regla o el grupo de respaldo", () => {
    const conRegla = seleccionarDestinatariosWhatsapp({
      destino: "grupo",
      grupoChatId: "120363111@g.us",
      grupoFallback: "120363000@g.us",
      equipo,
    });
    assert.deepEqual(
      conRegla.map((d) => d.target),
      ["120363111@g.us"]
    );
    const conFallback = seleccionarDestinatariosWhatsapp({
      destino: "grupo",
      grupoChatId: "",
      grupoFallback: "120363000@g.us",
      equipo,
    });
    assert.equal(conFallback[0]?.target, "120363000@g.us");
  });

  it("combina equipo y grupo, y agrega al cliente solo si está activo", () => {
    const ambos = seleccionarDestinatariosWhatsapp({
      destino: "ambos",
      grupoChatId: "120363111@g.us",
      equipo,
      notificarCliente: false,
      clienteTel: "0987654321",
    });
    assert.deepEqual(
      ambos.map((d) => d.tipo),
      ["equipo", "grupo"]
    );
    const conCliente = seleccionarDestinatariosWhatsapp({
      destino: "ambos",
      grupoChatId: "120363111@g.us",
      equipo,
      notificarCliente: true,
      clienteTel: "0987654321",
    });
    assert.equal(conCliente.at(-1)?.tipo, "cliente");
  });
});
