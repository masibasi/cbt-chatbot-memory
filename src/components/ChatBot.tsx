/**
 * ChatBot.tsx
 *
 * React component that orchestrates the full cross-session memory lifecycle:
 *   1. On mount: load promptReadySummary → inject into GPT system prompt
 *   2. During session: relay messages via AWS IoT MQTT to Blossom robot
 *   3. On session end: extract structured memory via LLM → merge → save to DB
 *
 * Robot integration notes:
 *   - Messages are published to `fromwebsite/{candidateID}/chatbot` via MQTT
 *   - Blossom robot speaks the message aloud and publishes an acknowledgment
 *     to `fromblossom/{candidateID}/chatbot` when done
 *   - testMode skips the MQTT round-trip and renders responses directly
 */

import { publishToBlossom, subscribeToTopic } from "@/utils/aws-IoT-client";
import { useEffect, useRef, useState } from "react";
import { createChatBot, appendChatBot, updateChatBot, getChatBot, deleteChatBot } from "@/utils/chatbot-utils";
import {
    getPromptReadySummary,
    getCandidateMemory,
    updateCandidateMemory,
    buildMemoryEnhancedPrompt,
    formatTranscriptForExtraction,
} from "@/utils/chatbot-memory-utils";

interface ChatMessage {
    id: string;
    content: string;
    sender: 'user' | 'system';
    timestamp: string;
}

interface ChatBotProps {
    candidateID?: string;
    sessionID?: string;
    sessionIndex?: number;
    studyName?: string;
    onComplete?: () => void;
}

const DEFAULT_SYSTEM_PROMPT = `You are a supportive mental health chatbot designed to help users with their emotional well-being. You should be empathetic, understanding, and provide helpful guidance. Keep responses conversational and supportive. Keep your responses to 2-3 sentences.`;

export default function ChatBot({
    candidateID: propCandidateID,
    sessionID,
    sessionIndex = 1,
    studyName = 'General',
    onComplete,
}: ChatBotProps) {
    const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
    const [newMessage, setNewMessage] = useState('');
    const [isTyping, setIsTyping] = useState(false);
    const [candidateID, setCandidateID] = useState<string | null>(propCandidateID || null);
    const [conversationStarted, setConversationStarted] = useState(false);
    const [systemPrompt, setSystemPrompt] = useState(DEFAULT_SYSTEM_PROMPT);
    const [customApiKey, setCustomApiKey] = useState('');
    const [testMode, setTestMode] = useState(false);
    const [isExtractingMemory, setIsExtractingMemory] = useState(false);
    const [memoryLoaded, setMemoryLoaded] = useState(false);
    const [candidateEmail, setCandidateEmail] = useState<string | null>(null);
    const pendingMessage = useRef<string | null>(null);

    const scrollToBottom = () => {
        const container = document.getElementById('chat-messages');
        if (container) {
            setTimeout(() => {
                container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
            }, 100);
        }
    };

    // Load candidateID and subscribe to Blossom robot acknowledgment topic
    useEffect(() => {
        const localCandidateID = propCandidateID || localStorage.getItem('candidateID');
        if (localCandidateID) {
            setCandidateID(localCandidateID);
            subscribeToTopic({
                topic: `fromblossom/${localCandidateID}/chatbot`,
                onNext: (data) => {
                    console.log("received blossom acknowledgment:", data);
                    setIsTyping(false);

                    if (pendingMessage.current) {
                        const blossomTriggeredMessage: ChatMessage = {
                            id: Date.now().toString(),
                            content: pendingMessage.current,
                            sender: "system",
                            timestamp: new Date().toLocaleTimeString(),
                        };
                        setChatMessages((prev) => [...prev, blossomTriggeredMessage]);
                        pendingMessage.current = null;
                        scrollToBottom();
                    }
                }
            });
        }
    }, [propCandidateID]);

    // Phase 1: Load memory context on mount
    // Only fetches promptReadySummary (single string) for low-latency session start
    useEffect(() => {
        const loadMemory = async () => {
            const email = localStorage.getItem('userEmail');
            if (email) {
                setCandidateEmail(email);
                try {
                    const summary = await getPromptReadySummary(email);
                    if (summary) {
                        const enhancedPrompt = buildMemoryEnhancedPrompt(DEFAULT_SYSTEM_PROMPT, summary);
                        setSystemPrompt(enhancedPrompt);
                        console.log('Memory context loaded successfully');
                    }
                } catch (error) {
                    console.error('Failed to load memory context:', error);
                }
            }
            setMemoryLoaded(true);
        };

        loadMemory();
    }, []);

    const startConversation = async () => {
        if (conversationStarted) return;

        setIsTyping(true);
        setConversationStarted(true);

        try {
            const response = await fetch('/api/chatbot-prompt', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    isFirstMessage: true,
                    systemPrompt: systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT,
                    ...(customApiKey && { apiKey: customApiKey }),
                }),
            });

            if (!response.ok) {
                throw new Error('Failed to get initial response from AI');
            }

            const data = await response.json();
            pendingMessage.current = data.message;

            // Persist initial message to DB
            if (candidateID && sessionID) {
                const existing = await getChatBot(candidateID, sessionID, studyName);
                if (existing.data) {
                    await deleteChatBot(candidateID, sessionID, studyName);
                }
                await createChatBot(candidateID, sessionID, studyName, {
                    sender: 'system',
                    content: data.message,
                    timestamp: new Date().toISOString()
                });
            }

            if (testMode) {
                // Skip MQTT round-trip in test mode
                setChatMessages([{
                    id: Date.now().toString(),
                    content: data.message,
                    sender: 'system',
                    timestamp: new Date().toLocaleTimeString(),
                }]);
                setIsTyping(false);
                pendingMessage.current = null;
                scrollToBottom();
            } else {
                // Publish to Blossom; UI updates on MQTT acknowledgment
                publishToBlossom(`fromwebsite/${candidateID}/chatbot`, {
                    msg: data.message,
                    candidateID: candidateID,
                    timestamp: new Date().toISOString()
                });
            }
        } catch (error) {
            console.error('Error getting initial AI response:', error);
            const errorMessage: ChatMessage = {
                id: Date.now().toString(),
                content: "Hello! I'm here to support you on your mental health journey. How are you feeling today?",
                sender: 'system',
                timestamp: new Date().toLocaleTimeString()
            };
            setChatMessages([errorMessage]);
            if (!testMode) {
                publishToBlossom(`fromwebsite/${candidateID}/chatbot`, {
                    msg: errorMessage.content,
                    candidateID: candidateID,
                    timestamp: new Date().toISOString()
                });
            }
            setIsTyping(false);
        }
    };

    const clearConversation = () => {
        setChatMessages([]);
        setConversationStarted(false);
        setNewMessage('');
    };

    // Phase 2: End-of-session memory extraction
    // Fetches full memory, calls LLM extraction endpoint, merges and saves
    const handleEndSession = async () => {
        if (!candidateID || !candidateEmail) {
            onComplete?.();
            return;
        }

        // Skip extraction for very short conversations (<3 messages)
        if (chatMessages.length < 3) {
            console.log('Conversation too short, skipping memory extraction');
            onComplete?.();
            return;
        }

        setIsExtractingMemory(true);

        try {
            if (sessionID) {
                await updateChatBot(candidateID, sessionID, studyName, new Date().toISOString());
            }

            // Fetch existing memory to pass as context for LLM merge
            const existingMemory = await getCandidateMemory(candidateEmail);

            const transcript = formatTranscriptForExtraction(
                chatMessages.map(msg => ({
                    sender: msg.sender,
                    content: msg.content,
                    timestamp: msg.timestamp
                }))
            );

            const response = await fetch('/api/chatbot-memory-extract', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    transcript,
                    sessionIndex: sessionIndex,
                    existingParticipantInfo: existingMemory?.participantInfo,
                    existingConcerns: existingMemory?.persistentConcerns,
                    recentSummaries: existingMemory?.sessionSummaries?.slice(-3),
                    ...(customApiKey && { apiKey: customApiKey }),
                }),
            });

            const result = await response.json();

            if (result.success && result.memory) {
                await updateCandidateMemory(`${candidateEmail}_candidate`, {
                    participantInfo: result.memory.participantInfo,
                    persistentConcerns: result.memory.persistentConcerns,
                    sessionSummary: result.memory.sessionSummary,
                    promptReadySummary: result.memory.promptReadySummary,
                });
                console.log('Memory extracted and saved successfully');
            } else {
                console.warn('Memory extraction failed:', result.error);
            }
        } catch (error) {
            console.error('Error during session end:', error);
        } finally {
            setIsExtractingMemory(false);
            onComplete?.();
        }
    };

    const renderChatMessage = (message: ChatMessage) => (
        <div key={message.id} className={`flex ${message.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[80%] rounded-lg p-3 ${message.sender === 'user'
                    ? 'bg-[#990000] text-white'
                    : 'bg-gray-100 text-[#2D3748]'
                }`}>
                <p className="text-sm">{message.content}</p>
            </div>
        </div>
    );

    const AudioWaveIndicator = () => (
        <div className="flex justify-start">
            <div className="bg-gray-100 rounded-lg p-3 max-w-[80%]">
                <div className="flex items-center space-x-3">
                    <div className="flex items-end space-x-1">
                        {[
                            { height: '8px', delay: '0ms' },
                            { height: '12px', delay: '0.1s' },
                            { height: '16px', delay: '0.2s' },
                            { height: '20px', delay: '0.3s' },
                            { height: '16px', delay: '0.4s' },
                            { height: '12px', delay: '0.5s' },
                            { height: '8px', delay: '0.6s' },
                        ].map((bar, i) => (
                            <div key={i} className="w-1 bg-[#990000] rounded-full"
                                style={{
                                    height: bar.height,
                                    animation: 'soundWave 1.2s ease-in-out infinite',
                                    animationDelay: bar.delay
                                }}
                            />
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );

    const handleSendMessage = async () => {
        if (!newMessage.trim() || !candidateID) return;

        const userMessage: ChatMessage = {
            id: Date.now().toString(),
            content: newMessage,
            sender: 'user',
            timestamp: new Date().toLocaleTimeString()
        };

        if (candidateID && sessionID) {
            await appendChatBot(candidateID, sessionID, studyName, {
                sender: 'user',
                content: newMessage,
                timestamp: new Date().toISOString()
            });
        }

        const updatedMessages = [...chatMessages, userMessage];
        setChatMessages(updatedMessages);
        setNewMessage('');
        setIsTyping(true);
        scrollToBottom();

        try {
            const chatHistory = updatedMessages.map(msg => ({
                sender: msg.sender,
                content: msg.content
            }));

            const response = await fetch('/api/chatbot-prompt', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chatHistory: chatHistory,
                    isFirstMessage: false,
                    systemPrompt: systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT,
                    ...(customApiKey && { apiKey: customApiKey }),
                }),
            });

            if (!response.ok) {
                throw new Error('Failed to get response from AI');
            }

            const data = await response.json();
            pendingMessage.current = data.message;

            if (candidateID && sessionID) {
                await appendChatBot(candidateID, sessionID, studyName, {
                    sender: 'system',
                    content: data.message,
                    timestamp: new Date().toISOString()
                });
            }

            if (testMode) {
                setChatMessages(prev => [...prev, {
                    id: Date.now().toString(),
                    content: data.message,
                    sender: 'system',
                    timestamp: new Date().toLocaleTimeString(),
                }]);
                setIsTyping(false);
                pendingMessage.current = null;
                scrollToBottom();
            } else {
                publishToBlossom(`fromwebsite/${candidateID}/chatbot`, {
                    msg: data.message,
                    candidateID: candidateID,
                    timestamp: new Date().toISOString()
                });
            }
        } catch (error) {
            console.error('Error getting AI response:', error);
            const errorMessage: ChatMessage = {
                id: (Date.now() + 1).toString(),
                content: "I'm sorry, I encountered an error. Please try again.",
                sender: 'system',
                timestamp: new Date().toLocaleTimeString()
            };
            setChatMessages(prev => [...prev, errorMessage]);
            if (!testMode) {
                publishToBlossom(`fromwebsite/${candidateID}/chatbot`, {
                    msg: errorMessage.content,
                    candidateID: candidateID,
                    timestamp: new Date().toISOString()
                });
            }
            setIsTyping(false);
            scrollToBottom();
        }
    };

    return (
        <div className="w-full space-y-8">
            <div className="text-center mb-8">
                <h2 className="text-xl text-[#2D3748] mb-4">AI Chatbot Support</h2>
                <p className="text-[#2D3748]">
                    I&apos;m here to provide support and guidance. Feel free to share your thoughts, feelings, or any challenges you&apos;re facing.
                </p>
            </div>

            {/* System Prompt Configuration */}
            <div className="bg-white rounded-lg shadow-sm border border-[#E2E8F0] p-6">
                <h3 className="text-lg font-medium text-[#2D3748] mb-4">System Prompt Configuration</h3>
                <textarea
                    value={systemPrompt}
                    onChange={(e) => setSystemPrompt(e.target.value)}
                    className="w-full p-3 border border-[#CBD5E0] rounded-md focus:ring-2 focus:ring-[#990000]/50 focus:border-[#990000] resize-none"
                    rows={4}
                    placeholder="Enter your custom system prompt here..."
                    disabled={conversationStarted}
                />
                <div className="mt-4 space-y-3">
                    <input
                        type="password"
                        placeholder="Custom OpenAI API Key (optional — leave blank to use default)"
                        value={customApiKey}
                        onChange={(e) => setCustomApiKey(e.target.value)}
                        disabled={conversationStarted}
                        className="w-full p-3 border border-[#CBD5E0] rounded-md focus:ring-2 focus:ring-[#990000]/50 focus:border-[#990000] text-sm"
                    />
                    <label className="flex items-center gap-2 text-sm text-[#2D3748] cursor-pointer select-none">
                        <input
                            type="checkbox"
                            checked={testMode}
                            onChange={(e) => setTestMode(e.target.checked)}
                            disabled={conversationStarted}
                            className="w-4 h-4 accent-[#990000]"
                        />
                        Test Mode — skip Blossom MQTT echo, display AI responses directly
                    </label>
                </div>
                <div className="flex gap-4 mt-4">
                    <button
                        onClick={startConversation}
                        disabled={conversationStarted || !memoryLoaded}
                        className={`px-6 py-2 rounded-md ${conversationStarted || !memoryLoaded
                                ? 'bg-gray-300 text-gray-500 cursor-not-allowed'
                                : 'bg-[#990000] hover:bg-[#990000]/80 text-white'
                            }`}
                    >
                        {!memoryLoaded ? 'Loading...' : conversationStarted ? 'Conversation Started' : 'Start Chat'}
                    </button>
                    <button
                        onClick={clearConversation}
                        className="bg-gray-500 hover:bg-gray-600 text-white px-6 py-2 rounded-md"
                    >
                        Clear
                    </button>
                    <button
                        onClick={handleEndSession}
                        disabled={isExtractingMemory || !conversationStarted}
                        className={`px-6 py-2 rounded-md ${isExtractingMemory || !conversationStarted
                                ? 'bg-gray-300 text-gray-500 cursor-not-allowed'
                                : 'bg-red-600 hover:bg-red-700 text-white'
                            }`}
                    >
                        {isExtractingMemory ? 'Saving...' : 'End Session'}
                    </button>
                </div>
            </div>

            {/* Chat Interface */}
            {conversationStarted && (
                <div className="bg-white rounded-lg shadow-sm border border-[#E2E8F0] p-6">
                    <div className="h-[400px] overflow-y-auto mb-4 space-y-4" id="chat-messages">
                        {chatMessages.map(renderChatMessage)}
                        {isTyping && <AudioWaveIndicator />}
                    </div>

                    <div className="border-t border-[#E2E8F0] pt-4">
                        <div className="flex gap-4">
                            <textarea
                                value={newMessage}
                                onChange={(e) => setNewMessage(e.target.value)}
                                onKeyPress={(e) => {
                                    if (e.key === 'Enter' && !e.shiftKey) {
                                        e.preventDefault();
                                        handleSendMessage();
                                    }
                                }}
                                className="flex-1 p-3 border border-[#CBD5E0] rounded-md focus:ring-2 focus:ring-[#990000]/50 focus:border-[#990000] resize-none"
                                rows={3}
                                placeholder="Type your message here..."
                                disabled={isTyping}
                            />
                            <button
                                onClick={handleSendMessage}
                                className={`bg-[#990000] hover:bg-[#990000]/80 text-white px-6 py-2 rounded-md self-end ${isTyping ? 'opacity-50 cursor-not-allowed' : ''}`}
                                disabled={isTyping}
                            >
                                Send
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <style jsx>{`
                @keyframes soundWave {
                    0%, 100% {
                        transform: scaleY(0.3);
                        opacity: 0.7;
                    }
                    50% {
                        transform: scaleY(1);
                        opacity: 1;
                    }
                }
            `}</style>
        </div>
    );
}
