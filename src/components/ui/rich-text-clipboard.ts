import { EVIDENCIA_MAX_BYTES, isAllowedEvidenciaExt } from "@/lib/evidencia-files";

const extensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
  "text/markdown": "md",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

export function normalizePastedFile(file: File) {
  const extension = file.name.split(".").pop() || "";
  if (file.name.includes(".") && isAllowedEvidenciaExt(extension)) return file;
  const inferred = extensions[file.type];
  if (!inferred) return file;
  return new File([file], `${file.name || (file.type.startsWith("image/") ? "captura" : "archivo")}.${inferred}`, { type: file.type });
}

export function clipboardAttachments(data: DataTransfer | null) {
  if (!data) return { files: [], html: null };
  const files = Array.from(data.files ?? []).filter((file) => file.size > 0);
  if (!files.length) {
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file?.size) files.push(file);
    }
  }
  const source = data.getData("text/html");
  if (!/<img[\s>]/i.test(source)) return { files, html: null };
  const template = document.createElement("template");
  template.innerHTML = source;
  let binaryImages = files.filter((file) => file.type.startsWith("image/")).length;
  let changed = false;
  for (const image of Array.from(template.content.querySelectorAll("img"))) {
    const src = image.getAttribute("src") || "";
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([\w+/=\s]+)$/i.exec(src);
    if (!match && !/^(data|file|blob|cid):/i.test(src) && binaryImages <= 0) continue;
    if (binaryImages > 0) {
      binaryImages--;
    } else if (match) {
      const mime = match[1].toLowerCase();
      const name = `captura.${extensions[mime]}`;
      const encoded = match[2];
      try {
        if (encoded.length > Math.ceil(EVIDENCIA_MAX_BYTES / 3) * 4) {
          throw new Error("Imagen demasiado grande");
        }
        const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
        files.push(new File([bytes], name, { type: mime }));
      } catch {
        // La validación de carga presenta el archivo rechazado sin perder el texto pegado.
        files.push(new File([], name, { type: mime }));
      }
    }
    image.remove();
    changed = true;
  }
  return { files, html: changed ? template.innerHTML : null };
}
