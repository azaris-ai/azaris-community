// The app's names, from its plain CommonJS shell.
declare module "*/identity.cjs" {
  interface Identity {
    nativeHost: string | null;
    extension: { id: string; url: string | null } | null;
  }
  const shell: { stampedIdentity(platform: string, pkg?: { azarisOfficialRelease: boolean }): Identity };
  export default shell;
}
declare module "*/build.mjs" {
  export function manifestFor(official: boolean): chrome.runtime.ManifestV3;
}
