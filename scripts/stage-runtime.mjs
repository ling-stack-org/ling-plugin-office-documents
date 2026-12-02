import { copyFile, cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { releaseInputs, verifyNativeReleaseSignature, verifyOpenSourceNativeBuild } from "./release-inputs.mjs";

const root = resolve(import.meta.dirname, "..");
const [platform, arch] = process.argv.slice(2);
const target = platform === "darwin" && arch === "arm64"
  ? "darwin-arm64/OfficeDriver.app"
  : platform === "win32" && arch === "x64" ? "win32-x64/ling-office-driver.exe" : undefined;
if (!target || process.platform !== platform || process.arch !== arch) {
  throw new Error("Build the Office driver on its target platform and architecture.");
}
const release = await releaseInputs(root);

const staging = await mkdtemp(resolve(tmpdir(), "ling-office-plugin-"));
try {
  await mkdir(resolve(staging, ".ling-plugin"));
  for (const name of [".ling-plugin/plugin.json", "mcp-server.json", "LICENSE"]) {
    await copyFile(resolve(root, name), resolve(staging, name));
  }
  const destination = resolve(staging, "runtime/office-driver", target);
  await mkdir(dirname(destination), { recursive: true });
  await cp(resolve(root, "dist/office-driver", target), destination, { recursive: true });
  const executable = platform === "darwin"
    ? resolve(destination, "Contents/MacOS/ling-office-driver")
    : destination;
  if (release.profile === "open-source") {
    verifyOpenSourceNativeBuild(executable, platform, destination);
    if (platform === "darwin") verifyDarwinEntitlements(destination);
  } else if (release.profile === "platform-signed") {
    verifyNativeReleaseSignature(destination, platform);
  }
  execFileSync(process.execPath,
    [resolve(root, "scripts/smoke-driver.mjs"), executable, ...(release.version ? [release.version] : [])],
    { stdio: "inherit" });
  if (platform === "darwin" && release.channel === "dev") {
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", destination], { stdio: "inherit" });
  }
  execFileSync(process.execPath, [
    resolve(root, "scripts/package-plugin.mjs"),
    "--root", staging,
    "--output", resolve(root, "dist/packages"),
    "--platform", platform,
    "--arch", arch,
    "--channel", release.channel,
    "--repository", "ling-stack-org/ling-plugin-office-documents",
    "--releaseTag", release.tag,
    "--sourceSha", release.sourceSha,
  ], { stdio: "inherit" });
} finally {
  await rm(staging, { recursive: true, force: true });
}

function verifyDarwinEntitlements(bundle) {
  const options = { encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 };
  const encoded = execFileSync("/usr/bin/codesign", ["--display", "--entitlements", "-", "--xml", bundle],
    { ...options, stdio: ["ignore", "pipe", "pipe"] });
  const args = ["-convert", "json", "-o", "-", "--"];
  const actual = JSON.parse(execFileSync("/usr/bin/plutil", [...args, "-"], { ...options, input: encoded }));
  const expectedPath = resolve(root, "native/office-driver/macos/entitlements.plist");
  const expected = JSON.parse(execFileSync("/usr/bin/plutil", [...args, expectedPath], options));
  if (!isDeepStrictEqual(actual, expected)) throw new Error("Office driver entitlements do not match the source.");
}
