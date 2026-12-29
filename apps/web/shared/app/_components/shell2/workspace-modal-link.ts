// The workspace shell opens its Integrations or Ways to talk modal from a URL
// marker: ?plugins=1 or
// ?talk=1, plus ?find= to start the modal's search with a term. Any modal
// can hand the customer to the other this way without holding a reference
// to it — e.g. "gmail" typed into Ways to talk opens Integrations already
// searching for it.

export type WorkspaceModal = "plugins" | "talk";

/** The current page with the marker for `which` (and `find`) set; call on
 * the client. */
export function workspaceModalHref(pathname: string, which: WorkspaceModal, find?: string): string {
  const params = new URLSearchParams(window.location.search);
  params.delete("plugins");
  params.delete("talk");
  params.delete("find");
  params.set(which, "1");
  if (find) params.set("find", find);
  return `${pathname}?${params.toString()}`;
}
