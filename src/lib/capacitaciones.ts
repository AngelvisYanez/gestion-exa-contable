import { CAPACITACION_PROYECTOS } from "./capacitaciones-proyectos";
import { getPrisma } from "./db";
import { tasksDbDis } from "./empresa";
import { listAsignables } from "./tareas";

export class CapacitacionInvalidaError extends Error {}

type DatosCapacitacion = {
  titulo?: unknown;
  empresa?: unknown;
  cliente?: unknown;
  proyecto?: unknown;
  responsablePerCod?: unknown;
  inicio?: unknown;
  duracionMin?: unknown;
};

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

async function validarCapacitacion(
  datos: DatosCapacitacion,
  responsablePropio?: { perCod: number; name: string },
) {
  const titulo = textoRequerido(datos.titulo, 255);
  const empresa = textoRequerido(datos.empresa, 180);
  const cliente = textoRequerido(datos.cliente, 180);
  const proyecto = CAPACITACION_PROYECTOS.find(({ id }) => id === datos.proyecto)?.id;
  if (!proyecto) throw new CapacitacionInvalidaError("Proyecto inválido.");

  const responsable = responsablePropio ? responsablePropio.perCod : Number(datos.responsablePerCod);
  if (responsablePropio && !responsable) {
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

  const miembro = responsablePropio
    ? { Nombre: responsablePropio.name }
    : (await listResponsablesCapacitacion()).find(({ Per_Cod }) => Per_Cod === responsable);
  if (!miembro) throw new CapacitacionInvalidaError("El responsable no pertenece al equipo de gestión.");

  return { titulo, empresa, cliente, proyecto, responsable, nombre: miembro.Nombre, inicio, duracion };
}

export async function crearCapacitacion(
  datos: DatosCapacitacion,
  actor: { perCod: number; usuCod: number; name: string },
  puedeDelegar: boolean,
) {
  const { titulo, empresa, cliente, proyecto, responsable, nombre, inicio, duracion } =
    await validarCapacitacion(datos, puedeDelegar ? undefined : actor);

  await getPrisma("exa").$executeRaw`
    INSERT INTO aud_capacitaciones (Cap_Titulo, Cap_Empresa, Cap_Cliente, Cap_Proyecto,
      Cap_Responsable_Per_Cod, Cap_Responsable_Nombre, Cap_Inicio, Cap_Duracion_Min,
      Cap_Creador, Cap_Creada, Cap_Actualizada)
    VALUES (${titulo}, ${empresa}, ${cliente}, ${proyecto}, ${responsable}, ${nombre},
      ${inicio}, ${duracion}, ${actor.usuCod}, NOW(), NOW())`;
}

export async function actualizarCapacitacion(id: number, datos: DatosCapacitacion): Promise<boolean> {
  const { titulo, empresa, cliente, proyecto, responsable, nombre, inicio, duracion } =
    await validarCapacitacion(datos);

  const prisma = getPrisma("exa");
  const count = await prisma.$executeRaw`
    UPDATE aud_capacitaciones
    SET Cap_Titulo = ${titulo}, Cap_Empresa = ${empresa}, Cap_Cliente = ${cliente},
        Cap_Proyecto = ${proyecto}, Cap_Responsable_Per_Cod = ${responsable},
        Cap_Responsable_Nombre = ${nombre}, Cap_Inicio = ${inicio},
        Cap_Duracion_Min = ${duracion}, Cap_Actualizada = NOW()
    WHERE Cap_Cod = ${id}`;
  if (count > 0) return true;

  // Una edición idéntica dentro del mismo segundo puede devolver cero filas modificadas.
  const rows = await prisma.$queryRaw<Array<{ Cap_Cod: number }>>`
    SELECT Cap_Cod FROM aud_capacitaciones WHERE Cap_Cod = ${id} LIMIT 1`;
  return rows.length > 0;
}

export async function eliminarCapacitacion(id: number): Promise<boolean> {
  const count = await getPrisma("exa").$executeRaw`DELETE FROM aud_capacitaciones WHERE Cap_Cod = ${id}`;
  return count > 0;
}
