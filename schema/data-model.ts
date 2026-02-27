/**
 * data-model.ts — Memory-relevant DB schema (excerpt)
 *
 * Defined using AWS Amplify Gen 2 `a.schema()`. The full platform schema
 * includes additional models (StudySessions, ThoughtRecord, etc.) not shown here.
 *
 * Storage: DynamoDB via AppSync GraphQL (auto-generated CRUD API).
 * All memory fields are stored as JSON strings to allow flexible schema evolution.
 */

import { type ClientSchema, a, defineData } from '@aws-amplify/backend';

const schema = a.schema({
  /**
   * Candidates — one record per study participant.
   * id format: `{email}_candidate`
   */
  Candidates: a.model({
    id: a.id(),
    candidateID: a.string(),       // short participant ID (e.g. "042"), manually assigned
    cognitoIdentityID: a.string(), // AWS Cognito Identity Pool ID
    email: a.email(),

    // ── Cross-session memory fields ──────────────────────────────────────────
    //
    // All four fields are populated/updated by chatbot-memory-extract.ts
    // at the end of each chat session.

    participantInfo: a.json(),
    // Merged object of personal details extracted from all sessions so far.
    // Schema (flexible — LLM may add custom keys as needed):
    // {
    //   name?: string
    //   major?: string
    //   year?: string
    //   classes?: string[]
    //   clubs?: string[]
    //   hobbies?: string[]
    //   supportSystem?: string[]
    //   stressors?: string[]
    //   copingStrategies?: string[]
    //   [customKey]: string | string[]   // e.g. "financial_issues", "career_goals"
    // }

    persistentConcerns: a.json(),
    // String array of currently active concerns.
    // The LLM is responsible for adding new concerns and removing resolved ones.
    // Example: ["Midterm anxiety", "Conflict with roommate"]

    sessionSummaries: a.json(),
    // Append-only array of per-session summaries.
    // Schema: Array<{ sessionIndex: number, date: string, summary: string }>
    // Never modified after insertion — provides audit trail.

    promptReadySummary: a.string(),
    // Pre-generated context paragraph written by the LLM at the end of each session.
    // Injected verbatim into the GPT system prompt at the start of the next session.
    // Optimized for low latency: reading this single string avoids deserializing
    // the full memory object on session start.
    // ─────────────────────────────────────────────────────────────────────────

    // Other candidate fields (not memory-related, included for context)
    startDate: a.string(),
    ongoingSession: a.string(),
    completedSessions: a.string().array(),
    incompleteSessions: a.string().array(),
    lastCompletedDate: a.string(),
    toolsUnlocked: a.string().array(),
  })
  .authorization((allow) => [
    allow.authenticated().to(['read', 'create', 'update', 'delete']),
  ]),

  /**
   * ChatBot — one record per chatbot session, stores the full message log.
   * id format: `{candidateID}_chatbot_{studyName}_{sessionID}`
   *
   * chatMessages: JSON-serialized array of { sender, content, timestamp }
   * This record is created at session start and its endTime is set on session end.
   */
  ChatBot: a.model({
    id: a.id(),
    candidateID: a.string(),
    sessionID: a.string(),
    studyName: a.string(),
    sessionStartTime: a.string(),
    sessionEndTime: a.string(),
    chatMessages: a.string().array(),
  }).authorization((allow) => [
    allow.authenticated().to(['read', 'create', 'update', 'delete']),
  ]),
});

export type Schema = ClientSchema<typeof schema>;
export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: 'userPool',
  },
});
