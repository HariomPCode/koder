const assert = require("assert");
const http = require("http");

const queuePath = require.resolve("../../queue");
const originalQueueCache = require.cache[queuePath];
const capturedRateLimitKeys = [];

require.cache[queuePath] = {
  id: queuePath,
  filename: queuePath,
  loaded: true,
  exports: {
    connection: {
      quit: async () => {},
      disconnect: () => {},
      status: "ready",
      eval: async (_script, _numKeys, key) => {
        capturedRateLimitKeys.push(key);
        return [1, 60];
      },
    },
    jsQueue: { add: async () => ({ id: "js-job-1" }) },
    javaQueue: { add: async () => ({ id: "java-job-1" }) },
    pythonQueue: { add: async () => ({ id: "python-job-1" }) },
  },
};

const createApp = require("../../app");
const { hashIdentity } = require("../../middleware/rateLimit");

function sendRequest(server, { method = "GET", path = "/health/live", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const address = server.address();
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: address.port,
        path,
        method,
        headers,
      },
      (res) => {
        res.resume();
        res.on("end", () => {
          resolve({ statusCode: res.statusCode, headers: res.headers });
        });
      },
    );
    req.on("error", reject);
    if (body) {
      req.write(body);
    }
    req.end();
  });
}

async function withServer(run) {
  const app = createApp();
  const server = app.listen(0);
  server.unref();
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    await run(app, server);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function runTests() {
  const originalFrontendOrigin = process.env.FRONTEND_ORIGIN;

  try {
    delete process.env.FRONTEND_ORIGIN;

    await withServer(async (app, server) => {
      assert.strictEqual(app.get("trust proxy"), 1);
      assert.strictEqual(app.enabled("trust proxy"), true);

      capturedRateLimitKeys.length = 0;
      const proxiedAuth = await sendRequest(server, {
        method: "POST",
        path: "/api/v1/auth/signin",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "203.0.113.42",
        },
        body: "{}",
      });
      assert.strictEqual(proxiedAuth.statusCode, 200);
      assert.deepStrictEqual(capturedRateLimitKeys, [
        `koder:rate-limit:auth-ip:${hashIdentity("203.0.113.42")}`,
      ]);

      const defaultAllowed = await sendRequest(server, {
        headers: { Origin: "http://localhost:3000" },
      });
      assert.strictEqual(defaultAllowed.statusCode, 200);
      assert.strictEqual(
        defaultAllowed.headers["access-control-allow-origin"],
        "http://localhost:3000",
      );
      assert.strictEqual(
        defaultAllowed.headers["access-control-allow-credentials"],
        "true",
      );

      const defaultDisallowed = await sendRequest(server, {
        headers: { Origin: "https://disallowed.example.com" },
      });
      assert.strictEqual(defaultDisallowed.statusCode, 200);
      assert.strictEqual(
        defaultDisallowed.headers["access-control-allow-origin"],
        undefined,
      );
    });

    process.env.FRONTEND_ORIGIN =
      " https://app.example.com , , https://preview.example.com ";

    await withServer(async (_app, server) => {
      const firstAllowed = await sendRequest(server, {
        headers: { Origin: "https://app.example.com" },
      });
      assert.strictEqual(firstAllowed.statusCode, 200);
      assert.strictEqual(
        firstAllowed.headers["access-control-allow-origin"],
        "https://app.example.com",
      );
      assert.strictEqual(
        firstAllowed.headers["access-control-allow-credentials"],
        "true",
      );

      const secondAllowedPreflight = await sendRequest(server, {
        method: "OPTIONS",
        headers: {
          Origin: "https://preview.example.com",
          "Access-Control-Request-Method": "POST",
        },
      });
      assert.strictEqual(secondAllowedPreflight.statusCode, 204);
      assert.strictEqual(
        secondAllowedPreflight.headers["access-control-allow-origin"],
        "https://preview.example.com",
      );
      assert.strictEqual(
        secondAllowedPreflight.headers["access-control-allow-credentials"],
        "true",
      );

      const disallowed = await sendRequest(server, {
        headers: { Origin: "http://localhost:3000" },
      });
      assert.strictEqual(disallowed.statusCode, 200);
      assert.strictEqual(
        disallowed.headers["access-control-allow-origin"],
        undefined,
      );
    });
  } finally {
    if (originalFrontendOrigin === undefined) {
      delete process.env.FRONTEND_ORIGIN;
    } else {
      process.env.FRONTEND_ORIGIN = originalFrontendOrigin;
    }

    if (originalQueueCache) {
      require.cache[queuePath] = originalQueueCache;
    } else {
      delete require.cache[queuePath];
    }
  }

  console.log("✓ Proxy and CORS infrastructure tests passed");
}

runTests().catch((error) => {
  console.error("Proxy and CORS infrastructure tests failed:", error);
  process.exit(1);
});
