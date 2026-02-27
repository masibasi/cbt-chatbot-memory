import type { NextApiRequest, NextApiResponse } from 'next';
import OpenAI from 'openai';

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

const DEFAULT_SYSTEM_PROMPT = `You are a supportive mental health chatbot designed to help users with their emotional well-being. You should be empathetic, understanding, and provide helpful guidance. Keep responses conversational and supportive. Keep your responses to 2-3 sentences.`;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const { chatHistory, isFirstMessage, systemPrompt, apiKey } = req.body;

  const openai = new OpenAI({ apiKey: apiKey || process.env.OPENAI_API_KEY });

  try {
    let messages: ChatMessage[] = [];
    const prompt = systemPrompt || DEFAULT_SYSTEM_PROMPT;

    if (isFirstMessage) {
      messages = [
        {
          role: 'system',
          content: prompt
        },
        {
          role: 'user',
          content: "Start the conversation. Don't reply to the user's message."
        }
      ];
    } else {
      messages = [
        {
          role: 'system',
          content: prompt
        },
        ...chatHistory.map((msg: any) => ({
          role: msg.sender === 'user' ? 'user' : 'assistant',
          content: msg.content
        }))
      ];
    }

    const completion = await openai.chat.completions.create({
      model: 'gpt-4o',
      messages: messages,
      temperature: 0.7,
      max_tokens: 500,
    });

    const message = completion.choices[0].message.content;
    return res.status(200).json({ message });
  } catch (error: any) {
    console.error('OpenAI API error:', error);

    return res.status(500).json({
      error: 'Failed to generate message',
      detail: error?.response?.data || error?.message || 'Unknown error',
    });
  }
}
