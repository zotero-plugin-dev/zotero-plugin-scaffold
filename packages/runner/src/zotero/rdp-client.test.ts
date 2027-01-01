import { Buffer } from "node:buffer";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessagingClient } from "./rdp-client.js";
import { findFreeTcpPort, RemoteFirefox } from "./remote-zotero.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function startServer(
  onConnection?: (socket: net.Socket) => void,
): Promise<number> {
  const server = net.createServer((socket) => {
    onConnection?.(socket);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () => new Promise<void>(resolve => server.close(() => resolve())),
  );
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Failed to bind a test TCP server");
  return address.port;
}

function encodeRdpMessage(message: unknown): Buffer {
  const payload = JSON.stringify(message);
  return Buffer.from(`${Buffer.byteLength(payload)}:${payload}`, "utf8");
}

describe("messagingClient.connect", () => {
  it("rejects with ECONNREFUSED instead of crashing the process", async () => {
    // A port that has just been released: nothing is listening on it.
    const port = await findFreeTcpPort();

    const client = new MessagingClient();
    const errors: Error[] = [];
    client.on("error", (error: Error) => errors.push(error));

    // Previously this relied on the deprecated `domain` module to keep the
    // socket error from becoming an uncaught exception.
    await expect(client.connect(port)).rejects.toMatchObject({
      code: "ECONNREFUSED",
    });
  });

  it("resolves once the connection is established", async () => {
    const port = await startServer();

    const client = new MessagingClient();
    client.on("error", () => {});

    await expect(client.connect(port)).resolves.toBeUndefined();
    client.disconnect();
  });

  it("emits socket errors as events instead of throwing", async () => {
    // Missing numeric length prefix -> unparsable RDP packet.
    const payload = Buffer.from("abc:{\"from\":\"root\"}", "utf8");
    const port = await startServer((socket) => {
      socket.write(payload);
    });

    const client = new MessagingClient();
    const errors: Error[] = [];
    client.on("error", (error: Error) => errors.push(error));

    await client.connect(port);

    await expect
      .poll(() => errors.length, { timeout: 5000 })
      .toBeGreaterThan(0);
    expect(String(errors[0])).toContain("Error parsing RDP packet");

    client.disconnect();
  });

  it("ignores the addonListChanged message", async () => {
    const port = await startServer((socket) => {
      socket.write(encodeRdpMessage({ from: "root", type: "addonListChanged" }));
    });

    const client = new MessagingClient();
    const errors: Error[] = [];
    client.on("error", (error: Error) => errors.push(error));

    await client.connect(port);

    // `addonListChanged` is ignored on purpose (dirty patch in handleMessage),
    // it must not raise an "unexpected message" error.
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(errors).toEqual([]);

    client.disconnect();
  });

  it("treats evaluationResult as an unsolicited event", async () => {
    const port = await startServer((socket) => {
      socket.write(encodeRdpMessage({ from: "console1", type: "evaluationResult" }));
    });

    const client = new MessagingClient();
    const errors: Error[] = [];
    const events: any[] = [];
    client.on("error", (error: Error) => errors.push(error));
    client.on("unsolicited-event", event => events.push(event));

    await client.connect(port);

    await expect
      .poll(() => events.length, { timeout: 5000 })
      .toBeGreaterThan(0);
    expect(events[0]).toEqual({ from: "console1", type: "evaluationResult" });
    expect(errors).toEqual([]);

    client.disconnect();
  });
});

describe("remoteFirefox.connect", () => {
  it("keeps event listeners on the reconnected client", async () => {
    const port = await startServer();

    const remote = new RemoteFirefox();
    const client = await remote.connect(port);

    expect(client).toBe(remote.client);
    // Without a listener, an `error` event emitted by the new client would be
    // thrown as an uncaught exception.
    expect(client.listenerCount("error")).toBeGreaterThan(0);

    remote.disconnect();
  });

  it("aborts before the first attempt when shouldAbort is true", async () => {
    const remote = new RemoteFirefox();
    const createClient = vi.spyOn(
      remote as unknown as { createClient: () => MessagingClient },
      "createClient",
    );

    await expect(remote.connect(6000, () => true)).rejects.toThrow(
      "startup aborted",
    );
    expect(createClient).not.toHaveBeenCalled();
  });

  it("stops retrying when shouldAbort becomes true during a retry delay", async () => {
    vi.useFakeTimers();
    const remote = new RemoteFirefox();
    let aborted = false;
    const refused = Object.assign(new Error("connection refused"), {
      code: "ECONNREFUSED",
    });
    const client = {
      connect: vi.fn().mockRejectedValue(refused),
      disconnect: vi.fn(),
    } as unknown as MessagingClient;
    const createClient = vi.spyOn(
      remote as unknown as { createClient: () => MessagingClient },
      "createClient",
    ).mockReturnValue(client);

    const connecting = remote.connect(6000, () => aborted);
    const outcome = connecting.then(
      () => undefined,
      (error: unknown) => error,
    );

    await vi.advanceTimersByTimeAsync(0);
    aborted = true;
    await vi.advanceTimersByTimeAsync(1000);
    const error = await outcome;

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("startup aborted");
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalledTimes(1);
  });
});

describe("remoteFirefox main process helpers", () => {
  function createRemoteWithRequest(
    request: (props: any) => Promise<any>,
  ): RemoteFirefox {
    const remote = new RemoteFirefox();
    (remote as unknown as { client: { request: typeof request } }).client = {
      request,
    };
    return remote;
  }

  it("reads the parent process pid and console actor over RDP", async () => {
    const request = vi.fn(async (props: any) => {
      if (props.to === "root" && props.type === "getProcess") {
        expect(props.id).toBe(0);
        return {
          processDescriptor: { actor: "descriptor1" },
        };
      }
      if (props.to === "descriptor1" && props.type === "getTarget") {
        return {
          process: {
            processID: 4321,
            consoleActor: "console1",
          },
        };
      }
      throw new Error("unexpected request");
    });
    const remote = createRemoteWithRequest(request);

    await expect(remote.getMainProcessInfo()).resolves.toEqual({
      pid: 4321,
      consoleActor: "console1",
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("rejects a getTarget response without a valid pid", async () => {
    const remote = createRemoteWithRequest(async (props: any) => {
      if (props.type === "getProcess") {
        return {
          processDescriptor: { actor: "descriptor1" },
        };
      }
      return {
        process: { consoleActor: "console1" },
      };
    });

    await expect(remote.getMainProcessInfo()).rejects.toThrow("valid processID");
  });

  it("asks the parent process console to quit gracefully", async () => {
    const request = vi.fn(async (props: any) => {
      if (props.type === "getProcess") {
        return {
          processDescriptor: { actor: "descriptor1" },
        };
      }
      if (props.type === "getTarget") {
        return {
          process: {
            processID: 4321,
            consoleActor: "console1",
          },
        };
      }
      if (props.type === "evaluateJSAsync") {
        expect(props.to).toBe("console1");
        expect(props.text).toBe(
          "Services.startup.quit(Services.startup.eAttemptQuit)",
        );
        return { resultID: "1" };
      }
      throw new Error("unexpected request");
    });
    const remote = createRemoteWithRequest(request);

    await expect(remote.requestGracefulQuit()).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("wraps RDP errors from getProcess", async () => {
    const remote = createRemoteWithRequest(async () => {
      throw new Error("permission denied");
    });

    await expect(remote.getMainProcessInfo()).rejects.toThrow(
      "Remote Firefox: getProcess() error",
    );
  });
});
