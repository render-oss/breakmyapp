import type { UploadKind } from "../core/types.js";

export const UPLOAD_KINDS = ["image", "pdf", "csv", "empty", "too_large"] as const satisfies readonly UploadKind[];

/** The size of the "too_large" file: above the usual 5 to 10 MB limits of avatar and import forms. */
export const TOO_LARGE_BYTES = 12 * 1024 * 1024;

/** A 1x1 transparent PNG. */
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** A one-page PDF with no content. */
const PDF_TEXT = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj
trailer<</Root 1 0 R>>
%%EOF
`;

const CSV_TEXT = "name,email\nBreakMyApp test,test@example.com\n";

export interface SyntheticFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** A file BreakMyApp makes itself, so an upload never reads anything from the user's disk. */
export function syntheticFile(kind: UploadKind): SyntheticFile {
  switch (kind) {
    case "image":
      return { name: "breakmyapp-test.png", mimeType: "image/png", buffer: Buffer.from(PNG_BASE64, "base64") };
    case "pdf":
      return { name: "breakmyapp-test.pdf", mimeType: "application/pdf", buffer: Buffer.from(PDF_TEXT) };
    case "csv":
      return { name: "breakmyapp-test.csv", mimeType: "text/csv", buffer: Buffer.from(CSV_TEXT) };
    case "empty":
      return { name: "breakmyapp-empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) };
    case "too_large":
      return { name: "breakmyapp-too-large.png", mimeType: "image/png", buffer: Buffer.alloc(TOO_LARGE_BYTES) };
  }
}

export function isUploadKind(value: string | undefined): value is UploadKind {
  return (UPLOAD_KINDS as readonly string[]).includes(value ?? "");
}

/** The same file as TypeScript source, for the exported Playwright test. */
export function syntheticFileCode(kind: UploadKind): string {
  const file = syntheticFile(kind);
  const meta = `name: ${JSON.stringify(file.name)}, mimeType: ${JSON.stringify(file.mimeType)}`;
  switch (kind) {
    case "image":
      return `{ ${meta}, buffer: Buffer.from(${JSON.stringify(PNG_BASE64)}, "base64") }`;
    case "empty":
      return `{ ${meta}, buffer: Buffer.alloc(0) }`;
    case "too_large":
      return `{ ${meta}, buffer: Buffer.alloc(${TOO_LARGE_BYTES}) }`;
    default:
      return `{ ${meta}, buffer: Buffer.from(${JSON.stringify(file.buffer.toString())}) }`;
  }
}
