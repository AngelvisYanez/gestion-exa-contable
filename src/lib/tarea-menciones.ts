import { parseFragment, serialize, defaultTreeAdapter as html } from "parse5";
import { getPrisma } from "./db";
import { parseAvanceDescripcion } from "./avance-format";
import { listEmpresaUsuarios } from "./panel-usuarios";
import { listRolePermissions } from "./auth/role-permissions-db";
import { hasRolePermission } from "./auth/role-permissions";
import type { SessionData } from "./auth/session";
import { publishEvent } from "./events";
import type { EventoContexto } from "./event-context";

export type Mencionable = { id: number; nombre: string };

export class MencionInvalidaError extends Error {}

export function contenidoAvanceTarea(value: unknown) {
  const texto = String(value ?? "");
  if (!/^\s*</.test(texto)) return texto.slice(0, 4000);
  if (Buffer.byteLength(texto, "utf8") > 48_000) {
    throw new MencionInvalidaError("El contenido del avance es demasiado largo.");
  }
  return texto;
}

export async function descripcionDeTarea(db: string, tarCod: number) {
  const [tarea] = await getPrisma(db).$queryRawUnsafe<Array<{ descripcion: string | null }>>(
    `SELECT CONVERT(Tar_Descripcion USING utf8mb4) AS descripcion
     FROM aud_tareas WHERE Tar_Cod = ? AND Tar_Est = 'A' LIMIT 1`,
    tarCod
  );
  return tarea ?? null;
}

export async function usuariosMencionables(db: string, actor: number): Promise<Mencionable[]> {
  const [usuarios, permisos] = await Promise.all([
    listEmpresaUsuarios(db),
    listRolePermissions(db),
  ]);
  return usuarios.flatMap((usuario) => {
    const role = usuario.Pan_Rol;
    if (!role || usuario.Usu_Cod === actor || !hasRolePermission({ role, permissions: permisos[role] }, "tareas.ver")) return [];
    return [{ id: usuario.Usu_Cod, nombre: usuario.Nombre }];
  });
}

export function leerMenciones(value: string) {
  const document = parseFragment(value);
  const nodes = [...document.childNodes];
  const elements = [];
  for (const node of nodes) {
    if (!html.isElementNode(node)) continue;
    if (node.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
    if (["code", "pre", "script", "style", "template"].includes(node.tagName)) continue;
    nodes.push(...node.childNodes);
    if (node.tagName !== "span") continue;
    const id = node.attrs.find((attr) => attr.name === "data-mencion-usuario")?.value;
    const label = node.childNodes[0];
    if (!id || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) continue;
    if (node.childNodes.length !== 1 || !html.isTextNode(label) || !label.value.startsWith("@")) continue;
    elements.push({ id: Number(id), label, node });
  }
  return { document, elements };
}

export async function validarMenciones(
  db: string,
  actor: number,
  value: string,
  anterior?: string | null
) {
  const sinCambios = { texto: value, destinatarios: [] as number[], lectores: undefined as number[] | undefined };
  if (!value.includes("data-mencion-usuario") && !anterior?.includes("data-mencion-usuario")) return sinCambios;
  const { document, elements } = leerMenciones(value);
  const previas = new Set(leerMenciones(parseAvanceDescripcion(anterior).realizado).elements.map(({ id }) => id));
  const vigentes = new Set(elements.map(({ id }) => id));
  const nuevas = elements.filter(({ id }) => !previas.has(id));
  const retiradas = [...previas].some((id) => !vigentes.has(id));
  if (!nuevas.length) return retiradas ? { ...sinCambios, lectores: [...vigentes] } : sinCambios;
  const elegibles = new Map((await usuariosMencionables(db, actor)).map(({ id, nombre }) => [id, nombre]));
  const destinatarios = new Set<number>();
  for (const { id, label, node } of nuevas) {
    const nombre = elegibles.get(id);
    if (!nombre) throw new MencionInvalidaError(`La mención «${label.value.slice(0, 100)}» ya no está disponible. Quita la mención o elige otra persona.`);
    label.value = `@${nombre}`;
    node.attrs = [{ name: "data-mencion-usuario", value: String(id) }];
    destinatarios.add(id);
  }
  return { texto: serialize(document), destinatarios: [...destinatarios], lectores: [...vigentes] };
}

export function publicarMenciones(
  db: string,
  tarCod: number,
  actor: SessionData,
  destinatarios: number[],
  contexto: EventoContexto,
  enAvance = false
) {
  for (const usuCod of destinatarios) {
    if (usuCod === actor.usuCod) continue;
    publishEvent({
      ...contexto,
      type: "tarea_mencion",
      kind: "tarea",
      title: "Te mencionaron en una tarea",
      message: `${actor.name || "Alguien"} te mencionó en ${enAvance ? "un avance" : "la descripción"}.`,
      actor: actor.name,
      db,
      tarCod,
      usuCod,
    });
  }
}
