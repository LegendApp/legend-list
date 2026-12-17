import { expect, it } from "bun:test";
import { publicationOrder } from "../../scripts/publish";

const core = { filename: "list.tgz", integrity: "list", name: "@legendapp/list", version: "4.0.0-next.6" };
const adapter = {
    filename: "adapter.tgz",
    integrity: "native",
    name: "@legendapp/list-synchronous-scroll",
    version: "0.1.0",
};

it("publishes a missing adapter before the list", () => {
    expect(publicationOrder(core, adapter)).toEqual([adapter, core]);
});

it("reuses an identical published adapter on a list-only release or retry", () => {
    expect(publicationOrder(core, adapter, adapter.integrity)).toEqual([core]);
});

it("blocks the list if the adapter changed without a version bump", () => {
    expect(() => publicationOrder(core, adapter, "previous")).toThrow("Bump the adapter version");
});
