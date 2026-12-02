import { readFile } from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";

export async function releaseInputs(root) {
  const explicitTag = process.env.LING_PLUGIN_RELEASE_TAG;
  const profile = process.env.LING_PLUGIN_RELEASE_PROFILE || "platform-signed";
  if (profile !== "platform-signed" && profile !== "open-source") {
    throw new Error("Unsupported plugin release profile.");
  }
  if (!explicitTag || explicitTag === "local-dev") {
    if (profile === "open-source") throw new Error("Open-source release packaging requires a stable tag.");
    return { tag: "local-dev", channel: "dev", sourceSha: process.env.GITHUB_SHA ?? "local" };
  }
  const [manifest, packageJson] = await Promise.all(
    [".ling-plugin/plugin.json", "package.json"].map(async (name) => JSON.parse(await readFile(join(root, name), "utf8"))),
  );
  if (!/^v\d+\.\d+\.\d+$/u.test(explicitTag) || explicitTag !== `v${manifest.version}`
    || manifest.version !== packageJson.version) {
    throw new Error("Release tag must match the stable plugin manifest version.");
  }
  const git = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const sourceSha = git(["rev-parse", "HEAD"]);
  if (git(["status", "--porcelain", "--untracked-files=no"])
    || process.env.GITHUB_SHA && process.env.GITHUB_SHA !== sourceSha) {
    throw new Error("Release packaging requires the selected clean source commit.");
  }
  return { tag: explicitTag, version: manifest.version, channel: "stable", sourceSha, profile };
}

export function verifyOpenSourceNativeBuild(executable, platform, signedPath = executable) {
  const options = { encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 };
  if (platform === "darwin") {
    const arch = execFileSync("/usr/bin/lipo", ["-archs", executable], options).trim();
    if (arch !== "arm64") throw new Error("The native file must be an arm64 Mach-O.");
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--all-architectures", signedPath], options);
    const observed = spawnSync("/usr/bin/codesign", ["--display", "--verbose=4", signedPath], options);
    if (observed.error) throw observed.error;
    const details = observed.stderr;
    if (observed.status !== 0 || !/^Signature=adhoc$/mu.test(details)
      || !/^TeamIdentifier=not set$/mu.test(details) || /linker-signed/u.test(details)) {
      throw new Error("The native file must have an explicit ad-hoc macOS signature.");
    }
    return "adhoc";
  }
  if (platform !== "win32") throw new Error("Unsupported native release platform.");
  runWindowsVerification(executable, [
    "$ErrorActionPreference = 'Stop'",
    "$path = $env:LING_PLUGIN_RELEASE_VERIFY_PATH",
    "$read = [System.IO.BinaryReader]::new([System.IO.File]::OpenRead($path))",
    "try {",
    "  if ($read.ReadUInt16() -ne 0x5a4d) { throw 'Missing DOS header.' }",
    "  $read.BaseStream.Position = 0x3c",
    "  $offset = $read.ReadInt32()",
    "  if ($offset -lt 64 -or $offset -gt ($read.BaseStream.Length - 26)) { throw 'Invalid PE offset.' }",
    "  $read.BaseStream.Position = $offset",
    "  if ($read.ReadUInt32() -ne 0x00004550 -or $read.ReadUInt16() -ne 0x8664) { throw 'Expected x64 PE executable.' }",
    "  $read.BaseStream.Position = $offset + 24",
    "  if ($read.ReadUInt16() -ne 0x020b) { throw 'Expected PE32+ optional header.' }",
    "  $read.BaseStream.Position = $offset + 22",
    "  $characteristics = $read.ReadUInt16()",
    "  if (($characteristics -band 0x0002) -eq 0 -or ($characteristics -band 0x2000) -ne 0) { throw 'Expected a PE application.' }",
    "} finally { $read.Dispose() }",
    "$signature = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $path",
    "if ($signature.Status -ne 'NotSigned' -or $signature.SignerCertificate) { throw 'Expected an unsigned PE executable.' }",
  ]);
  return "unsigned";
}

export function verifyNativeReleaseSignature(path, platform) {
  if (platform === "darwin") {
    const team = process.env.LING_PLUGIN_DARWIN_TEAM_ID;
    if (!/^[A-Z0-9]{10}$/u.test(team ?? "")) throw new Error("Release Team ID is required.");
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--all-architectures",
      `-R=anchor apple generic and certificate leaf[subject.OU] = "${team}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`,
      path], { stdio: "inherit", timeout: 30_000 });
    return;
  }
  const expected = process.env.LING_PLUGIN_WINDOWS_SIGNER_SHA256;
  if (!/^[a-f0-9]{64}$/u.test(expected ?? "")) throw new Error("Release certificate SHA-256 is required.");
  const actual = runWindowsVerification(path, [
    "$ErrorActionPreference = 'Stop'",
    "$signature = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $env:LING_PLUGIN_RELEASE_VERIFY_PATH",
    "if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or !$signature.TimeStamperCertificate) { exit 1 }",
    "$digest = [System.Security.Cryptography.SHA256]::Create().ComputeHash($signature.SignerCertificate.RawData)",
    "[BitConverter]::ToString($digest).Replace('-', '').ToLowerInvariant()",
  ]).trim();
  if (actual !== expected) throw new Error("The native file's release signer does not match the reviewed certificate.");
}

function runWindowsVerification(path, lines) {
  const systemRoot = process.env.SystemRoot;
  if (!/^[A-Za-z]:\\/u.test(systemRoot ?? "")) throw new Error("Windows SystemRoot is required.");
  const engine = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // PowerShell 7's module search path can resolve modules incompatible with Windows PowerShell.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"));
  const script = Buffer.from(lines.join("\n"), "utf16le").toString("base64");
  return execFileSync(engine, ["-NoProfile", "-NonInteractive", "-EncodedCommand", script], {
    env: { ...env, LING_PLUGIN_RELEASE_VERIFY_PATH: path },
    encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024,
  });
}
