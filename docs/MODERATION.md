# Discord moderation

The panel's Discord bot also moderates the Discord server: mod actions with cases, honeypot channels (this replaces Honeypot Bot), auto-moderation, server logs, and purge, slowmode and lock. Find it under **Admin → Moderation**.

Before you start, do the bot steps in [SUPPORT.md](SUPPORT.md#before-you-start). Moderation needs:
- **Server Members Intent**, for joins, leaves and new-account checks;
- the permissions Kick, Ban and Timeout Members, Manage Messages, Manage Channels, View Audit Log;
- the bot's role above the members it should act on.

## Setup

- **Moderation on**: everything below runs only while this is on.
- **Moderator roles**: never hit by honeypots or auto-mod, and may use the commands. Anyone who may kick, ban or time out counts as a moderator anyway.
- **Log channels**:
  - *Cases*: actions, auto-mod and honeypot hits, purges.
  - *Messages*: deleted and edited messages.
  - *Members*: joins, leaves, nicknames, roles, and bans or timeouts done in Discord itself.
- **Messages to members**: the DM someone gets on a warning, timeout, kick or ban, using `{server}`, `{reason}` and `{duration}`. It's sent before a kick or ban, while the bot can still reach them.
- **Escalation**: e.g. "3 warnings within 30 days → timeout 60 min". It counts when the warning that reaches the number is given.
- **Keep logs**: server log entries older than this are deleted daily. Cases are kept.

## Commands

Discord shows each command only to members with the matching permission. Change who in **Server Settings → Integrations**.

| Command | Needs |
| --- | --- |
| `/warn @member reason` | Timeout Members |
| `/timeout @member 10m [reason]`, `/untimeout` | Timeout Members |
| `/kick @member [reason]` | Kick Members |
| `/ban @member [reason] [duration] [delete_days]` | Ban Members (a duration makes it temporary; the panel lifts it when the time runs out) |
| `/softban @member [reason] [delete_days]` | Ban Members (ban and unban at once: removes them and their recent messages) |
| `/unban user_id [reason]` | Ban Members |
| `/cases @member`, `/case id [reason]` | Timeout Members |
| `/purge count [@member] [contains]` | Manage Messages (messages older than two weeks go one by one, at most 20) |
| `/slowmode seconds`, `/lock [reason]`, `/unlock` | Manage Channels |

Durations look like `10m`, `2h`, `1d`, `1w` or `1h30m`. Timeouts are at most 28 days. Neither the bot nor a moderator can act on someone whose role is above theirs.

## Cases page

- **Member**: search by name or ID. The card shows:
  - account age and join date;
  - roles and any current timeout or ban;
  - the linked Minecraft player, from account linking;
  - the member's cases.

  Act on them with a reason and a duration. **Ban in Minecraft too** also runs `ban <player>` in the server console.
- **Cases**: every action from anywhere: slash commands, the panel, auto-mod, honeypots, escalation, the timer, and actions done in Discord's own menus (read from the audit log). Search and filter by kind and source. The pencil changes a reason.
- **Purge**: the same as `/purge`, from the panel.

## Honeypots

A honeypot is a channel no real member writes in. Spam bots post everywhere, so whoever writes there is removed automatically.
- **Make a honeypot channel** creates one at the top of the server, saves it, and posts and pins the warning.
- **Use an existing channel** turns a channel you already have into one.

For each honeypot you choose:
- the action: softban (default), ban, kick, timeout, or only delete;
- how many days of their messages to delete;
- roles it never hits.

The message is always deleted. Each hit becomes a case with the message text.

## Auto-mod

Each rule can be switched on, takes an action, and ignores the roles and channels listed at the top. The actions are delete the message, or delete plus warn, timeout, kick or ban.

| Rule | Hits |
| --- | --- |
| Flood | N messages within S seconds |
| Same message everywhere | The same text in N channels within S seconds; all copies are deleted |
| Invites | Invites to other servers (your own server's are fine), except listed codes |
| Links | Links to domains not on the allow list (subdomains count) |
| Mass mentions | N or more mentions in one message (@everyone counts as 5) |
| Blocked words | Words or regular expressions, one per line |
| Capitals | Mostly capitals, in messages with enough letters |
| New accounts | Accounts younger than N days when they join: note it, timeout, kick or ban |

Moderators and bots are never hit. A member hit by the same rule again within 10 seconds only has the message deleted, so one burst makes one case.

## Logs page

A searchable list of:
- deleted and edited messages, with their text if they were sent in the last 24 hours, while the panel was running;
- bulk deletes;
- joins (with account age) and leaves;
- bans, unbans, kicks and timeouts, with who did it;
- nickname and role changes;
- auto-mod and honeypot hits;
- slowmode and lock changes.

## Panel permissions

| Permission | Lets you |
| --- | --- |
| `mod.view` | See cases, logs, members, and the auto-mod, honeypot and setup pages |
| `mod.act` | Warn, timeout, kick, ban, unban and purge from the panel; change case reasons |
| `mod.manage` | Change auto-mod, honeypots and setup; make honeypot channels |

Every panel action is in the audit log.
