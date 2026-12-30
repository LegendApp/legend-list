import { test } from "bun:test";

// Use only for one numeric or equality assertion. Run setup and sanity checks
// outside this callback so a broken fixture can never satisfy a regression test.
// Bun fails the suite on an unexpected pass. Promote that case to test when fixed.
export function knownRegression(name: string, check: () => void) {
    if (process.env.LIST_STRICT_REGRESSIONS === "1") test(name, check);
    else (test as typeof test & { failing: typeof test }).failing(`[known regression] ${name}`, check);
}
