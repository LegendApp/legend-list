// Run after building the package.
const checks = [
    ["bun", "test", "./__tests__/components/LegendList.package.cases.tsx"],
    ["bun", "test", "--isolate", "./__tests__/viewport"],
    ["bunx", "tsc", "--noEmit", "--project", "tsconfig.package-types.json"],
];
let failed = false;
for (const cmd of checks) {
    const result = Bun.spawnSync(cmd, { cwd: `${import.meta.dir}/..`, stderr: "inherit", stdout: "inherit" });
    failed ||= result.exitCode !== 0;
}
process.exitCode = failed ? 1 : 0;
