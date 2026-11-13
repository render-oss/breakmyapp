import type { Candidate } from "../core/types.js";

export class Deduper {
  private readonly seen = new Set<string>();

  isNew(candidate: Candidate): boolean {
    if (this.seen.has(candidate.signature)) return false;
    this.seen.add(candidate.signature);
    return true;
  }

  forget(signature: string): void {
    this.seen.delete(signature);
  }
}

export function nextId(count: number): string {
  return `BMA-${String(count + 1).padStart(4, "0")}`;
}
