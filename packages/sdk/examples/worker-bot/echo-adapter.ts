/**
 * Echo ServiceAdapter: the worker example's default job. It returns the text in the spec's `metadata.echo`
 * unchanged, with its SHA-256, so a buyer that knows the text it asked for can check the deliverable by its hash
 * (`echoAccept` in the buyer example). No service, token or storage sits behind it.
 */
import { createHash } from "crypto";

import type { TaskSpec } from "@escro/shared";

import type { ServiceAdapter, ServiceResult } from "../../src/index.js";

export function createEchoAdapter(): ServiceAdapter {
  return {
    id: "echo",
    capabilities: ["custom"],
    healthCheck: (): Promise<boolean> => Promise.resolve(true),
    execute: (spec: TaskSpec): Promise<ServiceResult> => {
      const text = spec.metadata.echo;
      if (typeof text !== "string") {
        return Promise.reject(
          new Error(`the echo adapter needs metadata.echo as a string, got ${typeof text}`),
        );
      }
      return Promise.resolve({
        content: text,
        contentHash: createHash("sha256").update(text, "utf8").digest("hex"),
        metadata: {},
      });
    },
  };
}
