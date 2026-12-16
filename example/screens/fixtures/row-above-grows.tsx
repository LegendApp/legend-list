import { useState } from "react";
import { Button, Text, View } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";

import { AnimatedLegendList } from "@legendapp/list/reanimated";

type Row = { id: string; pill?: boolean; text: string };
type PillPlacement = "below" | "above";

const PILL_ABOVE_ROOM = 17;
const transition = LinearTransition.duration(300);

const TALL_TEXT = "A message tall enough that its top is above the screen when the list is at its end. ".repeat(60);
const SHORT_TEXT = "A reply near the end of the conversation.";

function createRows(tall: boolean): Row[] {
    return [
        ...Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, text: `Message ${i}` })),
        { id: "target", text: tall ? TALL_TEXT : SHORT_TEXT },
        { id: "last", text: "Thanks" },
    ];
}

// Solid markers make each row easy to follow frame by frame in a screen recording:
// blue is the row above the target, orange is the end of the target's content, green is the last row.
function Marker({ color }: { color: string }) {
    return (
        <View
            style={{
                alignSelf: color === "#00ff00" ? "flex-end" : "flex-start",
                backgroundColor: color,
                height: 12,
                width: 12,
            }}
        />
    );
}

// While the list follows its end, a row that grows keeps itself and the rows below it in place
// and the rows above glide up with itemLayoutAnimation. Toggling the pill back glides them down.
// "Pill above" grows the row at its top like a reaction on a chat bubble's corner, with the
// bubble content gliding by its own layout transition so it stays still on screen.
export default function RowAboveGrows() {
    const [tall, setTall] = useState(true);
    const [placement, setPlacement] = useState<PillPlacement>("below");
    const [rows, setRows] = useState(() => createRows(true));

    const togglePill = () => setRows((r) => r.map((m) => (m.id === "target" ? { ...m, pill: !m.pill } : m)));
    const toggleTall = () => {
        setTall(!tall);
        setRows(createRows(!tall));
    };

    return (
        <View style={{ backgroundColor: "#fff", flex: 1 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                <Button onPress={togglePill} title="Toggle pill" />
                <Button
                    onPress={() => setPlacement((value) => (value === "below" ? "above" : "below"))}
                    title={placement === "below" ? "Pill below" : "Pill above"}
                />
                <Button onPress={toggleTall} title={tall ? "Tall row" : "Short row"} />
            </View>
            <AnimatedLegendList
                alignItemsAtEnd
                data={rows}
                extraData={placement}
                initialScrollAtEnd
                itemLayoutAnimation={transition}
                key={`${tall}`}
                keyExtractor={(m) => m.id}
                maintainScrollAtEnd={{ animated: true, on: { dataAppend: true, itemLayout: true, layout: true } }}
                maintainVisibleContentPosition
                renderItem={({ item, index }) => {
                    const marker =
                        item.id === "target"
                            ? "#ff8000"
                            : item.id === "last"
                              ? "#00ff00"
                              : index === rows.length - 3
                                ? "#0000ff"
                                : undefined;
                    const pill = item.pill && (
                        <View style={{ backgroundColor: "#ddd", borderRadius: 12, height: 44, width: 60 }} />
                    );
                    if (placement === "above" && item.id === "target") {
                        return (
                            <View style={{ padding: 12, paddingTop: 12 + (item.pill ? PILL_ABOVE_ROOM : 0) }}>
                                <Animated.View layout={transition}>
                                    {item.pill && (
                                        <View
                                            style={{
                                                backgroundColor: "#ddd",
                                                borderRadius: 10,
                                                height: 28,
                                                position: "absolute",
                                                right: 0,
                                                top: -PILL_ABOVE_ROOM,
                                                width: 44,
                                            }}
                                        />
                                    )}
                                    <Marker color="#ff8000" />
                                    <Text>{item.text}</Text>
                                </Animated.View>
                            </View>
                        );
                    }
                    return (
                        <View style={{ padding: 12 }}>
                            {marker && item.id !== "target" && <Marker color={marker} />}
                            <Text>{item.text}</Text>
                            {item.id === "target" && <Marker color="#ff8000" />}
                            {placement === "below" && pill}
                        </View>
                    );
                }}
            />
        </View>
    );
}
