// ─── Vision Detector ──────────────────────────────────────────────────────────
// Determines whether an incoming message payload requires a vision-capable model.
// Priority order: content blocks → file attachments → keyword heuristics.
// Used by the claude -p runner to decide GLM vs Anthropic selection.

import type { ChatMessage } from '../types.js';

/** Visual file extensions that require vision model */
const VISION_EXTENSIONS = /\.(png|jpg|jpeg|webp|gif|svg|bmp|tiff|avif)$/i;

/** Keywords in the latest user message indicating a vision task */
const VISION_KEYWORDS = [
  'screenshot',
  'screen shot',
  'image',
  'photo',
  'picture',
  'diagram',
  'chart',
  'graph',
  'figure',
  'logo',
  'icon',
  'thumbnail',
  'look at',
  'what do you see',
  'what is in',
  'describe this',
  'playwright',
  'selenium',
  'puppeteer',
  'browser screenshot',
  'ui test',
  'visual test',
  'inspect element',
];

/**
 * Check whether a messages array contains vision content.
 * Returns true if any message has image blocks, image-type attachments,
 * or if the last user message contains vision-related keywords.
 */
export function detectsVision(messages: ChatMessage[]): boolean {
  for (const msg of messages) {
    // ── Layer 1: Structured content blocks ────────────────────────────────────
    // Handles Anthropic Messages API content block format:
    //   { type: "image", source: { type: "base64" | "url", ... } }
    // and OpenAI format:
    //   { type: "image_url", image_url: { url: "..." } }
    if (Array.isArray(msg.content)) {
      for (const block of msg.content as Array<{ type: string }>) {
        if (block.type === 'image' || block.type === 'image_url') {
          return true;
        }
      }
    }

    // ── Layer 2: File attachment fields ───────────────────────────────────────
    // Some channel adapters (WhatsApp, Telegram) attach media URLs or paths
    // as extra fields on the message object.
    const msgAny = msg as unknown as Record<string, unknown>;
    const attachmentCandidates = [
      msgAny.attachments,
      msgAny.mediaUrl,
      msgAny.imageUrl,
      msgAny.fileUrl,
      msgAny.photoUrl,
    ];
    for (const candidate of attachmentCandidates) {
      if (typeof candidate === 'string' && VISION_EXTENSIONS.test(candidate)) {
        return true;
      }
      if (Array.isArray(candidate)) {
        for (const a of candidate) {
          if (typeof a === 'string' && VISION_EXTENSIONS.test(a)) return true;
          if (typeof a === 'object' && a !== null) {
            const url = (a as Record<string, unknown>).url ?? (a as Record<string, unknown>).filename;
            if (typeof url === 'string' && VISION_EXTENSIONS.test(url)) return true;
          }
        }
      }
    }
  }

  // ── Layer 3: Keyword heuristic on last user message ───────────────────────
  // Cheaper than Layer 1/2 but more approximate. Only applied to the most
  // recent user message to reduce false positives.
  const lastUserMsg = [...messages].reverse().find(m => m.role === 'user');
  if (lastUserMsg) {
    const text = typeof lastUserMsg.content === 'string'
      ? lastUserMsg.content.toLowerCase()
      : JSON.stringify(lastUserMsg.content).toLowerCase();

    for (const kw of VISION_KEYWORDS) {
      if (text.includes(kw)) return true;
    }
  }

  return false;
}

/**
 * Convenience: detect vision from a single text prompt string.
 * Used by the overseer's RCA caller (always returns false — text prompts only).
 */
export function promptRequiresVision(prompt: string): boolean {
  return detectsVision([{ role: 'user', content: prompt }]);
}
