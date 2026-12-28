/** The files as finished parts of an email, so the server only has to pass them on. */
export function parts(files: { name: string; type: string; base64: string }[], boundary: string): string {
  return files.map(({ name, type, base64 }) => {
    const file = /^[\w.-]+$/.test(name) ? `filename="${name}"` : `filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
    return `--${boundary}\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; ${file}\r\n\r\n${base64.replace(/.{76}(?=.)/g, "$&\r\n")}\r\n`;
  }).join("");
}
