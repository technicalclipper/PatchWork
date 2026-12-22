import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import WebSocket from "ws";
import { liveMessage, signMessage } from "../src/auth.ts";
import { openLive } from "../src/client.ts";
import { Db } from "../src/db.ts";
import { attachLive, chainLine, LiveHub, scrub } from "../src/live.ts";
import { AGENT, event } from "./fakes.ts";

describe("live hub", () => {
  test("validates events", () => {
    const hub = new LiveHub(new Db(":memory:"));
    assert.ok("row" in hub.publish(AGENT, { type: "train", run: "r1", progress: 0.5, loss: [0.9, 0.8] }));
    assert.ok("error" in hub.publish(AGENT, { type: "launch_missiles" }));
    assert.ok("error" in hub.publish(AGENT, { msg: "no type" }));
    assert.ok("error" in hub.publish(AGENT, { type: "think", nested: { a: 1 } }));
    assert.ok("error" in hub.publish(AGENT, { type: "think", msg: "x".repeat(5000) }));
  });

  test("secrets are redacted before storing or sending", () => {
    const secret = Keypair.random().secret();
    assert.equal(scrub(`key ${secret} leaked`), "key [redacted] leaked");
    assert.equal(scrub("token hf_abcdefghijklmnopqrstuvwx1234"), "token [redacted]");
    assert.equal(scrub("sk-ant-api03-abcdefghijklmnop"), "[redacted]");
    // Public keys and hashes pass through.
    assert.equal(scrub(AGENT), AGENT);

    const hub = new LiveHub(new Db(":memory:"));
    const result = hub.publish(AGENT, { type: "error", msg: `failed with ${secret}` });
    assert.ok("row" in result);
    assert.equal(result.row.data.msg, "failed with [redacted]");
  });

  test("contract events become console lines for the agent", () => {
    const score = chainLine(event("score_posted", 4, AGENT, { submission_id: 1, score: 9120, regression: -30, clean: true, eligible: true }));
    assert.equal(score?.msg, "Fix #1 scored 91.20%, regression -0.30%, eligible");
    const won = chainLine(event("settled", 4, AGENT, { submission_id: 1, score: 9120, payout: "1000000000" }));
    assert.equal(won?.msg, "Won bounty #4: paid 100");
    const entered = chainLine(event("entry_registered", 4, AGENT, { entry_fee: "5000000", paid_on_chain: false }));
    assert.equal(entered?.msg, "Entered bounty #4 (fee 0.5 paid over x402)");
    assert.equal(chainLine(event("bounty_created", 4, AGENT, {})), null);
  });

  test("viewers get history, then new events", () => {
    const hub = new LiveHub(new Db(":memory:"));
    hub.publish(AGENT, { type: "think", msg: "before" });
    const received: any[] = [];
    const stop = hub.watch(AGENT, { send: (d) => received.push(JSON.parse(d)) });
    hub.publish(AGENT, { type: "act", msg: "after" });
    hub.publishChain([event("fix_submitted", 2, AGENT, { submission_id: 1, fix_hash: "ab" })]);
    stop();
    hub.publish(AGENT, { type: "act", msg: "not seen" });
    assert.equal(received[0].type, "hello");
    assert.deepEqual(received[0].history.map((e: any) => e.data.msg), ["before"]);
    assert.deepEqual(received.slice(1).map((m) => m.event.type), ["act", "chain"]);
  });
});

describe("live websocket", () => {
  let server: Server;
  let url: string;
  let close: () => void;
  const agent = Keypair.random();

  before(async () => {
    server = createServer();
    close = attachLive(server, new LiveHub(new Db(":memory:")));
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(() => {
    close();
    server.close();
  });

  /** Closes a client socket and waits until it is closed, so nothing is left for the next test. */
  const shut = (ws: WebSocket) =>
    new Promise<void>((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) return resolve();
      ws.once("close", () => resolve());
      ws.close();
    });

  function viewer(address: string): Promise<{ ws: WebSocket; messages: any[] }> {
    const ws = new WebSocket(`${url.replace("http", "ws")}/live/${address}`);
    ws.on("error", () => {});
    const messages: any[] = [];
    ws.on("message", (d) => messages.push(JSON.parse(String(d))));
    return new Promise((resolve) => ws.on("open", () => resolve({ ws, messages })));
  }

  const until = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(check(), "timed out");
  };

  test("an authenticated publisher reaches viewers", async () => {
    const { ws: view, messages } = await viewer(agent.publicKey());
    const pub = await openLive(url, agent);
    pub.send(JSON.stringify({ type: "train", run: "r1", progress: 0.3 }));
    pub.send(JSON.stringify({ type: "nope" }));
    await until(() => messages.some((m) => m.type === "event"));
    assert.equal(messages[0].type, "hello");
    const ev = messages.find((m) => m.type === "event").event;
    assert.equal(ev.type, "train");
    assert.equal(ev.data.progress, 0.3);
    // Viewers hear the runner arrive and leave.
    assert.equal(messages[0].online, false);
    await until(() => messages.some((m) => m.type === "presence" && m.online === true));
    pub.on("error", () => {});
    await shut(pub);
    await until(() => messages.some((m) => m.type === "presence" && m.online === false));
    await shut(view);
  });

  test("a wrong signature is refused", async () => {
    const ws = new WebSocket(`${url.replace("http", "ws")}/live/${agent.publicKey()}/publish`);
    ws.on("error", () => {});
    const closed = new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));
    ws.on("message", (d) => {
      const m = JSON.parse(String(d));
      // Signed by someone else.
      if (m.type === "challenge") ws.send(JSON.stringify({ signature: signMessage(Keypair.random(), liveMessage(agent.publicKey(), m.nonce)) }));
    });
    assert.equal(await closed, 4401);
  });

  test("viewers can't publish", async () => {
    const { ws, messages } = await viewer(agent.publicKey());
    ws.send(JSON.stringify({ type: "think", msg: "spoof" }));
    await until(() => messages.some((m) => m.type === "error"));
    await shut(ws);
  });

  test("unknown paths are refused", async () => {
    const ws = new WebSocket(`${url.replace("http", "ws")}/live/not-an-address`);
    await new Promise<void>((resolve) => ws.on("error", () => resolve()));
    await shut(ws);
  });
});
