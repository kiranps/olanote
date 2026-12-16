import {
  BlockNoteSchema,
  createHeadingBlockSpec,
  defaultBlockSpecs,
  defaultStyleSpecs,
} from "@blocknote/core";
import { BlockNoteView } from "@blocknote/mantine";
import { useCreateBlockNote } from "@blocknote/react";
import "@blocknote/mantine/blocknoteStyles.css";

const schema = BlockNoteSchema.create({
  blockSpecs: {
    paragraph: defaultBlockSpecs.paragraph,
    heading: createHeadingBlockSpec({
      allowToggleHeadings: false,
      levels: [1, 2, 3],
    }),
    bulletListItem: defaultBlockSpecs.bulletListItem,
    numberedListItem: defaultBlockSpecs.numberedListItem,
    checkListItem: defaultBlockSpecs.checkListItem,
  },
  styleSpecs: {
    bold: defaultStyleSpecs.bold,
    italic: defaultStyleSpecs.italic,
  },
});

export type PageDocument = (typeof schema.PartialBlock)[];

type PageEditorProps = {
  initialContent: PageDocument | undefined;
  onChange: (document: PageDocument) => void;
};

export function PageEditor({ initialContent, onChange }: PageEditorProps) {
  const editor = useCreateBlockNote({
    schema,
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
