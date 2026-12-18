import {
  EVIDENCIA_MAX_BYTES,
  isAllowedEvidenciaExt,
} from "@/lib/evidencia-files";

export type AdjuntoEditor = { ruta: string; url: string; nombre: string; esImagen: boolean };

export async function subirAdjuntoEditor(file: File, tarCod?: number): Promise<AdjuntoEditor> {
  const ext = file.name.split(".").pop() || "";
  if (!file.name.includes(".") || !isAllowedEvidenciaExt(ext)) {
    throw new Error(`"${file.name}": formato no permitido.`);
  }
  if (!file.size || file.size > EVIDENCIA_MAX_BYTES) {
    throw new Error(`"${file.name}" está vacío o supera 12 MB.`);
  }
  const data = new FormData();
  if (tarCod) data.set("Tar_Cod", String(tarCod));
  data.append(tarCod ? "files" : "file", file);
  const response = await fetch(tarCod ? "/api/evidencias" : "/api/tareas/adjuntos-temporales", {
    method: "POST",
    body: data,
  });
  const result = await response.json();
  const item = result.adjuntos?.[0];
  if (!response.ok || !result.success || !item?.ruta || !item?.url) {
    throw new Error(result.message || `No se pudo adjuntar ${file.name}.`);
  }
  return { ...item, nombre: item.nombre || file.name, esImagen: !!item.esImagen };
}

export function adjuntosEnEditor(value: string, adjuntos: Iterable<AdjuntoEditor>) {
  const template = document.createElement("template");
  template.innerHTML = value;
  const urls = new Set(
    Array.from(template.content.querySelectorAll("img[src], a[href]"), (node) =>
      node.getAttribute(node.tagName === "IMG" ? "src" : "href")
    )
  );
  return [...adjuntos].filter(({ url }) => urls.has(url)).map(({ ruta }) => ruta);
}

export function fuenteMenciones(tarCod?: number | null, avance = false) {
  const params = new URLSearchParams();
  if (tarCod) params.set("tarea", String(tarCod));
  if (avance) params.set("modo", "avance");
  return `/api/tareas/menciones?${params}`;
}
