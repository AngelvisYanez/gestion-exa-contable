import { CAPACITACION_PROYECTOS } from "./capacitaciones-proyectos";
import { getPrisma } from "./db";
import { tasksDbDis } from "./empresa";
import { listAsignables } from "./tareas";

export class CapacitacionInvalidaError extends Error {}

export async function listResponsablesCapacitacion() {
  // Los dos proyectos usan el equipo de gestión del panel.
  const miembros = await listAsignables(tasksDbDis());
  return miembros.map(({ Per_Cod, Nombre }) => ({ Per_Cod, Nombre }));
}

function textoRequerido(value: unknown, max: number): string {
  const texto = typeof value === "string" ? value.trim() : "";
  if (!texto || texto.length > max) {
    throw new CapacitacionInvalidaError("Completa título, empresa y cliente.");
  }
  return texto;
}

export async function crearCapacitacion(
  datos: {
    titulo?: unknown;
    empresa?: unknown;
    cliente?: unknown;
    proyecto?: unknown;
    responsablePerCod?: unknown;
    inicio?: unknown;
    duracionMin?: unknown;
  },
  actor: { perCod: number; usuCod: number; name: string },
  puedeDelegar: boolean,
) {
  const titulo = textoRequerido(datos.titulo, 255);
  const empresa = textoRequerido(datos.empresa, 180);
  const cliente = textoRequerido(datos.cliente, 180);
  const proyecto = CAPACITACION_PROYECTOS.find(({ id }) => id === datos.proyecto)?.id;
  if (!proyecto) throw new CapacitacionInvalidaError("Proyecto inválido.");

  const responsable = puedeDelegar ? Number(datos.responsablePerCod) : actor.perCod;
  if (!puedeDelegar && !responsable) {
    throw new CapacitacionInvalidaError("Tu cuenta necesita una ficha de personal para crear capacitaciones.");
  }
  if (!Number.isSafeInteger(responsable) || responsable < 1) {
    throw new CapacitacionInvalidaError("Selecciona quién hará la capacitación.");
  }
  const inicio = new Date(typeof datos.inicio === "string" ? datos.inicio : NaN);
  const duracion = Number(datos.duracionMin);
  if (!Number.isFinite(inicio.getTime()) || !Number.isSafeInteger(duracion) || duracion < 1 || duracion > 10080) {
    throw new CapacitacionInvalidaError("Fecha o duración inválida.");
  }

  const miembro = puedeDelegar
    ? (await listResponsablesCapacitacion()).find(({ Per_Cod }) => Per_Cod === responsable)
    : { Nombre: actor.name };
  if (!miembro) throw new CapacitacionInvalidaError("El responsable no pertenece al equipo de gestión.");

  await getPrisma("exa").$executeRaw`
    INSERT INTO aud_capacitaciones (Cap_Titulo, Cap_Empresa, Cap_Cliente, Cap_Proyecto,
      Cap_Responsable_Per_Cod, Cap_Responsable_Nombre, Cap_Inicio, Cap_Duracion_Min,
      Cap_Creador, Cap_Creada, Cap_Actualizada)
    VALUES (${titulo}, ${empresa}, ${cliente}, ${proyecto}, ${responsable}, ${miembro.Nombre},
      ${inicio}, ${duracion}, ${actor.usuCod}, NOW(), NOW())`;
}
