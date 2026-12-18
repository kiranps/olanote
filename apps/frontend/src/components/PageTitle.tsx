import { useRef, useState } from "react";

const untitled = "Untitled";

type PageTitleProps = {
  title: string;
  focus: boolean;
  onRename: (title: string, previous: string) => void;
};

export function PageTitle({ title, focus, onRename }: PageTitleProps) {
  const [draft, setDraft] = useState(title);
  const [focusedFrom, setFocusedFrom] = useState<string>();
  const cancel = useRef(false);

  return (
    <input
      type="text"
      aria-label="Page title"
      className="page-title"
      // biome-ignore lint/a11y/noAutofocus: Focus follows an explicit new page action.
      autoFocus={focus}
      value={focusedFrom === undefined ? title : draft}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onFocus={(event) => {
        setFocusedFrom(title);
        setDraft(title);
        if (event.currentTarget.value === untitled)
          event.currentTarget.select();
      }}
      onBlur={() => {
        const previous = focusedFrom ?? title;
        const nextTitle = draft.trim() || untitled;
        if (!cancel.current && nextTitle !== previous)
          onRename(nextTitle, previous);
        cancel.current = false;
        setFocusedFrom(undefined);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          cancel.current = true;
          event.currentTarget.blur();
        }
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
}
