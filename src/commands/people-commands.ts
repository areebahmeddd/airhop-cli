// People: who is nearby, who this node knows, who it has blocked, and the
// groups it shares with them.

import type { Command } from "commander";
import type { ContactView, GroupView, PeerView } from "../api/protocol";
import { action, withClient } from "./context";
import { examples } from "./examples";
import { CommandError } from "./exit-codes";
import { formatAgo, formatTime, sanitize, type Output } from "./output";
import { confirm } from "./prompt";

function marks(
  output: Output,
  flags: { verified: boolean; contact?: boolean; blocked?: boolean },
): string {
  const words: string[] = [];
  if (flags.verified) words.push(output.style("blue", "verified"));
  else if (flags.contact === true) words.push("contact");
  if (flags.blocked === true) words.push(output.style("red", "blocked"));
  return words.length === 0 ? "" : `  ${words.join(", ")}`;
}

function peerLine(output: Output, peer: PeerView): string {
  const link = peer.direct
    ? output.style("bold", "linked")
    : output.style("dim", "via mesh");
  const signal =
    peer.rssi === null ? "" : output.style("dim", ` ${String(peer.rssi)} dBm`);
  const relay = peer.relay ? output.style("dim", "  relay") : "";
  return `${peer.peerID}  ${sanitize(peer.name)}  ${link}${signal}  ${output.style("dim", formatAgo(peer.lastSeenMs))}${relay}${marks(output, peer)}`;
}

function contactLine(output: Output, contact: ContactView): string {
  const reach = [
    contact.nearby ? "nearby" : null,
    contact.reachableOverInternet ? "internet" : null,
  ]
    .filter((x) => x !== null)
    .join(", ");
  const own =
    contact.ownName.length > 0 && contact.ownName !== contact.name
      ? output.style("dim", ` (calls themselves ${sanitize(contact.ownName)})`)
      : "";
  const keys =
    contact.keyFingerprint === null
      ? output.style("yellow", "  no keys yet")
      : "";
  return `${contact.peerID}  ${sanitize(contact.name)}${own}${marks(output, { verified: contact.verified, contact: true })}${keys}${reach === "" ? "" : output.style("dim", `  ${reach}`)}`;
}

function groupLines(output: Output, group: GroupView): string[] {
  const head = `${output.style("bold", sanitize(group.name))}  ${output.style("dim", group.chat)}${group.creator ? "  (yours)" : ""}`;
  return [
    head,
    ...group.members.map(
      (m) =>
        `  ${sanitize(m.name)}  ${output.style("dim", m.fingerprint.slice(0, 16))}${m.creator ? "  creator" : ""}`,
    ),
  ];
}

export function registerPeopleCommands(program: Command): void {
  const peer = program
    .command("peer")
    .description("who is on the mesh, and blocking");

  examples(
    peer
      .command("list", { isDefault: true })
      .description("peers this node can hear, linked ones first")
      .action(
        action(async (context) => {
          const peers = await withClient(context, (client) =>
            client.call("peers", {}),
          );
          if (context.output.json) context.output.data(peers);
          else if (peers.length === 0) context.output.note("Nobody nearby yet");
          else
            for (const p of peers)
              context.output.line(peerLine(context.output, p));
        }),
      ),
    ["airhop peer list", "airhop peer list --json | jq length"],
  );

  examples(
    peer
      .command("block <peer>")
      .description("hide everything from them and end any session with them")
      .action(
        action(async (context, _options, reference: string) => {
          const result = await withClient(context, (client) =>
            client.call("block", { peer: reference }),
          );
          if (context.output.json) context.output.data(result);
          else context.output.note(`Blocked ${sanitize(result.name)}`);
        }),
      ),
    ["airhop peer block @spammer"],
  );

  examples(
    peer
      .command("unblock <peer>")
      .description("let them through again")
      .action(
        action(async (context, _options, reference: string) => {
          const result = await withClient(context, (client) =>
            client.call("unblock", { peer: reference }),
          );
          if (context.output.json) context.output.data(result);
          else context.output.note(`Unblocked ${sanitize(result.name)}`);
        }),
      ),
    ["airhop peer unblock 1a2b3c4d5e6f7a8b"],
  );

  peer
    .command("blocked")
    .description("everyone blocked")
    .action(
      action(async (context) => {
        const blocked = await withClient(context, (client) =>
          client.call("blocked", {}),
        );
        if (context.output.json) context.output.data(blocked);
        else if (blocked.length === 0) context.output.note("Nobody is blocked");
        else
          for (const b of blocked)
            context.output.line(`${b.peerID}  ${sanitize(b.name)}`);
      }),
    );

  const contact = program
    .command("contact")
    .description("people this node knows by key");

  contact
    .command("list", { isDefault: true })
    .description("every contact")
    .action(
      action(async (context) => {
        const contacts = await withClient(context, (client) =>
          client.call("contacts", {}),
        );
        if (context.output.json) context.output.data(contacts);
        else if (contacts.length === 0) {
          context.output.note(
            "No contacts yet; airhop contact add <code> adds one",
          );
        } else
          for (const c of contacts)
            context.output.line(contactLine(context.output, c));
      }),
    );

  examples(
    contact
      .command("add <code>")
      .description(
        "add someone from the contact code their app shows, an airhop://peer link or a peer ID",
      )
      .action(
        action(async (context, _options, code: string) => {
          const result = await withClient(context, (client) =>
            client.call("addContact", { code }),
          );
          if (context.output.json) context.output.data(result);
          else if (result.withKeys) {
            context.output.note(
              `Added ${sanitize(result.name)}. To verify, meet and compare words: airhop contact verify ${result.peerID}`,
            );
          } else {
            context.output.note(
              `Added ${result.peerID} by ID only; their keys arrive when you are first in range`,
            );
          }
        }),
      ),
    ["airhop contact add 'airhop:v1/…'", "airhop contact add 3f9a0c1d2b4e5f60"],
  );

  examples(
    contact
      .command("verify <peer>")
      .description(
        "compare safety words with them, in person or on a call, and mark them verified",
      )
      .option(
        "-y, --yes",
        "mark verified without asking; only after comparing the words",
      )
      .action(
        action(async (context, options, reference: string) => {
          await withClient(context, async (client) => {
            const words = await client.call("safetyWords", { peer: reference });
            const { output } = context;
            if (!output.json || options.yes !== true) {
              output.note(
                `Read these to ${sanitize(words.name)}:  ${words.ours.join(" ")}`,
              );
              output.note(
                `They should read to you:  ${words.theirs.join(" ")}`,
              );
            }
            const match = await confirm(
              "Do both sets of words match?",
              options.yes === true,
            );
            if (!match) {
              throw new CommandError(
                "Not verified. If the words differ, this may not be who you think.",
              );
            }
            const result = await client.call("verifyContact", {
              peer: words.peerID,
            });
            if (output.json) output.data({ ...result, verified: true });
            else output.note(`${sanitize(result.name)} is verified`);
          });
        }),
      ),
    ["airhop contact verify alice"],
  );

  examples(
    contact
      .command("rename <peer> <name>")
      .description(
        "call a contact by a name of your own; empty restores theirs",
      )
      .action(
        action(async (context, _options, reference: string, name: string) => {
          const result = await withClient(context, (client) =>
            client.call("renameContact", { peer: reference, name }),
          );
          if (context.output.json) context.output.data(result);
          else context.output.note(`Now ${sanitize(result.name)}`);
        }),
      ),
    ["airhop contact rename alice 'Alice (radio club)'"],
  );

  examples(
    contact
      .command("remove <peer>")
      .description("forget a contact")
      .action(
        action(async (context, _options, reference: string) => {
          const result = await withClient(context, (client) =>
            client.call("removeContact", { peer: reference }),
          );
          if (context.output.json) context.output.data(result);
          else context.output.note(`Removed ${result.peerID}`);
        }),
      ),
    ["airhop contact remove alice"],
  );

  const group = program.command("group").description("private groups");

  group
    .command("list", { isDefault: true })
    .description("groups this node is in, and invites waiting")
    .action(
      action(async (context) => {
        const result = await withClient(context, (client) =>
          client.call("groups", {}),
        );
        const { output } = context;
        if (output.json) {
          output.data(result);
          return;
        }
        if (result.groups.length === 0 && result.invites.length === 0) {
          output.note(
            "No groups yet; airhop group create <name> <members...> starts one",
          );
        }
        for (const g of result.groups)
          for (const line of groupLines(output, g)) output.line(line);
        if (result.invites.length > 0) {
          output.line(output.style("bold", "Invites"));
          for (const invite of result.invites) {
            output.line(
              `  ${sanitize(invite.name)}  ${output.style("dim", invite.id)}  ${String(invite.memberCount)} members, ${formatTime(invite.receivedAtMs)}`,
            );
          }
        }
      }),
    );

  examples(
    group
      .command("create <name> <members...>")
      .description("create a group with people this node holds keys for")
      .action(
        action(async (context, _options, name: string, members: unknown) => {
          const result = await withClient(context, (client) =>
            client.call("createGroup", { name, members: members as string[] }),
          );
          if (context.output.json) context.output.data(result);
          else context.output.note(`Created ${sanitize(result.label)}`);
        }),
      ),
    ["airhop group create 'night shift' alice bob"],
  );

  examples(
    group
      .command("add <group> <members...>")
      .description("invite more people; only the creator can")
      .action(
        action(
          async (context, _options, reference: string, members: unknown) => {
            const result = await withClient(context, (client) =>
              client.call("addGroupMembers", {
                group: reference,
                members: members as string[],
              }),
            );
            if (context.output.json) context.output.data(result);
            else context.output.note("Invited");
          },
        ),
      ),
    ["airhop group add 'night shift' carol dave"],
  );

  examples(
    group
      .command("remove <group> <member>")
      .description("take someone out; only the creator can")
      .action(
        action(async (context, _options, reference: string, member: string) => {
          const result = await withClient(context, (client) =>
            client.call("removeGroupMember", { group: reference, member }),
          );
          if (context.output.json) context.output.data(result);
          else context.output.note("Removed");
        }),
      ),
    ["airhop group remove 'night shift' dave"],
  );

  examples(
    group
      .command("accept <invite>")
      .description("join a group this node was invited to")
      .action(
        action(async (context, _options, invite: string) => {
          const result = await withClient(context, (client) =>
            client.call("acceptInvite", { invite }),
          );
          if (context.output.json) context.output.data(result);
          else context.output.note(`Joined ${sanitize(result.label)}`);
        }),
      ),
    ["airhop group list", "airhop group accept 'night shift'"],
  );

  examples(
    group
      .command("decline <invite>")
      .description("turn an invite down")
      .action(
        action(async (context, _options, invite: string) => {
          const result = await withClient(context, (client) =>
            client.call("declineInvite", { invite }),
          );
          if (context.output.json) context.output.data(result);
          else context.output.note("Declined");
        }),
      ),
    ["airhop group decline 'night shift'"],
  );

  examples(
    group
      .command("leave <group>")
      .description("leave a group")
      .action(
        action(async (context, _options, reference: string) => {
          const result = await withClient(context, (client) =>
            client.call("leave", { chat: reference }),
          );
          if (context.output.json) context.output.data(result);
          else context.output.note(`Left ${sanitize(result.label)}`);
        }),
      ),
    ["airhop group leave 'night shift'"],
  );
}
