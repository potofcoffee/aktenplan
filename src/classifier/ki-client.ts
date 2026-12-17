import type { ModelClient } from './types.js';

export const DEFAULT_KI_BASE_URL = 'https://api.mistral.ai/v1';
const MAX_RESPONSE_BYTES = 256 * 1024;

/** OpenAI-kompatible Chat-Completion-URL aus der konfigurierten Basis-URL bilden. */
export function chatCompletionUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/u, '');
  if (!trimmed) throw new Error('KI-Basis-URL ist leer.');
  return `${trimmed}/chat/completions`;
}

async function responseJson(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES)
    throw new Error('Modellantwort ist zu groß.');
  const body = await response.text();
  if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES)
    throw new Error('Modellantwort ist zu groß.');
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error('Modellantwort ist ungültig.');
  }
}

export class KiClient implements ModelClient {
  private promptTokens = 0;
  private completionTokens = 0;
  private readonly endpoint: string;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly temperature = 0,
    baseUrl: string = DEFAULT_KI_BASE_URL,
  ) {
    this.endpoint = chatCompletionUrl(baseUrl);
  }

  usage(): { promptTokens: number; completionTokens: number } {
    return { promptTokens: this.promptTokens, completionTokens: this.completionTokens };
  }

  async probe(signal: AbortSignal): Promise<boolean> {
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          messages: [{ role: 'user', content: 'Reply with "OK".' }],
          stream: false,
          max_tokens: 16,
        }),
        signal,
      });
    } catch {
      throw new Error('Modell nicht erreichbar.');
    }
    if (!response.ok) {
      if (response.status === 429) throw new Error('Modellkontingent vorübergehend ausgeschöpft.');
      if (response.status === 401 || response.status === 403)
        throw new Error('Authentifizierung beim KI-Anbieter fehlgeschlagen.');
      if (response.status === 408 || response.status === 504)
        throw new Error('Modellaufruf dauerte zu lange.');
      if (response.status >= 500) throw new Error('Modell nicht erreichbar.');
      throw new Error('Modellzugang konnte nicht bestätigt werden.');
    }
    const payload = await responseJson(response);
    const data = payload as {
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
    };
    if (typeof data.choices?.[0]?.message?.content !== 'string')
      throw new Error('Modellantwort ist unvollständig.');
    this.promptTokens =
      typeof data.usage?.prompt_tokens === 'number' ? data.usage.prompt_tokens : 0;
    this.completionTokens =
      typeof data.usage?.completion_tokens === 'number' ? data.usage.completion_tokens : 0;
    return true;
  }

  async complete(
    messages: readonly { role: 'system' | 'user'; content: string }[],
    schema: Record<string, unknown>,
    signal: AbortSignal,
    maxTokens: number,
    temperature = this.temperature,
  ): Promise<{ content: string; promptTokens?: number; completionTokens?: number }> {
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          messages,
          stream: false,
          temperature,
          max_tokens: maxTokens,
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'document_analysis', schema, strict: false },
          },
        }),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw new Error('Modellaufruf abgebrochen.');
      throw new Error(
        error instanceof Error && error.name === 'TimeoutError'
          ? 'Modellaufruf dauerte zu lange.'
          : 'Modell nicht erreichbar.',
      );
    }
    if (!response.ok) {
      if (response.status === 429) throw new Error('Modellkontingent vorübergehend ausgeschöpft.');
      if (response.status === 401 || response.status === 403)
        throw new Error('Authentifizierung beim KI-Anbieter fehlgeschlagen.');
      if (response.status === 408 || response.status === 504)
        throw new Error('Modellaufruf dauerte zu lange.');
      if (response.status >= 500) throw new Error('Modell nicht erreichbar.');
      throw new Error('Modellaufruf fehlgeschlagen.');
    }
    const payload = await responseJson(response);
    if (!payload || typeof payload !== 'object') throw new Error('Modellantwort ist ungültig.');
    const data = payload as {
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
    };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('Modellantwort ist unvollständig.');
    const promptTokens =
      typeof data.usage?.prompt_tokens === 'number' ? data.usage.prompt_tokens : undefined;
    const completionTokens =
      typeof data.usage?.completion_tokens === 'number' ? data.usage.completion_tokens : undefined;
    this.promptTokens += promptTokens ?? 0;
    this.completionTokens += completionTokens ?? 0;
    return {
      content,
      ...(promptTokens === undefined ? {} : { promptTokens }),
      ...(completionTokens === undefined ? {} : { completionTokens }),
    };
  }
}
