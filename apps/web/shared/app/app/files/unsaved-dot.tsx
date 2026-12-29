/** Marks a file, or the section it is in, that holds an unsaved edit. */
export function UnsavedDot() {
  return (
    <i
      role="img"
      aria-label="Unsaved changes"
      title="Unsaved changes"
      className="size-1.5 shrink-0 rounded-full bg-primary"
    />
  );
}
