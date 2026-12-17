# Production Deployment Guide

Koder deploys as two parts:

1. **Linux VM**: Express API (`backend`), BullMQ language and leaderboard workers (`workers`), MongoDB, Redis, and Caddy (TLS + reverse proxy).
2. **Vercel**: Next.js App Router frontend (`frontend`).

> **Important:** The language workers (`javascript`, `java`, `python`) must run **directly on the Linux VM host** via PM2—not inside containers—because they invoke the host Docker daemon to create isolated `DockerSandbox` containers per submission.

---

## Domain & Cookie Architecture

When `NODE_ENV=production`, `backend/services/auth.service.js` issues the `auth_token` cookie with `HttpOnly`, `Secure`, and `SameSite=None`.

To ensure Safari (Intelligent Tracking Prevention) and other browsers do not treat the cookie as a blocked third-party cookie, host the frontend and backend on **subdomains of the same registrable domain**, for example:

- Frontend (Vercel): `https://app.example.com`
- Backend API (VM + Caddy): `https://api.example.com`

Point `api.example.com` (DNS `A`/`AAAA` record) to the Linux VM's public IP before configuring Caddy so Let's Encrypt TLS certificate issuance succeeds.

---

## Part 1: Linux VM Setup

### 1. Configure the firewall

Allow only SSH (`22`), HTTP (`80`), and HTTPS (`443`). MongoDB (`127.0.0.1:27017`), Redis (`127.0.0.1:6379`), and the Express API (`127.0.0.1:5000`) should never be exposed publicly.

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status
```

Also ensure your cloud provider security group / network firewall allows only `22`, `80`, and `443` inbound.

### 2. Install Docker Engine and Docker Compose

Install Docker Engine and the Compose plugin using Docker's official repository for your Linux distribution, then grant the deploy user access to the Docker daemon and verify:

```bash
sudo usermod -aG docker "$USER"
# Log out and back in (or run `newgrp docker`) for group membership to take effect
docker --version
docker compose version
```

Keep Docker's default seccomp/AppArmor profiles enabled and do **not** expose the Docker daemon over TCP.

### 3. Install Node.js 20 and PM2

Install Node.js 20 LTS (e.g. via NodeSource or `nvm`) and PM2 globally:

```bash
node -v   # v20.x
npm -v
sudo npm install -g pm2
```

### 4. Clone the repository and install dependencies

```bash
git clone <your-repo-url> koder
cd koder
npm ci
```

### 5. Pre-pull the sandbox Docker images

Pre-pull all three language runtime images so the first submission in each language does not time out waiting on an image download:

```bash
docker pull node:20-alpine
docker pull eclipse-temurin:17-jdk-alpine-3.23
docker pull python:3.11-alpine
```

### 6. Configure `.env` and `backend/.env`

Create both the root `.env` (loaded by `backend/server.js` and the workers) and `backend/.env` (used by `backend/seedProblems.js` and `backend/promoteAdmin.js` per local script conventions) from `.env.example`:

```bash
cp .env.example .env
cp .env.example backend/.env
```

Edit `.env` with production values and keep `backend/.env` aligned:

```env
MONGODB_URI=mongodb://127.0.0.1:27017/koder
REDIS_HOST=127.0.0.1
REDIS_PORT=6379

NODE_ENV=production
PORT=5000
FRONTEND_ORIGIN=https://app.example.com
JWT_SECRET=<generate-a-long-random-secret>

# Size concurrency to your VM's CPU/RAM; see docs/development/DOCKER.md#worker-capacity-budgeting
KODER_WORKER_CONCURRENCY_JS=1
KODER_WORKER_CONCURRENCY_JAVA=1
KODER_WORKER_CONCURRENCY_PYTHON=1
WORKER_MAX_ACTIVE_JOBS=3
```

Generate a strong `JWT_SECRET` (for example, `openssl rand -hex 32`). Never use `*` for `FRONTEND_ORIGIN` because credentialed cookies are required; for multiple origins, separate them with commas (`https://app.example.com,https://staging.example.com`).

Protect both files:

```bash
chmod 600 .env backend/.env
```

### 7. Start MongoDB and Redis

Start the infrastructure containers defined in `docker-compose.yml` (both bind to `127.0.0.1` only):

```bash
docker compose up -d mongo redis
docker compose ps
```

Wait until both `mongo` and `redis` report `(healthy)`.

### 8. Seed initial problems

```bash
node backend/seedProblems.js
```

### 9. Start the API and workers with PM2

Run PM2 from the repository root using [deploy/ecosystem.config.js](../deploy/ecosystem.config.js):

```bash
pm2 start deploy/ecosystem.config.js
pm2 status
```

Configure PM2 to persist and restart processes across VM reboots:

```bash
pm2 save
pm2 startup
# Run the `sudo ...` command printed by `pm2 startup`
```

### 10. Install and configure Caddy

Install Caddy from the official Caddy repository, then copy [deploy/Caddyfile.example](../deploy/Caddyfile.example) to `/etc/caddy/Caddyfile` and replace `api.example.com` with your API subdomain:

```bash
sudo cp deploy/Caddyfile.example /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable --now caddy
sudo systemctl reload caddy
```

The Caddyfile configures:
- Automatic HTTPS via Let's Encrypt.
- `respond /metrics 404` so Prometheus metrics are not exposed publicly.
- `reverse_proxy 127.0.0.1:5000` with `flush_interval -1` so SSE streams (`/api/v1/events/stream`) are not buffered.

---

## Part 2: Vercel Frontend Setup

1. Create a new Vercel project connected to your repository.
2. In **Project Settings → General → Root Directory**, set it to `frontend`.
3. In **Project Settings → Environment Variables**, add:
   - `NEXT_PUBLIC_BACKEND_URL` = `https://api.example.com` (no trailing slash)
4. Trigger a deployment.
5. Under **Project Settings → Domains**, attach your frontend subdomain (`app.example.com`) on the same root domain as `api.example.com` (e.g. `example.com`) so auth cookies work reliably in Safari.
6. Confirm `FRONTEND_ORIGIN` on the VM includes the exact frontend URL (e.g. `https://app.example.com`), and restart the backend if updated (`pm2 restart koder-backend`).

---

## Part 3: Promote an Admin User

Sign up your administrator account through the deployed frontend, then promote that user on the VM:

```bash
node backend/promoteAdmin.js admin@example.com
```

---

## Post-Deploy Checklist

- [ ] **Health checks**: `curl -fsS https://api.example.com/health/live` and `curl -fsS https://api.example.com/health/ready` both return `200` with `"status":"ok"`.
- [ ] **Metrics blocked**: `curl -i https://api.example.com/metrics` returns `404`.
- [ ] **PM2 processes**: `pm2 status` shows `koder-backend`, `koder-worker-js`, `koder-worker-java`, `koder-worker-python`, and `koder-worker-leaderboard` all `online` with zero unexpected restarts.
- [ ] **Auth & cookies**: Signing in from `https://app.example.com` succeeds, sets the `auth_token` cookie (`Secure`, `HttpOnly`, `SameSite=None`), and stays authenticated after page reload (test in Safari as well as Chrome/Firefox).
- [ ] **Problems loaded**: `/problems` displays the seeded problems from `seedProblems.js`.
- [ ] **Judge execution & SSE**: Submitting a solution in **JavaScript**, **Java**, and **Python** streams real-time status updates (`pending` → `running` → `completed`) without buffering delays and returns the expected verdict.
- [ ] **Admin access**: Navigating to admin routes with the promoted user succeeds, while non-admin users receive `403`.
- [ ] **Firewall check**: External port scan / `nc -zv <vm-ip> 27017` and `6379` and `5000` fail/time out; only `22`, `80`, and `443` are reachable.
