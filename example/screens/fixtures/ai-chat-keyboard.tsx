import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import {
    KeyboardController,
    KeyboardGestureArea,
    KeyboardProvider,
    KeyboardStickyView,
} from "react-native-keyboard-controller";
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { KeyboardAwareLegendList, useKeyboardChatComposerInset } from "@legendapp/list/keyboard";
import type { LegendListRef } from "@legendapp/list/react-native";

type Message = {
    id: string;
    text: string;
    sender: "user" | "system";
    timeStamp: number;
    isPlaceholder?: boolean;
    isNew?: boolean;
};

// Message ids are the list keys, so they must be unique even within one millisecond.
let nextMessageId = 0;
const createId = () => `${Date.now()}-${nextMessageId++}`;

const INITIAL_AI_TEXT = `Tip: Type 'a' for a short reply, 'b' for medium, 'c' for long, or 'd' for extra long. Any other text picks a random length.

React Native virtualization is a performance optimization technique that's crucial for handling large lists efficiently. Here's how it works:

1. **Rendering Only Visible Items**: Instead of rendering all items in a list at once, virtualization only renders the items that are currently visible on screen, plus a small buffer of items just outside the visible area.

2. **Dynamic Item Creation/Destruction**: As you scroll, items that move out of view are removed from the DOM/native view hierarchy, and new items that come into view are created. This keeps memory usage constant regardless of list size.

3. **View Recycling**: Advanced virtualization systems reuse view components rather than creating new ones, which reduces garbage collection and improves performance.

4. **Estimated vs Actual Sizing**: The system uses estimated item sizes to calculate scroll positions and total content size, then adjusts as actual sizes are measured.

5. **Legend List Implementation**: Legend List enhances this by providing better handling of dynamic item sizes, bidirectional scrolling, and maintains scroll position more accurately than FlatList.

The key benefits are:
- Constant memory usage regardless of data size
- Smooth scrolling performance
- Better handling of dynamic content
- Reduced time to interactive

This makes it possible to scroll through thousands of items without performance degradation, which is essential for modern mobile apps dealing with large datasets like social media feeds, chat histories, or product catalogs.

Tip: Type 'a' for a short reply, 'b' for medium, 'c' for long, or 'd' for extra long. Any other text picks a random length.`;

const INITIAL_MESSAGES: Message[] = [
    {
        id: "initial-user",
        sender: "user",
        text: "Hey, can you help me understand how React Native virtualization works?",
        timeStamp: Date.now(),
    },
    {
        id: "initial-ai",
        sender: "system",
        text: INITIAL_AI_TEXT,
        timeStamp: Date.now(),
    },
];

const MESSAGE_LINE_HEIGHT = 22;
const COLLAPSED_LINES = 6;
const COLLAPSED_TEXT_HEIGHT = COLLAPSED_LINES * MESSAGE_LINE_HEIGHT;
const COLLAPSE_ANIMATION_MS = 300;
// Large enough to never clip a reply, so streamed text is not cut off before it is measured.
const UNCLAMPED_TEXT_HEIGHT = 1_000_000;

// Animates the text's height between its first lines and its full height. The row's layout
// changes on every frame, so the list measures a run of small shrinks (or growths) instead of
// one jump. The text clips at a line boundary without an ellipsis.
const AnimatedCollapsibleText = ({ expanded, text }: { expanded: boolean; text: string }) => {
    const fullHeight = useSharedValue(0);
    const progress = useSharedValue(expanded ? 1 : 0);

    useEffect(() => {
        progress.value = withTiming(expanded ? 1 : 0, { duration: COLLAPSE_ANIMATION_MS });
    }, [expanded, progress]);

    const style = useAnimatedStyle(() => {
        const p = progress.value;

        if (p >= 1) {
            return { maxHeight: UNCLAMPED_TEXT_HEIGHT };
        }

        if (p <= 0) {
            return { maxHeight: COLLAPSED_TEXT_HEIGHT };
        }

        const collapsed = Math.min(fullHeight.value, COLLAPSED_TEXT_HEIGHT);

        return { maxHeight: collapsed + (fullHeight.value - collapsed) * p };
    });

    return (
        <Animated.View style={[styles.collapsibleText, style]}>
            <Text
                onLayout={(event) => {
                    fullHeight.value = event.nativeEvent.layout.height;
                }}
                style={styles.messageText}
            >
                {text}
            </Text>
        </Animated.View>
    );
};

const AIResponse = ({
    id,
    text,
    isPlaceholder,
    timeStamp,
    expanded,
    animatedCollapse,
    onToggle,
    onDelete,
}: {
    id: string;
    text: string;
    isPlaceholder: boolean;
    timeStamp: number;
    expanded: boolean;
    animatedCollapse: boolean;
    onToggle: () => void;
    onDelete: () => void;
}) => {
    if (isPlaceholder) {
        return (
            <View style={[styles.messageContainer, styles.systemMessageContainer, styles.systemStyle]}>
                <View style={[styles.placeholderContainer, styles.messageContainer]}>
                    <View style={styles.typingIndicator}>
                        <View style={styles.dot} />
                        <View style={styles.dot} />
                        <View style={styles.dot} />
                    </View>
                    <Text style={styles.placeholderText}>AI is thinking...</Text>
                </View>
            </View>
        );
    }

    return (
        <Pressable
            onLongPress={onDelete}
            onPress={onToggle}
            style={[styles.messageContainer, styles.systemMessageContainer, styles.systemStyle]}
        >
            {animatedCollapse ? (
                // Keyed by message so a recycled row does not animate from another message's height.
                <AnimatedCollapsibleText expanded={expanded} key={id} text={text} />
            ) : (
                <Text numberOfLines={expanded ? undefined : COLLAPSED_LINES} style={styles.messageText}>
                    {text}
                </Text>
            )}
            <View style={[styles.timeStamp, styles.systemStyle]}>
                <Text style={styles.timeStampText}>{new Date(timeStamp).toLocaleTimeString()}</Text>
            </View>
            <Text style={styles.expandToggle}>{expanded ? "▲ Collapse" : "▼ Expand"} · Hold to delete</Text>
        </Pressable>
    );
};

const LIFT_BEHAVIORS = ["always", "whenAtEnd", "persistent", "never"] as const;
const USER_ANCHOR_MAX_SIZE = 120;

type LiftBehavior = (typeof LIFT_BEHAVIORS)[number];

const REPLIES = [
    (msg: string) => `Got it! "${msg}" - let me know if you need more help.`,
    (msg: string) =>
        `I understand you said: "${msg}". That's a great point! Here are a few thoughts:\n\n1. First consideration\n2. Second aspect\n\nAnything else? First point about your question - this is important to consider when thinking about the broader context of your inquiry.\n\n2. Second important consideration - there are multiple angles to approach this from, and each has its own merits.`,
    (msg: string) =>
        `I understand you said: "${msg}". This is a simulated AI response that demonstrates the streaming text functionality.\n\nLet me provide you with more details:\n\n1. First point about your question - this is important to consider when thinking about the broader context of your inquiry.\n\n2. Second important consideration - there are multiple angles to approach this from, and each has its own merits.\n\n3. Third aspect to keep in mind - don't forget about the practical implications and how they might affect your decision.\n\n4. Fourth element worth exploring - sometimes the less obvious factors turn out to be the most significant.\n\nIn conclusion, I hope this helps clarify things. Is there anything else you'd like to know?`,
    (msg: string) =>
        `I understand you said: "${msg}". This is a simulated AI response that demonstrates the streaming text functionality.\n\nLet me provide you with more details:\n\n1. First point about your question - this is important to consider when thinking about the broader context of your inquiry.\n\n2. Second important consideration - there are multiple angles to approach this from, and each has its own merits.\n\n3. Third aspect to keep in mind - don't forget about the practical implications and how they might affect your decision.\n\n4. Fourth element worth exploring - sometimes the less obvious factors turn out to be the most significant.\n\nIn conclusion, I hope this helps clarify things. Is there anything else you'd like to know? I understand you said: "${msg}". This is a simulated AI response that demonstrates the streaming text functionality.\n\nLet me provide you with more details:\n\n1. First point about your question - this is important to consider when thinking about the broader context of your inquiry.\n\n2. Second important consideration - there are multiple angles to approach this from, and each has its own merits.\n\n3. Third aspect to keep in mind - don't forget about the practical implications and how they might affect your decision.\n\n4. Fourth element worth exploring - sometimes the less obvious factors turn out to be the most significant.\n\nIn conclusion, I hope this helps clarify things. Is there anything else you'd like to know? I understand you said: "${msg}". This is a simulated AI response that demonstrates the streaming text functionality.\n\nLet me provide you with more details:\n\n1. First point about your question - this is important to consider when thinking about the broader context of your inquiry.\n\n2. Second important consideration - there are multiple angles to approach this from, and each has its own merits.\n\n3. Third aspect to keep in mind - don't forget about the practical implications and how they might affect your decision.\n\n4. Fourth element worth exploring - sometimes the less obvious factors turn out to be the most significant.\n\nIn conclusion, I hope this helps clarify things. Is there anything else you'd like to know?`,
];

function pickReply(input: string, userMessage: string): string {
    const letter = input.trim().toLowerCase().charAt(0);
    const index = letter.charCodeAt(0) - "a".charCodeAt(0);

    if (index >= 0 && index < REPLIES.length) {
        return REPLIES[index](userMessage);
    }

    return REPLIES[Math.floor(Math.random() * REPLIES.length)](userMessage);
}

const AILegendListChat = () => {
    const [messages, setMessages] = useState<Message[]>(INITIAL_MESSAGES);
    // Replies start expanded; tapping one collapses or re-expands it. Holds the ids
    // of the collapsed replies.
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
    // Whether replies animate their height when they expand or collapse.
    const [animatedCollapse, setAnimatedCollapse] = useState(false);
    const [showFooter, setShowFooter] = useState(false);
    const [inputText, setInputText] = useState("");
    const [isStreaming, setIsStreaming] = useState(false);
    const [liftBehavior, setLiftBehavior] = useState<LiftBehavior>("whenAtEnd");
    const [anchorAtStartIndex, setAnchorAtStartIndex] = useState<number | undefined>(undefined);
    const listRef = useRef<LegendListRef>(null);
    const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
    const composerRef = useRef<React.ComponentRef<typeof View>>(null);
    const activeTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
    const insets = useSafeAreaInsets();

    const { contentInsetEndAdjustment, onComposerLayout } = useKeyboardChatComposerInset(listRef, composerRef, 120);

    const schedule = useCallback((fn: () => void, ms: number) => {
        const id = setTimeout(fn, ms);

        activeTimers.current.push(id);

        return id;
    }, []);

    const clearAllTimers = useCallback(() => {
        activeTimers.current.forEach(clearTimeout);
        activeTimers.current = [];
        setIsStreaming(false);
    }, []);

    const toggleMessage = useCallback((id: string) => {
        setCollapsed((prev) => {
            const next = new Set(prev);

            if (next.has(id)) {
                next.delete(id);
            } else {
                next.add(id);
            }

            return next;
        });
    }, []);

    // LegendList recycles rows and only re-renders them when `data` or `extraData`
    // changes. Expand/collapse lives in `collapsed`/`animatedCollapse` (not in the
    // message data), so feed them through `extraData` to force affected rows to
    // re-render with the new expanded state.
    const expandState = useMemo(() => ({ animatedCollapse, collapsed }), [animatedCollapse, collapsed]);

    // Long-pressing a reply deletes it. Deleting a message above the anchored one moves the
    // anchor index down so the same user message stays anchored.
    const deleteMessage = useCallback(
        (id: string) => {
            const index = messages.findIndex((message) => message.id === id);

            if (index < 0) {
                return;
            }

            setMessages((prev) => prev.filter((message) => message.id !== id));
            setAnchorAtStartIndex((prev) => (prev !== undefined && index < prev ? prev - 1 : prev));
            setCollapsed((prev) => {
                if (!prev.has(id)) {
                    return prev;
                }

                const next = new Set(prev);

                next.delete(id);

                return next;
            });
        },
        [messages],
    );

    const doSendMessage = (text: string, rawInput: string) => {
        setAnchorAtStartIndex(messages.length);

        setMessages((prevMessages) => [
            ...prevMessages,
            {
                id: createId(),
                isNew: true,
                sender: "user",
                text: text,
                timeStamp: Date.now(),
            },
        ]);

        schedule(() => simulateAIResponse(text, rawInput), 800);
    };

    const sendMessage = async () => {
        const text = inputText.trim();

        if (!text) {
            return;
        }

        const rawInput = inputText;

        setInputText("");

        // Note: could await for keyboard to be dismissed
        // but it's not necessary for this example
        KeyboardController.dismiss();

        doSendMessage(text, rawInput);
        listRef.current?.scrollToEnd({ animated: true });
    };

    const simulateAIResponse = (userMessage: string, rawInput: string) => {
        const aiMessageId = createId();
        const responseText = pickReply(rawInput, userMessage);
        const words = responseText.split(" ");
        let currentWordIndex = 1;

        setMessages((prevMessages) => [
            ...prevMessages,
            {
                id: aiMessageId,
                sender: "system",
                text: words[0],
                timeStamp: Date.now(),
            },
        ]);

        setIsStreaming(true);

        const intervalId = setInterval(() => {
            currentWordIndex++;

            if (currentWordIndex <= words.length) {
                const currentText = words.slice(0, currentWordIndex).join(" ");

                setMessages((prevMessages) =>
                    prevMessages.map((msg) => (msg.id === aiMessageId ? { ...msg, text: currentText } : msg)),
                );
            } else {
                clearInterval(intervalId);
                setIsStreaming(false);
            }
        }, 16);

        activeTimers.current.push(intervalId);
    };

    useEffect(() => {
        return clearAllTimers;
    }, [clearAllTimers]);

    return (
        <KeyboardProvider>
            <View style={styles.container}>
                <View style={styles.behaviorBar}>
                    {LIFT_BEHAVIORS.map((b) => (
                        <Text
                            key={b}
                            onPress={() => setLiftBehavior(b)}
                            style={[styles.behaviorButton, b === liftBehavior && styles.behaviorButtonActive]}
                        >
                            {b}
                        </Text>
                    ))}
                </View>
                <View style={styles.behaviorBar}>
                    <Text
                        onPress={() => setAnimatedCollapse((prev) => !prev)}
                        style={[styles.behaviorButton, styles.behaviorButtonActive]}
                    >
                        {animatedCollapse ? `Collapse: animated (${COLLAPSE_ANIMATION_MS}ms)` : "Collapse: instant"}
                    </Text>
                    <Text
                        onPress={() => setShowFooter((prev) => !prev)}
                        style={[styles.behaviorButton, showFooter && styles.behaviorButtonActive]}
                    >
                        {showFooter ? "Hide footer" : "Show footer"}
                    </Text>
                </View>
                <KeyboardGestureArea interpolator="ios" offset={60} style={styles.container}>
                    <KeyboardAwareLegendList
                        anchoredEndSpace={
                            anchorAtStartIndex !== undefined
                                ? { anchorIndex: anchorAtStartIndex, anchorMaxSize: USER_ANCHOR_MAX_SIZE }
                                : undefined
                        }
                        applyWorkaroundForContentInsetHitTestBug
                        contentContainerStyle={styles.contentContainer}
                        contentInsetEndAdjustment={contentInsetEndAdjustment}
                        data={messages}
                        extraData={expandState}
                        initialScrollAtEnd
                        keyboardLiftBehavior={liftBehavior}
                        keyboardOffset={insets.bottom}
                        keyExtractor={(item) => item.id}
                        ListFooterComponent={showFooter ? <Text style={styles.footer}>List footer</Text> : undefined}
                        maintainVisibleContentPosition
                        recycleItems
                        ref={listRef}
                        renderItem={({ item }) => (
                            <View>
                                {item.sender === "user" ? (
                                    <Animated.View
                                        entering={item.isNew ? FadeIn.duration(1000) : undefined}
                                        style={[styles.messageContainer, styles.userMessageContainer, styles.userStyle]}
                                    >
                                        <Text style={[styles.messageText, styles.userMessageText]}>{item.text}</Text>
                                        <View style={[styles.timeStamp, styles.userStyle]}>
                                            <Text style={styles.timeStampText}>
                                                {new Date(item.timeStamp).toLocaleTimeString()}
                                            </Text>
                                        </View>
                                    </Animated.View>
                                ) : (
                                    <AIResponse
                                        animatedCollapse={animatedCollapse}
                                        expanded={!collapsed.has(item.id)}
                                        id={item.id}
                                        isPlaceholder={!!item.isPlaceholder}
                                        onDelete={() => deleteMessage(item.id)}
                                        onToggle={() => toggleMessage(item.id)}
                                        text={item.text}
                                        timeStamp={item.timeStamp}
                                    />
                                )}
                            </View>
                        )}
                        scrollIndicatorInsets={{ bottom: -insets.bottom }}
                        style={styles.list}
                    />
                </KeyboardGestureArea>
                <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }} style={styles.composerWrapper}>
                    <View
                        onLayout={onComposerLayout}
                        ref={composerRef}
                        style={[styles.inputContainer, { paddingBottom: insets.bottom + 10 }]}
                    >
                        <TextInput
                            editable={!isStreaming}
                            focusable={!isStreaming}
                            multiline
                            onChangeText={setInputText}
                            placeholder="Type a message"
                            ref={inputRef}
                            style={styles.input}
                            value={inputText}
                        />
                        <Button disabled={isStreaming} onPress={sendMessage} title="Send" />
                    </View>
                </KeyboardStickyView>
            </View>
        </KeyboardProvider>
    );
};

const styles = StyleSheet.create({
    behaviorBar: {
        backgroundColor: "#ffffff",
        flexDirection: "row",
        gap: 6,
        justifyContent: "center",
        paddingHorizontal: 12,
        paddingVertical: 6,
        zIndex: 1000,
    },
    behaviorButton: {
        backgroundColor: "#ddd",
        borderRadius: 12,
        color: "#666",
        fontSize: 13,
        overflow: "hidden",
        paddingHorizontal: 10,
        paddingVertical: 4,
    },
    behaviorButtonActive: {
        backgroundColor: "#007AFF",
        color: "#fff",
    },
    collapsibleText: {
        // Clips like "hidden", but Yoga measures the text at its full height instead of at most
        // the animated maxHeight, so onLayout reports the height to expand to.
        overflow: "scroll",
    },
    composerWrapper: {
        bottom: 0,
        left: 0,
        position: "absolute",
        right: 0,
    },
    container: {
        backgroundColor: "#fff",
        flex: 1,
    },
    contentContainer: {
        paddingHorizontal: 16,
    },
    dot: {
        backgroundColor: "#007AFF",
        borderRadius: 4,
        height: 8,
        marginHorizontal: 2,
        width: 8,
    },
    expandToggle: {
        color: "#007AFF",
        fontSize: 13,
        marginTop: 6,
    },
    footer: {
        backgroundColor: "#e7f2ff",
        color: "#1c3855",
        padding: 10,
        textAlign: "center",
    },
    input: {
        backgroundColor: "white",
        borderColor: "#ccc",
        borderRadius: 5,
        borderWidth: 1,
        color: "black",
        flex: 1,
        marginRight: 10,
        padding: 10,
    },
    inputContainer: {
        alignItems: "center",
        backgroundColor: "#ffffffa0",
        borderColor: "#ccc",
        borderTopWidth: 1,
        flexDirection: "row",
        padding: 10,
    },
    list: {
        flex: 1,
    },
    messageContainer: {
        borderRadius: 16,
        padding: 16,
    },
    messageText: {
        color: "black",
        fontSize: 16,
        lineHeight: MESSAGE_LINE_HEIGHT,
    },
    placeholderContainer: {
        backgroundColor: "#f8f9fa",
        borderColor: "#e9ecef",
        borderWidth: 1,
    },
    placeholderText: {
        color: "#666",
        fontSize: 14,
        fontStyle: "italic",
    },
    systemMessageContainer: {},
    systemStyle: {
        alignSelf: "flex-start",
        maxWidth: "85%",
    },
    timeStamp: {},
    timeStampText: {
        color: "#888",
        fontSize: 12,
    },
    typingIndicator: {
        alignItems: "center",
        flexDirection: "row",
    },
    userMessageContainer: {
        backgroundColor: "#007AFF",
    },
    userMessageText: {
        color: "white",
    },
    userStyle: {
        alignItems: "flex-end",
        alignSelf: "flex-end",
        maxWidth: "75%",
    },
});

export default AILegendListChat;
