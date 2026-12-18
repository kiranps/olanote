import { BlockNoteView } from "@blocknote/mantine";
import { useCreateBlockNote } from "@blocknote/react";
import "@blocknote/mantine/blocknoteStyles.css";
import { editorSchema, type PageDocument } from "../editor-schema";

type PageEditorProps = {
  initialContent: PageDocument | undefined;
  onChange: (document: PageDocument) => void;
};

export function PageEditor({ initialContent, onChange }: PageEditorProps) {
  const editor = useCreateBlockNote({
    schema: editorSchema,
    initialContent,
    domAttributes: { editor: { "aria-label": "Page content" } },
  });

  return (
    <BlockNoteView
      className="page-editor"
      editor={editor}
      theme="light"
      onChange={() => onChange(editor.document)}
    />
  );
}

export type { PageDocument };
