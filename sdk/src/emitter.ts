/**
 * emitter.ts — a ~40-line typed event emitter.
 *
 * Node's `EventEmitter` would do the job, but pulling it in would mean `@types/node` in a package
 * that otherwise has zero type dependencies and runs anywhere `crypto.subtle` and `setTimeout`
 * exist. This is smaller than the type declaration would be.
 *
 * One behaviour worth naming: a listener that throws is caught and reported to `onListenerError`
 * rather than allowed to escape. Listeners run from inside a socket callback, and a throw there
 * takes the whole connection down — the same class of bug the game side refuses to mirror from
 * RFA's unguarded handler call (`Remote.ts:127`).
 */

export type Listener<T> = (payload: T) => void;

export class Emitter<Events extends object> {
  private readonly listeners = new Map<keyof Events, Set<Listener<never>>>();

  /** Reported a listener throw. Replaceable; defaults to a console warning. */
  onListenerError: (event: keyof Events, error: unknown) => void = (event, error) => {
    console.warn(`bitwire: listener for "${String(event)}" threw:`, error);
  };

  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>): this {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as Listener<never>);
    return this;
  }

  once<K extends keyof Events>(event: K, listener: Listener<Events[K]>): this {
    const wrapper: Listener<Events[K]> = (payload) => {
      this.off(event, wrapper);
      listener(payload);
    };
    return this.on(event, wrapper);
  }

  off<K extends keyof Events>(event: K, listener: Listener<Events[K]>): this {
    this.listeners.get(event)?.delete(listener as Listener<never>);
    return this;
  }

  removeAllListeners(): void {
    this.listeners.clear();
  }

  protected emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    // Snapshot: a listener is allowed to unsubscribe itself, or another, during dispatch.
    for (const listener of [...set]) {
      try {
        (listener as Listener<Events[K]>)(payload);
      } catch (e) {
        this.onListenerError(event, e);
      }
    }
  }
}
