export type PairingInput = { endpoint?: string; code: string };

/**
 * Pairing info as the user pastes it: the gateway's JSON, possibly wrapped in chat text or a ```json fence,
 * or a bare one-time code. Returns null when neither is there.
 */
export function parsePairingInput(text: string): PairingInput | null {
  const input = text.trim();
  for (let start = input.indexOf("{"); start !== -1; start = input.indexOf("{", start + 1)) {
    for (let end = input.indexOf("}", start); end !== -1; end = input.indexOf("}", end + 1)) {
      let value: unknown;
      try { value = JSON.parse(input.slice(start, end + 1)); } catch { continue; }
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const { code, endpoint } = value as { code?: unknown; endpoint?: unknown };
      if (typeof code !== "string" || !code.trim()) continue;
      return { code: code.trim(), ...(typeof endpoint === "string" && endpoint.trim() ? { endpoint: endpoint.trim() } : {}) };
    }
  }
  // One-time codes are short URL-safe tokens; anything else is not a code.
  const bare = input.replace(/^`+|`+$/g, "").trim();
  return /^[A-Za-z0-9_-]{6,128}$/.test(bare) ? { code: bare } : null;
}

export const pairingCodeRejectedMessage = "配对码无效或已过期，请在电脑上重新生成";

/** The gateway answers an unknown, used or expired code with one of these; it says nothing about this device. */
export function pairingCodeRejected(error: unknown) {
  return [401, 403, 404, 410].includes((error as { status?: number } | null)?.status ?? 0);
}
