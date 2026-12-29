"use client";

import { useId, type KeyboardEvent, type ReactNode } from "react";

export type WorkspaceChoice<Id extends string = string> = {
  id: Id;
  label: string;
  icon: ReactNode;
  description?: string;
};

export type WorkspaceSwitcherProps<Id extends string> = {
  label?: string;
  choices: readonly WorkspaceChoice<Id>[];
  current: Id;
  onChange: (id: Id) => void;
  onDismiss: () => void;
};

// A group of mutually exclusive destinations within the host's menu. The host
// owns dismissal and routing, including whether a switch needs confirmation.
export function WorkspaceSwitcher<Id extends string>({
  label = "Workspace",
  choices,
  current,
  onChange,
  onDismiss,
}: WorkspaceSwitcherProps<Id>) {
  const heading = useId();

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
    const index = rows.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    let next;
    switch (event.key) {
      case "ArrowDown": next = (index + 1) % rows.length; break;
      case "ArrowUp": next = (index + rows.length - 1) % rows.length; break;
      case "Home": next = 0; break;
      case "End": next = rows.length - 1; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    rows[next].focus();
  }

  if (!choices.length) return null;
  return (
    <div role="group" aria-labelledby={heading} className="az-workspace-switcher" onKeyDown={navigate}>
      <p id={heading}>{label}</p>
      {choices.map(({ id, label, description, icon }) => (
        <button type="button" key={id} role="menuitemradio" aria-checked={id === current}
          onClick={() => {
            onDismiss();
            if (id !== current) onChange(id);
          }}
        >
          <span aria-hidden="true">
            {id === current ? (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m5 12 4 4L19 6" />
              </svg>
            ) : icon}
          </span>
          <span>
            <span>{label}</span>
            {description && <small>{description}</small>}
          </span>
        </button>
      ))}
    </div>
  );
}
