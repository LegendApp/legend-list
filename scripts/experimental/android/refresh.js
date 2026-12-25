import React, { useState } from "react";
import { AppRegistry, Pressable, RefreshControl, Text, View } from "react-native";
import { LegendList as Sync } from "./perf-sync";
import { LegendList as Rewrite } from "./perf-rewrite";
import { synchronousScroll as adapter } from "./node_modules/@legendapp/list-synchronous-scroll/src/index.native";

const rows = Array.from({ length: 60 }, (_, index) => String(index));
const row = ({ index }) => <View style={{ height: 60, backgroundColor: index % 2 ? "#2e7d32" : "#43a047" }} />;
const padding = { paddingTop: 60 };

function Scene({ step, advance }) {
    const [count, setCount] = useState(0);
    const List = step < 4 ? Sync : Rewrite;
    const custom = !!(step & 1);
    const content = !!(step & 2);
    const refresh = { onRefresh: () => setCount(n => n + 1), refreshing: count > 0, progressViewOffset: 20 };
    return (
        <View style={{ width: 320, alignSelf: "center", marginTop: 48 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Next case" onPress={advance}>
                <Text style={{ color: "#ffaa00", height: 48 }}>Next case</Text>
            </Pressable>
            <Text style={{ color: "#ffaa00" }}>{`Case ${step} refresh ${count}`}</Text>
            {/* The cyan reference stripe gives the scorer a scale and origin on any display. */}
            <View style={{ height: 5, backgroundColor: "cyan" }} />
            <List
                data={rows}
                estimatedItemSize={60}
                renderItem={row}
                keyExtractor={item => item}
                synchronous={adapter}
                style={[{ backgroundColor: "#202850", height: 500 }, !content && padding]}
                contentContainerStyle={content ? padding : undefined}
                {...(custom ? { refreshControl: <RefreshControl {...refresh} /> } : refresh)}
            />
        </View>
    );
}

function App() {
    const [step, setStep] = useState(0);
    return <Scene key={step} step={step} advance={() => setStep(n => (n + 1) % 8)} />;
}

AppRegistry.registerComponent("main", () => App);
