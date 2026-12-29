"use client";

import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Set by a page that sizes itself with container queries. Some browsers keep
 * a fixed box inside its container, so in there dialogs and menus are drawn
 * on the body instead of where their owner stands. */
export const OverlaysOnBody = createContext(false);

export function Overlay({ children }: { children: ReactNode }) {
  return useContext(OverlaysOnBody) ? createPortal(<div className="tw">{children}</div>, document.body) : children;
}
