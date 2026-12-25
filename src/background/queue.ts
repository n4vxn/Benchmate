/**
 * A small promise-chain mutex. Every event that can mutate runtime or storage
 * flows through one SerialQueue, so async offscreen/IDB calls never interleave
 * state transitions.
 */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();

  enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
