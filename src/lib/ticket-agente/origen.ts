import type { TicketAgenteOrigen } from "./types";

/** Detecta el ERP de origen a partir de la base donde vive el ticket. */
export function detectarOrigenTicket(dbOrigen: string | null | undefined): TicketAgenteOrigen {
  const id = String(dbOrigen || "")
    .trim()
    .toLowerCase();
  if (id === "relavera" || id.startsWith("relavera")) return "exa-relavera";
  return "exa-ofsercont";
}

export function repoParaOrigen(
  origen: TicketAgenteOrigen,
  overrideRef?: string | null
): { url: string; startingRef: string; proyecto: "ofsercont" | "relavera" } {
  const ref = String(overrideRef || "").trim();
  if (origen === "exa-relavera") {
    return {
      proyecto: "relavera",
      url: (process.env.EXA_RELAVERA_REPO || "https://gitlab.com/exacontable/exa-relavera.git").trim(),
      startingRef: ref || (process.env.EXA_RELAVERA_CURSOR_REF || "desarrollo").trim(),
    };
  }
  return {
    proyecto: "ofsercont",
    url: (process.env.EXA_OFSERCONT_REPO || "https://gitlab.com/exacontable/exa-ofsercont").trim(),
    startingRef: ref || (process.env.EXA_OFSERCONT_CURSOR_REF || "copia_server").trim(),
  };
}
