# What the shared screens ask of this app

`apps/web/shared` is the hosted product's own code for the sidebar, the bar over a
page, the phone's lists, the chat, Speak, Integrations, Ways to talk, Files, Documents,
Routines, Memories, Review, Usage, Updates, Logs, Terminal, Activity and the first setup.
It imports what differs
between the two products as `@/…`. A file here answers such an import, and wins over a
file of the same name in `shared/` (`vite.config.ts` and `tsconfig.json`). Keep these small: anything both products do the same way
belongs in `shared/`.
