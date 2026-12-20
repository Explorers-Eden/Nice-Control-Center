package eu.explorerseden.nicecontrolcenter.panel;

import eu.explorerseden.nicecontrolcenter.Json;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import net.dv8tion.jda.api.EmbedBuilder;
import net.dv8tion.jda.api.Permission;
import net.dv8tion.jda.api.audit.ActionType;
import net.dv8tion.jda.api.audit.AuditLogChange;
import net.dv8tion.jda.api.audit.AuditLogEntry;
import net.dv8tion.jda.api.audit.AuditLogKey;
import net.dv8tion.jda.api.entities.Guild;
import net.dv8tion.jda.api.entities.Invite;
import net.dv8tion.jda.api.entities.Member;
import net.dv8tion.jda.api.entities.Message;
import net.dv8tion.jda.api.entities.Role;
import net.dv8tion.jda.api.entities.User;
import net.dv8tion.jda.api.entities.UserSnowflake;
import net.dv8tion.jda.api.entities.channel.concrete.TextChannel;
import net.dv8tion.jda.api.entities.channel.middleman.GuildMessageChannel;
import net.dv8tion.jda.api.events.guild.GuildAuditLogEntryCreateEvent;
import net.dv8tion.jda.api.events.guild.member.GuildMemberJoinEvent;
import net.dv8tion.jda.api.events.guild.member.GuildMemberRemoveEvent;
import net.dv8tion.jda.api.events.interaction.command.SlashCommandInteractionEvent;
import net.dv8tion.jda.api.events.message.MessageBulkDeleteEvent;
import net.dv8tion.jda.api.events.message.MessageDeleteEvent;
import net.dv8tion.jda.api.events.message.MessageReceivedEvent;
import net.dv8tion.jda.api.events.message.MessageUpdateEvent;
import net.dv8tion.jda.api.hooks.ListenerAdapter;
import net.dv8tion.jda.api.interactions.InteractionHook;
import net.dv8tion.jda.api.interactions.commands.DefaultMemberPermissions;
import net.dv8tion.jda.api.interactions.commands.OptionMapping;
import net.dv8tion.jda.api.interactions.commands.OptionType;
import net.dv8tion.jda.api.interactions.commands.build.CommandData;
import net.dv8tion.jda.api.interactions.commands.build.Commands;

/**
 * Discord moderation on the panel's bot (replaces Honeypot Bot): mod actions with cases, honeypot channels,
 * auto-moderation, server logs, purge/slowmode/lock. Settings in moderation.json; cases and logs in the database.
 */
final class Moderation {
	/** One auto-moderation rule; the numbers mean what the rule says (count, seconds, percent). */
	static final class Rule {
		public boolean on = false;
		/** delete | warn | timeout | kick | ban (everything but delete also deletes the message). For new accounts: log | timeout | kick | ban. */
		public String action = "delete";
		public int minutes = 10;
		public int count = 5;
		public int seconds = 5;
		public int percent = 70;
		public List<String> list = new ArrayList<>();

		Rule() {
		}

		Rule(String action, int count, int seconds, int percent, List<String> list) {
			this.action = action;
			this.count = count;
			this.seconds = seconds;
			this.percent = percent;
			this.list = new ArrayList<>(list);
		}
	}

	static final class Automod {
		public List<String> ignoredRoleIds = new ArrayList<>();
		public List<String> ignoredChannelIds = new ArrayList<>();
		/** count messages within seconds */
		public Rule flood = new Rule("timeout", 6, 5, 0, List.of());
		/** the same message in count channels within seconds */
		public Rule spread = new Rule("timeout", 3, 60, 0, List.of());
		/** invites to other servers (list: allowed invite codes) */
		public Rule invites = new Rule("delete", 0, 0, 0, List.of());
		/** links (list: allowed domains, subdomains included) */
		public Rule links = new Rule("delete", 0, 0, 0, List.of("explorerseden.eu", "modrinth.com", "curseforge.com", "github.com", "youtube.com", "youtu.be",
				"imgur.com", "tenor.com", "discord.com", "discordapp.com", "discordapp.net", "minecraft.wiki", "mcpaste.io", "mclo.gs", "pastebin.com"));
		/** count mentions or more in one message */
		public Rule mentions = new Rule("timeout", 6, 0, 0, List.of());
		/** list: words or patterns (case doesn't matter) */
		public Rule words = new Rule("delete", 0, 0, 0, List.of());
		/** percent capitals in messages of count letters or more */
		public Rule caps = new Rule("delete", 15, 0, 70, List.of());
		/** accounts younger than count days when they join */
		public Rule newAccount = new Rule("log", 3, 0, 0, List.of());
	}

	static final class Honeypot {
		public String channelId = "";
		/** softban | ban | kick | timeout | delete */
		public String action = "softban";
		public int minutes = 60;
		/** Days of their messages deleted on softban/ban (0–7). */
		public int deleteDays = 1;
		public List<String> ignoredRoleIds = new ArrayList<>();
		public String warning = "⚠️ **Don't write in this channel.** It's a trap for spam bots: anyone who posts here is removed from the server automatically.";
		public String warningMessageId = "";
	}

	static final class Escalation {
		public int warnings = 3;
		public int days = 30;
		/** timeout | kick | ban */
		public String action = "timeout";
		public int minutes = 60;
	}

	static final class Settings {
		public boolean enabled = false;
		/** Roles that count as moderators: never hit by honeypots or auto-mod. */
		public List<String> modRoleIds = new ArrayList<>();
		public String casesChannelId = "";
		public String messagesChannelId = "";
		public String membersChannelId = "";
		public boolean dmMembers = true;
		public String warnDm = "You were warned on **{server}**: {reason}";
		public String timeoutDm = "You were timed out on **{server}** for {duration}: {reason}";
		public String kickDm = "You were kicked from **{server}**: {reason}";
		public String banDm = "You were banned from **{server}**{duration}: {reason}";
		public int logRetentionDays = 90;
		public List<Escalation> escalation = new ArrayList<>();
		public List<Honeypot> honeypots = new ArrayList<>();
		public Automod automod = new Automod();
	}

	private record Cached(String id, String channelId, String authorId, String authorName, String content, String attachments, long at) {
	}

	private record Recent(String messageId, String channelId, String text, long at) {
	}

	private static final Pattern INVITE = Pattern.compile("(?i)(?:discord(?:app)?\\.com/invite|discord\\.gg|dsc\\.gg)/([A-Za-z0-9-]{2,32})");
	private static final Pattern URL = Pattern.compile("(?i)https?://([^/\\s<>\"']+)");
	private static final int CACHE_MAX = 20_000;
	private static final long CACHE_MS = 24 * 3600_000L;

	private final Path settingsFile;
	private final Db db;
	private final Discord discord;
	private final Supervisor server;
	private volatile java.util.function.Predicate<String> ticketChannel = id -> false;
	private volatile Settings settings;
	private final Map<String, Cached> cache = java.util.Collections.synchronizedMap(new LinkedHashMap<>(1024, 0.75f, false) {
		@Override
		protected boolean removeEldestEntry(Map.Entry<String, Cached> eldest) {
			return size() > CACHE_MAX || eldest.getValue().at() < System.currentTimeMillis() - CACHE_MS;
		}
	});
	private final Map<String, Deque<Recent>> recent = new ConcurrentHashMap<>();
	private final Map<String, Long> ruleCooldown = new ConcurrentHashMap<>();
	private final Map<String, String> inviteGuilds = new ConcurrentHashMap<>();
	private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor(r -> {
		Thread t = new Thread(r, "moderation");
		t.setDaemon(true);
		return t;
	});

	Moderation(Path dataDir, Db db, Discord discord, Supervisor server) {
		this.settingsFile = dataDir.resolve("moderation.json");
		this.db = db;
		this.discord = discord;
		this.server = server;
		Settings s = null;
		try {
			if (Files.exists(settingsFile)) s = Json.GSON.fromJson(Files.readString(settingsFile), Settings.class);
		} catch (IOException | RuntimeException e) {
			System.err.println("[panel] Moderation: couldn't read " + settingsFile + ": " + e.getMessage());
		}
		settings = fill(s == null ? new Settings() : s);
		discord.addListener(new Listener());
		discord.addCommands(this::commands);
		timer.scheduleWithFixedDelay(this::expireBans, 1, 1, TimeUnit.MINUTES);
		timer.scheduleWithFixedDelay(this::cleanLogs, 5, 24 * 60, TimeUnit.MINUTES);
	}

	private static Settings fill(Settings s) {
		if (s.modRoleIds == null) s.modRoleIds = new ArrayList<>();
		if (s.escalation == null) s.escalation = new ArrayList<>();
		if (s.honeypots == null) s.honeypots = new ArrayList<>();
		if (s.automod == null) s.automod = new Automod();
		Automod a = s.automod;
		Automod d = new Automod();
		if (a.ignoredRoleIds == null) a.ignoredRoleIds = new ArrayList<>();
		if (a.ignoredChannelIds == null) a.ignoredChannelIds = new ArrayList<>();
		if (a.flood == null) a.flood = d.flood;
		if (a.spread == null) a.spread = d.spread;
		if (a.invites == null) a.invites = d.invites;
		if (a.links == null) a.links = d.links;
		if (a.mentions == null) a.mentions = d.mentions;
		if (a.words == null) a.words = d.words;
		if (a.caps == null) a.caps = d.caps;
		if (a.newAccount == null) a.newAccount = d.newAccount;
		for (Rule r : List.of(a.flood, a.spread, a.invites, a.links, a.mentions, a.words, a.caps, a.newAccount)) if (r.list == null) r.list = new ArrayList<>();
		for (Honeypot h : s.honeypots) if (h.ignoredRoleIds == null) h.ignoredRoleIds = new ArrayList<>();
		return s;
	}

	Settings settings() {
		return settings;
	}

	/** Channels auto-mod skips: open support tickets. */
	void skipChannels(java.util.function.Predicate<String> ticket) {
		this.ticketChannel = ticket;
	}

	boolean ready() {
		return db != null && db.ready();
	}

	private static final Set<String> ACTIONS = Set.of("delete", "warn", "timeout", "kick", "ban");

	String save(Settings next) throws IOException {
		next = fill(next);
		next.modRoleIds = Support.cleanIds(next.modRoleIds);
		if (next.logRetentionDays < 1 || next.logRetentionDays > 3650) return "Keep logs: 1 to 3650 days.";
		Automod a = next.automod;
		a.ignoredRoleIds = Support.cleanIds(a.ignoredRoleIds);
		a.ignoredChannelIds = Support.cleanIds(a.ignoredChannelIds);
		for (Map.Entry<String, Rule> e : Map.of("Flood", a.flood, "Same message in several channels", a.spread, "Invites", a.invites, "Links", a.links,
				"Mass mentions", a.mentions, "Blocked words", a.words, "Capitals", a.caps).entrySet()) {
			Rule r = e.getValue();
			if (!ACTIONS.contains(r.action)) return e.getKey() + ": unknown action " + r.action + ".";
			if (r.minutes < 1 || r.minutes > 40320) return e.getKey() + ": timeouts are 1 minute to 28 days.";
			r.list = r.list.stream().map(String::strip).filter(x -> !x.isEmpty()).distinct().toList();
		}
		if (!Set.of("log", "timeout", "kick", "ban").contains(a.newAccount.action)) return "New accounts: unknown action " + a.newAccount.action + ".";
		if (a.flood.on && (a.flood.count < 2 || a.flood.seconds < 1 || a.flood.seconds > 120)) return "Flood: at least 2 messages, within 1 to 120 seconds.";
		if (a.spread.on && (a.spread.count < 2 || a.spread.seconds < 5 || a.spread.seconds > 3600)) return "Same message: at least 2 channels, within 5 seconds to an hour.";
		if (a.mentions.on && a.mentions.count < 2) return "Mass mentions: at least 2.";
		if (a.caps.on && (a.caps.percent < 30 || a.caps.percent > 100 || a.caps.count < 5)) return "Capitals: 30–100 %, in messages of at least 5 letters.";
		for (String w : a.words.list) {
			String bad = SafeRegex.problem(w);
			if (bad != null) return "Blocked words: \"" + w + "\" doesn't work as a pattern: " + bad;
		}
		Set<String> seen = new HashSet<>();
		for (Honeypot h : next.honeypots) {
			if (h.channelId == null || !h.channelId.matches("\\d{5,25}")) return "Every honeypot needs a channel.";
			if (!seen.add(h.channelId)) return "A channel is a honeypot twice.";
			if (!Set.of("softban", "ban", "kick", "timeout", "delete").contains(h.action)) return "Honeypot: unknown action " + h.action + ".";
			if (h.deleteDays < 0 || h.deleteDays > 7) return "Honeypot: delete 0 to 7 days of messages.";
			if (h.minutes < 1 || h.minutes > 40320) return "Honeypot: timeouts are 1 minute to 28 days.";
			h.ignoredRoleIds = Support.cleanIds(h.ignoredRoleIds);
			if (h.warningMessageId == null) h.warningMessageId = "";
			for (Honeypot old : settings.honeypots) if (old.channelId.equals(h.channelId) && h.warningMessageId.isBlank()) h.warningMessageId = old.warningMessageId;
		}
		for (Escalation e : next.escalation) {
			if (e.warnings < 1 || e.warnings > 50) return "Escalation: 1 to 50 warnings.";
			if (e.days < 1 || e.days > 3650) return "Escalation: within 1 to 3650 days.";
			if (!Set.of("timeout", "kick", "ban").contains(e.action)) return "Escalation: unknown action " + e.action + ".";
			if (e.minutes < 1 || e.minutes > 40320) return "Escalation: timeouts are 1 minute to 28 days.";
		}
		AtomicFiles.writeString(settingsFile, Json.GSON.toJson(next));
		settings = next;
		discord.refreshCommands();
		return null;
	}

	List<String> problems() {
		List<String> out = new ArrayList<>();
		if (db == null) return List.of("Moderation needs the database (DB_URL).");
		if (!db.ready()) out.add("The database isn't reachable right now.");
		Guild g = discord.guild();
		if (g == null) {
			out.add("The Discord bot isn't connected to your server: set it up on the Discord page (bridge on, token, server ID).");
			return out;
		}
		if (!discord.membersIntent()) out.add("Switch on \"Server Members Intent\" for the bot in the Discord developer portal (Bot page), then restart the panel: without it joins, leaves and new-account checks aren't seen.");
		Member self = g.getSelfMember();
		for (Permission p : List.of(Permission.KICK_MEMBERS, Permission.BAN_MEMBERS, Permission.MODERATE_MEMBERS, Permission.MESSAGE_MANAGE,
				Permission.MANAGE_CHANNEL, Permission.MANAGE_ROLES, Permission.VIEW_AUDIT_LOGS, Permission.MESSAGE_HISTORY)) {
			if (!self.hasPermission(p)) out.add("The bot is missing the server permission " + p.getName() + ".");
		}
		Settings s = settings;
		for (String id : List.of(s.casesChannelId, s.messagesChannelId, s.membersChannelId)) {
			if (id != null && !id.isBlank() && g.getTextChannelById(id) == null) out.add("A log channel (" + id + ") isn't a text channel the bot can see.");
		}
		for (Honeypot h : s.honeypots) if (g.getTextChannelById(h.channelId) == null) out.add("The honeypot channel " + h.channelId + " doesn't exist any more.");
		return out;
	}

	// ── Exemptions ─────────────────────────────────────────────────────────

	private boolean mod(Member m) {
		if (m == null) return false;
		if (m.getUser().isBot() || m.hasPermission(Permission.ADMINISTRATOR) || m.hasPermission(Permission.MANAGE_SERVER)
				|| m.hasPermission(Permission.MODERATE_MEMBERS) || m.hasPermission(Permission.BAN_MEMBERS) || m.hasPermission(Permission.KICK_MEMBERS)) return true;
		for (Role r : m.getRoles()) if (settings.modRoleIds.contains(r.getId())) return true;
		return false;
	}

	private static boolean hasAny(Member m, List<String> roleIds) {
		if (m == null || roleIds.isEmpty()) return false;
		for (Role r : m.getRoles()) if (roleIds.contains(r.getId())) return true;
		return false;
	}

	// ── Actions and cases ──────────────────────────────────────────────────

	record Act(String type, String userId, String reason, long durationS, int deleteDays, String moderatorId, String moderatorName, String panelUser,
			String source, String rule, String excerpt) {
	}

	/** Carries out a mod action and notes it as a case. Returns the case id, or throws with what went wrong. */
	int act(Act a) throws Exception {
		Guild g = discord.guild();
		if (g == null) throw new IllegalStateException("The Discord bot isn't connected.");
		if (!a.userId().matches("\\d{5,25}")) throw new IllegalArgumentException("That's not a Discord user ID.");
		Member self = g.getSelfMember();
		Member target = null;
		try {
			target = g.retrieveMemberById(a.userId()).complete();
		} catch (RuntimeException e) {
			// Not on the server (ban and unban still work).
		}
		User user = target != null ? target.getUser() : null;
		if (user == null) {
			try {
				user = g.getJDA().retrieveUserById(a.userId()).complete();
			} catch (RuntimeException e) {
				throw new IllegalArgumentException("There's no Discord user with the ID " + a.userId() + ".");
			}
		}
		String name = target != null ? target.getEffectiveName() + " (@" + user.getName() + ")" : "@" + user.getName();
		boolean needsMember = Set.of("warn", "timeout", "untimeout", "kick").contains(a.type());
		if (needsMember && target == null) throw new IllegalArgumentException(name + " isn't on the server.");
		if (target != null && !"unban".equals(a.type())) {
			if (target.isOwner()) throw new IllegalArgumentException("The server owner can't be moderated.");
			if (!self.canInteract(target) && !"warn".equals(a.type())) throw new IllegalArgumentException("The bot's role is below " + name + "'s; move the bot's role up in the server settings.");
			if (a.moderatorId() != null) {
				Member moderator = g.getMemberById(a.moderatorId());
				if (moderator == null) {
					try {
						moderator = g.retrieveMemberById(a.moderatorId()).complete();
					} catch (RuntimeException e) {
						moderator = null;
					}
				}
				if (moderator != null && !moderator.isOwner() && !moderator.canInteract(target)) throw new IllegalArgumentException("Your role is below " + name + "'s.");
			}
		}
		String reason = a.reason() == null || a.reason().isBlank() ? "No reason given" : a.reason().strip();
		String auditReason = Support.cut((a.panelUser() != null ? a.panelUser() + " (panel): " : a.moderatorName() != null ? a.moderatorName() + ": " : "") + reason, 500);
		long duration = Math.max(0, a.durationS());
		// The DM goes first: after a kick or ban the bot can't reach them.
		dm(user, a.type(), reason, duration);
		switch (a.type()) {
			case "warn" -> { }
			case "timeout" -> {
				if (duration <= 0) duration = 600;
				if (duration > 28L * 86400) duration = 28L * 86400;
				g.timeoutFor(user, Duration.ofSeconds(duration)).reason(auditReason).complete();
			}
			case "untimeout" -> g.removeTimeout(user).reason(auditReason).complete();
			case "kick" -> g.kick(user).reason(auditReason).complete();
			case "ban" -> g.ban(user, Math.max(0, Math.min(7, a.deleteDays())), TimeUnit.DAYS).reason(auditReason).complete();
			case "softban" -> {
				g.ban(user, Math.max(1, Math.min(7, a.deleteDays() <= 0 ? 1 : a.deleteDays())), TimeUnit.DAYS).reason(auditReason).complete();
				g.unban(user).reason("Softban: messages removed").complete();
			}
			case "unban" -> g.unban(user).reason(auditReason).complete();
			default -> throw new IllegalArgumentException("Unknown action " + a.type() + ".");
		}
		int caseId = addCase(a.userId(), name, a.type(), reason, duration > 0 && Set.of("timeout", "ban").contains(a.type()) ? duration : 0, a.moderatorId(),
				a.moderatorName() != null ? a.moderatorName() : a.panelUser() != null ? a.panelUser() : "", a.panelUser(), a.source(), a.rule(), a.excerpt());
		if ("unban".equals(a.type()) || "untimeout".equals(a.type())) deactivate(a.userId(), "unban".equals(a.type()) ? "ban" : "timeout");
		postCase(caseId, a.type(), name, a.userId(), reason, duration, a.moderatorName() != null ? a.moderatorName() : a.panelUser() != null ? a.panelUser() + " (panel)" : "?",
				a.source(), a.rule(), a.excerpt());
		if ("warn".equals(a.type())) escalate(a.userId());
		return caseId;
	}

	private void dm(User user, String type, String reason, long duration) {
		Settings s = settings;
		if (!s.dmMembers || user.isBot()) return;
		String template = switch (type) {
			case "warn" -> s.warnDm;
			case "timeout" -> s.timeoutDm;
			case "kick" -> s.kickDm;
			case "ban", "softban" -> s.banDm;
			default -> null;
		};
		if (template == null || template.isBlank()) return;
		Guild g = discord.guild();
		String d = duration > 0 ? human(duration) : "";
		String text = template.replace("{server}", g == null ? "the server" : g.getName()).replace("{reason}", reason)
				.replace("{duration}", "ban".equals(type) ? (duration > 0 ? " for " + d : "") : d);
		try {
			user.openPrivateChannel().flatMap(c -> c.sendMessage(Support.cut(text, 2000))).complete();
		} catch (RuntimeException e) {
			// DMs closed.
		}
	}

	private int addCase(String userId, String userName, String type, String reason, long durationS, String moderatorId, String moderatorName, String panelUser,
			String source, String rule, String excerpt) throws SQLException {
		if (!ready()) return 0;
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("INSERT INTO mod_cases (user_id, user_name, type, reason, duration_s, expires_at, moderator_id, moderator_name, panel_user, source, rule, excerpt) "
				+ "VALUES (?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id")) {
			st.setString(1, userId);
			st.setString(2, userName);
			st.setString(3, type);
			st.setString(4, reason);
			if (durationS > 0) {
				st.setLong(5, durationS);
				st.setTimestamp(6, new Timestamp(System.currentTimeMillis() + durationS * 1000));
			} else {
				st.setNull(5, java.sql.Types.BIGINT);
				st.setNull(6, java.sql.Types.TIMESTAMP);
			}
			st.setString(7, moderatorId);
			st.setString(8, moderatorName == null ? "" : moderatorName);
			st.setString(9, panelUser);
			st.setString(10, source == null ? "manual" : source);
			st.setString(11, rule);
			st.setString(12, excerpt == null ? null : Support.cut(excerpt, 1000));
			try (ResultSet rs = st.executeQuery()) {
				rs.next();
				return rs.getInt(1);
			}
		}
	}

	private void deactivate(String userId, String type) {
		if (!ready()) return;
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE mod_cases SET active = FALSE WHERE user_id = ? AND type = ? AND active")) {
			st.setString(1, userId);
			st.setString(2, type);
			st.executeUpdate();
		} catch (SQLException e) {
			// Stays shown as active.
		}
	}

	private static final Map<String, Integer> COLORS = Map.of("warn", 0xF0B232, "timeout", 0xE67E22, "untimeout", 0x57F287, "kick", 0xED4245, "ban", 0xA12D2F,
			"softban", 0xC0392B, "unban", 0x57F287);

	private void postCase(int caseId, String type, String name, String userId, String reason, long duration, String by, String source, String rule, String excerpt) {
		TextChannel ch = channel(settings.casesChannelId);
		if (ch == null) return;
		EmbedBuilder e = new EmbedBuilder().setTitle(cap(type) + (caseId > 0 ? " · case " + caseId : "")).setColor(COLORS.getOrDefault(type, 0x7983F5))
				.addField("Member", name + "\n<@" + userId + "> `" + userId + "`", true).addField("By", by, true);
		if (duration > 0) e.addField("For", human(duration), true);
		e.addField("Reason", Support.cut(reason, 1024), false);
		if (source != null && !"manual".equals(source)) e.addField("Source", source + (rule == null ? "" : " · " + rule), true);
		if (excerpt != null && !excerpt.isBlank()) e.addField("Message", Support.cut(excerpt, 1024), false);
		e.setTimestamp(OffsetDateTime.now());
		ch.sendMessageEmbeds(e.build()).setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
	}

	private void escalate(String userId) {
		List<Escalation> rules = new ArrayList<>(settings.escalation);
		if (rules.isEmpty() || !ready()) return;
		rules.sort((x, y) -> Integer.compare(y.warnings, x.warnings));
		for (Escalation r : rules) {
			int count;
			try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("SELECT count(*) FROM mod_cases WHERE user_id = ? AND type = 'warn' AND active AND created_at > now() - make_interval(days => ?)")) {
				st.setString(1, userId);
				st.setInt(2, r.days);
				try (ResultSet rs = st.executeQuery()) {
					rs.next();
					count = rs.getInt(1);
				}
			} catch (SQLException e) {
				return;
			}
			if (count == r.warnings) {
				try {
					act(new Act(r.action, userId, count + " warnings within " + r.days + " days", "timeout".equals(r.action) ? r.minutes * 60L : 0, 0, null, "Escalation", null,
							"escalation", count + " warnings", null));
				} catch (Exception e) {
					System.err.println("[panel] Moderation: escalation for " + userId + " failed: " + e.getMessage());
				}
				return;
			}
		}
	}

	private void expireBans() {
		if (!ready() || discord.guild() == null) return;
		List<String[]> due = new ArrayList<>();
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("SELECT id, user_id, user_name FROM mod_cases WHERE type = 'ban' AND active AND expires_at IS NOT NULL AND expires_at < now()");
				ResultSet rs = st.executeQuery()) {
			while (rs.next()) due.add(new String[] { rs.getString(1), rs.getString(2), rs.getString(3) });
		} catch (SQLException e) {
			return;
		}
		for (String[] d : due) {
			try {
				act(new Act("unban", d[1], "Temporary ban (case " + d[0] + ") ran out", 0, 0, null, "Timer", null, "timer", null, null));
			} catch (Exception e) {
				// Already unbanned by hand: just mark it.
				deactivate(d[1], "ban");
			}
		}
		// Timeouts end by themselves in Discord.
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE mod_cases SET active = FALSE WHERE type = 'timeout' AND active AND expires_at < now()")) {
			st.executeUpdate();
		} catch (SQLException e) {
			// Next minute.
		}
	}

	private void cleanLogs() {
		if (!ready()) return;
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("DELETE FROM mod_log WHERE created_at < now() - make_interval(days => ?)")) {
			st.setInt(1, settings.logRetentionDays);
			int n = st.executeUpdate();
			if (n > 0) System.out.println("[panel] Moderation: removed " + n + " log entries older than " + settings.logRetentionDays + " days");
		} catch (SQLException e) {
			// Tomorrow.
		}
	}

	// ── Panel lists ────────────────────────────────────────────────────────

	List<Map<String, Object>> cases(String q, String type, String source, String userId, Long from, Long to, int limit, int offset) throws SQLException {
		List<Map<String, Object>> out = new ArrayList<>();
		if (!ready()) return out;
		StringBuilder sql = new StringBuilder("SELECT * FROM mod_cases WHERE TRUE");
		List<Object> args = new ArrayList<>();
		if (q != null && !q.isBlank()) {
			String like = "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%";
			sql.append(" AND (user_name ILIKE ? OR user_id = ? OR reason ILIKE ? OR moderator_name ILIKE ? OR excerpt ILIKE ? OR CAST(id AS TEXT) = ?)");
			args.add(like);
			args.add(q.strip());
			args.add(like);
			args.add(like);
			args.add(like);
			args.add(q.strip().replaceFirst("^#", ""));
		}
		if (type != null && !type.isBlank()) {
			sql.append(" AND type = ?");
			args.add(type);
		}
		if (source != null && !source.isBlank()) {
			sql.append(" AND source = ?");
			args.add(source);
		}
		if (userId != null && !userId.isBlank()) {
			sql.append(" AND user_id = ?");
			args.add(userId);
		}
		if (from != null) {
			sql.append(" AND created_at >= ?");
			args.add(new Timestamp(from));
		}
		if (to != null) {
			sql.append(" AND created_at < ?");
			args.add(new Timestamp(to));
		}
		sql.append(" ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?");
		args.add(Math.max(1, Math.min(500, limit)));
		args.add(Math.max(0, offset));
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement(sql.toString())) {
			for (int i = 0; i < args.size(); i++) st.setObject(i + 1, args.get(i));
			try (ResultSet rs = st.executeQuery()) {
				while (rs.next()) {
					Map<String, Object> m = new LinkedHashMap<>();
					m.put("id", rs.getInt("id"));
					m.put("userId", rs.getString("user_id"));
					m.put("userName", rs.getString("user_name"));
					m.put("type", rs.getString("type"));
					m.put("reason", rs.getString("reason"));
					long d = rs.getLong("duration_s");
					if (!rs.wasNull()) m.put("duration", d);
					Timestamp exp = rs.getTimestamp("expires_at");
					if (exp != null) m.put("expires", exp.getTime());
					m.put("moderator", rs.getString("moderator_name"));
					m.put("panelUser", rs.getString("panel_user"));
					m.put("source", rs.getString("source"));
					m.put("rule", rs.getString("rule"));
					m.put("excerpt", rs.getString("excerpt"));
					m.put("at", rs.getTimestamp("created_at").getTime());
					m.put("active", rs.getBoolean("active"));
					out.add(m);
				}
			}
		}
		return out;
	}

	String editReason(int caseId, String reason) throws SQLException {
		if (reason == null || reason.isBlank()) return "Give a reason.";
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE mod_cases SET reason = ? WHERE id = ?")) {
			st.setString(1, Support.cut(reason.strip(), 1000));
			st.setInt(2, caseId);
			return st.executeUpdate() == 0 ? "No such case." : null;
		}
	}

	List<Map<String, Object>> logs(String q, String type, String userId, String channelId, Long from, Long to, int limit, int offset) throws SQLException {
		List<Map<String, Object>> out = new ArrayList<>();
		if (!ready()) return out;
		StringBuilder sql = new StringBuilder("SELECT * FROM mod_log WHERE TRUE");
		List<Object> args = new ArrayList<>();
		if (q != null && !q.isBlank()) {
			String like = "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%";
			sql.append(" AND (tsv @@ plainto_tsquery('simple', ?) OR user_name ILIKE ? OR before ILIKE ? OR after ILIKE ? OR actor_name ILIKE ? OR user_id = ?)");
			args.add(q.strip());
			args.add(like);
			args.add(like);
			args.add(like);
			args.add(like);
			args.add(q.strip());
		}
		if (type != null && !type.isBlank()) {
			sql.append(" AND type = ?");
			args.add(type);
		}
		if (userId != null && !userId.isBlank()) {
			sql.append(" AND user_id = ?");
			args.add(userId);
		}
		if (channelId != null && !channelId.isBlank()) {
			sql.append(" AND channel_id = ?");
			args.add(channelId);
		}
		if (from != null) {
			sql.append(" AND created_at >= ?");
			args.add(new Timestamp(from));
		}
		if (to != null) {
			sql.append(" AND created_at < ?");
			args.add(new Timestamp(to));
		}
		sql.append(" ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?");
		args.add(Math.max(1, Math.min(500, limit)));
		args.add(Math.max(0, offset));
		Guild g = discord.guild();
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement(sql.toString())) {
			for (int i = 0; i < args.size(); i++) st.setObject(i + 1, args.get(i));
			try (ResultSet rs = st.executeQuery()) {
				while (rs.next()) {
					Map<String, Object> m = new LinkedHashMap<>();
					m.put("id", rs.getLong("id"));
					m.put("type", rs.getString("type"));
					String ch = rs.getString("channel_id");
					m.put("channelId", ch);
					if (ch != null && g != null && g.getGuildChannelById(ch) != null) m.put("channel", g.getGuildChannelById(ch).getName());
					m.put("userId", rs.getString("user_id"));
					m.put("userName", rs.getString("user_name"));
					m.put("actor", rs.getString("actor_name"));
					m.put("before", rs.getString("before"));
					m.put("after", rs.getString("after"));
					m.put("extra", com.google.gson.JsonParser.parseString(rs.getString("extra")));
					m.put("at", rs.getTimestamp("created_at").getTime());
					out.add(m);
				}
			}
		}
		return out;
	}

	/** Members matching a name (prefix) or an ID, plus people known from cases and logs. */
	List<Map<String, Object>> findMembers(String q) throws SQLException {
		List<Map<String, Object>> out = new ArrayList<>();
		Set<String> seen = new HashSet<>();
		Guild g = discord.guild();
		String query = q == null ? "" : q.strip().replaceFirst("^@", "");
		if (query.isEmpty()) return out;
		if (g != null) {
			if (query.matches("\\d{5,25}")) {
				try {
					Member m = g.retrieveMemberById(query).complete();
					seen.add(m.getId());
					out.add(Map.of("id", m.getId(), "name", m.getEffectiveName(), "user", m.getUser().getName(), "avatar", m.getEffectiveAvatarUrl(), "member", true));
				} catch (RuntimeException e) {
					// Maybe not on the server.
				}
			} else {
				try {
					for (Member m : g.retrieveMembersByPrefix(query, 10).get()) {
						if (seen.add(m.getId())) out.add(Map.of("id", m.getId(), "name", m.getEffectiveName(), "user", m.getUser().getName(), "avatar", m.getEffectiveAvatarUrl(), "member", true));
					}
				} catch (Exception e) {
					// Without the members intent: the database below.
				}
			}
		}
		if (ready()) {
			try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("SELECT DISTINCT ON (user_id) user_id, user_name FROM ("
					+ "SELECT user_id, user_name, created_at FROM mod_cases WHERE user_name ILIKE ? OR user_id = ? UNION ALL "
					+ "SELECT user_id, user_name, created_at FROM mod_log WHERE user_id IS NOT NULL AND (user_name ILIKE ? OR user_id = ?)) x ORDER BY user_id, created_at DESC LIMIT 20")) {
				String like = "%" + query.replace("%", "\\%").replace("_", "\\_") + "%";
				st.setString(1, like);
				st.setString(2, query);
				st.setString(3, like);
				st.setString(4, query);
				try (ResultSet rs = st.executeQuery()) {
					while (rs.next()) if (seen.add(rs.getString(1))) out.add(Map.of("id", rs.getString(1), "name", rs.getString(2), "user", "", "avatar", "", "member", false));
				}
			}
		}
		return out;
	}

	/** Everything about one Discord user for the member card. */
	Map<String, Object> member(String id) throws SQLException {
		Map<String, Object> out = new LinkedHashMap<>();
		Guild g = discord.guild();
		out.put("id", id);
		if (g != null) {
			Member m = null;
			try {
				m = g.retrieveMemberById(id).complete();
			} catch (RuntimeException e) {
				// Not a member.
			}
			User u = m != null ? m.getUser() : null;
			if (u == null) {
				try {
					u = g.getJDA().retrieveUserById(id).complete();
				} catch (RuntimeException e) {
					// Unknown.
				}
			}
			if (u != null) {
				out.put("user", u.getName());
				out.put("avatar", u.getEffectiveAvatarUrl());
				out.put("created", u.getTimeCreated().toInstant().toEpochMilli());
				out.put("bot", u.isBot());
			}
			out.put("member", m != null);
			if (m != null) {
				out.put("name", m.getEffectiveName());
				out.put("joined", m.getTimeJoined().toInstant().toEpochMilli());
				out.put("roles", m.getRoles().stream().map(r -> Map.of("name", r.getName(), "color", r.getColors().getPrimary() == null ? "" : String.format("#%06x", r.getColors().getPrimaryRaw() & 0xFFFFFF))).toList());
				if (m.isTimedOut() && m.getTimeOutEnd() != null) out.put("timeoutUntil", m.getTimeOutEnd().toInstant().toEpochMilli());
				out.put("canAct", g.getSelfMember().canInteract(m) && !m.isOwner());
			} else {
				try {
					Guild.Ban ban = g.retrieveBan(UserSnowflake.fromId(id)).complete();
					out.put("banned", true);
					out.put("banReason", ban.getReason());
				} catch (RuntimeException e) {
					out.put("banned", false);
				}
			}
		}
		discord.links().stream().filter(l -> id.equals(l.discordId())).findFirst().ifPresent(l -> out.put("player", Map.of("name", l.name(), "uuid", l.uuid())));
		out.put("cases", cases(null, null, null, id, null, null, 100, 0));
		return out;
	}

	/** Bans the linked Minecraft player too. Returns what happened, for the panel. */
	String banInGame(String discordId, String reason) {
		Discord.Link link = discord.links().stream().filter(l -> discordId.equals(l.discordId())).findFirst().orElse(null);
		if (link == null) return "No Minecraft account is linked to this Discord account, so nothing was banned in game.";
		if (server == null) return "The Minecraft server isn't managed here.";
		String problem = server.command("ban " + link.name() + " " + (reason == null || reason.isBlank() ? "Banned on Discord" : reason.replaceAll("[\\r\\n]+", " ")));
		return problem == null ? "Also banned " + link.name() + " in game." : "Banning " + link.name() + " in game failed: " + problem;
	}

	// ── Honeypots ──────────────────────────────────────────────────────────

	/** Makes a new honeypot channel at the top of the server and posts its warning. */
	String createHoneypot(String name) throws IOException {
		Guild g = discord.guild();
		if (g == null) return "The Discord bot isn't connected.";
		String clean = (name == null || name.isBlank() ? "do-not-post" : name.strip()).toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}_-]+", "-");
		TextChannel ch;
		try {
			ch = g.createTextChannel(clean).setTopic("Spam bot trap: anyone who writes here is removed automatically.").setPosition(0)
					.addRolePermissionOverride(g.getPublicRole().getIdLong(), EnumSet.of(Permission.VIEW_CHANNEL, Permission.MESSAGE_SEND), EnumSet.noneOf(Permission.class))
					.reason("Honeypot channel").complete();
		} catch (RuntimeException e) {
			return "Discord refused to make the channel: " + e.getMessage();
		}
		Settings next = Json.GSON.fromJson(Json.GSON.toJson(settings), Settings.class);
		Honeypot h = new Honeypot();
		h.channelId = ch.getId();
		next.honeypots.add(h);
		String problem = save(next);
		if (problem != null) return problem;
		return postWarning(ch.getId());
	}

	/** Posts (or updates) and pins a honeypot's warning. */
	String postWarning(String channelId) throws IOException {
		Guild g = discord.guild();
		if (g == null) return "The Discord bot isn't connected.";
		Honeypot h = settings.honeypots.stream().filter(x -> x.channelId.equals(channelId)).findFirst().orElse(null);
		if (h == null) return "Save the honeypot first.";
		TextChannel ch = g.getTextChannelById(channelId);
		if (ch == null) return "The channel doesn't exist any more.";
		if (h.warning == null || h.warning.isBlank()) return "The warning is empty.";
		Message msg = null;
		if (!h.warningMessageId.isBlank()) {
			try {
				msg = ch.editMessageById(h.warningMessageId, h.warning).complete();
			} catch (RuntimeException e) {
				msg = null;
			}
		}
		if (msg == null) {
			try {
				msg = ch.sendMessage(h.warning).setAllowedMentions(List.of()).complete();
				msg.pin().queue(ok -> { }, err -> { });
			} catch (RuntimeException e) {
				return "Discord refused the message: " + e.getMessage();
			}
		}
		h.warningMessageId = msg.getId();
		AtomicFiles.writeString(settingsFile, Json.GSON.toJson(settings));
		return null;
	}

	private boolean honeypot(MessageReceivedEvent e) {
		Honeypot h = null;
		for (Honeypot x : settings.honeypots) if (x.channelId.equals(e.getChannel().getId())) h = x;
		if (h == null) return false;
		Member m = e.getMember();
		if (e.getAuthor().isBot() || e.isWebhookMessage() || mod(m) || hasAny(m, h.ignoredRoleIds) || m == null) return true;
		Honeypot hp = h;
		String excerpt = excerpt(e.getMessage());
		Thread.ofVirtual().start(() -> {
			e.getMessage().delete().queue(ok -> { }, err -> { });
			String type = "delete".equals(hp.action) ? null : hp.action;
			try {
				if (type == null) {
					logEntry("honeypot", e.getChannel().getId(), m.getId(), m.getEffectiveName(), null, null, excerpt, null, Map.of("action", "delete"));
					postAutomodLine("🍯 Honeypot", m, e.getChannel().getId(), "message deleted", excerpt);
				} else {
					act(new Act(type, m.getId(), "Wrote in the honeypot channel #" + e.getChannel().getName(), "timeout".equals(type) ? hp.minutes * 60L : 0, hp.deleteDays, null,
							"Honeypot", null, "honeypot", "#" + e.getChannel().getName(), excerpt));
				}
			} catch (Exception ex) {
				System.err.println("[panel] Moderation: honeypot action on " + m.getUser().getName() + " failed: " + ex.getMessage());
			}
		});
		return true;
	}

	// ── Auto-moderation ────────────────────────────────────────────────────

	private void automod(MessageReceivedEvent e) {
		Member m = e.getMember();
		if (m == null || e.getAuthor().isBot() || e.isWebhookMessage() || mod(m)) return;
		Automod a = settings.automod;
		if (a.ignoredChannelIds.contains(e.getChannel().getId()) || ticketChannel.test(e.getChannel().getId()) || hasAny(m, a.ignoredRoleIds)) return;
		Message msg = e.getMessage();
		String text = msg.getContentRaw();
		long now = System.currentTimeMillis();
		Deque<Recent> mine = recent.computeIfAbsent(m.getId(), k -> new ArrayDeque<>());
		List<String> spreadIds = new ArrayList<>();
		int inWindow;
		Set<String> channels = new HashSet<>();
		synchronized (mine) {
			mine.addLast(new Recent(msg.getId(), e.getChannel().getId(), normal(text), now));
			while (!mine.isEmpty() && (mine.peekFirst().at() < now - 3600_000L || mine.size() > 60)) mine.pollFirst();
			inWindow = 0;
			for (Recent r : mine) if (r.at() >= now - a.flood.seconds * 1000L) inWindow++;
			String norm = normal(text);
			if (norm.length() >= 3) {
				for (Recent r : mine) {
					if (r.at() >= now - a.spread.seconds * 1000L && r.text().equals(norm)) {
						channels.add(r.channelId());
						spreadIds.add(r.channelId() + ":" + r.messageId());
					}
				}
			}
		}
		if (a.flood.on && inWindow >= a.flood.count) {
			hit(a.flood, "flood", inWindow + " messages within " + a.flood.seconds + " s", m, msg, List.of());
			return;
		}
		if (a.spread.on && channels.size() >= a.spread.count) {
			hit(a.spread, "same message", "the same message in " + channels.size() + " channels", m, msg, spreadIds);
			return;
		}
		if (a.mentions.on) {
			int mentions = msg.getMentions().getUsers().size() + msg.getMentions().getRoles().size() + (msg.getMentions().mentionsEveryone() ? 5 : 0);
			if (mentions >= a.mentions.count) {
				hit(a.mentions, "mass mentions", mentions + " mentions", m, msg, List.of());
				return;
			}
		}
		if (a.words.on) {
			for (String w : a.words.list) {
				if (SafeRegex.find(w, text)) {
					hit(a.words, "blocked words", "matched \"" + w + "\"", m, msg, List.of());
					return;
				}
			}
		}
		if (a.caps.on) {
			int letters = 0;
			int upper = 0;
			for (int i = 0; i < text.length(); i++) {
				char c = text.charAt(i);
				if (Character.isLetter(c)) {
					letters++;
					if (Character.isUpperCase(c)) upper++;
				}
			}
			if (letters >= a.caps.count && upper * 100 >= a.caps.percent * letters) {
				hit(a.caps, "capitals", upper * 100 / letters + " % capitals", m, msg, List.of());
				return;
			}
		}
		if (a.links.on) {
			Matcher u = URL.matcher(text);
			while (u.find()) {
				String host = u.group(1).toLowerCase(Locale.ROOT).replaceAll(":\\d+$", "").replaceFirst("^www\\.", "");
				if (host.equals("discord.gg") || host.equals("dsc.gg")) continue; // invites have their own rule
				boolean allowed = a.links.list.stream().map(x -> x.toLowerCase(Locale.ROOT).replaceFirst("^www\\.", "")).anyMatch(d -> host.equals(d) || host.endsWith("." + d));
				if (!allowed) {
					hit(a.links, "links", "link to " + host, m, msg, List.of());
					return;
				}
			}
		}
		if (a.invites.on) {
			Matcher inv = INVITE.matcher(text);
			List<String> codes = new ArrayList<>();
			while (inv.find()) if (!a.invites.list.contains(inv.group(1))) codes.add(inv.group(1));
			if (!codes.isEmpty()) checkInvites(codes, a.invites, m, msg);
		}
	}

	/** Invites to our own server are fine; others (or ones Discord doesn't know) count. */
	private void checkInvites(List<String> codes, Rule rule, Member m, Message msg) {
		Guild g = m.getGuild();
		Thread.ofVirtual().start(() -> {
			for (String code : codes) {
				String guildId = inviteGuilds.get(code);
				if (guildId == null) {
					try {
						Invite invite = Invite.resolve(g.getJDA(), code).complete();
						guildId = invite.getGuild() == null ? "" : invite.getGuild().getId();
					} catch (RuntimeException e) {
						guildId = "";
					}
					if (inviteGuilds.size() > 2000) inviteGuilds.clear();
					inviteGuilds.put(code, guildId);
				}
				if (!guildId.equals(g.getId())) {
					hit(rule, "invites", "invite " + code, m, msg, List.of());
					return;
				}
			}
		});
	}

	private void hit(Rule rule, String name, String detail, Member m, Message msg, List<String> alsoDelete) {
		String key = m.getId() + ":" + name;
		Long last = ruleCooldown.get(key);
		boolean cooling = last != null && System.currentTimeMillis() - last < 10_000;
		String excerpt = excerpt(msg);
		String channelId = msg.getChannel().getId();
		Guild g = m.getGuild();
		msg.delete().queue(ok -> { }, err -> { });
		for (String both : alsoDelete) {
			String[] p = both.split(":", 2);
			if (p[1].equals(msg.getId())) continue;
			GuildMessageChannel ch = g.getChannelById(GuildMessageChannel.class, p[0]);
			if (ch != null) ch.deleteMessageById(p[1]).queue(ok -> { }, err -> { });
		}
		if (cooling) return;
		ruleCooldown.put(key, System.currentTimeMillis());
		Thread.ofVirtual().start(() -> {
			logEntry("automod", channelId, m.getId(), m.getEffectiveName(), null, null, excerpt, null, Map.of("rule", name, "detail", detail, "action", rule.action));
			if ("delete".equals(rule.action)) {
				postAutomodLine("🤖 Auto-mod: " + name, m, channelId, detail + " · message deleted", excerpt);
				return;
			}
			try {
				act(new Act(rule.action, m.getId(), "Auto-mod: " + name + " (" + detail + ")", "timeout".equals(rule.action) ? rule.minutes * 60L : 0, "ban".equals(rule.action) ? 1 : 0,
						null, "Auto-mod", null, "automod", name, excerpt));
			} catch (Exception ex) {
				System.err.println("[panel] Moderation: auto-mod " + name + " on " + m.getUser().getName() + " failed: " + ex.getMessage());
			}
		});
	}

	private void postAutomodLine(String title, Member m, String channelId, String detail, String excerpt) {
		TextChannel ch = channel(settings.casesChannelId);
		if (ch == null) return;
		EmbedBuilder e = new EmbedBuilder().setTitle(title).setColor(0x95A5A6).setDescription(m.getAsMention() + " in <#" + channelId + ">: " + detail);
		if (excerpt != null && !excerpt.isBlank()) e.addField("Message", Support.cut(excerpt, 1024), false);
		e.setTimestamp(OffsetDateTime.now());
		ch.sendMessageEmbeds(e.build()).setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
	}

	private static String normal(String text) {
		return text == null ? "" : text.toLowerCase(Locale.ROOT).replaceAll("\\s+", " ").strip();
	}

	private static String excerpt(Message m) {
		String text = m.getContentRaw();
		if (!m.getAttachments().isEmpty()) text += (text.isEmpty() ? "" : "\n") + "📎 " + String.join(", ", m.getAttachments().stream().map(Message.Attachment::getFileName).toList());
		return Support.cut(text, 1000);
	}

	private void newMember(GuildMemberJoinEvent e) {
		Member m = e.getMember();
		long ageDays = Duration.between(m.getUser().getTimeCreated(), OffsetDateTime.now()).toDays();
		logEntry("join", null, m.getId(), m.getUser().getName(), null, null, null, null, Map.of("accountAgeDays", ageDays));
		TextChannel ch = channel(settings.membersChannelId);
		if (ch != null) ch.sendMessageEmbeds(new EmbedBuilder().setColor(0x57F287).setAuthor(m.getUser().getName() + " joined", null, m.getEffectiveAvatarUrl())
				.setDescription(m.getAsMention() + " · account " + (ageDays < 1 ? "made today" : ageDays + " day" + (ageDays == 1 ? "" : "s") + " old") + " · `" + m.getId() + "`")
				.setTimestamp(OffsetDateTime.now()).build()).setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
		Rule r = settings.automod.newAccount;
		if (!settings.enabled || !r.on || m.getUser().isBot() || ageDays >= r.count) return;
		Thread.ofVirtual().start(() -> {
			String reason = "Account younger than " + r.count + " day" + (r.count == 1 ? "" : "s");
			try {
				if ("log".equals(r.action)) postAutomodLine("🆕 New account", m, "0", reason + " (" + ageDays + " days)", null);
				else act(new Act(r.action, m.getId(), reason, "timeout".equals(r.action) ? r.minutes * 60L : 0, 0, null, "Auto-mod", null, "automod", "new account", null));
			} catch (Exception ex) {
				System.err.println("[panel] Moderation: new-account check on " + m.getUser().getName() + " failed: " + ex.getMessage());
			}
		});
	}

	// ── Server logs ────────────────────────────────────────────────────────

	private TextChannel channel(String id) {
		Guild g = discord.guild();
		return g == null || id == null || id.isBlank() ? null : g.getTextChannelById(id);
	}

	private void logEntry(String type, String channelId, String userId, String userName, String actorId, String actorName, String before, String after, Map<String, ?> extra) {
		if (!ready()) return;
		Thread.ofVirtual().start(() -> {
			try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("INSERT INTO mod_log (type, channel_id, user_id, user_name, actor_id, actor_name, before, after, extra) VALUES (?,?,?,?,?,?,?,?,?::jsonb)")) {
				st.setString(1, type);
				st.setString(2, channelId);
				st.setString(3, userId);
				st.setString(4, userName == null ? "" : userName);
				st.setString(5, actorId);
				st.setString(6, actorName);
				st.setString(7, before);
				st.setString(8, after);
				st.setString(9, Json.GSON.toJson(extra == null ? Map.of() : extra));
				st.executeUpdate();
			} catch (SQLException e) {
				// A missing log line isn't worth more.
			}
		});
	}

	private void remember(Message m) {
		String atts = m.getAttachments().isEmpty() ? null : String.join(", ", m.getAttachments().stream().map(Message.Attachment::getFileName).toList());
		cache.put(m.getId(), new Cached(m.getId(), m.getChannel().getId(), m.getAuthor().getId(), m.getMember() != null ? m.getMember().getEffectiveName() : m.getAuthor().getName(),
				m.getContentRaw(), atts, System.currentTimeMillis()));
	}

	private void deletedMessage(MessageDeleteEvent e) {
		Cached c = cache.remove(e.getMessageId());
		if (c == null) return; // not seen (older than the cache, or a bot's)
		String text = c.content() + (c.attachments() == null ? "" : "\n📎 " + c.attachments());
		logEntry("message_delete", c.channelId(), c.authorId(), c.authorName(), null, null, text, null, Map.of());
		TextChannel ch = channel(settings.messagesChannelId);
		if (ch != null && !ch.getId().equals(c.channelId())) ch.sendMessageEmbeds(new EmbedBuilder().setColor(0xED4245).setTitle("Message deleted")
				.setDescription("<@" + c.authorId() + "> in <#" + c.channelId() + ">\n" + Support.cut(text, 3800)).setTimestamp(OffsetDateTime.now()).build())
				.setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
	}

	private void bulkDeleted(MessageBulkDeleteEvent e) {
		List<String> lines = new ArrayList<>();
		for (String id : e.getMessageIds()) {
			Cached c = cache.remove(id);
			if (c != null) lines.add(c.authorName() + ": " + c.content());
		}
		logEntry("purge", e.getChannel().getId(), null, "", null, null, String.join("\n", lines), null, Map.of("count", e.getMessageIds().size()));
		TextChannel ch = channel(settings.messagesChannelId);
		if (ch != null) ch.sendMessageEmbeds(new EmbedBuilder().setColor(0xED4245).setTitle(e.getMessageIds().size() + " messages deleted at once")
				.setDescription("in <#" + e.getChannel().getId() + ">" + (lines.isEmpty() ? "" : "\n" + Support.cut(String.join("\n", lines), 3800))).setTimestamp(OffsetDateTime.now()).build())
				.setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
	}

	private void editedMessage(MessageUpdateEvent e) {
		Message m = e.getMessage();
		if (m.getAuthor().isBot()) return;
		Cached before = cache.get(m.getId());
		remember(m);
		if (before == null || before.content().equals(m.getContentRaw())) return;
		logEntry("message_edit", m.getChannel().getId(), m.getAuthor().getId(), before.authorName(), null, null, before.content(), m.getContentRaw(), Map.of("messageId", m.getId()));
		TextChannel ch = channel(settings.messagesChannelId);
		if (ch != null && !ch.getId().equals(m.getChannel().getId())) ch.sendMessageEmbeds(new EmbedBuilder().setColor(0xF0B232).setTitle("Message edited")
				.setDescription("<@" + m.getAuthor().getId() + "> in <#" + m.getChannel().getId() + "> · [jump](" + m.getJumpUrl() + ")")
				.addField("Before", Support.cut(before.content().isEmpty() ? "—" : before.content(), 1024), false)
				.addField("After", Support.cut(m.getContentRaw().isEmpty() ? "—" : m.getContentRaw(), 1024), false).setTimestamp(OffsetDateTime.now()).build())
				.setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
	}

	private void left(GuildMemberRemoveEvent e) {
		User u = e.getUser();
		logEntry("leave", null, u.getId(), u.getName(), null, null, null, null, Map.of());
		TextChannel ch = channel(settings.membersChannelId);
		if (ch != null) ch.sendMessageEmbeds(new EmbedBuilder().setColor(0x95A5A6).setAuthor(u.getName() + " left", null, u.getEffectiveAvatarUrl())
				.setDescription("<@" + u.getId() + "> · `" + u.getId() + "`").setTimestamp(OffsetDateTime.now()).build()).setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
	}

	/** Bans, kicks, timeouts, nicknames and roles, with who did it, from Discord's audit log. */
	private void audit(GuildAuditLogEntryCreateEvent e) {
		AuditLogEntry entry = e.getEntry();
		ActionType type = entry.getType();
		if (!EnumSet.of(ActionType.BAN, ActionType.UNBAN, ActionType.KICK, ActionType.MEMBER_UPDATE, ActionType.MEMBER_ROLE_UPDATE).contains(type)) return;
		Guild g = e.getGuild();
		String targetId = entry.getTargetId();
		String actorId = entry.getUserId();
		boolean byBot = actorId.equals(g.getSelfMember().getId());
		Thread.ofVirtual().start(() -> {
			String target = name(g, targetId);
			String actor = name(g, actorId);
			String reason = entry.getReason();
			switch (type) {
				case BAN, UNBAN, KICK -> {
					String t = type == ActionType.BAN ? "ban" : type == ActionType.UNBAN ? "unban" : "kick";
					logEntry(t, null, targetId, target, actorId, actor, reason, null, Map.of());
					if (!byBot) recordOutside(t, targetId, target, actorId, actor, reason, 0);
					if (!byBot) postLine(settings.membersChannelId, 0xA12D2F, cap(t) + ": " + target, "by **" + actor + "**" + (reason == null ? "" : ": " + reason));
				}
				case MEMBER_ROLE_UPDATE -> {
					List<String> added = roleNames(entry.getChangeByKey(AuditLogKey.MEMBER_ROLES_ADD));
					List<String> removed = roleNames(entry.getChangeByKey(AuditLogKey.MEMBER_ROLES_REMOVE));
					if (added.isEmpty() && removed.isEmpty()) return;
					String text = (added.isEmpty() ? "" : "+ " + String.join(", ", added)) + (removed.isEmpty() ? "" : (added.isEmpty() ? "" : "  ") + "− " + String.join(", ", removed));
					logEntry("roles", null, targetId, target, actorId, actor, null, text, Map.of());
					postLine(settings.membersChannelId, 0x7983F5, "Roles of " + target, text + "\nby **" + actor + "**");
				}
				case MEMBER_UPDATE -> {
					AuditLogChange nick = entry.getChangeByKey(AuditLogKey.MEMBER_NICK);
					if (nick != null) {
						String before = nick.getOldValue() == null ? null : String.valueOf((Object) nick.getOldValue());
						String after = nick.getNewValue() == null ? null : String.valueOf((Object) nick.getNewValue());
						logEntry("nick", null, targetId, target, actorId, actor, before, after, Map.of());
						postLine(settings.membersChannelId, 0x7983F5, "Nickname of " + target, (before == null ? "—" : before) + " → " + (after == null ? "—" : after)
								+ (actorId.equals(targetId) ? "" : "\nby **" + actor + "**"));
					}
					AuditLogChange timeout = entry.getChangeByKey(AuditLogKey.MEMBER_TIME_OUT);
					if (timeout != null) {
						Object until = timeout.getNewValue();
						String t = until == null ? "untimeout" : "timeout";
						logEntry(t, null, targetId, target, actorId, actor, reason, until == null ? null : String.valueOf(until), Map.of());
						if (!byBot) {
							long seconds = 0;
							try {
								if (until != null) seconds = Math.max(0, Duration.between(OffsetDateTime.now(), OffsetDateTime.parse(String.valueOf(until))).getSeconds());
							} catch (RuntimeException ex) {
								// Unknown length.
							}
							recordOutside(t, targetId, target, actorId, actor, reason, seconds);
							postLine(settings.membersChannelId, 0xE67E22, cap(t) + ": " + target, "by **" + actor + "**" + (seconds > 0 ? " for " + human(seconds) : "") + (reason == null ? "" : ": " + reason));
						}
					}
				}
				default -> { }
			}
		});
	}

	/** Actions done in Discord itself (not by this bot) still become cases, so the history is complete. */
	private void recordOutside(String type, String userId, String name, String actorId, String actor, String reason, long seconds) {
		try {
			addCase(userId, name, type, reason == null ? "No reason given" : reason, seconds, actorId, actor, null, "discord", null, null);
			if ("unban".equals(type)) deactivate(userId, "ban");
			if ("untimeout".equals(type)) deactivate(userId, "timeout");
		} catch (SQLException e) {
			// Only the log then.
		}
	}

	private static List<String> roleNames(AuditLogChange change) {
		List<String> out = new ArrayList<>();
		if (change == null || !(change.getNewValue() instanceof List<?> list)) return out;
		for (Object o : list) {
			if (o instanceof Map<?, ?> map && map.get("name") != null) out.add(String.valueOf(map.get("name")));
		}
		return out;
	}

	private static String name(Guild g, String id) {
		Member m = g.getMemberById(id);
		if (m != null) return m.getUser().getName();
		try {
			return g.getJDA().retrieveUserById(id).complete().getName();
		} catch (RuntimeException e) {
			return id;
		}
	}

	private void postLine(String channelId, int color, String title, String text) {
		TextChannel ch = channel(channelId);
		if (ch != null) ch.sendMessageEmbeds(new EmbedBuilder().setColor(color).setTitle(Support.cut(title, 256)).setDescription(Support.cut(text, 3800))
				.setTimestamp(OffsetDateTime.now()).build()).setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
	}

	// ── Purge, slowmode, lock ──────────────────────────────────────────────

	/** Deletes up to count recent messages (optionally only from one user or containing a text). Returns how many. */
	int purge(GuildMessageChannel ch, int count, String userId, String contains, String by) {
		count = Math.max(1, Math.min(100, count));
		String needle = contains == null || contains.isBlank() ? null : contains.toLowerCase(Locale.ROOT);
		List<Message> pick = new ArrayList<>();
		int scanned = 0;
		for (Message m : ch.getIterableHistory().cache(false)) {
			if (++scanned > 1000 || pick.size() >= count) break;
			if (userId != null && !m.getAuthor().getId().equals(userId)) continue;
			if (needle != null && !m.getContentRaw().toLowerCase(Locale.ROOT).contains(needle)) continue;
			if (m.isPinned()) continue;
			pick.add(m);
		}
		// Older than two weeks can't be bulk deleted; those go one by one, at most 20.
		OffsetDateTime twoWeeks = OffsetDateTime.now().minusDays(14).plusMinutes(5);
		List<Message> bulk = pick.stream().filter(m -> m.getTimeCreated().isAfter(twoWeeks)).toList();
		List<Message> old = pick.stream().filter(m -> !m.getTimeCreated().isAfter(twoWeeks)).limit(20).toList();
		for (var f : ch.purgeMessages(bulk)) f.join();
		for (Message m : old) {
			try {
				m.delete().complete();
			} catch (RuntimeException e) {
				// Gone already.
			}
		}
		int n = bulk.size() + old.size();
		logEntry("purge", ch.getId(), userId, "", null, by, null, null, Map.of("count", n, "by", by));
		postLine(settings.casesChannelId, 0x95A5A6, "Purge in #" + ch.getName(), n + " message" + (n == 1 ? "" : "s") + " deleted by **" + by + "**"
				+ (userId == null ? "" : " (from <@" + userId + ">)") + (needle == null ? "" : " containing \"" + contains + "\""));
		return n;
	}

	// ── Slash commands ─────────────────────────────────────────────────────

	private List<CommandData> commands() {
		if (!settings.enabled) return List.of();
		DefaultMemberPermissions moderate = DefaultMemberPermissions.enabledFor(Permission.MODERATE_MEMBERS);
		DefaultMemberPermissions kick = DefaultMemberPermissions.enabledFor(Permission.KICK_MEMBERS);
		DefaultMemberPermissions ban = DefaultMemberPermissions.enabledFor(Permission.BAN_MEMBERS);
		DefaultMemberPermissions manageMessages = DefaultMemberPermissions.enabledFor(Permission.MESSAGE_MANAGE);
		DefaultMemberPermissions manageChannel = DefaultMemberPermissions.enabledFor(Permission.MANAGE_CHANNEL);
		List<CommandData> out = new ArrayList<>();
		out.add(Commands.slash("warn", "Warn a member").addOption(OptionType.USER, "member", "Who", true).addOption(OptionType.STRING, "reason", "Why (they see it)", true)
				.setDefaultPermissions(moderate).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("timeout", "Time a member out").addOption(OptionType.USER, "member", "Who", true)
				.addOption(OptionType.STRING, "duration", "How long: 10m, 2h, 1d (at most 28d)", true).addOption(OptionType.STRING, "reason", "Why (they see it)", false)
				.setDefaultPermissions(moderate).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("untimeout", "End a member's timeout").addOption(OptionType.USER, "member", "Who", true).addOption(OptionType.STRING, "reason", "Why", false)
				.setDefaultPermissions(moderate).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("kick", "Kick a member").addOption(OptionType.USER, "member", "Who", true).addOption(OptionType.STRING, "reason", "Why (they see it)", false)
				.setDefaultPermissions(kick).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("ban", "Ban someone").addOption(OptionType.USER, "member", "Who", true).addOption(OptionType.STRING, "reason", "Why (they see it)", false)
				.addOption(OptionType.STRING, "duration", "For how long (empty = for good): 1d, 2w", false)
				.addOptions(new net.dv8tion.jda.api.interactions.commands.build.OptionData(OptionType.INTEGER, "delete_days", "Delete their messages of the last days (0–7)", false).setRequiredRange(0, 7))
				.setDefaultPermissions(ban).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("softban", "Ban and unban at once: removes them and their recent messages").addOption(OptionType.USER, "member", "Who", true)
				.addOption(OptionType.STRING, "reason", "Why", false)
				.addOptions(new net.dv8tion.jda.api.interactions.commands.build.OptionData(OptionType.INTEGER, "delete_days", "Days of messages to delete (1–7, default 1)", false).setRequiredRange(1, 7))
				.setDefaultPermissions(ban).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("unban", "Lift a ban").addOption(OptionType.STRING, "user_id", "The user's ID", true).addOption(OptionType.STRING, "reason", "Why", false)
				.setDefaultPermissions(ban).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("cases", "A member's moderation history").addOption(OptionType.USER, "member", "Who", true)
				.setDefaultPermissions(moderate).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("case", "Show a case or change its reason").addOption(OptionType.INTEGER, "id", "Case number", true).addOption(OptionType.STRING, "reason", "New reason", false)
				.setDefaultPermissions(moderate).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("purge", "Delete recent messages in this channel")
				.addOptions(new net.dv8tion.jda.api.interactions.commands.build.OptionData(OptionType.INTEGER, "count", "How many (1–100)", true).setRequiredRange(1, 100))
				.addOption(OptionType.USER, "member", "Only from them", false).addOption(OptionType.STRING, "contains", "Only messages containing this", false)
				.setDefaultPermissions(manageMessages).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("slowmode", "Set this channel's slowmode")
				.addOptions(new net.dv8tion.jda.api.interactions.commands.build.OptionData(OptionType.INTEGER, "seconds", "Seconds between messages (0 = off, at most 21600)", true).setRequiredRange(0, 21600))
				.setDefaultPermissions(manageChannel).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("lock", "Stop everyone from writing in this channel").addOption(OptionType.STRING, "reason", "Why (posted in the channel)", false)
				.setDefaultPermissions(manageChannel).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		out.add(Commands.slash("unlock", "Let everyone write in this channel again")
				.setDefaultPermissions(manageChannel).setContexts(net.dv8tion.jda.api.interactions.InteractionContextType.GUILD));
		return out;
	}

	private static final Set<String> COMMANDS = Set.of("warn", "timeout", "untimeout", "kick", "ban", "softban", "unban", "cases", "case", "purge", "slowmode", "lock", "unlock");

	private void slash(SlashCommandInteractionEvent e) {
		if (!COMMANDS.contains(e.getName())) return;
		Member me = e.getMember();
		if (e.getGuild() == null || me == null) {
			e.reply("This works on the Discord server only.").setEphemeral(true).queue();
			return;
		}
		Permission needed = switch (e.getName()) {
			case "kick" -> Permission.KICK_MEMBERS;
			case "ban", "softban", "unban" -> Permission.BAN_MEMBERS;
			case "purge" -> Permission.MESSAGE_MANAGE;
			case "slowmode", "lock", "unlock" -> Permission.MANAGE_CHANNEL;
			default -> Permission.MODERATE_MEMBERS;
		};
		boolean modRole = hasAny(me, settings.modRoleIds);
		if (!me.hasPermission(needed) && !modRole) {
			e.reply("You need the " + needed.getName() + " permission for that.").setEphemeral(true).queue();
			return;
		}
		boolean ephemeral = !Set.of("lock", "unlock", "slowmode").contains(e.getName());
		e.deferReply(ephemeral).queue();
		InteractionHook hook = e.getHook();
		Thread.ofVirtual().start(() -> {
			String answer;
			try {
				answer = runSlash(e, me);
			} catch (IllegalArgumentException | IllegalStateException ex) {
				answer = "⚠️ " + ex.getMessage();
			} catch (Exception ex) {
				answer = "⚠️ That didn't work: " + ex.getMessage();
			}
			hook.editOriginal(Support.cut(answer, 2000)).setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
		});
	}

	private String runSlash(SlashCommandInteractionEvent e, Member me) throws Exception {
		String reason = e.getOption("reason") == null ? null : e.getOption("reason").getAsString();
		String by = me.getEffectiveName();
		switch (e.getName()) {
			case "warn", "timeout", "untimeout", "kick", "ban", "softban" -> {
				User u = e.getOption("member").getAsUser();
				long seconds = 0;
				OptionMapping d = e.getOption("duration");
				if (d != null) {
					seconds = parseDuration(d.getAsString());
					if (seconds <= 0) return "⚠️ Durations look like 10m, 2h, 1d or 1w.";
				}
				int days = e.getOption("delete_days") == null ? ("softban".equals(e.getName()) ? 1 : 0) : e.getOption("delete_days").getAsInt();
				int id = act(new Act(e.getName(), u.getId(), reason, seconds, days, me.getId(), by, null, "manual", null, null));
				return "✅ " + cap(e.getName()) + ": **" + u.getName() + "**" + (seconds > 0 ? " for " + human(seconds) : "") + (id > 0 ? " (case " + id + ")" : "");
			}
			case "unban" -> {
				String id = e.getOption("user_id").getAsString().replaceAll("[^0-9]", "");
				int c = act(new Act("unban", id, reason, 0, 0, me.getId(), by, null, "manual", null, null));
				return "✅ Unbanned `" + id + "`" + (c > 0 ? " (case " + c + ")" : "");
			}
			case "cases" -> {
				User u = e.getOption("member").getAsUser();
				List<Map<String, Object>> list = cases(null, null, null, u.getId(), null, null, 15, 0);
				if (list.isEmpty()) return u.getName() + " has a clean record.";
				StringBuilder b = new StringBuilder("**" + u.getName() + "**: " + list.size() + (list.size() == 15 ? "+" : "") + " case" + (list.size() == 1 ? "" : "s") + "\n");
				for (Map<String, Object> c : list) b.append("`#").append(c.get("id")).append("` <t:").append((long) c.get("at") / 1000).append(":d> **").append(c.get("type")).append("** · ")
						.append(Support.cut(String.valueOf(c.get("reason")), 120)).append(" — ").append(c.get("moderator")).append('\n');
				return b.toString();
			}
			case "case" -> {
				int id = e.getOption("id").getAsInt();
				if (reason != null) {
					String problem = editReason(id, reason);
					return problem == null ? "✅ Case " + id + " now says: " + reason : "⚠️ " + problem;
				}
				try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("SELECT * FROM mod_cases WHERE id = ?")) {
					st.setInt(1, id);
					try (ResultSet rs = st.executeQuery()) {
						if (!rs.next()) return "⚠️ No case " + id + ".";
						return "**Case " + id + "** · " + rs.getString("type") + " · " + rs.getString("user_name") + " (`" + rs.getString("user_id") + "`)\n<t:"
								+ rs.getTimestamp("created_at").getTime() / 1000 + ":f> by " + rs.getString("moderator_name") + " (" + rs.getString("source") + ")\n" + rs.getString("reason");
					}
				}
			}
			case "purge" -> {
				GuildMessageChannel ch = e.getChannel().asGuildMessageChannel();
				User u = e.getOption("member") == null ? null : e.getOption("member").getAsUser();
				String contains = e.getOption("contains") == null ? null : e.getOption("contains").getAsString();
				int n = purge(ch, e.getOption("count").getAsInt(), u == null ? null : u.getId(), contains, by);
				return "🧹 Deleted " + n + " message" + (n == 1 ? "" : "s") + ".";
			}
			case "slowmode" -> {
				int s = e.getOption("seconds").getAsInt();
				if (!(e.getChannel() instanceof TextChannel tc)) return "⚠️ Only text channels have a slowmode.";
				tc.getManager().setSlowmode(s).reason("Slowmode by " + by).complete();
				logEntry("slowmode", tc.getId(), null, "", me.getId(), by, null, String.valueOf(s), Map.of());
				return s == 0 ? "🐇 Slowmode is off." : "🐢 Slowmode: one message every " + human(s) + ".";
			}
			case "lock", "unlock" -> {
				if (!(e.getChannel() instanceof TextChannel tc)) return "⚠️ Only text channels can be locked.";
				boolean lock = e.getName().equals("lock");
				var override = tc.upsertPermissionOverride(e.getGuild().getPublicRole());
				(lock ? override.deny(Permission.MESSAGE_SEND, Permission.MESSAGE_SEND_IN_THREADS, Permission.CREATE_PUBLIC_THREADS)
						: override.clear(Permission.MESSAGE_SEND, Permission.MESSAGE_SEND_IN_THREADS, Permission.CREATE_PUBLIC_THREADS)).reason((lock ? "Locked by " : "Unlocked by ") + by).complete();
				logEntry(lock ? "lock" : "unlock", tc.getId(), null, "", me.getId(), by, reason, null, Map.of());
				return lock ? "🔒 This channel is locked" + (reason == null ? "." : ": " + reason) : "🔓 This channel is open again.";
			}
			default -> {
				return "?";
			}
		}
	}

	private final class Listener extends ListenerAdapter {
		@Override
		public void onMessageReceived(MessageReceivedEvent e) {
			if (!e.isFromGuild()) return;
			if (!e.getAuthor().isBot()) remember(e.getMessage());
			if (!settings.enabled) return;
			if (honeypot(e)) return;
			automod(e);
		}

		@Override
		public void onMessageUpdate(MessageUpdateEvent e) {
			if (e.isFromGuild() && settings.enabled) editedMessage(e);
		}

		@Override
		public void onMessageDelete(MessageDeleteEvent e) {
			if (e.isFromGuild() && settings.enabled) deletedMessage(e);
		}

		@Override
		public void onMessageBulkDelete(MessageBulkDeleteEvent e) {
			if (settings.enabled) bulkDeleted(e);
		}

		@Override
		public void onGuildMemberJoin(GuildMemberJoinEvent e) {
			if (settings.enabled) newMember(e);
		}

		@Override
		public void onGuildMemberRemove(GuildMemberRemoveEvent e) {
			if (settings.enabled) left(e);
		}

		@Override
		public void onGuildAuditLogEntryCreate(GuildAuditLogEntryCreateEvent e) {
			if (settings.enabled) audit(e);
		}

		@Override
		public void onSlashCommandInteraction(SlashCommandInteractionEvent e) {
			slash(e);
		}
	}

	// ── Helpers ────────────────────────────────────────────────────────────

	/** "10m", "2h30m", "1d", "1w", plain numbers are minutes; 0 when unreadable. */
	static long parseDuration(String s) {
		if (s == null) return 0;
		String t = s.strip().toLowerCase(Locale.ROOT).replace(" ", "");
		if (t.matches("\\d+")) return Long.parseLong(t) * 60;
		Matcher m = Pattern.compile("(\\d+)(w|d|h|m|s)").matcher(t);
		long total = 0;
		int end = 0;
		while (m.find()) {
			if (m.start() != end) return 0;
			end = m.end();
			long n = Long.parseLong(m.group(1));
			total += switch (m.group(2)) {
				case "w" -> n * 604800;
				case "d" -> n * 86400;
				case "h" -> n * 3600;
				case "m" -> n * 60;
				default -> n;
			};
		}
		return end == t.length() ? total : 0;
	}

	static String human(long seconds) {
		if (seconds % 604800 == 0 && seconds >= 604800) return seconds / 604800 + " week" + (seconds == 604800 ? "" : "s");
		if (seconds % 86400 == 0 && seconds >= 86400) return seconds / 86400 + " day" + (seconds == 86400 ? "" : "s");
		if (seconds % 3600 == 0 && seconds >= 3600) return seconds / 3600 + " hour" + (seconds == 3600 ? "" : "s");
		if (seconds % 60 == 0 && seconds >= 60) return seconds / 60 + " minute" + (seconds == 60 ? "" : "s");
		if (seconds >= 3600) return seconds / 3600 + " h " + seconds % 3600 / 60 + " min";
		if (seconds >= 60) return seconds / 60 + " min " + seconds % 60 + " s";
		return seconds + " second" + (seconds == 1 ? "" : "s");
	}

	private static String cap(String s) {
		return s == null || s.isEmpty() ? "" : Character.toUpperCase(s.charAt(0)) + s.substring(1);
	}
}
