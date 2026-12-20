// What a command or the chat screen talks to: a daemon over its socket, or a
// node running inside the same process. Both answer the same methods and
// push the same events.

import type { MethodName, NodeEvent, ParamsOf, ResultOf } from "./protocol";

export interface ApiClient {
  call<M extends MethodName>(
    method: M,
    params: ParamsOf<M>,
  ): Promise<ResultOf<M>>;
  onEvent(handler: (event: NodeEvent) => void): () => void;
  onClose(handler: () => void): () => void;
  close(): void;
}
