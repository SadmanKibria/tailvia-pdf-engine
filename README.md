# Tailvia PDF engine

An HTTP service that compiles a server-provided Typst template to PDF. It keeps the native compiler separate from the application runtime so the application can request documents over HTTP.

## Run and integrate

Build with `docker build -t tailvia-pdf-engine .` and run with `docker run --rm -p 3000:3000 --env PDF_COMPILER_TOKEN tailvia-pdf-engine`. Set a random token of at least 32 bytes in the host environment before starting. Without Docker, install Typst, install dependencies, and run `npm start`.

Send `POST /api/compile` with `Content-Type: application/json` and `Authorization: Bearer <token>`.

```json
{"template":"Hello, {{name}}!", "data":{"name":"Sadman"}}
```

A successful response downloads a PDF. The API accepts trusted templates and interpolates values as Typst source. Call it from your backend and keep the token there. Existing callers need to add the bearer header before upgrading.

The container runs as a non-root user. Each compile gets a temporary working directory and a 10-second deadline. A single instance allows 30 authenticated requests per minute and two simultaneous compilations. These limits are per instance. Use a private network or gateway controls for a shared deployment.

Run `npm test` to exercise the HTTP contract with a simulated compiler.
