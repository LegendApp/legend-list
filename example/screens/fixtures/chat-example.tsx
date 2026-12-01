import { useEffect, useRef, useState } from "react";
import { Button, KeyboardAvoidingView, Platform, StyleSheet, Text, TextInput, View } from "react-native";

import { LegendList } from "@legendapp/list/react-native";
import { useHeaderHeight } from "expo-router/react-navigation";

type Message = {
    id: string;
    text: string;
    sender: "user" | "bot";
    timeStamp: number;
};

let idCounter = 0;
const MS_PER_SECOND = 1000;
const BOT_TYPING_DELAY_MS = 500;
const BOT_TYPING_DURATION_MS = 1000;

const defaultChatMessages: Message[] = [
    {
        id: String(idCounter++),
        sender: "user",
        text: "Hi, I have a question",
        timeStamp: Date.now() - MS_PER_SECOND * 5,
    },
    { id: String(idCounter++), sender: "bot", text: "Hello", timeStamp: Date.now() - MS_PER_SECOND * 4 },
    // { id: String(idCounter++), sender: "bot", text: "How can I help you?", timeStamp: Date.now() - MS_PER_SECOND * 3 },
];

const ChatExample = () => {
    const [messages, setMessages] = useState<Message[]>(defaultChatMessages);
    const [inputText, setInputText] = useState("");
    const [isBotTyping, setIsBotTyping] = useState(false);
    const headerHeight = Platform.OS === "ios" ? useHeaderHeight() : 80;
    const botReplyTimeouts = useRef<ReturnType<typeof setTimeout>[]>([]);

    useEffect(() => {
        return () => {
            botReplyTimeouts.current.forEach((timeout) => clearTimeout(timeout));
            botReplyTimeouts.current = [];
        };
    }, []);

    const removeBotReplyTimeout = (timeout: ReturnType<typeof setTimeout>) => {
        botReplyTimeouts.current = botReplyTimeouts.current.filter((id) => id !== timeout);
    };

    const sendMessage = () => {
        const text = inputText || "Empty message";
        if (text.trim()) {
            setMessages((prevMessages) => [
                ...prevMessages,
                { id: String(idCounter++), sender: "user", text: text, timeStamp: Date.now() },
            ]);
            setInputText("");
            const typingTimeout = setTimeout(() => {
                setIsBotTyping(true);
                removeBotReplyTimeout(typingTimeout);

                const replyTimeout = setTimeout(() => {
                    setIsBotTyping(false);
                    setMessages((prevMessages) => [
                        ...prevMessages,
                        {
                            id: String(idCounter++),
                            sender: "bot",
                            text: `Answer: ${text.toUpperCase()}`,
                            timeStamp: Date.now(),
                        },
                    ]);
                    removeBotReplyTimeout(replyTimeout);
                }, BOT_TYPING_DURATION_MS);
                botReplyTimeouts.current.push(replyTimeout);
            }, BOT_TYPING_DELAY_MS);
            botReplyTimeouts.current.push(typingTimeout);
        }
    };

    return (
        <View style={styles.container}>
            <KeyboardAvoidingView
                behavior="padding"
                contentContainerStyle={{ flex: 1 }}
                keyboardVerticalOffset={headerHeight}
                style={styles.container}
            >
                <LegendList
                    alignItemsAtEnd
                    contentContainerStyle={styles.contentContainer}
                    data={messages}
                    estimatedItemSize={10} // A size that's way too small to check the behavior is correct
                    initialScrollAtEnd
                    keyExtractor={(item) => item.id}
                    ListFooterComponent={
                        isBotTyping ? (
                            <View style={styles.typingContainer}>
                                <Text style={styles.typingText}>Bot is typing...</Text>
                            </View>
                        ) : null
                    }
                    maintainScrollAtEnd
                    maintainVisibleContentPosition
                    recycleItems
                    renderItem={({ item }) => (
                        <>
                            <View
                                style={[
                                    styles.messageContainer,
                                    item.sender === "bot" ? styles.botMessageContainer : styles.userMessageContainer,
                                    item.sender === "bot" ? styles.botStyle : styles.userStyle,
                                ]}
                            >
                                <Text style={[styles.messageText, item.sender === "user" && styles.userMessageText]}>
                                    {item.text}
                                </Text>
                            </View>
                            <View
                                style={[styles.timeStamp, item.sender === "bot" ? styles.botStyle : styles.userStyle]}
                            >
                                <Text style={styles.timeStampText}>
                                    {new Date(item.timeStamp).toLocaleTimeString()}
                                </Text>
                            </View>
                        </>
                    )}
                />
                <View style={styles.inputContainer}>
                    <TextInput
                        onChangeText={setInputText}
                        placeholder="Type a message"
                        style={styles.input}
                        value={inputText}
                    />
                    <Button onPress={sendMessage} title="Send" />
                </View>
            </KeyboardAvoidingView>
        </View>
    );
};

const styles = StyleSheet.create({
    botMessageContainer: {
        backgroundColor: "#f1f1f1",
    },
    botStyle: {
        alignSelf: "flex-start",
        maxWidth: "75%",
    },
    container: {
        backgroundColor: "#fff",
        flex: 1,
    },
    contentContainer: {
        paddingHorizontal: 16,
    },
    input: {
        borderColor: "#ccc",
        borderRadius: 5,
        borderWidth: 1,
        flex: 1,
        marginRight: 10,
        padding: 10,
    },
    inputContainer: {
        alignItems: "center",
        borderColor: "#ccc",
        borderTopWidth: 1,
        flexDirection: "row",
        padding: 10,
    },
    messageContainer: {
        borderRadius: 16,
        marginVertical: 4,
        padding: 16,
    },
    messageText: {
        fontSize: 16,
    },
    timeStamp: {
        marginVertical: 5,
    },
    timeStampText: {
        color: "#888",
        fontSize: 12,
    },
    typingContainer: {
        alignSelf: "flex-start",
        backgroundColor: "#f1f1f1",
        borderRadius: 16,
        marginVertical: 4,
        maxWidth: "75%",
        padding: 16,
    },
    typingText: {
        color: "#475569",
        fontSize: 16,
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

export default ChatExample;
