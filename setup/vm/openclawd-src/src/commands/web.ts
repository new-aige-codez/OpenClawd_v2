// ─── OpenClawd: Web Streaming Handler (SSE) ───────────────────────────────────────
// Streams responses via Server-Sent Events for real-time web chat updates.

import type { OpenClawdRunner } from "../runner.js";
import type { StreamingChunk } from "../runner.js";

/** Configuration for Web streaming */
export interface WebStreamConfig {
  /** Minimum interval between SSE events (ms), default 50 */
  eventThrottleMs?: number;
  /** Minimum characters to accumulate before sending (default 5) */
  minChunkSize?: number;
  /** Prefix for SSE event names (default "message") */
  eventNamePrefix?: string;
}

 /** Default configuration */
const DEFAULT_WEB_CONFIG: Required<WebStreamConfig> = {
  eventThrottleMs: 50,
  minChunkSize: 5,
  eventNamePrefix: "message",
};

/** SSE event types */
export interface SSEEvent {
  /** Event type */
  event: string;
  /** Event data */
  data: SSEEventData;
}

/** SSE event data payload (timestamp is added automatically) */
export interface SSEEventData {
  /** Delta content since last event */
  delta: string;
  /** Full accumulated content */
  accumulated: string;
  /** Whether this is the final event */
  done: boolean;
  /** Error message if streaming failed */
  error?: string;
}

 /** Final result after streaming completes */
export interface StreamResult {
  /** Full response content */
  content: string;
  /** Model used */
  model: string;
  /** Token usage if available */
  tokensUsed?: number;
  /** Duration in milliseconds */
  duration: number;
}

/**
 * Web streaming handler using Server-Sent Events.
 * Provides real-time streaming feedback for web-based chat interfaces.
 */
export class WebStreamer {
  private config: Required<WebStreamConfig>;
  private encoder: TextEncoder;

  constructor(config?: WebStreamConfig) {
    this.config = {
      ...DEFAULT_WEB_CONFIG,
      ...config,
    };
    this.encoder = new TextEncoder();
  }

  /**
   * Format an SSE event
   */
  private formatSSEEvent(event: string, data: SSEEventData): string {
    const eventData = JSON.stringify({
      ...data,
      timestamp: Date.now(),
    });
    return `event: ${event}\ndata: ${eventData}\n\n`;
  }

  /**
   * Create SSE response headers for Express/Next.js
   */
  getSSEHeaders(): Record<string, string> {
    return {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "X-Accelerator": "buffering", // Disable buffering for real-time
    };
  }

  /**
   * Stream a response and sending SSE events to the client.
   * Returns the accumulated content when done.
   *
   * Usage with Express:
   * ```ts
   * app.get('/stream', async (req, res) => {
   *     const streamer = new WebStreamer();
   *     res.writeHead(200, webStreamer.getSSEHeaders());
   *
   *     const result = await streamer.streamResponse(runner, prompt, {
   *       onEvent: (event) => res.write(event),
   *     });
   *
   *     res.end();
   *   });
   * ```
   *
   * Usage with Next.js App Router:
   * ```ts
   * export async function GET(request: NextRequest) {
   *     const encoder = new TextEncoder();
   *     const streamer = new WebStreamer();
   *
   *     const stream = new ReadableStream({
   *         start(controller) {
   *             streamResponse(runner, prompt, {
   *                 onEvent: (event) => controller.enqueue(encoder.encode(event)),
   *             }).then(result => {
   *                 controller.enqueue(encoder.encode(`event: complete\ndata: ${JSON.stringify(result)}\n\n`));
   *                 controller.close();
   *             });
   *         }
   *     });
   *
   *     request.signal.addEventListener('abort', () => {
   *         stream.cancel();
   *     });
   *
   *     return new Response(stream, {
   *         headers: streamer.getSSEHeaders(),
   *     });
   *   }
   * ```
   */
  async streamResponse(
    runner: OpenClawdRunner,
    prompt: string,
    callbacks: {
      onEvent: (event: string) => void;
      onError?: (error: Error) => void;
      onComplete?: (result: StreamResult) => void;
    },
    options?: {
      temperature?: number;
      maxTokens?: number;
    }
  ): Promise<StreamResult> {
    const startTime = Date.now();
    let fullContent = "";
    let hasError = false;
    let lastEventTime = 0;
    let pendingDelta = "";
    let eventCount = 0;

    // Helper to emit SSE event with throttling
    const emitEvent = (data: SSEEventData): void => {
      const now = Date.now();
      const timeSinceLastEvent = now - lastEventTime;
      const shouldEmit =
        data.done ||
        data.error ||
        (data.delta.length >= this.config.minChunkSize && timeSinceLastEvent >= this.config.eventThrottleMs);

      if (shouldEmit) {
        const eventName = `${this.config.eventNamePrefix}`;
        const eventStr = this.formatSSEEvent(eventName, data);
        callbacks.onEvent(eventStr);
        lastEventTime = now;
        eventCount++;
        pendingDelta = "";
      }
    };

    try {
      const response = await runner.requestStream(
        prompt,
        (chunk: StreamingChunk) => {
          if (chunk.error) {
            hasError = true;
            fullContent = `❌ Error: ${chunk.error}`;
            emitEvent({
              delta: "",
              accumulated: fullContent,
              done: true,
              error: chunk.error,
            });

            if (callbacks.onError) {
              callbacks.onError(new Error(chunk.error));
            }
            return;
          }

          fullContent = chunk.accumulated;
          pendingDelta += chunk.delta;

          // Emit SSE event
          if (chunk.done) {
            emitEvent({
              delta: pendingDelta,
              accumulated: fullContent,
              done: true,
            });
          } else {
            emitEvent({
              delta: pendingDelta,
              accumulated: fullContent,
              done: false,
            });
          }
        },
        {
          temperature: options?.temperature,
          maxTokens: options?.maxTokens,
          throttleMs: Math.min(50, this.config.eventThrottleMs / 2),
          minChunkSize: Math.max(1, this.config.minChunkSize),
        }
      );

      // Ensure final event is sent
      if (!hasError) {
        // Flush any remaining delta
        if (pendingDelta) {
          emitEvent({
            delta: pendingDelta,
            accumulated: fullContent,
            done: true,
          });
        }

        const result: StreamResult = {
          content: response.content,
          model: response.model,
          tokensUsed: response.tokensUsed,
          duration: Date.now() - startTime,
        };

        if (callbacks.onComplete) {
          callbacks.onComplete(result);
        }

        return result;
      }

      // If we reach here with hasError true, the error callback was already invoked
      // Return a partial result (this shouldn't normally happen as errors throw)
      throw new Error("Stream ended with error state");
    } catch (error) {
      hasError = true;

      const errorMessage = error instanceof Error ? error.message : "Unknown streaming error";
      emitEvent({
        delta: "",
        accumulated: fullContent,
        done: true,
        error: errorMessage,
      });

      if (callbacks.onError) {
        callbacks.onError(error instanceof Error ? error : new Error(errorMessage));
      }

      throw error;
    }
  }
}

/**
 * Create a Web streamer instance
 */
export function createWebStreamer(config?: WebStreamConfig): WebStreamer {
  return new WebStreamer(config);
}
