import { Platform, Text } from "react-native";

import type { SynchronousScrollControllerProps } from "@/types.base";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { experimentalProperties, mangleCache, mangleProps } from "../../scripts/privateProperties";
import { type MountedList, mountList } from "../helpers/sharedListHarness";

const local = createRequire(import.meta.url);
const esbuild = createRequire(local.resolve("tsup"))("esbuild");

// The native controller reads these props outside esbuild's rename boundary.
for (const entry of ["src/react-native.ts", "src/experimental/react-native.ts"]) {
    test(`${entry} preserves controller props and nested anchor options in production`, async () => {
        const dir = mkdtempSync(join(import.meta.dir, "controller-"));
        const outfile = join(dir, "list.cjs");
        const os = Platform.OS;
        let list: MountedList | undefined;
        try {
            await esbuild.build({
                bundle: true,
                define: { __DEV__: "false" },
                entryPoints: [entry],
                format: "cjs",
                mangleCache: { ...mangleCache },
                ...(entry.includes("/experimental/") ? experimentalProperties : { mangleProps }),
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

            const sizes: number[] = [];
            await list.update(
                <LegendList
                    anchoredEndSpace={{ anchorIndex: 1, anchorOffset: 10, onSizeChanged: (size) => sizes.push(size) }}
                    data={[0, 1]}
                    getFixedItemSize={() => 73}
                    key="anchored"
                    onScroll={() => {}}
                    renderItem={({ item }) => <Text>{item}</Text>}
                />,
            );
            await list.layout();
            expect(sizes.at(-1)).toBe(400 - 73 - 10);

            if (entry.includes("/experimental/")) {
                // At large editor offsets the macOS view reads part of the coordinate in native code.
                Object.assign(Platform, { OS: "macos" });
                const paddingTop = 2 ** 24 - 42;
                await list.update(
                    <LegendList
                        contentContainerStyle={{ paddingTop }}
                        data={Array.from({ length: 40 }, (_, index) => index)}
                        estimatedItemSize={21}
                        getFixedItemSize={() => 21}
                        key="editor"
                        keyExtractor={String}
                        onScroll={() => {}}
                        recycleItems
                        renderItem={() => null}
                        synchronous={{ getController: () => Controller }}
                    />,
                );
                await list.layout();
                await list.scroll(paddingTop);
                const row = list.renderer.root.find(
                    (node) => typeof node.type === "string" && node.props.nativeID === "legend-list-sync-row:0",
                );
                expect(row.props.blockOffset).toBe(3 * 2 ** 22);
                expect(row.props.blockOffset + row.props.style.top).toBe(paddingTop);
            }
        } finally {
            Object.assign(Platform, { OS: os });
            await list?.unmount();
            rmSync(dir, { force: true, recursive: true });
        }
    });
}
