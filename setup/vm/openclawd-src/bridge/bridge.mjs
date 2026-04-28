// ─── OpenClawd Sentinel: Host Bridge Service ─────────────────────────────────
// Runs OUTSIDE Docker on the Pi host as a systemd service.
// Exposes a tiny HTTP API so the OpenClawd Sentinel container can:
//   - Fire WoL magic packets (Docker bridge network blocks UDP broadcast)
//   - Ping the workstation for status
//
// Usage: node bridge/bridge.mjs
// Port:  7755 (configurable via BRIDGE_PORT env var)

import { createServer } from "http";
import { createSocket } from "dgram";
import { connect } from "net";

const PORT = parseInt(process.env.BRIDGE_PORT || "7755", 10);
const HOST = "0.0.0.0";

// ─── WoL Magic Packet ─────────────────────────────────────────────────────────

/**
 * Build and send a Wake-on-LAN magic packet for the given MAC address.
 */
function sendMagicPacket(mac) {
  return new Promise((resolve, reject) => {
    // Normalize MAC: remove separators, uppercase
    const cleanMac = mac.replace(/[:\-\.]/g, "").toUpperCase();
    if (cleanMac.length !== 12) {
      return reject(new Error(`Invalid MAC address: ${mac}`));
    }

    // Build magic packet: 6x 0xFF + 16x MAC
    const macBytes = Buffer.from(cleanMac, "hex");
    const packet = Buffer.alloc(102);
    packet.fill(0xff, 0, 6);
    for (let i = 0; i < 16; i++) {
      macBytes.copy(packet, 6 + i * 6);
    }

    const socket = createSocket("udp4");
    socket.once("error", (err) => {
      socket.close();
      reject(err);
    });

    socket.bind(() => {
      socket.setBroadcast(true);
      socket.send(packet, 0, packet.length, 9, "255.255.255.255", (err) => {
        socket.close();
        if (err) reject(err);
        else resolve(true);
      });
    });
  });
}

// ─── TCP Ping (awake check) ────────────────────────────────────────────────────

/**
 * Check if an IP is reachable by attempting a TCP connection on port 22 or 80.
 * Returns { awake, latencyMs }.
 */
function pingHost(ip, port = 22, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = connect({ host: ip, port, timeout: timeoutMs });

    socket.once("connect", () => {
      socket.destroy();
      resolve({ awake: true, latencyMs: Date.now() - start });
    });

    socket.once("error", () => {
      socket.destroy();
      resolve({ awake: false, latencyMs: Date.now() - start });
    });

    socket.once("timeout", () => {
      socket.destroy();
      resolve({ awake: false, latencyMs: timeoutMs });
    });
  });
}

// ─── HTTP Server ──────────────────────────────────────────────────────────────

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(json),
  });
  res.end(json);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const method = req.method?.toUpperCase();

  // POST /wakelan — fire WoL magic packet
  if (method === "POST" && url.pathname === "/wakelan") {
    try {
      const body = await parseBody(req);
      if (!body.mac) {
        return send(res, 400, { error: "mac is required" });
      }
      await sendMagicPacket(body.mac);
      console.log(`[bridge] WoL sent to ${body.mac}`);
      return send(res, 200, { ok: true, mac: body.mac });
    } catch (err) {
      console.error("[bridge] WoL error:", err.message);
      return send(res, 500, { error: err.message });
    }
  }

  // GET /status?ip=x.x.x.x — ping check
  if (method === "GET" && url.pathname === "/status") {
    const ip = url.searchParams.get("ip");
    if (!ip) {
      return send(res, 400, { error: "ip query param required" });
    }
    const port = parseInt(url.searchParams.get("port") || "22", 10);
    const result = await pingHost(ip, port);
    console.log(`[bridge] Status check ${ip}:${port} → awake=${result.awake}`);
    return send(res, 200, result);
  }

  // GET /health — bridge liveness check
  if (method === "GET" && url.pathname === "/health") {
    return send(res, 200, { ok: true, uptime: process.uptime() });
  }

  return send(res, 404, { error: "Not found" });
});

server.listen(PORT, HOST, () => {
  console.log(`[bridge] OpenClawd Sentinel host bridge running on ${HOST}:${PORT}`);
  console.log(`[bridge] Endpoints: POST /wakelan | GET /status | GET /health`);
});

process.on("SIGINT", () => {
  console.log("[bridge] Shutting down...");
  server.close(() => process.exit(0));
});

process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
});
