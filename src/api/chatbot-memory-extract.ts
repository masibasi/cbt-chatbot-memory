import type { NextApiRequest, NextApiResponse } from 'next';
import OpenAI from 'openai';

interface ExtractMemoryRequest {
  transcript: string;
  sessionIndex: number;
  existingParticipantInfo?: Record<string, unknown>;
  existingConcerns?: string[];
  recentSummaries?: Array<{
    sessionIndex: number;
    date: string;
    summary: string;
  }>;
  apiKey?: string;
}

const MEMORY_EXTRACTION_PROMPT = `You are analyzing a CBT therapy chatbot conversation to extract and update memory for future sessions.

EXISTING PARTICIPANT INFO:
{existingParticipantInfo}

EXISTING PERSISTENT CONCERNS:
{existingConcerns}

RECENT SESSION SUMMARIES (for context):
{recentSummaries}

CURRENT SESSION TRANSCRIPT:
{transcript}

Your task is to analyze this conversation and extract:

1. PARTICIPANT INFO (merge with existing):
   - Personal details: name, major, year in school
   - Activities: classes, clubs, hobbies
   - Support system: friends, family mentioned
   - Stressors: recurring stress sources
   - Coping strategies: techniques they use or have learned
   - **IMPORTANT: You may add NEW keys to this object if the participant mentions important information that doesn't fit the categories above (e.g., "financial_issues", "health_conditions", "career_goals").**
   - Only include information explicitly stated. Merge with existing info.

2. PERSISTENT CONCERNS (update existing list):
   - Add any new significant concerns (crisis situations, recurring issues, ongoing problems)
   - Remove concerns that seem to have been resolved
   - Keep concerns that are still relevant
   - Return as a simple list of strings

3. SESSION SUMMARY:
   - 2-3 sentence natural language summary of what was discussed
   - Include skills practiced and any homework assigned within the summary text

4. PROMPT-READY SUMMARY:
   - A concise paragraph (3-5 sentences) that captures the most important context for the next session
   - Include: participant's name (if known), key ongoing concerns, recent progress, and relevant personal details
   - Written in second person ("The participant..." or use their name)

Respond in the following JSON format ONLY (no markdown, no explanation):
{
  "participantInfo": {
    "name": "string or null",
    "major": "string or null",
    "year": "string or null",
    "classes": ["array of strings"],
    "clubs": ["array of strings"],
    "hobbies": ["array of strings"],
    "supportSystem": ["array of strings"],
    "stressors": ["array of strings"],
    "copingStrategies": ["array of strings"],
    "custom_key_example": "value (add strictly only if needed)"
  },
  "persistentConcerns": ["simple string array of current concerns"],
  "sessionSummary": "2-3 sentence summary including skills and homework",
  "promptReadySummary": "3-5 sentence context paragraph for next session"
}`;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const {
    transcript,
    sessionIndex,
    existingParticipantInfo,
    existingConcerns,
    recentSummaries,
    apiKey,
  }: ExtractMemoryRequest = req.body;

  const openai = new OpenAI({ apiKey: apiKey || process.env.OPENAI_API_KEY });

  if (!transcript || sessionIndex === undefined) {
    return res.status(400).json({ error: 'transcript and sessionIndex are required' });
  }

  try {
    // Build the prompt with existing memory context so LLM can merge, not overwrite
    const prompt = MEMORY_EXTRACTION_PROMPT
      .replace('{existingParticipantInfo}',
        existingParticipantInfo ? JSON.stringify(existingParticipantInfo, null, 2) : 'None')
      .replace('{existingConcerns}',
        existingConcerns?.length ? JSON.stringify(existingConcerns) : 'None')
      .replace('{recentSummaries}',
        recentSummaries?.length
          ? recentSummaries.slice(-3).map(s => `- Session ${s.sessionIndex} (${s.date}): ${s.summary}`).join('\n')
          : 'None (this is the first session)')
      .replace('{transcript}', transcript);

    const completion = await openai.chat.completions.create({
      model: 'gpt-4o',
      messages: [
        {
          role: 'system',
          content: 'You are a clinical assistant that extracts structured memory from therapy conversations. Always respond with valid JSON only.',
        },
        {
          role: 'user',
          content: prompt,
        },
      ],
      temperature: 0.3,
      max_tokens: 2000,
      response_format: { type: 'json_object' },
    });

    const responseContent = completion.choices[0].message.content;

    if (!responseContent) {
      throw new Error('Empty response from OpenAI');
    }

    const extractedMemory = JSON.parse(responseContent);

    const sessionSummary = {
      sessionIndex: sessionIndex,
      date: new Date().toISOString().split('T')[0], // YYYY-MM-DD
      summary: extractedMemory.sessionSummary,
    };

    return res.status(200).json({
      success: true,
      memory: {
        participantInfo: extractedMemory.participantInfo,
        persistentConcerns: extractedMemory.persistentConcerns,
        sessionSummary: sessionSummary,
        promptReadySummary: extractedMemory.promptReadySummary,
      },
    });
  } catch (error: unknown) {
    console.error('Memory extraction error:', error);

    const errorMessage = error instanceof Error ? error.message : 'Failed to extract memory';

    // Graceful failure — never blocks the session end flow
    return res.status(200).json({
      success: false,
      error: errorMessage,
      memory: null,
    });
  }
}
