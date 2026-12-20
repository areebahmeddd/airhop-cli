// `airhop` with no command: the chat screen, against the running daemon, or
// against a node started in this process when none answers. That node opens
// the control socket as a daemon would, so other shells can send while the
// screen is open; it stops when the screen closes.

import { render } from "ink";
import type { ApiClient } from "../api/api-client";
import { DaemonUnreachableError } from "../api/rpc-client";
import type { CommandContext } from "../commands/context";
import type { RunningDaemon } from "../daemon/daemon";
import { describeError, setLogSink } from "../log";
import { ChatScreen } from "./chat-screen";
import { ChatScreenModel } from "./chat-screen-model";

interface Backend {
  connect: () => Promise<ApiClient>;
  reconnects: boolean;
  // The node this process started, once it has.
  daemon: () => RunningDaemon | null;
}

// With no daemon answering, the node starts on the first connect, so the
// screen is already up while it does.
async function backend(
  context: CommandContext,
  onNodeDone: () => void,
): Promise<Backend> {
  try {
    const first = await context.connect();
    let handed = false;
    return {
      connect: async () => {
        if (handed) return context.connect();
        handed = true;
        return first;
      },
      reconnects: true,
      daemon: () => null,
    };
  } catch (error) {
    if (!(error instanceof DaemonUnreachableError) || error.permissionDenied)
      throw error;
  }
  let daemon: RunningDaemon | null = null;
  return {
    connect: async () => {
      const { startDaemon } = await import("../daemon/daemon");
      const started = await startDaemon({
        dataDir: context.dataDir,
        adapter: context.adapter,
        socks5: context.socks5,
        socketPath: context.socketPath,
        sharedSocket: context.sharedSocket,
      });
      daemon = started;
      // Stopped or wiped from another shell, the node ends the screen.
      void started.done.then(onNodeDone);
      return started.localClient();
    },
    reconnects: false,
    daemon: () => daemon,
  };
}

export async function runChatScreen(context: CommandContext): Promise<void> {
  // Diagnostics go to the status line while the screen is up, rather than
  // printed under it; one logged during start-up waits for the model.
  let lastLog: string | null = null;
  let model: ChatScreenModel | null = null;
  const restoreLog = setLogSink((line) => {
    lastLog = line;
    model?.pushLog(line);
  });

  let quitting = false;
  let resolveQuit: () => void = () => {};
  const quitRequested = new Promise<void>((resolve) => {
    resolveQuit = resolve;
  });
  const quit = (): void => {
    if (quitting) return;
    quitting = true;
    resolveQuit();
  };

  let started: Backend;
  try {
    started = await backend(context, quit);
  } catch (error) {
    restoreLog();
    throw error;
  }

  const screenModel = new ChatScreenModel({
    connect: started.connect,
    reconnects: started.reconnects,
    bell: () => process.stdout.write("\u0007"),
  });
  model = screenModel;
  if (lastLog !== null) screenModel.pushLog(lastLog);

  const instance = render(
    <ChatScreen
      model={screenModel}
      color={context.output.color}
      onQuit={quit}
    />,
    {
      alternateScreen: true,
      exitOnCtrlC: false,
      patchConsole: false,
      // A keystroke changes one row; redrawing only changed rows keeps a
      // slow SSH link or a Pi's serial console from repainting the screen.
      incrementalRendering: true,
    },
  );

  // A hung-up SSH session sends SIGHUP; a service manager, SIGTERM.
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.on(signal, quit);
  const unsubscribe = screenModel.subscribe(() => {
    if (screenModel.getState().connection === "ended") quit();
  });
  // A holder, since the type checker cannot see a callback assign a local.
  const outcome: { failure: Error | null } = { failure: null };
  const starting = screenModel.start().catch((error: unknown) => {
    outcome.failure = error instanceof Error ? error : new Error(String(error));
    quit();
  });

  await quitRequested;
  unsubscribe();
  screenModel.stop();
  instance.unmount();
  await instance.waitUntilExit().catch(() => {});
  restoreLog();
  for (const signal of signals) process.off(signal, quit);

  const ended = screenModel.getState().ended;
  // A node still starting when the screen closed is stopped once it is up.
  await starting;
  const daemon = started.daemon();
  if (daemon !== null) {
    context.output.note("Stopping the mesh");
    await daemon.stop().catch((error: unknown) => {
      context.output.note(`Stopping: ${describeError(error)}`);
    });
  }
  if (outcome.failure !== null) throw outcome.failure;
  if (ended !== null && ended !== "") context.output.note(ended);
}
