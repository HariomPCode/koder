const path = require("path");

const repoRoot = path.resolve(__dirname, "..");

// Backend and workers must run directly on the host (NOT in containers) so
// the language workers can invoke the host Docker daemon for DockerSandbox
// without exposing the Docker socket to application containers.
module.exports = {
  apps: [
    {
      name: "koder-backend",
      script: "backend/server.js",
      cwd: repoRoot,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
    },
    {
      name: "koder-worker-js",
      script: "workers/javascript/worker.js",
      cwd: repoRoot,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
    },
    {
      name: "koder-worker-java",
      script: "workers/java/worker.js",
      cwd: repoRoot,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
    },
    {
      name: "koder-worker-python",
      script: "workers/python/worker.js",
      cwd: repoRoot,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
    },
    {
      name: "koder-worker-leaderboard",
      script: "workers/leaderboard/worker.js",
      cwd: repoRoot,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
    },
  ],
};
