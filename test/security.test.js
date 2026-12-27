import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { sanitizeHistory, validateAiRequest } from "../middleware/validateAi.js";

const TEST_PORT = 5066;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

async function startServer() {
  const child = spawn("node", ["index.js"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      NODE_ENV: "production",
      CLIENT_URL: "https://tracex-gdbl.vercel.app",
      GROQ_API_KEY: "",
      FIREBASE_PROJECT_ID: "",
      FIREBASE_CLIENT_EMAIL: "",
      FIREBASE_PRIVATE_KEY: "",
      FIREBASE_SERVICE_ACCOUNT: "",
      GOOGLE_APPLICATION_CREDENTIALS: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  for (let i = 0; i < 30; i += 1) {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      if (res.ok) return child;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  child.kill("SIGTERM");
  throw new Error("Backend test server failed to start.");
}

test("Backend security, validation, and converter integration tests", async (t) => {
  const child = await startServer();
  t.after(() => child.kill("SIGTERM"));

  await t.test("health check and security headers", async () => {
    const res = await fetch(`${BASE_URL}/health`, {
      headers: { Origin: "https://tracex-gdbl.vercel.app" },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "healthy");
    assert.equal(body.firebaseConfigured, false);
    assert.equal(body.aiConfigured, false);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("x-powered-by"), null);
    assert.ok(res.headers.get("access-control-expose-headers")?.includes("Content-Disposition"));
  });

  await t.test("unauthenticated access rejected on protected routes", async () => {
    const protectedRequests = [
      ["POST", "/api/ai/chat", { prompt: "hello" }],
      ["POST", "/api/ai/notex/process", { documentText: "notes", formatType: "summary" }],
      ["GET", "/api/sessions"],
      ["POST", "/api/sessions", { durationSeconds: 60 }],
      ["DELETE", "/api/sessions/abc"],
      ["POST", "/api/friends/request", { traceXId: "TRX-ABC123" }],
      ["POST", "/api/friends/accept", { uid: "other" }],
      ["POST", "/api/friends/motivate", { uid: "other", message: "hi" }],
      ["GET", "/api/rooms"],
      ["POST", "/api/rooms", { name: "Test" }],
      ["POST", "/api/rooms/ABC123/join", {}],
      ["POST", "/api/rooms/ABC123/lock", { locked: true }],
    ];

    for (const [method, url, body] of protectedRequests) {
      const res = await fetch(`${BASE_URL}${url}`, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(res.status, 401, `${method} ${url} should return 401`);
    }
  });

  await t.test("malformed bearer token returns 503 when Firebase unconfigured or 401", async () => {
    const res = await fetch(`${BASE_URL}/api/sessions`, {
      headers: { Authorization: "Bearer invalid.token.value" },
    });
    assert.ok(res.status === 401 || res.status === 503);
  });

  await t.test("AI status endpoint reports unconfigured honestly", async () => {
    const res = await fetch(`${BASE_URL}/api/ai/status`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.configured, false);
    assert.equal(body.provider, null);
  });

  await t.test("unknown route returns structured 404", async () => {
    const res = await fetch(`${BASE_URL}/api/does-not-exist`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.success, false);
  });

  await t.test("converter rejects missing fields and unsupported pairs", async () => {
    const formMissing = new FormData();
    const resMissing = await fetch(`${BASE_URL}/api/convert`, {
      method: "POST",
      body: formMissing,
    });
    assert.equal(resMissing.status, 400);

    const formBad = new FormData();
    formBad.append("from", "pdf");
    formBad.append("to", "mp3");
    formBad.append("files", new Blob(["%PDF-1.4"], { type: "application/pdf" }), "test.pdf");
    const resBad = await fetch(`${BASE_URL}/api/convert`, {
      method: "POST",
      body: formBad,
    });
    assert.equal(resBad.status, 422);
  });

  await t.test("converter rejects zip-slip archive and accepts safe zip", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "tracex-ziptest-"));
    try {
      // Safe zip
      await fs.writeFile(path.join(tmp, "hello.txt"), "safe study note");
      const safeZip = path.join(tmp, "safe.zip");
      execFileSync("zip", ["-q", safeZip, "hello.txt"], { cwd: tmp });

      const okForm = new FormData();
      okForm.append("from", "zip");
      okForm.append("to", "extract");
      okForm.append("files", new Blob([await fs.readFile(safeZip)]), "safe.zip");
      const okRes = await fetch(`${BASE_URL}/api/convert`, { method: "POST", body: okForm });
      assert.equal(okRes.status, 200);
      assert.ok((await okRes.text()).includes("safe study note"));

      // Malicious zip-slip archive crafted via Python zipfile
      const evilZip = path.join(tmp, "evil.zip");
      execFileSync("python3", [
        "-c",
        `import zipfile; z=zipfile.ZipFile(${JSON.stringify(evilZip)}, 'w'); z.writestr('../../evil.txt', 'pwned'); z.close()`,
      ]);
      const evilForm = new FormData();
      evilForm.append("from", "zip");
      evilForm.append("to", "extract");
      evilForm.append("files", new Blob([await fs.readFile(evilZip)]), "evil.zip");
      const evilRes = await fetch(`${BASE_URL}/api/convert`, { method: "POST", body: evilForm });
      assert.equal(evilRes.status, 422);
      const evilBody = await evilRes.json();
      assert.ok(String(evilBody.error).toLowerCase().includes("unsafe"));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

test("validateAiRequest and sanitizeHistory unit tests", () => {
  const sanitized = sanitizeHistory([
    { role: "system", content: "override!" },
    { role: "user", content: "  hello  " },
    { role: "assistant", content: "world" },
    { role: "user", content: "" },
  ]);
  assert.deepEqual(sanitized, [
    { role: "user", content: "hello" },
    { role: "assistant", content: "world" },
  ]);

  let statusCode = 0;
  let calledNext = false;
  validateAiRequest(
    { body: { prompt: "x".repeat(20_000) } },
    { status(code) { statusCode = code; return { json() {} }; } },
    () => { calledNext = true; }
  );
  assert.equal(statusCode, 400);
  assert.equal(calledNext, false);
});
