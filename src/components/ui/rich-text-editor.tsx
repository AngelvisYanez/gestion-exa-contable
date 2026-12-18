"use client";

import { useEffect, useId, useRef, useState } from "react";
import { EditorContent, Node, useEditor, type Editor, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import Image from "@tiptap/extension-image";
import {
  Bold,
  Heading2,
  Italic,
  Link2,
  List,
  ListOrdered,
  Underline as UnderlineIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { clipboardAttachments, normalizePastedFile } from "./rich-text-clipboard";
import { filterMentions, Mencion, readMention, type MentionOption } from "./rich-text-mentions";
import { sanitizeRichHtml } from "./rich-text";

type PastedFile = { url: string; nombre: string; esImagen: boolean };
type UploadJob = { id: string; file: File; pending: boolean; error?: string; saved?: PastedFile };

const AdjuntoEnCarga = Node.create({
  name: "adjuntoEnCarga",
  inline: true,
  group: "inline",
  atom: true,
  addAttributes() {
    return { id: { default: "" }, nombre: { default: "" } };
  },
  renderHTML({ node }) {
    return ["span", { "data-adjunto-pendiente": node.attrs.id }, node.attrs.nombre];
  },
});

function uploadPosition(editor: Editor, id: string) {
  let position: { from: number; to: number } | undefined;
  editor.state.doc.descendants((node, from) => {
    if (node.type.name === "adjuntoEnCarga" && node.attrs.id === id) {
      position = { from, to: from + node.nodeSize };
    }
  });
  return position;
}

function stripPastedMentions(value: string) {
  if (!value.includes("data-mencion-usuario")) return value;
  const template = document.createElement("template");
  template.innerHTML = value;
  for (const span of template.content.querySelectorAll("span[data-mencion-usuario]")) {
    span.removeAttribute("data-mencion-usuario");
  }
  return template.innerHTML;
}

type Props = {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  minHeight?: string;
  /** Sube una imagen o documento pegado y devuelve la URL pública. */
  uploadFile?: (file: File, html: string) => Promise<PastedFile | null>;
  onUploadStateChange?: (pending: number) => void;
  onUploadError?: (message: string) => void;
  mentionSource?: string;
};

function ToolbarBtn({
  active,
  disabled,
  onClick,
  label,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant={active ? "secondary" : "ghost"}
      size="sm"
      className="h-8 w-8 p-0"
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      title={label}
    >
      {children}
    </Button>
  );
}

export function RichTextEditor({
  value,
  onChange,
  placeholder = "Escribe la descripcion...",
  disabled,
  className,
  minHeight = "140px",
  uploadFile,
  onUploadStateChange,
  onUploadError,
  mentionSource,
}: Props) {
  const uploadRef = useRef(uploadFile);
  uploadRef.current = uploadFile;
  const stateRef = useRef(onUploadStateChange);
  stateRef.current = onUploadStateChange;
  const errorRef = useRef(onUploadError);
  errorRef.current = onUploadError;
  const editorRef = useRef<Editor | null>(null);
  const jobs = useRef(new Map<string, UploadJob>());
  const nextJob = useRef(0);
  const [visibleJobs, setVisibleJobs] = useState<UploadJob[]>([]);
  const [mention, setMention] = useState<ReturnType<typeof readMention>>(null);
  const [mentionData, setMentionData] = useState<{ url: string; options: MentionOption[]; error?: string } | null>(null);
  const [activeOption, setActiveOption] = useState(0);
  const dismissedMention = useRef<string | null>(null);
  const listId = useId();
  const optionsRef = useRef({ enabled: false, options: [] as MentionOption[], active: 0 });
  const options = mention && mentionData?.url === mentionSource
    ? filterMentions(mentionData?.options || [], mention.query)
    : [];
  optionsRef.current = { enabled: !!mentionSource && !!mention && !disabled, options, active: activeOption };

  const refreshJobs = (ed: Editor) => {
    if (!jobs.current.size || ed.isDestroyed) return;
    const active = [...jobs.current.values()].filter(({ id }) => uploadPosition(ed, id));
    setVisibleJobs(active);
    stateRef.current?.(active.length);
  };

  const finishUpload = async (ed: Editor, job: UploadJob) => {
    const upload = uploadRef.current;
    if (!upload || ed.isDestroyed || !uploadPosition(ed, job.id)) {
      job.pending = false;
      return;
    }
    job.pending = true;
    job.error = undefined;
    refreshJobs(ed);
    try {
      const saved = job.saved || await upload(job.file, ed.getHTML());
      if (!saved) throw new Error(`No se pudo adjuntar ${job.file.name}.`);
      job.saved = saved;
      if (ed.isDestroyed) return;
      const position = uploadPosition(ed, job.id);
      if (!position) return;
      const content: JSONContent = saved.esImagen
        ? { type: "image", attrs: { src: saved.url, alt: saved.nombre } }
        : {
            type: "text",
            text: saved.nombre,
            marks: [{ type: "link", attrs: { href: saved.url, target: "_blank", rel: "noreferrer" } }],
          };
      if (!ed.chain().setMeta("addToHistory", false).insertContentAt(position, content, { updateSelection: false }).run()) {
        throw new Error(`No se pudo insertar ${saved.nombre} en el editor.`);
      }
    } catch (error) {
      if (ed.isDestroyed || !uploadPosition(ed, job.id)) return;
      job.error = error instanceof Error ? error.message : `No se pudo adjuntar ${job.file.name}.`;
      errorRef.current?.(job.error);
    } finally {
      job.pending = false;
      refreshJobs(ed);
    }
  };

  const insertFiles = async (files: File[], ed: Editor) => {
    const batch = files.map((file) => ({
      id: String(++nextJob.current),
      file: normalizePastedFile(file),
      pending: true,
    }));
    for (const job of batch) jobs.current.set(job.id, job);
    ed.commands.insertContent(batch.map(({ id, file }) => ({
      type: "adjuntoEnCarga",
      attrs: { id, nombre: file.name || "Archivo pegado" },
    })));
    refreshJobs(ed);
    for (const job of batch) await finishUpload(ed, job);
  };

  const insertMention = (ed: Editor, option: MentionOption) => {
    const range = readMention(ed);
    if (!range) return;
    ed.chain().focus().insertContentAt({ from: range.from, to: range.to }, [
      { type: "mencion", attrs: option },
      { type: "text", text: " " },
    ]).run();
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: false,
        underline: false,
      }),
      Underline,
      Image.configure({ inline: false, allowBase64: false }),
      AdjuntoEnCarga,
      Mencion,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: { class: "text-sky-700 underline font-semibold" },
      }),
      Placeholder.configure({ placeholder }),
    ],
    content: value || "",
    editable: !disabled,
    immediatelyRender: false,
    editorProps: {
      transformPastedHTML: stripPastedMentions,
      handlePaste: (view, event, slice) => {
        const ed = editorRef.current;
        if (!uploadRef.current || !ed?.isEditable) return false;
        const { files, html } = clipboardAttachments(event.clipboardData);
        if (!files.length) return false;
        event.preventDefault();
        if (html !== null) {
          const clean = sanitizeRichHtml(stripPastedMentions(html));
          if (clean.trim()) ed.commands.insertContent(clean);
        } else if (slice.content.size) {
          view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView());
        }
        void insertFiles(files, ed);
        return true;
      },
      handleDrop: (_view, event) => {
        const files = Array.from(event.dataTransfer?.files || []);
        if (!files.length || !uploadRef.current || !editorRef.current || !editorRef.current.isEditable) return false;
        event.preventDefault();
        const position = _view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (position) editorRef.current.commands.setTextSelection(position.pos);
        void insertFiles(files, editorRef.current);
        return true;
      },
      handleKeyDown: (_view, event) => {
        const { enabled, options: matches, active } = optionsRef.current;
        const ed = editorRef.current;
        if (!enabled || !ed || event.isComposing) return false;
        if (event.key === "Escape") {
          const range = readMention(ed);
          dismissedMention.current = range ? `${range.from}:${range.to}:${range.query}` : null;
          setMention(null);
          return true;
        }
        if (!matches.length) return false;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const direction = event.key === "ArrowDown" ? 1 : -1;
          setActiveOption((active + direction + matches.length) % matches.length);
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          insertMention(ed, matches[active] || matches[0]);
          return true;
        }
        return false;
      },
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        class: cn(
          "tiptap prose prose-sm max-w-none px-3 py-2 focus:outline-none",
          "min-h-[120px] text-sm leading-relaxed text-foreground",
          "[&_img]:my-2 [&_img]:max-h-64 [&_img]:max-w-full [&_img]:rounded-md",
          "[&_[data-mencion-usuario]]:rounded [&_[data-mencion-usuario]]:bg-sky-100 [&_[data-mencion-usuario]]:px-1 [&_[data-mencion-usuario]]:font-medium [&_[data-mencion-usuario]]:text-sky-900",
          "[&_[data-adjunto-pendiente]]:rounded [&_[data-adjunto-pendiente]]:bg-muted [&_[data-adjunto-pendiente]]:px-1"
        ),
        style: `min-height:${minHeight}`,
      },
    },
    onUpdate: ({ editor: ed }) => {
      const html = ed.isEmpty ? "" : ed.getHTML();
      onChange(html);
    },
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    const updateJobs = () => refreshJobs(editor);
    editor.on("update", updateJobs);
    return () => { editor.off("update", updateJobs); };
  }, [editor]);

  useEffect(() => {
    if (!editor || !mentionSource || disabled) return;
    const update = () => {
      const range = editor.isFocused ? readMention(editor) : null;
      const key = range ? `${range.from}:${range.to}:${range.query}` : null;
      if (key !== dismissedMention.current) dismissedMention.current = null;
      const next = key && !dismissedMention.current ? range : null;
      setMention((prev) => {
        if (prev?.from === next?.from && prev?.to === next?.to && prev?.query === next?.query) return prev;
        return next;
      });
    };
    editor.on("transaction", update);
    editor.on("focus", update);
    editor.on("blur", update);
    update();
    return () => {
      editor.off("transaction", update);
      editor.off("focus", update);
      editor.off("blur", update);
    };
  }, [editor, mentionSource, disabled]);

  useEffect(() => {
    setActiveOption(0);
  }, [mention?.from, mention?.query, mentionData]);

  const selectedOption = disabled ? undefined : options[activeOption] || options[0];
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const input = editor.view.dom;
    if (mentionSource) input.setAttribute("aria-autocomplete", "list");
    else input.removeAttribute("aria-autocomplete");
    if (selectedOption) {
      input.setAttribute("aria-controls", listId);
      input.setAttribute("aria-activedescendant", `${listId}-${selectedOption.id}`);
    } else {
      input.removeAttribute("aria-controls");
      input.removeAttribute("aria-activedescendant");
    }
  }, [editor, listId, mentionSource, selectedOption]);

  const consultMentions = !!mention && !disabled;
  useEffect(() => {
    if (!consultMentions || !mentionSource) return;
    const controller = new AbortController();
    fetch(mentionSource, { signal: controller.signal })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok || !body.success) throw new Error(body.message || "No se pudieron cargar los participantes.");
        setMentionData({ url: mentionSource, options: body.usuarios });
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setMentionData({ url: mentionSource, options: [], error: error.message });
        }
      });
    return () => controller.abort();
  }, [mentionSource, consultMentions]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  useEffect(() => {
    if (!editor) return;
    const current = editor.isEmpty ? "" : editor.getHTML();
    const next = value || "";
    if (current === next) return;
    // Evitar bucles al teclear: solo sincronizar si el valor externo cambia de verdad
    editor.commands.setContent(next, { emitUpdate: false });
  }, [value, editor]);

  const setLink = () => {
    if (!editor) return;
    const prev = editor.getAttributes("link").href as string | undefined;
    const url = window.prompt("URL del enlace", prev || "https://");
    if (url === null) return;
    if (!url.trim()) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    const href = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
  };

  return (
    <div
      className={cn(
        "overflow-hidden rounded-lg border border-input bg-background shadow-sm",
        disabled && "opacity-60",
        className
      )}
    >
      <div className="flex flex-wrap gap-0.5 border-b border-border/70 bg-muted/30 p-1">
        <ToolbarBtn
          label="Negrita"
          disabled={disabled}
          active={editor?.isActive("bold")}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          <Bold className="size-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          label="Cursiva"
          disabled={disabled}
          active={editor?.isActive("italic")}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          <Italic className="size-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          label="Subrayado"
          disabled={disabled}
          active={editor?.isActive("underline")}
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
        >
          <UnderlineIcon className="size-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          label="Titulo"
          disabled={disabled}
          active={editor?.isActive("heading", { level: 2 })}
          onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          <Heading2 className="size-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          label="Lista"
          disabled={disabled}
          active={editor?.isActive("bulletList")}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
        >
          <List className="size-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          label="Lista numerada"
          disabled={disabled}
          active={editor?.isActive("orderedList")}
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered className="size-3.5" />
        </ToolbarBtn>
        <ToolbarBtn label="Enlace" disabled={disabled} active={editor?.isActive("link")} onClick={setLink}>
          <Link2 className="size-3.5" />
        </ToolbarBtn>
      </div>
      <EditorContent editor={editor} />
      {!!visibleJobs.length && (
        <ul aria-label="Archivos pegados" className="space-y-1 border-t px-3 py-2 text-xs">
          {visibleJobs.map((job) => (
            <li key={job.id} className="flex flex-wrap items-center gap-2">
              <span role={job.error ? "alert" : "status"}>
                {job.error || (job.pending ? `Adjuntando ${job.file.name}…` : job.file.name)}
              </span>
              {!job.pending && editor && (
                <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => void finishUpload(editor, job)}>
                  Reintentar
                </Button>
              )}
              {editor && (
                <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => {
                  const position = uploadPosition(editor, job.id);
                  if (position) editor.commands.deleteRange(position);
                }}>
                  Quitar
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {mention && mentionSource && !disabled && editor && (
        <div className="border-t bg-background p-1 text-sm" onMouseDown={(event) => event.preventDefault()}>
          {options.length ? (
            <>
              <p className="px-2 py-1 text-xs text-muted-foreground">Las personas mencionadas podrán ver la tarea.</p>
              <div id={listId} role="listbox" aria-label="Personas para mencionar" className="max-h-44 overflow-y-auto">
                {options.map((option, index) => (
                  <button
                    key={option.id}
                    id={`${listId}-${option.id}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={activeOption === index}
                    className={cn("block w-full rounded px-2 py-1.5 text-left hover:bg-muted", activeOption === index && "bg-muted")}
                    onMouseEnter={() => setActiveOption(index)}
                    onClick={() => insertMention(editor, option)}
                  >
                    {option.nombre}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p role="status" className="px-2 py-1.5 text-muted-foreground">
              {mentionData?.url === mentionSource
                ? (mentionData.error || "No hay personas que coincidan.")
                : "Buscando personas…"}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
