// The command line: global options, every noun and its verbs, and the chat
// screen when no command is given.

import { Command, Option } from "commander";
import { registerChatCommands } from "./chat-commands";
import { action } from "./context";
import { didYouMean } from "./did-you-mean";
import { CommandError, ExitCode } from "./exit-codes";
import { registerNodeCommands } from "./node-commands";
import { registerPeopleCommands } from "./people-commands";

const ENVIRONMENT = `
Environment:
  AIRHOP_DATA_DIR    the data directory (default $XDG_DATA_HOME/airhop)
  AIRHOP_SOCKET      the control socket (default $XDG_RUNTIME_DIR/airhop/airhop.sock)
  AIRHOP_SOCKS5      a SOCKS5 proxy for all internet traffic, host:port
  AIRHOP_ADAPTER     the Bluetooth adapter, such as hci1
  AIRHOP_LOG_LEVEL   error, warn, info or debug
  NO_COLOR           plain output

Exit codes:
  0 done, 1 failed, 2 bad usage or an ambiguous name, 3 no daemon, 4 not found,
  128 + N ended by signal N

Examples:
  airhop                         open the chat screen (starts the mesh if no daemon runs)
  airhop daemon                  run the node in the foreground
  airhop status
  airhop chat send '#bluetooth' hello
  airhop chat read alice --follow
  airhop id --qr`;

export function buildProgram(): Command {
  const program = new Command("airhop")
    .description(
      "Airhop for Linux: encrypted messaging over a Bluetooth mesh, with Nostr for internet reach",
    )
    .version(
      `airhop-cli ${AIRHOP_CLI_VERSION} (Airhop ${AIRHOP_VERSION})`,
      "-V, --version",
      "print the version",
    )
    .option(
      "-d, --data-dir <path>",
      "where the node keeps its identity and stores",
    )
    .option(
      "-s, --socket <path>",
      "the control socket to listen on or connect to",
    )
    .option(
      "--socks5 <host:port>",
      "send all internet traffic through this SOCKS5 proxy, such as Tor",
    )
    .option("--adapter <name>", "the Bluetooth adapter to use, such as hci1")
    .addOption(
      new Option("--log-level <level>", "how much to log to stderr").choices([
        "error",
        "warn",
        "info",
        "debug",
      ]),
    )
    .option("--json", "print data as JSON")
    .option("--no-color", "plain output")
    .showHelpAfterError("(airhop --help lists every command)")
    .addHelpText("after", ENVIRONMENT)
    .exitOverride();

  registerChatCommands(program);
  registerPeopleCommands(program);
  registerNodeCommands(program);

  // The chat screen takes no arguments, so a word here is a command that
  // does not exist; commander would call it an excess argument.
  program.allowExcessArguments();
  program.action(
    action(async (context) => {
      const word = program.args[0];
      if (word !== undefined) throw unknownCommand(program, word);
      if (context.output.json) {
        throw new CommandError(
          "The chat screen has no JSON form; name a command",
          ExitCode.Usage,
        );
      }
      if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
        throw new CommandError(
          "The chat screen needs a terminal; airhop --help lists the commands",
          ExitCode.Usage,
        );
      }
      // A dumb terminal cannot move its cursor, so every redraw would stack.
      if (process.env.TERM === "dumb") {
        throw new CommandError(
          "The chat screen needs a terminal that can move its cursor, and TERM is dumb; airhop --help lists the commands",
          ExitCode.Usage,
        );
      }
      const { runChatScreen } = await import("../tui/run-chat-screen");
      await runChatScreen(context);
    }),
  );

  // Every subcommand reports usage errors the same way as the top level.
  const propagate = (command: Command): void => {
    for (const sub of command.commands) {
      sub.exitOverride();
      sub.showHelpAfterError(`(${fullName(sub)} --help shows its usage)`);
      if (sub.registeredArguments.length === 0 && sub.commands.length === 0)
        rejectWords(sub);
      propagate(sub);
    }
  };
  // A verb that takes no words is also where commander sends a noun's unknown
  // verb (`airhop chat foo` runs `chat list` with foo), which it would report
  // as "too many arguments".
  const rejectWords = (verb: Command): void => {
    verb.allowExcessArguments();
    verb.hook("preAction", (_self, actionCommand) => {
      const word = actionCommand.args[0];
      if (word === undefined) return;
      const noun = verb.parent ?? program;
      // A typed verb is the noun's first word; otherwise commander fell through
      // to this default verb with an unknown one.
      if (noun.args[0] !== verb.name()) throw unknownCommand(noun, word);
      throw new CommandError(
        `${typedName(verb)} takes no arguments`,
        ExitCode.Usage,
      );
    });
  };
  propagate(program);
  return program;
}

function fullName(command: Command): string {
  return command.parent === null
    ? command.name()
    : `${fullName(command.parent)} ${command.name()}`;
}

// The command as typed after the program name, which the error prefix
// ("airhop: ") already carries.
function typedName(command: Command): string {
  return fullName(command).split(" ").slice(1).join(" ");
}

// A word that names none of the command's subcommands, with the closest one
// or, failing that, where to find them.
function unknownCommand(command: Command, word: string): CommandError {
  const names = command.commands.map((sub) => sub.name());
  const hint =
    didYouMean(word, names) ?? `${fullName(command)} --help lists them`;
  const typed =
    command.parent === null ? word : `${typedName(command)} ${word}`;
  return new CommandError(`Unknown command ${typed}; ${hint}`, ExitCode.Usage);
}
