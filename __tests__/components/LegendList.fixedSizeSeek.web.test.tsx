import { it } from "bun:test";
import "../setup";

import { seekPastFixedRow } from "./LegendList.fixedSizeSeek.cases";

it("keeps a disjoint web seek's destination when it resolves a fixed row", () => seekPastFixedRow("web"));

it("keeps a disjoint web seek's destination across a sticky header boundary", () =>
    seekPastFixedRow("web", 1, [0, 40]));
