import { Text } from "react-native";

import type { SynchronousScrollControllerProps } from "@/types.base";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { experimentalMangleProps, mangleCache, mangleProps } from "../../scripts/privateProperties";
import { type MountedList, mountList } from "../helpers/sharedListHarness";

const local = createRequire(import.meta.url);
const esbuild = createRequire(local.resolve("tsup"))("esbuild");

// The native controller reads these props outside esbuild's rename boundary.
for (const entry of ["src/react-native.ts", "src/experimental/react-native.ts"]) {
    test(`${entry} passes the window estimate through the production property optimizer`, async () => {
        const dir = mkdtempSync(join(import.meta.dir, "controller-"));
        const outfile = join(dir, "list.cjs");
        let list: MountedList | undefined;
        try {
            await esbuild.build({
                bundle: true,
                define: { __DEV__: "false" },
                entryPoints: [entry],
                format: "cjs",
                mangleCache: { ...mangleCache },
                mangleProps: entry.includes("/experimental/") ? experimentalMangleProps : mangleProps,
                outfile,
                packages: "external",
                resolveExtensions: [".native.tsx", ".native.ts", ".tsx", ".ts", ".json"],
                target: "es2020",
            });
            const { LegendList } = local(outfile) as typeof import("@/react-native");
            const Controller = (_props: SynchronousScrollControllerProps) => null;
            list = await mountList(
                <LegendList
                    data={Array.from({ length: 100 }, (_, i) => i)}
                    drawDistance={260}
                    estimatedItemSize={73}
                    onScroll={() => {}}
                    recycleItems
                    renderItem={({ item }) => <Text>{item}</Text>}
                    synchronous={{ getController: () => Controller }}
                />,
                { rowHeight: 73 },
            );
            await list.layout();
            expect(list.renderer.root.findByType(Controller).props).toMatchObject({
                estimatedSize: 73,
                onPrepareScroll: expect.any(Function),
                windowDistance: 260,
            });
            expect(list.texts()).toContain("0");
            await list.scroll(30 * 73);
            expect(list.texts()).toContain("30");
        } finally {
            await list?.unmount();
            rmSync(dir, { force: true, recursive: true });
        }
    });
}
