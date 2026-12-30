import { expect, test } from "bun:test";

test("runs the existing wrapper entry points over the independent native list", () => {
    const result = Bun.spawnSync([process.execPath, "test", "./__tests__/experimental/Integrations.cases.tsx"], {
        stderr: "pipe",
        stdout: "pipe",
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
});
