/**
 * The file the buyer example hands the worker example: the escrow it created and the spec it created it with.
 * Escro stores only the spec's hash, so the spec travels here, and the worker works from it only when it hashes to
 * the escrow's committed `taskSpecHash`.
 */

import * as fs from "fs";
import * as path from "path";
import { computeTaskSpecHash } from "@escro/shared";
import type { EscrowAccount, TaskSpec } from "@escro/shared";

export interface Handoff {
  escrowPda: string;
  taskSpec: TaskSpec;
}

/** Writes JSON atomically (a temp file in the same directory, then rename). */
export function writeHandoff(file: string, handoff: Handoff): void {
  const temp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${String(process.pid)}.${String(Date.now())}.tmp`,
  );
  fs.writeFileSync(temp, `${JSON.stringify(handoff)}\n`, "utf8");
  fs.renameSync(temp, file);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The parsed handoff, or null when the file is missing, not JSON, or not a Handoff (a bare PDA is not one). */
export function readHandoff(file: string): Handoff | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // A half-written or foreign file is not a handoff yet.
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { escrowPda, taskSpec } = parsed;
  if (typeof escrowPda !== "string" || !isRecord(taskSpec)) return null;
  return { escrowPda, taskSpec: taskSpec as unknown as TaskSpec };
}

/** The spec when computeTaskSpecHash(spec) equals task.taskSpecHash (bare or ipfs://); otherwise throws an Error naming task.address. */
export function checkHandoffSpec(
  task: Pick<EscrowAccount, "address" | "taskSpecHash">,
  spec: TaskSpec,
): TaskSpec {
  const committed = task.taskSpecHash.startsWith("ipfs://")
    ? task.taskSpecHash.slice("ipfs://".length)
    : task.taskSpecHash;
  const actual = computeTaskSpecHash(spec);
  if (actual !== committed) {
    throw new Error(
      `the handed-over spec hashes to ${actual}, not escrow ${task.address}'s committed ${committed}`,
    );
  }
  return spec;
}
