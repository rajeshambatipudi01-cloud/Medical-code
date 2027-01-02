# Medical-code — Homecare Coding Workbench

## Run natively on Android / Termux (Docker not required)

The workbench includes an Express API and a Vite-powered React UI in the same Node.js process. For local Termux development, use the native Node.js path below; Docker Compose is optional and is only needed for the bundled self-hosted WHO ICD-11 API service.

### Requirements

- Node.js 22.12+ (Node 26 is also suitable)
- npm
- Git

### Setup

From the repository root:

```bash
pkg update
pkg install git nodejs-lts
git clone https://github.com/rajeshambatipudi01-cloud/Medical-code.git
cd Medical-code
npm install --no-audit --no-fund
```

If the repository is already cloned, do not clone it again; `cd` into the directory containing `package.json` and `server.ts`.

### Start the workbench

```bash
export PORT=3000
npm run dev
```

Open this address in the Android browser:

```text
http://127.0.0.1:3000
```

Keep the Termux session running while using the app. Stop the server with Ctrl+C.

On first launch, use the in-app initial admin setup to claim the local admin account. The password must be at least 12 characters. The credential hash and session records are stored under `data/`; keep that directory private and backed up. Do not share real patient information in this development environment.

### Build and type-check

```bash
npm run build
npm run lint
```

### Optional cloud AI clinical evidence analysis

The coding pipeline can optionally send extracted clinical-document text to Gemini for line-by-line evidence interpretation. Cloud analysis runs only when **Send this note to Gemini** is checked for that run. The AI returns candidate concepts, active/history/negation/uncertainty status, attributes and source quotations. It does **not** assign billing codes or override the local official ICD reference and deterministic validation engine.

Configure on the server only:

```bash
export GEMINI_API_KEY='your_real_key'
export CLINICAL_AI_MODEL='gemini-2.5-flash'
npm run dev
```

Without `GEMINI_API_KEY`, the workbench continues in local-only mode. Do not assume simple masking makes a clinical note de-identified; use synthetic data during development and obtain organizational privacy/security approval before sending any real clinical information. A failed cloud request also leaves local results available and reports an AI status. Do not send identifiable patient data to a cloud AI provider unless your organization has approved the provider, data processing terms, security controls and applicable privacy/compliance requirements. Use synthetic or properly de-identified test data during development.

### WHO ICD-11 configuration without Docker

The US FY2027 ICD-10-CM workbench can run locally without Docker or WHO credentials. For live WHO ICD-11 MMS calls, choose one of these options:

1. **WHO cloud API:** set `WHO_ICD_CLIENT_ID` and `WHO_ICD_CLIENT_SECRET` in the server process environment, and optionally set `WHO_ICD_RELEASE=2026-01`.
2. **Self-hosted WHO API:** run the `whoicd/icd-api` service on a separate Docker-capable host and set `WHO_ICD_BASE_URL` to an address reachable from this Termux device. The Docker Compose service hostname `who-icd-api` is only resolvable inside its Compose network.

Example for cloud mode (replace values locally; never commit credentials):

```bash
export WHO_ICD_CLIENT_ID='your_real_client_id'
export WHO_ICD_CLIENT_SECRET='your_real_client_secret'
export WHO_ICD_RELEASE='2026-01'
npm run dev
```

Do not set placeholder credentials. Restart the server after changing environment variables.

The WHO Embedded Coding Tool (ECT 1.8) follows the same server-side environment selection: with WHO cloud credentials configured, the browser ECT uses `https://id.who.int` with `apiSecured: true` and obtains short-lived OAuth tokens from the authenticated workbench server. With `WHO_ICD_BASE_URL`, it uses that self-hosted API with `apiSecured: false`. When neither is configured, it falls back to WHO's public developer-test server for non-production exploration only. Client ID and client secret are never exposed to browser code. The ECT selection callback is review-only and does not unlock coding.

WHO reference search and autocode responses are reference assistance only. They do not validate India-specific national, payer, or clinical coding rules. The India national profile remains unvalidated and must not be treated as production-ready coding.

### Docker Compose (optional)

On a machine with Docker Engine and the Compose plugin installed:

```bash
printf 'ADMIN_PASSCODE=replace-with-a-long-random-secret\\n' > .env
docker compose up --build
```

This starts the workbench and a self-hosted WHO ICD-11 API. Docker is not required for native Termux mode.
