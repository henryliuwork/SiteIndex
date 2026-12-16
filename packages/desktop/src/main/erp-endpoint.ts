export class InvalidErpEndpointError extends Error {
  constructor() {
    super("invalid ERP endpoint");
    this.name = "InvalidErpEndpointError";
  }
}

function privateIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)) return false;
  const [first, second] = parts.map(Number);
  return first === 10 || first === 127 || (first === 172 && second! >= 16 && second! <= 31) || (first === 192 && second === 168);
}

export function normalizeErpEndpoint(value: string): string {
  try {
    if (typeof value !== "string" || value.length > 2048) throw new Error("invalid");
    const url = new URL(value.trim());
    if (!url.hostname || url.username || url.password || url.search || url.hash) throw new Error("invalid");
    if (url.protocol === "https:") return url.toString();
    const authority = /^http:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/|$)/i.exec(value.trim());
    if (url.protocol !== "http:" || !authority || authority[1] !== url.hostname || !privateIpv4(url.hostname)) {
      throw new Error("invalid");
    }
    return url.toString();
  } catch {
    throw new InvalidErpEndpointError();
  }
}
