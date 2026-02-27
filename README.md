# Cross-Session Memory for CBT Chatbot

A cross-session memory system for a Cognitive Behavioral Therapy (CBT) chatbot, built as part of a 6-week longitudinal study platform at the USC Interaction Lab.

The system enables the chatbot to remember participant information, track concerns, and build personalized context across multiple therapy sessions using LLM-based structured extraction.

<img width="1533" height="884" alt="image" src="https://github.com/user-attachments/assets/4ca10e17-5a3a-4991-9405-3b4e2f363e63" />


## Architecture

### Data Flow

```
[session start]  →  load promptReadySummary  →  inject into GPT system prompt
                         ↓
              [conversation with Blossom robot]
                         ↓
               GPT-4o responds with personalized context
                         ↓
[session end]  →  extract memory via GPT-4o (structured JSON)
               →  merge with existing memory  →  save to DB
                         ↓
[next session] →  cycle repeats
```

### Memory Schema

| Field | Type | Description |
|-------|------|-------------|
| `participantInfo` | JSON object | Personal details, stressors, coping strategies — merged across sessions |
| `persistentConcerns` | string[] | Active concerns list — LLM adds new, removes resolved |
| `sessionSummaries` | object[] | Append-only session history: `{ sessionIndex, date, summary }` |
| `promptReadySummary` | string | Pre-generated context paragraph for next session's system prompt |

## Key Design Decisions

### Two-Phase Memory Access
- **Session start**: Only loads `promptReadySummary` (single string read, low latency)
- **Session end**: Full memory read + LLM extraction + merge write

This avoids deserializing the full memory object on session start, keeping the latency cost isolated to the end-of-session flow where it's less noticeable.

### Structured LLM Extraction
- GPT-4o with `response_format: { type: 'json_object' }` for reliable structured output
- Existing memory is passed as context so the LLM can merge/update rather than overwrite
- Custom keys are allowed in `participantInfo` for emergent information categories (e.g. `"financial_issues"`, `"career_goals"`) that don't fit predefined fields

### Merge Strategy
- **Arrays** (classes, stressors, etc.): union merge — deduplicated, never discards existing values
- **Scalars** (name, major, etc.): newer value overwrites
- **Session summaries**: append-only — never modified after insertion
- **Persistent concerns**: full replacement by LLM — the model is responsible for add/remove decisions based on conversation content

### Graceful Degradation
- Memory extraction failure returns HTTP 200 with `success: false` — never blocks session completion
- Short conversations (< 3 messages) skip extraction entirely
- Memory load failure at session start falls back to the default system prompt silently

## Tech Stack
- **Frontend**: Next.js 14, React, TypeScript
- **LLM**: OpenAI GPT-4o (chat completion + structured JSON extraction)
- **Backend**: AWS Amplify Gen 2 (DynamoDB + AppSync GraphQL)
- **Robot Integration**: AWS IoT Core (MQTT over WebSocket) — Blossom robot speaks chatbot responses aloud

## File Structure

```
src/
├── api/
│   ├── chatbot-prompt.ts           # Chatbot API: injects memory-enhanced system prompt
│   └── chatbot-memory-extract.ts   # Memory extraction: structured GPT-4o output
├── utils/
│   └── chatbot-memory-utils.ts     # Memory CRUD, merge logic, prompt builder, transcript formatter
└── components/
    └── ChatBot.tsx                 # React component: full memory lifecycle orchestration
schema/
└── data-model.ts                   # DynamoDB schema (memory fields on Candidates model)
```

### `src/api/chatbot-prompt.ts`
Next.js API route. Accepts chat history and a system prompt, calls GPT-4o, returns the assistant response. The system prompt may contain injected memory context from a previous session.

### `src/api/chatbot-memory-extract.ts`
Next.js API route. Accepts a session transcript and existing memory state, calls GPT-4o with a structured extraction prompt, and returns parsed JSON covering participant info, persistent concerns, session summary, and a prompt-ready context paragraph.

### `src/utils/chatbot-memory-utils.ts`
- `getPromptReadySummary` — lightweight read for session start
- `getCandidateMemory` — full memory read for session end context
- `updateCandidateMemory` — applies merge strategy and writes to DB
- `buildMemoryEnhancedPrompt` — injects memory context into base system prompt
- `formatTranscriptForExtraction` — converts chat message objects to a plain-text transcript string

### `src/components/ChatBot.tsx`
React component that wires together the full memory lifecycle. On mount, loads the prompt-ready summary and builds the enhanced system prompt before the conversation starts. On session end, fetches existing memory, calls the extraction endpoint, and saves the updated memory to the database. Also handles MQTT messaging to the Blossom robot — messages are published to the robot and the UI updates on MQTT acknowledgment.

### `schema/data-model.ts`
AWS Amplify Gen 2 schema excerpt showing the `Candidates` and `ChatBot` models. All memory fields are stored as JSON strings to allow flexible schema evolution without DB migrations.

## Context

This system is part of a longitudinal CBT study platform where participants complete multiple therapy sessions over 6 weeks. The memory system ensures continuity and personalization across sessions — the chatbot can reference previous discussions, track evolving concerns, and adapt its approach based on participant history, all without requiring the participant to repeat themselves each session.

The platform integrates with the Blossom social robot (CMU), which speaks chatbot responses aloud via AWS IoT MQTT, making the interaction multimodal (text + voice + physical presence).

## Environment Variables

```
OPENAI_API_KEY=your_openai_api_key
```

AWS credentials and Amplify configuration are handled separately via Amplify's standard setup (`amplify_outputs.json`).
