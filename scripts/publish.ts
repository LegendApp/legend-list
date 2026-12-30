import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import list from "../package.json";
import adapter from "../packages/synchronous-scroll/package.json";

const registry = list.publishConfig.registry;
type Package = { name: string; version: string };
type Archive = Package & { filename: string; integrity: string };

async function publishedIntegrity(pkg: Package): Promise<string | undefined> {
    const response = await fetch(`${registry}${pkg.name.replace("/", "%2f")}/${pkg.version}`, {
        signal: AbortSignal.timeout(30000),
    });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`Registry lookup failed for ${pkg.name} (${response.status})`);
    const metadata = await response.json();
    if (metadata.name !== pkg.name || metadata.version !== pkg.version || !metadata.dist?.integrity) {
        throw new Error(`Invalid registry response for ${pkg.name}`);
    }
    return metadata.dist.integrity;
}

function pack(cwd: string, destination: string, expected: Package): Archive {
    const [archive] = Object.values<Archive>(
        JSON.parse(
            execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", destination], {
                cwd,
                encoding: "utf8",
            }),
        ),
    );
    if (archive.name !== expected.name || archive.version !== expected.version || !archive.integrity) {
        throw new Error(`Unexpected archive for ${expected.name}`);
    }
    return archive;
}

export function publicationOrder(core: Archive, native: Archive, nativeIntegrity?: string) {
    if (nativeIntegrity && nativeIntegrity !== native.integrity) {
        throw new Error(
            `${native.name}@${native.version} differs from npm. Check the build toolchain and packed files. Bump the adapter version for intentional changes.`,
        );
    }
    return nativeIntegrity ? [core] : [native, core];
}

async function release([tag, ...args]: string[]) {
    if (!["latest", "next", "beta"].includes(tag) || args.some((arg) => arg !== "--dry-run")) {
        throw new Error("Expected latest, next or beta and optional --dry-run");
    }
    const dryRun = args.includes("--dry-run") || process.env.npm_config_dry_run === "true";
    if (!dryRun && execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim() !== "main") {
        throw new Error("Publish v4 from main");
    }
    const temp = mkdtempSync(join(tmpdir(), "legend-list-"));
    try {
        const [coreIntegrity, nativeIntegrity] = await Promise.all([
            publishedIntegrity(list),
            publishedIntegrity(adapter),
        ]);
        if (coreIntegrity)
            throw new Error(`${list.name}@${list.version} already exists on npm. Bump the list version.`);
        const run = (script: string) => execFileSync("bun", ["run", script], { stdio: "inherit" });
        run("testsilently");
        if (tag === "latest" && !dryRun) run("prep-changelog");
        run("build");
        execFileSync("bun", ["run", "build"], { cwd: "packages/synchronous-scroll", stdio: "inherit" });
        const core = pack("dist", temp, list);
        const native = pack("packages/synchronous-scroll", temp, adapter);
        const order = publicationOrder(core, native, nativeIntegrity);
        // Keep npm’s prerelease and downgrade safeguards for the default tag.
        const tagArgs = tag === "latest" ? [] : ["--tag", tag];
        for (const archive of order) {
            console.log(`${dryRun ? "Would publish" : "Publishing"} ${archive.name}@${archive.version} (${tag})`);
            if (!dryRun) {
                execFileSync(
                    "npm",
                    ["publish", archive.filename, "--access", "public", ...tagArgs, "--registry", registry],
                    {
                        cwd: temp,
                        stdio: "inherit",
                    },
                );
            }
        }
        if (tag === "latest" && !dryRun) run("create-release.ts");
    } finally {
        rmSync(temp, { force: true, recursive: true });
    }
}

if (import.meta.main) await release(process.argv.slice(2));
