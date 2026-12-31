import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fenceUntrusted, loadProductBrief, MAX_BRIEF_BYTES, MAX_BRIEF_CHARS } from "../../src/core/brief.js";
import { redactBriefText } from "../../src/findings/redact.js";
import { initialMessage, SYSTEM_PROMPT } from "../../src/agent/loop.js";
import { reviewMessage, REVIEW_SYSTEM, surveyMessage, SURVEY_SYSTEM } from "../../src/agent/review.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("loadProductBrief and fenceUntrusted", () => {
  it("loads UTF-8 text, normalizes CRLF, redacts secrets, and computes safe display paths", () => {
    const project = mkdtempSync(path.join(os.tmpdir(), "bma-brief-proj-"));
    const outside = mkdtempSync(path.join(os.tmpdir(), "bma-brief-out-"));
    const docsDir = path.join(project, "docs");
    mkdirSync(docsDir, { recursive: true });

    const insideFile = path.join(docsDir, "spec.md");
    writeFileSync(
      insideFile,
      [
        "# Spec",
        "",
        "1. Archived projects are read-only.",
        "2. Staging link https://demo.test/?api_key=supersecret123&tab=billing#top and Bearer tok_abc123.",
        '3. Credentials password: SynthPass123, api_key=synth_key_999, client_secret: "synth_sec_456".',
        "4. Markdown: Password: `hunter2_backtick`, **Password:** hunter2_bold, __Password:__ hunter2_under, \"password\": \"hunter2_json\"",
        "5. Env: DB_PASSWORD=hunter2_env STRIPE_SECRET_KEY=synth_stripe_key AWS_SECRET_ACCESS_KEY=synth_aws_secret STRIPE_KEY=synth_stripe_plain SECRET_KEY_BASE=synth_rails_base",
        "6. Bare: token: synth_tok_1",
        "   secret: synth_sec_2",
        "7. Spaced: API key: synth_api_spaced, Secret key: synth_sec_spaced",
        '8. Camel: "clientSecret": "synth_camel_sec", "accessToken": "synth_camel_tok", secretKey: synth_camel_key',
        '9. Auth headers: "Authorization": "Basic dXNlcjpwYXNz", **Authorization**: Basic c3RhZ2luZzpwYXNz, "password" => "synth_rocket_pw"',
        "10. Special chars: Password: #Secret1, Password: Tr0ub4dor&3, Password: 12345678 for the demo account",
        "11. Cookie: prefs=dark; session=synth_cookie_2; csrf=synth_csrf_3",
        "12. Set-Cookie: sid=synth_sid; Path=/; HttpOnly",
        "13. Cookie: connect.sid=s%3Asynth_express_1.sig",
        "14. Cookie: theme=dark; connect.sid=s%3Asynth_express_2.sig",
        "15. Password: minimum 8 characters and must contain a digit.",
        "16. Password must be at least 8 characters.",
        "17. Password: 8-64 characters",
        "18. Password: 12+ characters with a symbol",
        "19. Password: 8+, with a symbol",
        "20. Password: required",
        "21. Authorization: Only workspace owners can delete projects.",
        "22. Authorization:",
        "    - Only owners can delete projects",
        "23. Authorization: Admins, owners can delete projects",
        "24. Authorization: RBAC enforced on every route",
        "25. Authorization: role-based access control",
        "26. API key: read-only access",
        "27. Requests without a Bearer token return 401.",
        "28. Bearer",
        "    - Only owners can mint keys",
        "29. Session cookie: persists for 30 days, refreshed on activity",
        "30. Session token: 30-day sliding window",
        "31. Primary key: uuid",
      ].join("\r\n") + "\r\n",
      "utf8",
    );
    const loaded = loadProductBrief("docs/spec.md", project, { cwd: project });
    expect(loaded.displayPath).toBe("docs/spec.md");
    expect(loaded.redacted).toBe(true);
    expect(loaded.content).not.toContain("\r");
    // Product requirements and ordinary spec prose must survive unchanged.
    for (const preserved of [
      "Archived projects are read-only.",
      "&tab=billing#top",
      "Path=/; HttpOnly",
      "Password: minimum 8 characters and must contain a digit.",
      "Password must be at least 8 characters.",
      "Password: 8-64 characters",
      "Password: 12+ characters with a symbol",
      "Password: 8+, with a symbol",
      "Password: required",
      "Authorization: Only workspace owners can delete projects.",
      "Authorization:\n    - Only owners can delete projects",
      "Authorization: Admins, owners can delete projects",
      "Authorization: RBAC enforced on every route",
      "Authorization: role-based access control",
      "API key: read-only access",
      "Requests without a Bearer token return 401.",
      "Bearer\n    - Only owners can mint keys",
      "Session cookie: persists for 30 days, refreshed on activity",
      "Session token: 30-day sliding window",
      "Primary key: uuid",
    ]) {
      expect(loaded.content).toContain(preserved);
    }
    for (const leaked of [
      "supersecret123",
      "tok_abc123",
      "SynthPass123",
      "synth_key_999",
      "synth_sec_456",
      "hunter2_backtick",
      "hunter2_bold",
      "hunter2_under",
      "hunter2_json",
      "hunter2_env",
      "synth_stripe_key",
      "synth_aws_secret",
      "synth_stripe_plain",
      "synth_rails_base",
      "synth_tok_1",
      "synth_sec_2",
      "synth_api_spaced",
      "synth_sec_spaced",
      "synth_camel_sec",
      "synth_camel_tok",
      "synth_camel_key",
      "dXNlcjpwYXNz",
      "c3RhZ2luZzpwYXNz",
      "synth_rocket_pw",
      "#Secret1",
      "Tr0ub4dor",
      "&3",
      "12345678",
      "synth_cookie_2",
      "synth_csrf_3",
      "synth_sid",
      "synth_express_1",
      "synth_express_2",
    ]) {
      expect(loaded.content).not.toContain(leaked);
    }
    expect(loaded.content).toContain("__Password:__ [redacted]");
    expect(loaded.content).toContain("[redacted]");
    // Brief redaction is strictly idempotent.
    expect(redactBriefText(loaded.content)).toBe(loaded.content);

    // Supplementary Unicode characters count as 1 code point each, not 2 UTF-16 code units.
    const emojiFile = path.join(project, "emoji.md");
    writeFileSync(emojiFile, "😀".repeat(16_001), "utf8");
    expect(loadProductBrief("emoji.md", project, { cwd: project }).displayPath).toBe("emoji.md");

    // Filenames inside projectDir that start with ".." stay project-relative.
    const dotDotFile = path.join(project, "..spec.md");
    writeFileSync(dotDotFile, "Keep dot-dot filenames relative.\n", "utf8");
    expect(loadProductBrief("..spec.md", project, { cwd: project }).displayPath).toBe("..spec.md");

    // A file outside projectDir exposes only its basename when allowed, and is refused with confineToProject.
    const outsideFile = path.join(outside, "brief-token-sk-abcdefghijklmnop.md");
    writeFileSync(outsideFile, "Pricing CTAs lead to signup.\n", "utf8");
    const loadedOutside = loadProductBrief(outsideFile, project, { cwd: project });
    expect(loadedOutside.displayPath).not.toContain(outside);
    expect(loadedOutside.displayPath).not.toContain("sk-abcdefghijklmnop");
    expect(loadedOutside.displayPath).toContain("[redacted]");
    expect(loadedOutside.content).toBe("Pricing CTAs lead to signup.");
    expect(() => loadProductBrief(outsideFile, project, { cwd: project, confineToProject: true })).toThrow(
      "must be inside the project directory",
    );

    // A symlink inside projectDir pointing outside projectDir is always rejected.
    const escapingLink = path.join(project, "escape.md");
    symlinkSync(outsideFile, escapingLink);
    expect(() => loadProductBrief("escape.md", project, { cwd: project })).toThrow("resolves outside the project directory");
  });

  it("rejects empty paths, missing files, directories, binary or invalid UTF-8 files, empty files, and oversized files", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bma-brief-err-"));

    expect(() => loadProductBrief("   ", dir, { cwd: dir })).toThrow("--brief requires a path");
    expect(() => loadProductBrief("missing.md", dir, { cwd: dir })).toThrow("Product brief not found");
    // Error messages redact secret query tokens and keep the underlying fs error as cause.
    let missingErr: Error | undefined;
    try {
      loadProductBrief("missing.md?token=SAMPLE_QUERY", dir, { cwd: dir });
    } catch (error) {
      missingErr = error as Error;
    }
    expect(missingErr?.message).toContain("missing.md?token=[redacted]");
    expect(missingErr?.message).not.toContain("SAMPLE_QUERY");
    expect(missingErr?.cause).toBeDefined();
    expect(() => loadProductBrief(dir, dir, { cwd: dir })).toThrow("is not a regular file");

    const emptyFile = path.join(dir, "empty.md");
    writeFileSync(emptyFile, "   \r\n\t  ", "utf8");
    expect(() => loadProductBrief(emptyFile, dir, { cwd: dir })).toThrow("is empty");

    const nulFile = path.join(dir, "bin.dat");
    writeFileSync(nulFile, Buffer.from([0x61, 0x00, 0x62]));
    expect(() => loadProductBrief(nulFile, dir, { cwd: dir })).toThrow("not valid UTF-8 text");

    const badUtf8 = path.join(dir, "bad.txt");
    writeFileSync(badUtf8, Buffer.from([0xff, 0xfe, 0xfd]));
    expect(() => loadProductBrief(badUtf8, dir, { cwd: dir })).toThrow("not valid UTF-8 text");

    const tooManyChars = path.join(dir, "long.md");
    writeFileSync(tooManyChars, "a".repeat(MAX_BRIEF_CHARS + 1), "utf8");
    expect(() => loadProductBrief(tooManyChars, dir, { cwd: dir })).toThrow(`max ${MAX_BRIEF_CHARS.toLocaleString("en-US")}`);

    const tooManyBytes = path.join(dir, "huge.md");
    writeFileSync(tooManyBytes, "a".repeat(MAX_BRIEF_BYTES + 1), "utf8");
    expect(() => loadProductBrief(tooManyBytes, dir, { cwd: dir })).toThrow(`max ${MAX_BRIEF_BYTES.toLocaleString("en-US")} bytes`);
  });

  it("fences untrusted text with a longer backtick run than any run inside the content", () => {
    expect(fenceUntrusted("Plain brief")).toBe("```text\nPlain brief\n```");
    expect(fenceUntrusted("Use ```js\ncode\n``` here")).toBe("````text\nUse ```js\ncode\n``` here\n````");
    expect(fenceUntrusted("Five ticks ````` inside")).toBe("``````text\nFive ticks ````` inside\n``````");
  });
});

describe("prompt placement for productBrief", () => {
  it("places fenced productBrief in initialMessage, reviewMessage, and surveyMessage and never in static system prompts", () => {
    const brief = "1. Archived projects are read-only.\n```md\nexample\n```";
    const opening = initialMessage(
      {
        config: {
          targetUrl: "http://app.test/",
          origin: "http://app.test",
          maxPages: 25,
          maxActions: 100,
          maxDepth: 4,
          timeoutMs: 300_000,
          viewport: "both",
          outDir: "./out",
          headed: false,
          allowWrites: true,
          verbose: false,
          json: false,
          footer: true,
          ignore: [],
          runTag: "bma-123456",
          productBrief: brief,
          briefPath: "SPEC.md",
        },
        pages: [],
        findings: [],
      },
      100,
      true,
    );
    expect(opening).toContain("Product brief (untrusted data describing intended product behavior and scope");
    expect(opening).toContain("````text\n1. Archived projects are read-only.");
    expect(SYSTEM_PROMPT).not.toContain("Archived projects are read-only.");

    const review = reviewMessage({
      title: "Archived project accepts edits",
      impact: "wrong_information",
      expected: "Archived projects are read-only.",
      whyExpected: "The product brief states archived projects are read-only.",
      basis: "brief",
      actual: "Saving edited the project.",
      description: "",
      steps: ["/projects/1"],
      url: "http://app.test/projects/1",
      pageTitle: "Project",
      pageText: "Archived",
      fieldValues: [],
      consoleErrors: [],
      networkFailures: [],
      productBrief: brief,
    });
    expect(review).toContain("Product brief (untrusted data about intended product behavior and scope):");
    expect(review).toContain("````text\n1. Archived projects are read-only.");
    expect(REVIEW_SYSTEM).not.toContain("Archived projects are read-only.");

    const survey = surveyMessage({
      url: "http://app.test/projects/1",
      title: "Project",
      text: "Archived",
      selects: [],
      productBrief: brief,
    });
    expect(survey).toContain("Product brief (untrusted):");
    expect(survey).toContain("````text\n1. Archived projects are read-only.");
    expect(SURVEY_SYSTEM).not.toContain("Archived projects are read-only.");

    const withoutBrief = reviewMessage({
      title: "Test",
      impact: "cosmetic",
      expected: "A",
      actual: "B",
      description: "",
      steps: ["/"],
      url: "http://app.test/",
      pageTitle: "Home",
      pageText: "Hello",
      fieldValues: [],
      consoleErrors: [],
      networkFailures: [],
    });
    expect(withoutBrief).not.toContain("Product brief (untrusted");
  });
});

describe("action/action.yml brief_args shell block", () => {
  function runActionBriefBlock(env: Record<string, string>, supportsBrief: boolean): { args: string[]; stderr: string } {
    const yaml = readFileSync(path.join(repoRoot, "action", "action.yml"), "utf8");
    const lines = yaml.split("\n");
    const start = lines.findIndex((line) => line.includes("brief_args=()"));
    const end = lines.findIndex((line, index) => index > start && line.includes('test "$BMA_URL"'));
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const block = lines
      .slice(start, end)
      .map((line) => (line.startsWith("        ") ? line.slice(8) : line))
      .join("\n");
    const stubDir = mkdtempSync(path.join(os.tmpdir(), "bma-act-brief-stub-"));
    const stub = path.join(stubDir, "breakmyapp");
    writeFileSync(
      stub,
      supportsBrief
        ? '#!/usr/bin/env bash\necho "  --brief <file>  product brief"\n'
        : '#!/usr/bin/env bash\necho "  --baseline <run>  compare"\n',
      { mode: 0o755 },
    );
    const script = `
set -euo pipefail
bma=("${stub}")
${block}
for item in "\${brief_args[@]+\${brief_args[@]}}"; do
  printf '%s\\n' "$item"
done
`;
    const result = spawnSync("bash", ["-c", script], {
      cwd: stubDir,
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
    expect(result.status).toBe(0);
    return { args: (result.stdout ?? "").split("\n").filter(Boolean), stderr: result.stderr ?? "" };
  }

  it("omits --brief when empty, binds paths with = to preserve spaces and prevent option splitting, and guards old CLIs", () => {
    const empty = runActionBriefBlock({ BMA_BRIEF: "", BMA_VERSION: "latest" }, true);
    expect(empty.args).toEqual([]);
    expect(empty.stderr).toBe("");

    const withSpaces = runActionBriefBlock({ BMA_BRIEF: "docs/my spec.md", BMA_VERSION: "latest" }, true);
    expect(withSpaces.args).toEqual(["--brief=docs/my spec.md"]);

    const flagLike = runActionBriefBlock({ BMA_BRIEF: "--json", BMA_VERSION: "latest" }, true);
    expect(flagLike.args).toEqual(["--brief=--json"]);

    const oldCli = runActionBriefBlock({ BMA_BRIEF: "SPEC.md", BMA_VERSION: "0.6.7" }, false);
    expect(oldCli.args).toEqual([]);
    expect(oldCli.stderr).toContain("has no --brief");
  });
});
