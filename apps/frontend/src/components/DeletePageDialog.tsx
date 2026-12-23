import { useEffect, useId, useRef } from "react";

type DeletePageDialogProps = {
  title: string;
  subpageCount: number;
  onCancel: () => void;
  onConfirm: () => void;
};

export function DeletePageDialog({
  title,
  subpageCount,
  onCancel,
  onConfirm,
}: DeletePageDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const message =
    subpageCount > 0
      ? `Delete “${title}” and its ${subpageCount} subpages permanently?`
      : `Delete “${title}” permanently?`;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div className="confirm-content">
        <h2 id={titleId}>Delete page?</h2>
        <p>{message}</p>
        <div className="confirm-actions">
          <button type="button" className="confirm-cancel" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="confirm-delete" onClick={onConfirm}>
            Delete
          </button>
        </div>
      </div>
    </dialog>
  );
}
