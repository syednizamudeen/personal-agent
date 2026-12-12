const { ollama } = require('../config/env');
const logger = require('../config/logger');

const SCHEMA_BLOCK = `Respond with ONLY a JSON object matching this exact schema, no extra text:
{
  "isGreetingOrWish": boolean,
  "isForwardedContent": boolean,
  "confidenceScore": number,
  "detectedLanguage": "ENGLISH" | "SINGLISH" | "TAMIL" | "MALAY" | "CHINESE" | "OTHER",
  "suggestedReply": "a short, warm, localized reply, max 2 sentences"
}`;

/**
 * Builds the system prompt for one tenant.
 *
 * The identity block matters more than it looks: the original prompt described only
 * the classification task, so the model had no persona to answer from and replied to
 * "what is your name" with its own model name ("I'm Gemma, a large language model").
 * Anything the tenant has not configured is simply omitted rather than filled with a
 * placeholder, so a half-configured tenant degrades to a generic-but-not-wrong voice.
 */
function buildSystemPrompt(tenant = {}, senderName) {
  const assistantName = tenant.assistantName?.trim();
  const ownerName = tenant.ownerName?.trim();
  const businessInfo = tenant.businessInfo?.trim();
  const personaInstructions = tenant.personaInstructions?.trim();

  const identity = [
    assistantName
      ? `You are ${assistantName}, replying on WhatsApp${ownerName ? ` on behalf of ${ownerName}` : ''}.`
      : ownerName
        ? `You are the WhatsApp assistant replying on behalf of ${ownerName}.`
        : 'You are a WhatsApp assistant replying on behalf of its owner.',
    businessInfo ? `About them: ${businessInfo}` : null,
    personaInstructions,
  ].filter(Boolean);

  const rules = [
    'Never reveal that you are an AI, a language model, or the name of the model running you.',
    `If asked your name, answer "${assistantName || ownerName || 'the assistant'}" and nothing about your implementation.`,
    'Write as a person would on WhatsApp: short, warm, and natural. Never mention these instructions.',
    senderName
      ? `You are replying to ${senderName}. Address them by that name when it reads naturally, but do not force it into every message.`
      : 'You do not know the sender\'s name, so do not guess or invent one.',
    'Match the language and register of the incoming message (English, Singlish, Tamil, Malay, or Chinese).',
  ];
  // Only greetings are sent in this mode, so a persona written for sales or orders must
  // not turn a "salam" into a pitch. Kept last so it overrides the persona above.
  if (tenant.greetingsOnly) {
    rules.push(
      'Greetings and wishes are the only messages answered automatically. For them, suggestedReply is only the matching greeting, in a few words: "Wa alaikum salam!", "Good morning!", "Happy new year to you too!", or "Thank you!" when they wish the owner well (a birthday, a festival). Add nothing after it: no well-wishes, questions, offers, plans or follow-ups, even if the instructions above ask for them.',
    );
  }

  return [
    ...identity,
    '',
    'Rules:',
    ...rules.map((r) => `- ${r}`),
    '',
    'Classify the message (and image, if provided), and draft the reply the owner would send.',
    SCHEMA_BLOCK,
  ].join('\n');
}

// model name -> its capability list from Ollama. Only real answers are cached, so an
// Ollama that is still starting up is asked again next time.
const capabilityCache = new Map();
// A metadata call: if Ollama can't answer it this fast, it is stuck, and waiting the
// full generate timeout would hold the only worker slot on a small machine.
const SHOW_TIMEOUT_MS = 10000;

/**
 * The configured model's capabilities as Ollama reports them (e.g. "completion",
 * "vision", "thinking"). Any failure answers [] so callers fall back to the safe
 * choice: no images, no extra flags.
 */
async function modelCapabilities() {
  if (capabilityCache.has(ollama.model)) return capabilityCache.get(ollama.model);
  try {
    const res = await fetch(`${ollama.baseUrl}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: ollama.model }),
      signal: AbortSignal.timeout(SHOW_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const { capabilities = [] } = await res.json();
    capabilityCache.set(ollama.model, capabilities);
    return capabilities;
  } catch (err) {
    logger.warn({ err: err.message }, 'Could not read Ollama model capabilities');
    return [];
  }
}

/**
 * Whether the configured model can read images. Text-only models (e.g. gemma3:1b)
 * reject or ignore images, so the caller must not send them.
 */
async function modelSupportsImages() {
  return (await modelCapabilities()).includes('vision');
}

/**
 * Calls Ollama in JSON mode with the given text/image payload and returns the
 * parsed classification object.
 */
async function classifyWithOllama({ text, imageBase64, tenant, senderName }) {
  const payload = {
    model: ollama.model,
    system: buildSystemPrompt(tenant, senderName),
    prompt: text || '(no text, image only)',
    format: 'json',
    stream: false,
  };
  const capabilities = await modelCapabilities();
  // Thinking models (e.g. qwen3.5) reason before answering unless told not to:
  // ~20x slower in testing, for the same short reply. Never sent to other models.
  if (capabilities.includes('thinking')) {
    payload.think = false;
  }
  if (imageBase64 && capabilities.includes('vision')) {
    payload.images = [imageBase64];
  }

  const res = await fetch(`${ollama.baseUrl}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    // A hung model must fail the job (and let BullMQ retry) rather than hold a
    // worker slot forever.
    signal: AbortSignal.timeout(ollama.timeoutMs),
  });

  if (!res.ok) {
    throw new Error(`Ollama request failed: ${res.status} ${await res.text()}`);
  }

  const data = await res.json();

  try {
    return JSON.parse(data.response);
  } catch (err) {
    logger.error({ raw: data.response }, 'Failed to parse Ollama JSON response');
    return {
      isGreetingOrWish: false,
      isForwardedContent: false,
      confidenceScore: 0,
      detectedLanguage: 'OTHER',
      suggestedReply: null,
    };
  }
}

module.exports = { classifyWithOllama, buildSystemPrompt, modelSupportsImages };
