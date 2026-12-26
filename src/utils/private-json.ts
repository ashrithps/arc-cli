/**
 * JSON that holds passwords: config.json, an install payload, a sealed
 * message. Node quotes the text around the mistake in its parse errors, so a
 * stray comma could print the password beside it; this error never does.
 */
export function parsePrivateJson(text: string, what: string): any {
  try {
    return JSON.parse(text);
  } catch {
    // No `cause`: Node prints it along with the error.
    throw new Error(`${what} is not valid JSON.`);
  }
}

/** A URL for display, without a user name or password written into it. */
export function withoutUserInfo(url: string): string;
export function withoutUserInfo(url: string | undefined): string | undefined;
export function withoutUserInfo(url: string | undefined): string | undefined {
  return url?.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, '$1');
}
