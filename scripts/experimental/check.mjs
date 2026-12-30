import { spawnSync } from "node:child_process";

function check(label, command, ...args) {
    const { error, status, stdout, stderr } = spawnSync(command, args, {
        encoding: "utf8",
        // Use the matching Playwright browser by default. A local Chrome install is optional.
        env: { LIST_BROWSER_CHANNEL: "", ...process.env },
        maxBuffer: 16 * 1024 * 1024,
        timeout: 10 * 60 * 1000,
    });
    if (error) throw error;
    if (status !== 0) {
        const output = [stdout, stderr]
            .join("\n")
            .split("\n")
            .filter((line) => !line.startsWith("(pass)") && !line.startsWith("react-test-renderer is deprecated"));
        console.error(label, "failed\n" + output.join("\n").trim().slice(-6000));
        process.exit(status ?? 1);
    }
    console.log(label, "passed");
}

if (!process.argv.includes("--web")) {
    check(
        "Viewport tests",
        "bun",
        "test",
        "--isolate",
        "__tests__/experimental",
        "__tests__/components/LegendList.viewabilityDataReplace.test.tsx",
    );
}
check("List package", "bun", "run", "build");
check("Package types", "bun", "run", "tsc:package-types");
check("Browser parity (package)", "node", "example-web/tests/experimental-list.mjs", "--package");
check("Browser fixtures (source)", "node", "example-web/tests/experimental-fixtures.mjs");
check("Browser paints (source)", "node", "example-web/tests/experimental-paint.mjs");
