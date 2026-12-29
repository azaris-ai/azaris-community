/** What a file on the agent's machine is called, for people. A path the app
 * made itself carries the name encoded. */
export function fileName(path: string): string {
  const name = path.split("/").pop() || path;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}
