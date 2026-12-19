// Copy next to the modules emitted by native.mjs. Supply a new turn for each launch.
import { AppRegistry } from "react-native";
import { synchronousScroll as adapter } from "./node_modules/@legendapp/list-synchronous-scroll/src/index.native";
import { LegendList as sync } from "./perf-base";
import { LegendList as rewrite } from "./perf-rewrite";
import * as fixture from "./perf-fixture";

export function register(group, arm, turn) {
    if (!["interact", "present", "feedChat", "chatOnly"].includes(group) ||
        !["sync", "rewrite"].includes(arm) || !Number.isInteger(turn) || turn < 0) {
        throw new Error("Invalid workload, arm or turn");
    }
    const report = line => console.log(`ListAF ${turn} ${arm} ${group} ${line}`);
    const options = { adapter, arm, report };
    const App = group === "interact" || group === "present"
        ? fixture.finalFixture({ ...options, group, lists: { sync, rewrite } })
        : fixture.nativeMemory({
            ...options, base: sync, rewrite, arm: arm === "sync" ? "base" : arm,
            mode: group, steps: 200, richText: true, passes: 2, snapMs: 1500,
        });
    AppRegistry.registerComponent("main", () => App);
}
