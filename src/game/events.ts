/** Minimal typed event emitter. */
export class Emitter<E extends object> {
  private handlers = new Map<keyof E, Array<(payload: never) => void>>();

  on<K extends keyof E>(type: K, fn: (payload: E[K]) => void): () => void {
    const list = this.handlers.get(type) ?? [];
    list.push(fn as (payload: never) => void);
    this.handlers.set(type, list);
    return () => {
      const i = list.indexOf(fn as (payload: never) => void);
      if (i >= 0) list.splice(i, 1);
    };
  }

  emit<K extends keyof E>(type: K, payload: E[K]): void {
    const list = this.handlers.get(type);
    if (!list) return;
    for (let i = 0; i < list.length; i++) (list[i] as (p: E[K]) => void)(payload);
  }
}
