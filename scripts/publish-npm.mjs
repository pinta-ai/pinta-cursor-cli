import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const registry = "https://registry.npmjs.org";

export async function publishNpm(pack, prereleasesEnabled) {
  const { name, version, filename, integrity } = pack;
  const tag = version.includes("-skax.") ? "skax" : version.includes("-") ? "next" : "latest";
  if (tag !== "latest" && !prereleasesEnabled) {
    return "disabled for prereleases (GitHub only)";
  }

  // Read the public packument, not the version behind the moving `latest` tag.
  const response = await fetch(`${registry}/${name.replace("/", "%2f")}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) {
    throw new Error(`${name} is not public. Check npm access and complete the one-time setup in README.md.`);
  }
  if (!response.ok) throw new Error(`npm lookup for ${name}: HTTP ${response.status}`);
  const metadata = await response.json();
  const latest = metadata["dist-tags"]?.latest;
  if (metadata.name !== name || !metadata.versions?.[latest] || !/^\d+\.\d+\.\d+$/.test(latest)) {
    throw new Error(`Expected a public stable ${name}@latest before publishing`);
  }
  const existing = metadata.versions[version];
  if (existing) {
    if (!integrity || existing.dist?.integrity !== integrity) {
      throw new Error(`${name}@${version} already exists with different or missing integrity`);
    }
    return `verified ${version} (already published)`;
  }
  // Explicit --tag latest opts out of npm's default downgrade protection.
  if (tag === "latest" && version.localeCompare(latest, "en", { numeric: true }) < 0) {
    throw new Error(`Refusing to move latest backwards from ${latest} to ${version}`);
  }

  execFileSync("npm", [
    "publish", `./${filename}`, "--ignore-scripts", "--access", "public",
    "--registry", registry, "--tag", tag,
  ], { stdio: "inherit" });
  return `published ${version} (${tag})`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [pack] = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const result = await publishNpm(pack, process.env.CURSOR_NPM_PRERELEASES === "true");
  console.log(`npm: ${result}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `result=${result}\n`);
}
