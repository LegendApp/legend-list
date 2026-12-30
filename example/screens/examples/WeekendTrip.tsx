import { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { LegendList } from "@legendapp/list/react-native";
import { synchronousScroll } from "@legendapp/list-synchronous-scroll";

const people = [
    ["Maya", "#c65536", "#ffe0ce"],
    ["Theo", "#2462ab", "#d8eaff"],
    ["Iris", "#8750ab", "#f1dbff"],
    ["Sam", "#247853", "#cdf3dc"],
    ["You", "#3054b6", "#dce6ff"],
] as const;
const photos = [
    require("../../assets/images/trip/alps.jpg"),
    require("../../assets/images/trip/lakes.jpg"),
    require("../../assets/images/trip/coast.jpg"),
    require("../../assets/images/trip/valley.jpg"),
];
const captions = [
    "Look what I found in my camera roll 😍",
    "Worth the early start",
    "Anyone else miss this already?",
    "Favorite part of the weekend",
    "Sending the original",
    "No filter ✨",
    "Saturday, just before lunch",
    "Can we go back?",
    "This one’s going on the wall",
    "From the little camera 📷",
    "I forgot I took this!",
    "Wait, there’s more",
    "My new wallpaper",
    "I love this one",
    "A little piece of Sunday",
    "Best detour ever",
];
const replies = [
    "I’m still laughing about the playlist 😂",
    "Already planning round two",
    "Send me the full album when you get home? I want to make a little book of these.",
    "YES",
    "Okay who has my blue jacket?",
    "It’s in the back seat! I’ll bring it over tomorrow",
    "Made it home. Thanks for driving 🫶",
    "We need a longer weekend next time",
    "The light was incredible",
    "I’ll add mine tonight",
    "That was such a good call",
    "Miss you all already ❤️",
    "How did we fit all that in two days?",
    "Did anyone save the route?",
    "Perfect timing",
    "Just got these back from the film lab!",
];

// Build the same history before opening either mode. Each album cycles through all 64 photos.
function buildHistory() {
    let photo = 0;
    return Array.from({ length: 10000 }, (_, id) => {
        const seed = Math.imul(id + 3, 2654435761) >>> 0;
        const media = seed % 11 < 6 ? photo++ % 64 : undefined;
        const minute = (id * 3 + 17) % 1440;
        return {
            clip: media !== undefined && (seed >>> 9) % 3 === 0,
            id: String(id),
            media,
            reaction: ["🔥  3", "❤️  4", "😂  2", undefined, undefined, undefined, undefined][(seed >>> 12) % 7],
            sender: (seed >>> 16) % people.length,
            text: (media === undefined ? replies : captions)[(seed >>> 20) % 16],
            time: [Math.floor(minute / 60), minute % 60].map((n) => String(n).padStart(2, "0")).join(":"),
        };
    });
}
type Message = ReturnType<typeof buildHistory>[number];

function Photo({ index, clip }: { index: number; clip: boolean }) {
    const tile = index % 16;
    return (
        <View style={[s.photo, { height: [176, 222, 248, 194][tile % 4] }]}>
            <Image
                fadeDuration={0}
                source={photos[Math.floor(index / 16)]}
                style={{
                    height: 1024,
                    left: -4 - (tile % 4) * 256,
                    position: "absolute",
                    top: -4 - Math.floor(tile / 4) * 256,
                    width: 1024,
                }}
            />
            {clip && (
                <>
                    <View style={s.play}>
                        <Text style={s.white}>▶</Text>
                    </View>
                    <Text style={s.duration}>0:{12 + (index % 45)}</Text>
                </>
            )}
        </View>
    );
}
function renderMessage({ item }: { item: Message }) {
    const [name, ink, tint] = people[item.sender];
    const own = item.sender === 4;
    return (
        <View style={[s.row, own && { justifyContent: "flex-end" }]}>
            {!own && (
                <View style={[s.avatar, { backgroundColor: tint }]}>
                    <Text style={{ color: ink, fontWeight: "700" }}>{name[0]}</Text>
                </View>
            )}
            <View style={[s.bubble, own && s.own]}>
                {!own && <Text style={[s.name, { color: ink }]}>{name}</Text>}
                {item.media !== undefined && <Photo clip={item.clip} index={item.media} />}
                <Text style={s.body}>{item.text}</Text>
                <View style={s.meta}>
                    {item.reaction && <Text style={s.reaction}>{item.reaction}</Text>}
                    <Text style={s.time}>
                        {item.time}
                        {own ? "  ✓✓" : ""}
                    </Text>
                </View>
            </View>
        </View>
    );
}
const key = (item: Message) => item.id;
export function WeekendTrip() {
    const [messages] = useState(buildHistory);
    const [mode, setMode] = useState<string>();
    const [load, setLoad] = useState<number>();
    const available = !!synchronousScroll.getController();
    return (
        <SafeAreaView edges={["bottom"]} style={s.page}>
            {mode ? (
                <>
                    <View style={s.header}>
                        <Pressable accessibilityLabel="Close chat" hitSlop={12} onPress={() => setMode(undefined)}>
                            <Text style={s.back}>‹</Text>
                        </Pressable>
                        <Text style={s.icon}>🏕️</Text>
                        <View>
                            <Text style={s.title}>Weekend Trip</Text>
                            <Text style={s.sub}>5 members · 10,000 messages</Text>
                        </View>
                    </View>
                    <LegendList
                        data={messages}
                        estimatedItemSize={224}
                        initialScrollAtEnd
                        keyExtractor={key}
                        maintainVisibleContentPosition
                        onLoad={({ elapsedTimeInMs }) => setLoad(Math.round(elapsedTimeInMs))}
                        recycleItems
                        renderItem={renderMessage}
                        synchronous={mode === "Sync" ? synchronousScroll : undefined}
                    />
                    <View style={s.bottom}>
                        <Text style={s.sub}>List onLoad</Text>
                        <Text style={s.metric}>{load == null ? "Loading…" : `${load} ms`}</Text>
                    </View>
                </>
            ) : (
                <View style={s.start}>
                    <Text style={{ fontSize: 48 }}>🏕️</Text>
                    <Text style={s.title}>Weekend Trip</Text>
                    <Text style={s.sub}>10,000 messages · 5 friends</Text>
                    {["Regular", "Sync"].map((label) => (
                        <Pressable
                            disabled={label === "Sync" && !available}
                            key={label}
                            onPress={() => {
                                setLoad(undefined);
                                setMode(label);
                            }}
                            style={[s.button, label === "Sync" && !available && { opacity: 0.4 }]}
                        >
                            <Text style={s.white}>{label}</Text>
                        </Pressable>
                    ))}
                    {!available && <Text style={s.sub}>Sync requires a native Fabric build with the adapter.</Text>}
                </View>
            )}
        </SafeAreaView>
    );
}
const s = StyleSheet.create({
    avatar: { alignItems: "center", borderRadius: 15, height: 30, justifyContent: "center", width: 30 },
    back: { color: "#3054b6", fontSize: 36, lineHeight: 38 },
    body: { color: "#172239", fontSize: 16, lineHeight: 21, marginHorizontal: 5 },
    bottom: { backgroundColor: "white", flexDirection: "row", justifyContent: "space-between", padding: 16 },
    bubble: {
        backgroundColor: "white",
        borderBottomLeftRadius: 5,
        borderRadius: 19,
        gap: 4,
        maxWidth: "82%",
        padding: 8,
    },
    button: { alignItems: "center", backgroundColor: "#254ac2", borderRadius: 16, paddingVertical: 16, width: 220 },
    duration: {
        backgroundColor: "#0009",
        borderRadius: 6,
        bottom: 8,
        color: "white",
        fontSize: 12,
        padding: 4,
        position: "absolute",
        right: 8,
    },
    header: { alignItems: "center", backgroundColor: "white", flexDirection: "row", gap: 12, padding: 14 },
    icon: { fontSize: 28 },
    meta: { alignItems: "center", flexDirection: "row", gap: 8, marginHorizontal: 5 },
    metric: { color: "#223665", fontVariant: ["tabular-nums"], fontWeight: "700" },
    name: { fontSize: 14, fontWeight: "700", marginHorizontal: 5 },
    own: { backgroundColor: "#d7e6ff", borderBottomLeftRadius: 19, borderBottomRightRadius: 5 },
    page: { backgroundColor: "#eef2f8", flex: 1 },
    photo: { alignItems: "center", borderRadius: 13, justifyContent: "center", overflow: "hidden", width: 248 },
    play: {
        alignItems: "center",
        backgroundColor: "#0008",
        borderRadius: 21,
        height: 42,
        justifyContent: "center",
        width: 42,
    },
    reaction: {
        backgroundColor: "#eff3fa",
        borderRadius: 10,
        color: "#344661",
        fontSize: 12,
        paddingHorizontal: 7,
        paddingVertical: 3,
    },
    row: { alignItems: "flex-end", flexDirection: "row", gap: 7, paddingHorizontal: 12, paddingVertical: 5 },
    start: { alignItems: "center", flex: 1, gap: 12, justifyContent: "center" },
    sub: { color: "#54627a", fontSize: 13 },
    time: { color: "#62708a", fontSize: 11, marginLeft: "auto" },
    title: { color: "#192538", fontSize: 20, fontWeight: "700" },
    white: { color: "white", fontSize: 17, fontWeight: "600" },
});
