/** The app a tool belongs to when nothing in tool-icons knows it. An app that
 * reaches many more has a file of this name of its own. */
export const toolApp = (_tool: string): { name: string; action: string; logo?: string } | null => null;
