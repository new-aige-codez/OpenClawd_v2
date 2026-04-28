import { describe, it } from "node:test";
import assert from "node:assert/strict";

describe("mission — channelKey storage and event listeners", () => {
  it("CreateTaskOptions accepts channelKey field", async () => {
    const { MissionQueue } = await import("../../src/mission.js");
    const q = new MissionQueue(":memory:");
    const task = q.create({
      title: "Test task",
      channelKey: "telegram:123456789",
    });
    assert.equal(task.metadata?.channelKey, "telegram:123456789");
    q.close();
  });

  it("onComplete listener fires when task is completed", async () => {
    const { MissionQueue } = await import("../../src/mission.js");
    const q = new MissionQueue(":memory:");

    let received: string | undefined;
    q.onComplete((t) => { received = t.id; });

    const task = q.create({ title: "Delivery test", channelKey: "telegram:42" });
    q.start(task.id);
    const changed = q.complete(task.id, "All done");

    assert.equal(changed, true);
    assert.equal(received, task.id);
    q.close();
  });

  it("onFail listener fires when task fails", async () => {
    const { MissionQueue } = await import("../../src/mission.js");
    const q = new MissionQueue(":memory:");

    let failedId: string | undefined;
    q.onFail((t) => { failedId = t.id; });

    const task = q.create({ title: "Fail test" });
    q.start(task.id);
    q.fail(task.id, "network timeout");

    assert.equal(failedId, task.id);
    q.close();
  });

  it("offComplete removes the listener", async () => {
    const { MissionQueue } = await import("../../src/mission.js");
    const q = new MissionQueue(":memory:");

    let count = 0;
    const cb = () => { count++; };
    q.onComplete(cb);
    q.offComplete(cb);

    const task = q.create({ title: "Off test" });
    q.start(task.id);
    q.complete(task.id, "result");

    assert.equal(count, 0);
    q.close();
  });
});

describe("dispatch — deliverTaskResult", () => {
  it("exports deliverTaskResult function", async () => {
    const mod = await import("../../src/messaging/dispatch.js");
    assert.equal(typeof mod.deliverTaskResult, "function");
  });

  it("deliverTaskResult no-ops when task has no channelKey", async () => {
    const { deliverTaskResult } = await import("../../src/messaging/dispatch.js");
    const { MissionQueue } = await import("../../src/mission.js");
    const q = new MissionQueue(":memory:");
    const task = q.create({ title: "No channel" });
    q.start(task.id);
    q.complete(task.id, "ok");
    const completedTask = q.get(task.id)!;
    // Should resolve without throwing even with no channelKey
    await assert.doesNotReject(() => deliverTaskResult(completedTask));
    q.close();
  });
});
