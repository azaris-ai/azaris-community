// Stages what a Mac needs to run agents into apps/desktop/dist-host/<arch>/,
// which becomes Contents/Resources/host in the app:
//
//   azarisd                  the hosting daemon (services/azarisd, release build)
//   lima/bin/limactl         Lima, signed with the virtualization entitlement
//   lima/share/lima/...      the Linux guest agent and VM templates
//   lima/VERSION             read by azarisd's setup to version its root-owned copy
//   lima/MANIFEST            every Lima file's SHA-256. Its own is built into azarisd,
//                            whose setup (root) copies nothing else
//
// Only an official release runs this. Previews and source builds never host:
// azarisd accepts no app but the official one, and all of them would share its
// files in /Library.
//
// Hosting needs Apple silicon, so dist-host/x64 is empty. limactl is signed
// here, and electron-builder must skip it, because its entitlement and
// identifier are its own. With CSC_NAME that uses the same Developer ID as the
// app and the hardened runtime. Without it the signature is ad hoc, which is
// enough to boot a VM on the Mac that built it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const mac = join(dirname(fileURLToPath(import.meta.url)), "..");
const desktop = join(mac, "..");
const repo = join(desktop, "..", "..");
const out = join(desktop, "dist-host");

// Lima is pinned: a new version changes the VM's runtime under every agent.
// The digest is the release's SHA256SUMS line for the Darwin-arm64 tarball.
const LIMA_VERSION = "2.2.0";
const LIMA_SHA256 = "bbdef91774885a0d05f7b048c4eb89ae2bcf3a0c252ae7ca7934e63df76d93c3";

if (process.platform !== "darwin") {
  console.log("build-host: not macOS, skipped");
  process.exit(0);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "x64"), { recursive: true });
writeFileSync(join(out, "x64", ".keep"), "hosting needs Apple silicon\n");
const dst = join(out, "arm64");
mkdirSync(join(dst, "lima", "bin"), { recursive: true });
mkdirSync(join(dst, "lima", "share", "lima"), { recursive: true });

// Lima: the release tarball, checked against the pinned digest, cached.
const cache = join(homedir(), "Library/Caches/azaris-desktop-build");
mkdirSync(cache, { recursive: true });
const tarball = join(cache, `lima-${LIMA_VERSION}-Darwin-arm64.tar.gz`);
if (!existsSync(tarball)) {
  execFileSync("/usr/bin/curl", ["-fsSL", "-o", tarball + ".part", `https://github.com/lima-vm/lima/releases/download/v${LIMA_VERSION}/lima-${LIMA_VERSION}-Darwin-arm64.tar.gz`], { stdio: "inherit" });
  renameSync(tarball + ".part", tarball);
}
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const sum = sha256(readFileSync(tarball));
if (sum !== LIMA_SHA256) {
  rmSync(tarball);
  throw new Error(`Lima ${LIMA_VERSION} tarball sha256 ${sum} != pinned ${LIMA_SHA256}`);
}
const unpack = join(cache, `lima-${LIMA_VERSION}`);
rmSync(unpack, { recursive: true, force: true });
mkdirSync(unpack);
execFileSync("/usr/bin/tar", ["-xzf", tarball, "-C", unpack]);
// Only what a vz VM with a Linux guest needs: no Darwin guest agent, no
// external drivers (Mach-O plugins), no docker/podman/kubectl wrappers.
cpSync(join(unpack, "bin/limactl"), join(dst, "lima/bin/limactl"));
cpSync(join(unpack, "share/lima/lima-guestagent.Linux-aarch64.gz"), join(dst, "lima/share/lima/lima-guestagent.Linux-aarch64.gz"));
cpSync(join(unpack, "share/lima/templates"), join(dst, "lima/share/lima/templates"), { recursive: true });
writeFileSync(join(dst, "lima/VERSION"), LIMA_VERSION + "\n");

const { macSigner } = createRequire(import.meta.url)(join(desktop, "mac-signer.cjs"));
const signer = process.env.CSC_NAME
  ? macSigner(process.env.CSC_NAME, execFileSync("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" }))
  : null;
const signArgs = signer
  ? ["--force", "--sign", signer.hash, "--options", "runtime", "--timestamp"]
  : ["--force", "--sign", "-"];
execFileSync(
  "/usr/bin/codesign",
  [...signArgs, "--identifier", "ai.azaris.host.limactl", "--entitlements", join(mac, "resources/host/limactl.entitlements.plist"), join(dst, "lima/bin/limactl")],
  { stdio: "inherit" },
);

// After signing: limactl's bytes are final.
const manifest = readdirSync(join(dst, "lima"), { recursive: true, withFileTypes: true })
  .filter((f) => !f.isDirectory())
  .map((f) => {
    const file = join(f.parentPath, f.name);
    if (!f.isFile()) throw new Error(`${file} isn't a regular file: azarisd's setup won't copy it`);
    return `${sha256(readFileSync(file))}  ${relative(join(dst, "lima"), file)}\n`;
  })
  .sort()
  .join("");
writeFileSync(join(dst, "lima/MANIFEST"), manifest);

// azarisd: release build (no azarisd_dev tag), stamped with the app version and
// the Lima it ships with. The app restarts a daemon whose version isn't its
// own, so a wrong stamp would restart it at every launch.
const pkg = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
// The toolchain prepare.mjs builds with, whose license the app carries.
const go = { ...process.env, GOTOOLCHAIN: "go1.26.10" };
// -tags= drops any in GOFLAGS, such as azarisd_dev. The minimum version is the
// oldest macOS that can host. Without it the C parts target the build Mac's own.
// Go's build cache ignores MACOSX_DEPLOYMENT_TARGET, so it goes in the C flags.
const oldest = "-O2 -g -mmacosx-version-min=14.0";
execFileSync("go", ["build", "-tags=", "-trimpath", "-buildvcs=false", "-ldflags", `-s -w -X main.build=${pkg.version} -X main.limaSum=${sha256(manifest)}`, "-o", join(dst, "azarisd"), "./cmd/azarisd"], {
  cwd: join(repo, "services/azarisd"),
  env: { ...go, GOOS: "darwin", GOARCH: "arm64", CGO_ENABLED: "1", CGO_CFLAGS: oldest, CGO_LDFLAGS: oldest },
  stdio: "inherit",
});

// License texts of the Go modules inside limactl and the guest agent, for
// scripts/desktop_notices.py. Run outside a module so no go.mod changes.
const { lima } = JSON.parse(readFileSync(join(repo, "scripts/bundled_components.json"), "utf8"));
execFileSync("go", ["mod", "download", ...Object.keys(lima.go_modules)], { cwd: tmpdir(), env: go, stdio: "inherit" });

console.log(`built dist-host/arm64 (azarisd ${pkg.version}, Lima ${LIMA_VERSION}, limactl signed ${signer ? "with " + signer.authority : "ad hoc"})`);
