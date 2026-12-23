// A meta tag cannot forbid framing; the reverse proxy sends that part as a
// header (docs/operations.md).
// Styles may be inline because the dialog library adds a style element to lock
// page scrolling. Scripts may not.
export const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ")

export function contentSecurityPolicy() {
  return {
    name: "clinic-csp",
    apply: "build" as const,
    transformIndexHtml: (html: string): string =>
      html.replace(
        "<head>",
        `<head>
    <meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}" />`,
      ),
  }
}
