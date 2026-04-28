import { describe, it } from "node:test";
import assert from "node:assert/strict";

describe("messaging/dispatch", () => {
  it("dispatch module imports without error", async () => {
    const mod = await import("../../src/messaging/dispatch.js");
    assert.equal(typeof mod.dispatchMessage, "function");
  });
});

describe("messaging/discord-gateway", () => {
  it("discord-gateway module imports without error", async () => {
    const mod = await import("../../src/messaging/discord-gateway.js");
    assert.equal(typeof mod.DiscordGateway, "function");
    assert.equal(typeof mod.startDiscordGateway, "function");
    assert.equal(typeof mod.discordSend, "function");
  });

  it("DiscordGateway does not auto-connect on construction", async () => {
    const { DiscordGateway } = await import("../../src/messaging/discord-gateway.js");
    const gw = new DiscordGateway({
      botToken: "test-token",
      allowedGuildIds: ["123"],
      dispatchConfig: { systemPrompt: "test", exfilGuard: false },
    });
    assert.ok(gw);
    gw.stop(); // Not started — no-op
  });
});

describe("messaging/slack-events", () => {
  it("slack-events module imports without error", async () => {
    const mod = await import("../../src/messaging/slack-events.js");
    assert.equal(typeof mod.handleSlackEvents, "function");
    assert.equal(typeof mod.createSlackEventsHandler, "function");
    assert.equal(typeof mod.slackSend, "function");
  });

  it("handleSlackEvents answers url_verification challenge", async () => {
    const { handleSlackEvents } = await import("../../src/messaging/slack-events.js");

    let status = 0;
    let body = "";
    const fakeReq = {
      headers: {} as Record<string, string>,
      on: () => {},
    } as unknown as import("http").IncomingMessage;
    const fakeRes = {
      writeHead(s: number) { status = s; },
      end(b: string) { body = b; },
    } as unknown as import("http").ServerResponse;

    const payload = JSON.stringify({ type: "url_verification", challenge: "abc123" });
    await handleSlackEvents(fakeReq, fakeRes, payload, {
      systemPrompt: "test",
      exfilGuard: false,
    });

    assert.equal(status, 200);
    assert.ok(JSON.parse(body).challenge === "abc123");
  });
});
