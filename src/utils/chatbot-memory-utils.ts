/**
 * chatbot-memory-utils.ts
 *
 * Memory CRUD, merge logic, prompt builder, and transcript formatter for
 * the cross-session memory system. Interfaces with AWS Amplify (DynamoDB
 * via AppSync GraphQL) through project-internal utilities.
 *
 * Internal dependencies:
 *   - amplify-client: Amplify Data client (generated from schema)
 *   - candidate-utils: Helper to look up a Candidates record by email
 */

import { client } from '@/utils/amplify-client';
import { getCandidate } from '@/utils/candidate-utils';

// ============ TYPE DEFINITIONS ============

export interface ParticipantInfo {
  name?: string;
  major?: string;
  year?: string;
  classes?: string[];
  clubs?: string[];
  hobbies?: string[];
  supportSystem?: string[];
  stressors?: string[];
  copingStrategies?: string[];
  [key: string]: string | string[] | undefined; // allow emergent custom keys
}

export interface SessionSummary {
  sessionIndex: number;
  date: string;   // YYYY-MM-DD
  summary: string;
}

export interface CandidateMemory {
  participantInfo: ParticipantInfo | null;
  persistentConcerns: string[];
  sessionSummaries: SessionSummary[];
  promptReadySummary: string | null;
}

export interface MemoryUpdateInput {
  participantInfo?: ParticipantInfo;
  persistentConcerns?: string[];
  sessionSummary?: SessionSummary;
  promptReadySummary?: string;
}

// ============ MEMORY RETRIEVAL ============

/**
 * Fetches full memory data for a candidate (used at session end).
 */
export const getCandidateMemory = async (userEmail: string): Promise<CandidateMemory | null> => {
  const candidate = await getCandidate(userEmail);

  if (!candidate) {
    return null;
  }

  return {
    participantInfo: candidate.participantInfo
      ? JSON.parse(candidate.participantInfo as string)
      : null,
    persistentConcerns: candidate.persistentConcerns
      ? JSON.parse(candidate.persistentConcerns as string)
      : [],
    sessionSummaries: candidate.sessionSummaries
      ? JSON.parse(candidate.sessionSummaries as string)
      : [],
    promptReadySummary: candidate.promptReadySummary || null,
  };
};

/**
 * Fetches only the promptReadySummary for session start.
 * Optimized for low latency — reads a single pre-generated string instead
 * of deserializing the full memory object.
 */
export const getPromptReadySummary = async (userEmail: string): Promise<string | null> => {
  const candidate = await getCandidate(userEmail);

  if (!candidate) {
    return null;
  }

  return candidate.promptReadySummary || null;
};

// ============ MEMORY UPDATE ============

/**
 * Updates candidate memory after LLM extraction.
 * Reads current DB state, applies merge strategy, then writes back.
 *
 * Merge strategy:
 *   - participantInfo arrays → union (deduplicated)
 *   - participantInfo scalars → newer value overwrites
 *   - persistentConcerns → full replacement (LLM decides add/remove)
 *   - sessionSummaries → append-only
 *   - promptReadySummary → overwrite with latest
 */
export const updateCandidateMemory = async (
  candidateId: string,
  memoryUpdate: MemoryUpdateInput
): Promise<boolean> => {
  try {
    const { data: currentCandidate, errors } = await client.models.Candidates.get({
      id: candidateId,
    });

    if (errors || !currentCandidate) {
      console.error('Error fetching candidate for memory update:', errors);
      return false;
    }

    const updateData: {
      id: string;
      participantInfo?: string;
      persistentConcerns?: string;
      sessionSummaries?: string;
      promptReadySummary?: string;
    } = { id: candidateId };

    if (memoryUpdate.participantInfo) {
      const existingInfo = currentCandidate.participantInfo
        ? JSON.parse(currentCandidate.participantInfo as string)
        : {};
      const mergedInfo = mergeParticipantInfo(existingInfo, memoryUpdate.participantInfo);
      updateData.participantInfo = JSON.stringify(mergedInfo);
    }

    if (memoryUpdate.persistentConcerns) {
      updateData.persistentConcerns = JSON.stringify(memoryUpdate.persistentConcerns);
    }

    if (memoryUpdate.sessionSummary) {
      const existingSummaries: SessionSummary[] = currentCandidate.sessionSummaries
        ? JSON.parse(currentCandidate.sessionSummaries as string)
        : [];
      existingSummaries.push(memoryUpdate.sessionSummary);
      updateData.sessionSummaries = JSON.stringify(existingSummaries);
    }

    if (memoryUpdate.promptReadySummary) {
      updateData.promptReadySummary = memoryUpdate.promptReadySummary;
    }

    const { errors: updateErrors } = await client.models.Candidates.update(updateData);

    if (updateErrors) {
      console.error('Error updating candidate memory:', updateErrors);
      return false;
    }

    console.log('Candidate memory updated successfully');
    return true;
  } catch (error) {
    console.error('Exception updating candidate memory:', error);
    return false;
  }
};

// ============ HELPER FUNCTIONS ============

/**
 * Merges two ParticipantInfo objects.
 * Arrays: union of unique values. Scalars: incoming overwrites existing.
 */
const mergeParticipantInfo = (
  existing: ParticipantInfo,
  incoming: ParticipantInfo
): ParticipantInfo => {
  const merged: ParticipantInfo = { ...existing };

  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || value === null) continue;

    if (Array.isArray(value)) {
      const existingArray = (existing[key] as string[]) || [];
      merged[key] = Array.from(new Set([...existingArray, ...value]));
    } else {
      merged[key] = value;
    }
  }

  return merged;
};

/**
 * Injects cross-session memory context into a base system prompt.
 * Returns the base prompt unchanged if no summary is available.
 */
export const buildMemoryEnhancedPrompt = (
  basePrompt: string,
  promptReadySummary: string | null
): string => {
  if (!promptReadySummary) {
    return basePrompt;
  }

  return `${basePrompt}

=== PARTICIPANT CONTEXT (from previous sessions) ===
${promptReadySummary}
=== END CONTEXT ===

Use this context to provide personalized support. Reference specific details naturally when relevant, but don't overwhelm the user by repeating everything back to them.`;
};

/**
 * Converts frontend chat messages to a plain-text transcript string
 * for the LLM memory extraction endpoint.
 */
export const formatTranscriptForExtraction = (
  chatMessages: Array<{ sender: string; content: string; timestamp?: string }>
): string => {
  return chatMessages
    .map(msg => `[${msg.sender.toUpperCase()}]: ${msg.content}`)
    .join('\n');
};
