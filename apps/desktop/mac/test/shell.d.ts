// The app shell is plain CommonJS. These are the parts the tests compare with.
declare module "*/cloud-target.cjs" {
  const shell: { targets: Record<"production" | "beta", { origin: string }> };
  export default shell;
}
declare module "*/identity.cjs" {
  interface Identity {
    official: boolean;
    appId: string;
    bundle: string;
    nativeHost: string | null;
    extension: { id: string; url: string | null } | null;
  }
  const shell: { stampedIdentity(platform: string, pkg?: { azarisOfficialRelease: boolean }): Identity };
  export default shell;
}
