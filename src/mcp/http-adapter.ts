import type { FastifyReply } from 'fastify';
import type { OutgoingHttpHeaders } from 'node:http';

export type JsonRpcMethodenname =
  'initialize' | 'notifications/initialized' | 'tools/list' | 'tools/call' | 'unknown';

export type JsonRpcErgebnis = 'result' | 'error' | 'none';

export interface McpDiagnoseStand {
  allowedScopes?: string[];
  toolCount?: number;
  negotiatedProtocolVersion?: string;
  responseContentType?: string;
  jsonRpcResult?: JsonRpcErgebnis;
  jsonRpcErrorCode?: number;
}

const BEKANNTE_PROTOKOLLVERSIONEN = new Set([
  '2024-10-07',
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
  '2025-11-25',
  '2026-07-28',
]);

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export function jsonRpcMethodenname(body: unknown): JsonRpcMethodenname {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'unknown';
  const method = (body as Record<string, unknown>)['method'];
  switch (method) {
    case 'initialize':
      return 'initialize';
    case 'notifications/initialized':
      return 'notifications/initialized';
    case 'tools/list':
      return 'tools/list';
    case 'tools/call':
      return 'tools/call';
    default:
      return 'unknown';
  }
}

export function bekannteProtokollversion(value: unknown): string | undefined {
  if (typeof value !== 'string' || !BEKANNTE_PROTOKOLLVERSIONEN.has(value)) return undefined;
  return value;
}

function begrenzterHeaderwert(value: string | string[] | number | undefined): string | undefined {
  if (value === undefined) return undefined;
  const selected = Array.isArray(value) ? value.join(', ') : String(value);
  return selected.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 160);
}

interface JsonRpcAntwort {
  readonly jsonrpc?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

function verarbeiteJsonRpc(wert: unknown, diagnose: McpDiagnoseStand): boolean {
  if (typeof wert !== 'object' || wert === null || Array.isArray(wert)) return false;
  const nachricht = wert as JsonRpcAntwort;
  if (nachricht.error !== undefined) {
    diagnose.jsonRpcResult = 'error';
    const fehler = nachricht.error;
    if (typeof fehler === 'object' && fehler !== null && !Array.isArray(fehler)) {
      const code = (fehler as Record<string, unknown>)['code'];
      if (typeof code === 'number' && Number.isInteger(code) && code >= -32768 && code <= 32767)
        diagnose.jsonRpcErrorCode = code;
    }
    return true;
  }
  if ('result' in nachricht) {
    diagnose.jsonRpcResult = 'result';
    const result = nachricht.result;
    if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
      const protocolVersion = (result as Record<string, unknown>)['protocolVersion'];
      const version = bekannteProtokollversion(protocolVersion);
      if (version !== undefined) diagnose.negotiatedProtocolVersion = version;
    }
    return true;
  }
  return false;
}

/**
 * Beobachtet die bereits an den Client weitergereichten Bytes, ohne den
 * Response-Stream zusätzlich zu konsumieren. Es werden nur strukturelle
 * JSON-RPC-Felder ausgewertet; Inhalte werden weder gespeichert noch geloggt.
 */
class AntwortBeobachter {
  private readonly decoder = new TextDecoder();
  private readonly modus: 'json' | 'sse' | 'other';
  private text = '';
  private sseRest = '';
  private sseDaten: string[] = [];
  private bytes = 0;
  private ueberlauf = false;
  private fertig = false;

  constructor(
    private readonly diagnose: McpDiagnoseStand,
    contentType: string | undefined,
  ) {
    const essence = contentType?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    this.modus =
      essence === 'text/event-stream'
        ? 'sse'
        : essence === 'application/json' || essence.endsWith('+json')
          ? 'json'
          : 'other';
  }

  private static readonly MAX_BEOBACHTUNG_BYTES = 512 * 1024;

  beobachte(chunk: Uint8Array): void {
    if (this.fertig || this.modus === 'other') return;
    this.bytes += chunk.byteLength;
    if (this.bytes > AntwortBeobachter.MAX_BEOBACHTUNG_BYTES) {
      this.ueberlauf = true;
      this.text = '';
      this.sseRest = '';
      this.sseDaten = [];
      return;
    }
    const text = this.decoder.decode(chunk, { stream: true });
    if (this.modus === 'json') this.text += text;
    else this.sseText(text);
  }

  abschliessen(): void {
    if (this.fertig || this.modus === 'other' || this.ueberlauf) return;
    if (this.modus === 'json') {
      this.text += this.decoder.decode();
      if (this.text.trim() !== '') {
        try {
          this.fertig = verarbeiteJsonRpc(JSON.parse(this.text) as unknown, this.diagnose);
        } catch {
          // Keine Rohdaten aus fehlerhaften Antworten übernehmen.
        }
      }
      return;
    }
    this.sseText(this.decoder.decode());
    if (this.sseRest.length > 0) {
      this.sseZeile(this.sseRest);
      this.sseRest = '';
    }
    this.sseEreignis();
  }

  private sseText(text: string): void {
    if (this.fertig) return;
    this.sseRest += text;
    let index = this.sseRest.indexOf('\n');
    while (index >= 0) {
      const zeile = this.sseRest.slice(0, index).replace(/\r$/u, '');
      this.sseRest = this.sseRest.slice(index + 1);
      this.sseZeile(zeile);
      if (this.fertig) return;
      index = this.sseRest.indexOf('\n');
    }
  }

  private sseZeile(zeile: string): void {
    if (zeile === '') {
      this.sseEreignis();
      return;
    }
    if (zeile.startsWith('data:')) {
      this.sseDaten.push(zeile.slice(5).replace(/^ /u, ''));
    }
  }

  private sseEreignis(): void {
    if (this.sseDaten.length === 0) return;
    const daten = this.sseDaten.join('\n');
    this.sseDaten = [];
    if (sseDatenLeer(daten)) return;
    try {
      this.fertig = verarbeiteJsonRpc(JSON.parse(daten) as unknown, this.diagnose);
    } catch {
      // Fehlerhafte SSE-Nutzlast ignorieren.
    }
  }
}

function sseDatenLeer(daten: string): boolean {
  const trimmed = daten.trim();
  return trimmed === '' || trimmed === '[DONE]';
}

function zusammengefuehrteHeaders(
  reply: FastifyReply,
  response: Response,
): Map<string, string | string[]> {
  const headers = new Map<string, string | string[]>();
  for (const [name, value] of Object.entries(reply.getHeaders())) {
    if (value === undefined) continue;
    const key = name.toLowerCase();
    headers.set(key, Array.isArray(value) ? value.map((entry) => String(entry)) : String(value));
  }
  for (const [name, value] of response.headers) {
    const key = name.toLowerCase();
    if (key === 'set-cookie' || HOP_BY_HOP_HEADERS.has(key)) continue;
    headers.set(key, value);
  }
  const antwortCookies =
    typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  if (antwortCookies.length > 0) {
    const vorhanden = headers.get('set-cookie');
    const liste = Array.isArray(vorhanden)
      ? vorhanden
      : typeof vorhanden === 'string'
        ? [vorhanden]
        : [];
    headers.set('set-cookie', [...liste, ...antwortCookies]);
  }
  return headers;
}

/**
 * Schreibt eine Web-MCP-Antwort über Fastifys rohe Node-Response. Fastifys
 * reply.header() sammelt Header nur intern; nach reply.hijack() müssen sie
 * daher explizit mit den Response-Headern zusammengeführt und an writeHead()
 * übergeben werden. Das entspricht dem offiziellen Node-Adapter toNodeHandler
 * (Header, Status ohne Body, Backpressure, Abbruch und Stream-Fehler), ohne
 * Fastifys bestehende Security-Header zu verlieren.
 */
export async function sendeMcpAntwort(
  reply: FastifyReply,
  response: Response,
  diagnose: McpDiagnoseStand,
): Promise<void> {
  const headers = zusammengefuehrteHeaders(reply, response);
  const body = response.body;
  const ohneBody =
    body === null ||
    response.status === 204 ||
    response.status === 304 ||
    (response.status >= 100 && response.status < 200);
  if (response.status === 204 || response.status === 304 || response.status < 200) {
    headers.delete('content-type');
    headers.delete('content-length');
  }
  const contentType = begrenzterHeaderwert(headers.get('content-type'));
  if (contentType !== undefined) diagnose.responseContentType = contentType;
  if (ohneBody) diagnose.jsonRpcResult ??= 'none';

  reply.code(response.status);
  reply.hijack();
  const raw = reply.raw;
  const kopfzeilen: OutgoingHttpHeaders = {};
  for (const [name, value] of headers) kopfzeilen[name] = value;

  const abort = new AbortController();
  let finished = false;
  const beiClose = (): void => {
    if (!finished) abort.abort();
  };
  raw.on('close', beiClose);
  if (raw.destroyed) abort.abort();

  let drainResolve: (() => void) | undefined;
  const drainAufloesen = (): void => {
    drainResolve?.();
    drainResolve = undefined;
  };
  raw.on('drain', drainAufloesen);
  const geschlossen = new Promise<void>((resolve) => {
    abort.signal.addEventListener('abort', () => resolve(), { once: true });
  });

  try {
    raw.writeHead(response.status, kopfzeilen);
    if (ohneBody || body === null) {
      if (body !== null) void body.cancel().catch(() => undefined);
      finished = true;
      raw.end();
      return;
    }
    const beobachter = new AntwortBeobachter(diagnose, contentType);
    try {
      for await (const chunk of body) {
        if (abort.signal.aborted) break;
        beobachter.beobachte(chunk);
        if (raw.write(chunk) === false) {
          await Promise.race([
            new Promise<void>((resolve) => {
              drainResolve = resolve;
            }),
            geschlossen,
          ]);
        }
      }
    } catch {
      // Der Client hat den Stream abgebrochen; der Abbruch beendet die Übertragung.
    }
    beobachter.abschliessen();
    finished = true;
    raw.end();
  } finally {
    raw.off('close', beiClose);
    raw.off('drain', drainAufloesen);
  }
}
