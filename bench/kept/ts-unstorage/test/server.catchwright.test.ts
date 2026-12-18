import { request } from "node:http";
import { describe, it, expect } from "vitest";
import { serve } from "srvx";
import { $fetch } from "ofetch";
import { createStorage } from "../src/index.ts";
import memoryDriver from "../src/drivers/memory.ts";
import { createStorageHandler } from "../src/server.ts";
import type { StorageServerRequest } from "../src/server.ts";

type RawResponse = { status?: number; statusText?: string; body: string };

// Sends the path as-is over HTTP (no URL normalization by the client)
function send(baseURL: string, path: string, method: string, body?: string) {
  const { port } = new URL(baseURL);
  return new Promise<RawResponse>((resolve, reject) => {
    const req = request({ hostname: "localhost", port, path, method }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () =>
        resolve({
          status: res.statusCode,
          statusText: res.statusMessage,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function withServer(
  fn: (ctx: {
    url: string;
    storage: ReturnType<typeof createStorage>;
    authorized: Pick<StorageServerRequest, "type" | "key">[];
  }) => Promise<void>,
  resolvePath?: (req: Request) => string,
) {
  const storage = createStorage();
  // A separate mount so that `clear("users:")` has a driver to clear
  storage.mount("users", memoryDriver());
  const authorized: Pick<StorageServerRequest, "type" | "key">[] = [];
  const server = await serve({
    port: 0,
    fetch: createStorageHandler(storage, {
      authorize(req) {
        authorized.push({ type: req.type, key: req.key });
      },
      resolvePath,
    }),
  });
  try {
    await fn({ url: server.url!, storage, authorized });
  } finally {
    await server.close();
  }
}

describe("server: HEAD/PUT on base keys", () => {
  it("rejects PUT on a base key with 400 and an explanatory message, without writing or authorizing", async () => {
    await withServer(async ({ url, storage, authorized }) => {
      for (const path of ["/users/alice/", "/users:alice:"]) {
        const res = await send(url, path, "PUT", "pwned");
        expect(res.status, path).toBe(400);
        expect(res.statusText, path).toBe("Invalid key: PUT is not allowed on a base key");
        expect(JSON.parse(res.body), path).toEqual({
          status: 400,
          statusText: "Invalid key: PUT is not allowed on a base key",
          message: "Invalid key: PUT is not allowed on a base key",
        });
      }
      expect(authorized).toEqual([]);
      expect(await storage.getKeys()).toEqual([]);
      expect(await storage.hasItem("users:alice")).toBe(false);
    });
  });

  it("rejects HEAD on a base key with 400 even when the normalized item exists", async () => {
    await withServer(async ({ url, storage, authorized }) => {
      await storage.setItem("users:alice", "secret");
      for (const path of ["/users/alice/", "/users:alice:"]) {
        const res = await send(url, path, "HEAD");
        expect(res.status, path).toBe(400);
        expect(res.statusText, path).toBe("Invalid key: HEAD is not allowed on a base key");
        expect(res.body).toBe("");
      }
      expect(authorized).toEqual([]);
    });
  });

  it("still allows GET (list) and DELETE (clear) on base keys", async () => {
    await withServer(async ({ url, storage, authorized }) => {
      await storage.setItem("users:alice", "a");
      await storage.setItem("users:bob", "b");
      await storage.setItem("other", "o");

      const list = await send(url, "/users/", "GET");
      expect(list.status).toBe(200);
      expect(JSON.parse(list.body)).toEqual(["users/alice", "users/bob"]);

      const del = await send(url, "/users:", "DELETE");
      expect(del.status).toBe(200);
      expect(del.body).toBe("OK");
      expect(await storage.getKeys()).toEqual(["other"]);

      expect(authorized).toEqual([
        { type: "read", key: "users:" },
        { type: "write", key: "users:" },
      ]);
    });
  });

  it("still allows HEAD and PUT on item keys", async () => {
    await withServer(async ({ url, storage, authorized }) => {
      const put = await send(url, "/users/alice", "PUT", "hello");
      expect(put.status).toBe(200);
      expect(put.body).toBe("OK");
      expect(await storage.getItem("users:alice")).toBe("hello");

      const head = await send(url, "/users/alice", "HEAD");
      expect(head.status).toBe(200);

      const missing = await send(url, "/users/bob", "HEAD");
      expect(missing.status).toBe(404);

      expect(authorized).toEqual([
        { type: "write", key: "users:alice" },
        { type: "read", key: "users:alice" },
        { type: "read", key: "users:bob" },
      ]);
    });
  });
});

describe("server: query is ignored when resolving keys", () => {
  it("drops a decoded `%3F` query so it cannot hide a base key", async () => {
    await withServer(async ({ url, storage, authorized }) => {
      await storage.setItem("users:alice", "secret");

      // `/users/alice/%3Fx` decodes to `/users/alice/?x`: still a base key
      const head = await send(url, "/users/alice/%3Fx", "HEAD");
      expect(head.status).toBe(400);
      expect(head.statusText).toBe("Invalid key: HEAD is not allowed on a base key");

      const put = await send(url, "/users/alice/%3Fx", "PUT", "pwned");
      expect(put.status).toBe(400);
      expect(JSON.parse(put.body).message).toBe("Invalid key: PUT is not allowed on a base key");
      expect(await storage.getItem("users:alice")).toBe("secret");

      const list = await send(url, "/users/%3Fx", "GET");
      expect(list.status).toBe(200);
      expect(JSON.parse(list.body)).toEqual(["users/alice"]);

      expect(authorized).toEqual([{ type: "read", key: "users:" }]);
    });
  });

  it("stores an item under the key without the decoded query part", async () => {
    await withServer(async ({ url, storage }) => {
      const put = await send(url, "/a/b%3Fignored=1", "PUT", "v");
      expect(put.status).toBe(200);
      expect(await storage.getKeys()).toEqual(["a:b"]);
      expect(await storage.getItem("a:b")).toBe("v");

      expect(await $fetch("/a/b?other=2", { baseURL: url })).toBe("v");
    });
  });

  it("drops the query returned by a custom resolvePath", async () => {
    await withServer(
      async ({ url, storage, authorized }) => {
        await storage.setItem("users:alice", "secret");

        const head = await send(url, "/anything", "HEAD", undefined);
        expect(head.status).toBe(400);
        expect(head.statusText).toBe("Invalid key: HEAD is not allowed on a base key");
        expect(authorized).toEqual([]);
      },
      () => "/users/alice/?x=1",
    );
  });
});
