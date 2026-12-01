import express from "express";
import { timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const compileFile = promisify(execFile);
const maxPdfBytes = 10 * 1024 * 1024;
const maxTemplateBytes = 5 * 1024 * 1024;
const tooLarge = Symbol("template too large");

export function compileTypst(directory, input, output) {
  return compileFile("typst", ["compile", "--root", directory, input, output], {
    cwd: directory,
    timeout: 10_000,
    killSignal: "SIGKILL",
    maxBuffer: 256 * 1024,
    env: { PATH: process.env.PATH, HOME: directory },
  });
}

export function createApp({ token, compile = compileTypst, requestsPerMinute = 30 }) {
  if (!token || Buffer.byteLength(token) < 32) {
    throw new Error("PDF_COMPILER_TOKEN must contain at least 32 bytes");
  }

  const app = express();
  app.disable("x-powered-by");
  const expected = Buffer.from(`Bearer ${token}`);
  let windowStart = Date.now();
  let requests = 0;
  let active = 0;

  app.post("/api/compile", (req, res, next) => {
    const authorization = Buffer.from(req.get("authorization") ?? "");
    if (authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
      res.set("WWW-Authenticate", "Bearer").sendStatus(401);
      return;
    }

    const now = Date.now();
    if (now - windowStart >= 60_000) {
      windowStart = now;
      requests = 0;
    }
    if (requests >= requestsPerMinute) {
      res.set("Retry-After", String(Math.ceil((60_000 - (now - windowStart)) / 1000))).sendStatus(429);
      return;
    }

    requests++;
    next();
  }, express.json({ limit: "5mb" }), async (req, res) => {
    const { template, data } = req.body ?? {};
    if (typeof template !== "string" || !template.trim() ||
        !data || typeof data !== "object" || Array.isArray(data) ||
        Object.values(data).some((value) => value !== null && !["string", "number", "boolean"].includes(typeof value))) {
      res.status(400).send("Expected a Typst template and a flat data object");
      return;
    }
    if (active >= 2) {
      res.set("Retry-After", "1").sendStatus(503);
      return;
    }

    active++;
    let directory;
    let respond;
    try {
      directory = await mkdtemp(join(tmpdir(), "typst-"));
      const input = join(directory, "input.typ");
      const output = join(directory, "output.pdf");
      let bytes = Buffer.byteLength(template);
      const filled = template.replace(/{{\s*([\w.-]+)\s*}}/g, (placeholder, key) => {
        const replacement = Object.hasOwn(data, key) ? String(data[key] ?? "") : "";
        bytes += Buffer.byteLength(replacement) - Buffer.byteLength(placeholder);
        if (bytes > maxTemplateBytes) throw tooLarge;
        return replacement;
      });
      await writeFile(input, filled);
      try {
        await compile(directory, input, output);
      } catch (error) {
        if (error.killed) {
          respond = () => res.status(504).send("Compilation timed out");
        } else if (typeof error.code === "number") {
          respond = () => res.status(422).send("Compilation failed");
        } else {
          throw error;
        }
        return;
      }

      if ((await stat(output)).size > maxPdfBytes) {
        respond = () => res.sendStatus(413);
        return;
      }
      const pdf = await readFile(output);
      respond = () => res.type("pdf").attachment("generated.pdf").send(pdf);
    } catch (error) {
      respond = error === tooLarge
        ? () => res.sendStatus(413)
        : () => res.status(500).send("PDF generation failed");
    } finally {
      try {
        if (directory) await rm(directory, { recursive: true, force: true });
      } catch {
        console.error("Failed to remove a Typst compilation directory");
      } finally {
        active--;
      }
      respond();
    }
  });

  app.use((error, _req, res, _next) => {
    if (error.type === "entity.too.large") return res.sendStatus(413);
    if (error.type === "entity.parse.failed") return res.sendStatus(400);
    return res.sendStatus(500);
  });

  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createApp({ token: process.env.PDF_COMPILER_TOKEN }).listen(process.env.PORT || 3000);
}
