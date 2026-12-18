import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseFragment, serialize, defaultTreeAdapter as html } from "parse5";
import { capturesRoot, saveEvidenciaBytes, toPublicCaptureUrl } from "./captures";
import { EVIDENCIA_MAX_BYTES, isAllowedEvidenciaExt, isImagePath, mimeForExt } from "./evidencia-files";

const namespace = createHash("sha256").update(capturesRoot()).digest("hex").slice(0, 16);
const root = path.join(os.tmpdir(), `exa-tareas-adjuntos-${namespace}`);
const draftUrl = "/api/tareas/adjuntos-temporales?id=";
const maxAge = 24 * 60 * 60 * 1000;
const idPattern = /^[a-f0-9-]{36}$/;
let lastCleanup = 0;

export class AdjuntoTemporalError extends Error {}

function userDirectory(usuCod: number) {
  if (!Number.isSafeInteger(usuCod) || usuCod <= 0) throw new AdjuntoTemporalError("Usuario sin identificador.");
  return path.join(root, String(usuCod));
}

function removeDirectory(directory: string) {
  try {
    fs.rmSync(directory, { recursive: true, force: true });
  } catch (error) {
    console.error("No se pudo limpiar un adjunto temporal de tarea", error);
  }
}

function cleanExpired() {
  const now = Date.now();
  if (now - lastCleanup < 60 * 60 * 1000) return;
  lastCleanup = now;
  for (const owner of fs.readdirSync(root, { withFileTypes: true })) {
    if (!owner.isDirectory() || !/^\d+$/.test(owner.name)) continue;
    const ownerDir = path.join(root, owner.name);
    for (const entry of fs.readdirSync(ownerDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !idPattern.test(entry.name)) continue;
      const directory = path.join(ownerDir, entry.name);
      if (now - (fs.statSync(directory, { throwIfNoEntry: false })?.mtimeMs ?? now) > maxAge) {
        removeDirectory(directory);
      }
    }
  }
}

export async function stageTareaFile(usuCod: number, file: File) {
  const ext = path.extname(file.name).slice(1).toLowerCase();
  if (!isAllowedEvidenciaExt(ext)) throw new AdjuntoTemporalError("Formato de archivo no permitido.");
  if (!file.size || file.size > EVIDENCIA_MAX_BYTES) {
    throw new AdjuntoTemporalError("El archivo debe tener entre 1 byte y 12 MB.");
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const ownerDir = userDirectory(usuCod);
  fs.mkdirSync(ownerDir, { recursive: true, mode: 0o700 });
  cleanExpired();
  const id = randomUUID();
  const directory = path.join(ownerDir, id);
  fs.mkdirSync(directory, { mode: 0o700 });
  try {
    fs.writeFileSync(path.join(directory, `archivo.${ext}`), bytes, { mode: 0o600 });
    const nombre = path.basename(file.name, path.extname(file.name)).slice(0, 245);
    fs.writeFileSync(path.join(directory, "nombre"), `${nombre || "archivo"}.${ext}`, { mode: 0o600 });
  } catch (error) {
    removeDirectory(directory);
    throw error;
  }
  return { ruta: id, url: draftUrl + id, nombre: file.name, esImagen: isImagePath(file.name) };
}

export function readTareaDraft(usuCod: number, id: string) {
  if (!idPattern.test(id)) throw new AdjuntoTemporalError("Adjunto temporal inválido.");
  const directory = path.join(userDirectory(usuCod), id);
  const stat = fs.statSync(directory, { throwIfNoEntry: false });
  if (!stat || Date.now() - stat.mtimeMs > maxAge) {
    throw new AdjuntoTemporalError("El archivo temporal caducó. Vuelve a adjuntarlo.");
  }
  const file = fs.readdirSync(directory).find((name) => /^archivo\.[a-z0-9]+$/.test(name));
  if (!file) throw new AdjuntoTemporalError("El archivo temporal no está disponible.");
  const ext = path.extname(file).slice(1);
  return {
    directory,
    file: path.join(directory, file),
    nombre: fs.readFileSync(path.join(directory, "nombre"), "utf8"),
    mime: mimeForExt(ext),
  };
}

export function prepareTareaDrafts(usuCod: number, descripcion: string, ids: string[]) {
  if (!ids.length && !descripcion.includes(draftUrl)) return null;
  const drafts = new Map([...new Set(ids)].map((id) => [id, readTareaDraft(usuCod, id)]));
  const document = parseFragment(descripcion);
  const references: Array<{ id: string; attr: { value: string } }> = [];
  const nodes = [...document.childNodes];
  for (const node of nodes) {
    if (!html.isElementNode(node)) continue;
    nodes.push(...node.childNodes);
    const attribute = node.tagName === "img" ? "src" : node.tagName === "a" ? "href" : null;
    const attr = node.attrs.find((item) => item.name === attribute);
    if (!attr?.value.startsWith(draftUrl)) continue;
    const id = attr.value.slice(draftUrl.length);
    if (!drafts.has(id)) throw new AdjuntoTemporalError("Falta un archivo pegado. Vuelve a adjuntarlo.");
    references.push({ id, attr });
  }
  const saved = new Map<string, string>();
  const locks: string[] = [];
  return {
    persist(tarCod: number) {
      for (const draft of drafts.values()) {
        const lock = path.join(draft.directory, "guardando");
        try {
          fs.closeSync(fs.openSync(lock, "wx", 0o600));
          locks.push(lock);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "EEXIST" || code === "ENOENT") {
            throw new AdjuntoTemporalError("Este archivo temporal se está usando o caducó. Vuelve a adjuntarlo si es necesario.");
          }
          throw error;
        }
      }
      for (const [id, draft] of drafts) {
        saved.set(id, saveEvidenciaBytes(tarCod, draft.nombre, fs.readFileSync(draft.file)));
      }
      for (const { id, attr } of references) attr.value = toPublicCaptureUrl(saved.get(id));
      return { descripcion: serialize(document), adjuntos: [...saved.values()] };
    },
    commit() {
      for (const draft of drafts.values()) removeDirectory(draft.directory);
    },
    rollback() {
      for (const ruta of saved.values()) {
        const [fecha, nombre] = ruta.split("/").slice(-2);
        try {
          fs.rmSync(path.join(capturesRoot(), "evidencias", fecha, nombre), { force: true });
        } catch (error) {
          console.error("No se pudo revertir una evidencia de tarea nueva", error);
        }
      }
      for (const lock of locks) {
        try {
          fs.rmSync(lock, { force: true });
        } catch (error) {
          console.error("No se pudo liberar un archivo temporal de tarea", error);
        }
      }
    },
  };
}
