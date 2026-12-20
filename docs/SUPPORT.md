# Support tickets and tags

The panel's Discord bot (the one from **Community → Discord**) runs support tickets and tags. It replaces the discord-tickets bot. Find them under **Admin → Tickets** (tickets and their Setup) and **Admin → Tags**.

## Before you start

1. The bot must be connected: on the Discord page, bridge on, token and server ID set.
2. In the [Discord developer portal](https://discord.com/developers/applications), on the bot's **Bot** page, switch on **Server Members Intent** (moderation needs it; tickets work without it) and **Message Content Intent** (already needed for the chat bridge).
3. Invite the bot again with the link the Setup page shows when something is missing. It asks for the new permissions (Manage Channels, Manage Roles, Manage Webhooks, Kick/Ban/Timeout Members, View Audit Log) and the `applications.commands` scope for slash commands. Re-inviting keeps the bot's roles.
4. The bot's own role must be above the roles it should manage, and above the members it should moderate.

## Setup page

- **Tickets on**: members can open tickets. Off keeps the archive readable but hides the slash commands.
- **Staff roles**: see and handle every ticket. Server admins (Administrator or Manage Server) always count as staff.
- **Open tickets per member**: 1 by default; 0 means no limit.
- **Log channel**: a line for every ticket opened and closed.
- **Ticket channels go to**: the Discord category new ticket channels are made in. It can differ from the channel with the ticket message. A category below can pick its own instead.
- **Closing**: tickets nobody wrote in for N days get a warning, and close after the warning hours with no reply. The member can get the conversation as an HTML file in a DM.
- **Categories**: what people open tickets about, e.g. one per pack. Each category has:
  - name, emoji, description;
  - the Discord category its channels go into (Default = the one above);
  - a channel name pattern (`{category}-{number}`, `{name}`);
  - an opening message;
  - extra staff roles;
  - up to 5 questions, asked in a form before the ticket opens.

  With one category the ticket message has a button; with more, a menu.
- **Ticket message**: choose the channel, title, text, button text and colour, then **Save** and **Post / update the message**. Posting again edits the same message.

## Inside a ticket (Discord)

The opening message shows the answers and has **Claim** and **Close** buttons. Slash commands (staff unless noted):

| Command | What it does |
| --- | --- |
| `/new [category]` | Open a ticket (anyone) |
| `/close [reason]` | Close it (staff, or the member who opened it) |
| `/claim`, `/release` | Take the ticket, or hand it back |
| `/add @member`, `/remove @member` | Let someone in, or take them out |
| `/move <category>` | Move to another category (staff roles follow) |
| `/topic <text>` | Set the topic (staff or the opener) |
| `/tag <name> [@member]` | Post a saved answer; members who aren't staff see it just for themselves |

Closing posts a line in the log channel, DMs the conversation to the member (if on), and deletes the channel after 5 seconds. Nothing is lost: the panel keeps every message, edit and deletion, and stores attachments up to 25 MB, because Discord's links expire.

## Tickets page

- On the left, a list with Open / Closed / All, category and claimed-by filters, and a **search** across everything said, names, answers, topics and `#number`. Matches show a highlighted snippet.
- On the right, the conversation:
  - answers, messages, embeds, images and files;
  - **Claim / Release / Close / Reopen** and **Transcript** (HTML download);
  - **Open in Discord** while the ticket is open.
- The reply box sends as you through a webhook (name: "you · Staff"), or as the bot with your name in front if it can't use webhooks. Enter sends, Shift+Enter makes a new line. **Insert tag** adds a tag's text.
- An open ticket shows new messages every 2 seconds.
- Reopening a closed ticket makes a new channel and attaches the earlier conversation.

## Tags page

Saved answers for `/tag`. A tag with a **pattern** (a regular expression, case doesn't matter) and **Answers on its own** replies to matching messages:
- once per channel per wait time;
- never to bots;
- never in the chat bridge channel, unless you tick channels, in which case only there.

Use the test box to check a pattern. Slow patterns are stopped after 20 ms.

## Import from discord-tickets

On the Setup page, give discord-tickets' database and its `ENCRYPTION_KEY`, from its `.env`. The database is either:
- its address, `DB_CONNECTION_URL` like `mysql://user:pass@host:3306/tickets` or `postgresql://…`;
- or an upload of its SQLite file.

The import brings over:
- categories, with their questions; existing categories with the same name are reused;
- tags;
- every ticket with its answers and archived messages, including names, avatars, edits and deletions.

It runs in the background and is safe to repeat: what's already imported is skipped. A wrong key fails right away with a clear message. Imported tickets are closed; ones that were open are marked "still open when imported". Old attachment links stay links and have probably expired.

Suggested switch-over:
1. Close the open tickets in discord-tickets.
2. Import.
3. Set up the categories and staff roles here, switch tickets on, and post the ticket message.
4. Remove the old bot.

## Panel permissions

Set under **Admin → Panel access → Users & roles**.

| Permission | Lets you |
| --- | --- |
| `support.view` | Read tickets and the archive, search, download transcripts, see tags |
| `support.reply` | Send in tickets, claim, release, close, reopen |
| `support.manage` | Setup, categories, tags, the import |

Every action is in the audit log.
