package eu.explorerseden.nicecontrolcenter.panel;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.reflect.TypeToken;
import eu.explorerseden.nicecontrolcenter.Json;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Array;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.util.ArrayList;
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
import net.dv8tion.jda.api.EmbedBuilder;
import net.dv8tion.jda.api.Permission;
import net.dv8tion.jda.api.components.actionrow.ActionRow;
import net.dv8tion.jda.api.components.buttons.Button;
import net.dv8tion.jda.api.components.label.Label;
import net.dv8tion.jda.api.components.selections.StringSelectMenu;
import net.dv8tion.jda.api.components.textinput.TextInput;
import net.dv8tion.jda.api.components.textinput.TextInputStyle;
import net.dv8tion.jda.api.entities.Guild;
import net.dv8tion.jda.api.entities.Member;
import net.dv8tion.jda.api.entities.Message;
import net.dv8tion.jda.api.entities.Role;
import net.dv8tion.jda.api.entities.User;
import net.dv8tion.jda.api.entities.Webhook;
import net.dv8tion.jda.api.entities.channel.concrete.Category;
import net.dv8tion.jda.api.entities.channel.concrete.TextChannel;
import net.dv8tion.jda.api.entities.emoji.Emoji;
import net.dv8tion.jda.api.events.interaction.ModalInteractionEvent;
import net.dv8tion.jda.api.events.interaction.command.CommandAutoCompleteInteractionEvent;
import net.dv8tion.jda.api.events.interaction.command.SlashCommandInteractionEvent;
import net.dv8tion.jda.api.events.interaction.component.ButtonInteractionEvent;
import net.dv8tion.jda.api.events.interaction.component.StringSelectInteractionEvent;
import net.dv8tion.jda.api.events.message.MessageDeleteEvent;
import net.dv8tion.jda.api.events.message.MessageReceivedEvent;
import net.dv8tion.jda.api.events.message.MessageUpdateEvent;
import net.dv8tion.jda.api.hooks.ListenerAdapter;
import net.dv8tion.jda.api.interactions.InteractionHook;
import net.dv8tion.jda.api.interactions.commands.Command;
import net.dv8tion.jda.api.interactions.commands.OptionMapping;
import net.dv8tion.jda.api.interactions.commands.OptionType;
import net.dv8tion.jda.api.interactions.commands.build.CommandData;
import net.dv8tion.jda.api.interactions.commands.build.Commands;
import net.dv8tion.jda.api.modals.Modal;
import net.dv8tion.jda.api.utils.FileUpload;
import net.dv8tion.jda.api.utils.messages.MessageCreateBuilder;

/**
 * Discord support tickets and tags, run by the panel's own bot (replaces the discord-tickets bot).
 * Members open a ticket from the ticket message (one button, or a menu with several categories), answer
 * the category's questions, and get a private channel with the staff. Everything said there is kept in the
 * database (attachments on disk), so the panel can show, search and answer tickets, also after they closed.
 * Tags are saved answers: /tag posts one, and auto tags answer messages that match their pattern.
 */
final class Support {
	static final class Settings {
		public boolean enabled = false;
		/** Roles that see and handle every ticket (on top of each category's own). */
		public List<String> staffRoleIds = new ArrayList<>();
		public String panelChannelId = "";
		public String panelMessageId = "";
		public String panelTitle = "Need help?";
		public String panelText = "Pick what your question is about, and a private channel opens where our team answers you.";
		public String panelButton = "Open a ticket";
		public String panelColor = "#7983f5";
		/** Where opened and closed tickets are noted; empty = nowhere. */
		public String logChannelId = "";
		/** Discord category for new ticket channels, for categories that don't name their own; empty = none. */
		public String ticketCategoryId = "";
		/** Ping the staff roles when a ticket opens. */
		public boolean pingStaff = false;
		/** At most this many open tickets per member (0 = no limit). */
		public int maxOpenPerUser = 1;
		/** Close tickets nobody wrote in for this many days (0 = never); a warning comes first. */
		public int autoCloseDays = 0;
		public int autoCloseWarnHours = 24;
		public String autoCloseWarning = "This ticket closes in {hours} hours unless someone writes here.";
		/** The opener gets the conversation as a file when the ticket closes. */
		public boolean transcriptDm = true;
		public String closedDm = "Your ticket #{number} ({category}) on {server} was closed{reason}. The conversation is attached.";
	}

	record Question(String label, String style, boolean required, String placeholder) {
	}

	record CategoryDef(int id, String name, String emoji, String description, String discordCategoryId, List<String> staffRoleIds,
			String channelName, String openingMessage, List<Question> questions, int sort, boolean enabled) {
	}

	record Tag(int id, String name, String content, String regex, boolean auto, List<String> channelIds, int cooldownS, int uses) {
	}

	/** An open ticket's channel, cached so every message in the server isn't a database lookup. */
	private record Open(int ticketId, int number, String openerId, Integer categoryId) {
	}

	private static final String ID = "ncc-t:";
	private static final EnumSet<Permission> MEMBER_ALLOW = EnumSet.of(Permission.VIEW_CHANNEL, Permission.MESSAGE_SEND, Permission.MESSAGE_HISTORY,
			Permission.MESSAGE_ATTACH_FILES, Permission.MESSAGE_EMBED_LINKS);
	private static final long MAX_ATTACHMENT = 25L * 1024 * 1024;

	private final Path settingsFile;
	private final Path attachmentDir;
	private final Db db;
	private final Discord discord;
	private final Audit audit;
	private volatile Settings settings;
	private final Map<String, Open> openChannels = new ConcurrentHashMap<>();
	private volatile List<Tag> tagCache = List.of();
	private final Map<String, Long> tagCooldown = new ConcurrentHashMap<>();
	private volatile String problem;
	private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor(r -> {
		Thread t = new Thread(r, "support");
		t.setDaemon(true);
		return t;
	});

	Support(Path dataDir, Db db, Discord discord, Audit audit) {
		this.settingsFile = dataDir.resolve("support.json");
		this.attachmentDir = dataDir.resolve("support").resolve("attachments");
		this.db = db;
		this.discord = discord;
		this.audit = audit;
		Settings s = null;
		try {
			if (Files.exists(settingsFile)) s = Json.GSON.fromJson(Files.readString(settingsFile), Settings.class);
		} catch (IOException | RuntimeException e) {
			System.err.println("[panel] Support: couldn't read " + settingsFile + ": " + e.getMessage());
		}
		settings = s == null ? new Settings() : s;
		discord.addListener(new Listener());
		discord.addCommands(this::commands);
		discord.onReady(bot -> loadCaches());
		timer.scheduleWithFixedDelay(this::autoClose, 2, 10, TimeUnit.MINUTES);
		timer.scheduleWithFixedDelay(() -> {
			if (tagCache.isEmpty() && ready()) loadCaches();
		}, 15, 60, TimeUnit.SECONDS);
	}

	// ── Settings, categories, tags ─────────────────────────────────────────

	Settings settings() {
		return settings;
	}

	/** An open ticket's channel (auto-mod leaves those alone: members paste logs and links there). */
	boolean isTicketChannel(String channelId) {
		return openChannels.containsKey(channelId);
	}

	boolean ready() {
		return db != null && db.ready();
	}

	/** What's wrong with the settings, or null (also tidies them). Checked before anything is saved. */
	String check(Settings next) {
		if (next.staffRoleIds == null) next.staffRoleIds = new ArrayList<>();
		next.staffRoleIds = next.staffRoleIds.stream().map(String::strip).filter(x -> x.matches("\\d{5,25}")).distinct().toList();
		if (next.maxOpenPerUser < 0 || next.maxOpenPerUser > 20) return "Open tickets per member: 0 (no limit) to 20.";
		if (next.autoCloseDays < 0 || next.autoCloseDays > 365) return "Auto-close: 0 (never) to 365 days.";
		if (next.autoCloseWarnHours < 1 || next.autoCloseWarnHours > 24 * 14) return "Warning before closing: 1 hour to 14 days.";
		if (next.panelTitle == null || next.panelTitle.isBlank()) next.panelTitle = "Need help?";
		if (next.panelButton == null || next.panelButton.isBlank()) next.panelButton = "Open a ticket";
		if (next.panelColor == null || !next.panelColor.matches("#[0-9a-fA-F]{6}")) next.panelColor = "#7983f5";
		if (next.autoCloseWarning == null) next.autoCloseWarning = "";
		if (next.closedDm == null) next.closedDm = "";
		if (next.panelChannelId == null) next.panelChannelId = "";
		if (next.logChannelId == null) next.logChannelId = "";
		if (next.ticketCategoryId == null) next.ticketCategoryId = "";
		if (next.panelText == null) next.panelText = "";
		return null;
	}

	String save(Settings next) throws IOException {
		String problem = check(next);
		if (problem != null) return problem;
		// The posted message is the panel's to know, not the form's.
		next.panelMessageId = settings.panelMessageId;
		AtomicFiles.writeString(settingsFile, Json.GSON.toJson(next));
		settings = next;
		discord.refreshCommands();
		return null;
	}

	List<CategoryDef> categories() throws SQLException {
		List<CategoryDef> out = new ArrayList<>();
		if (!ready()) return out;
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("SELECT * FROM support_categories ORDER BY sort, id"); ResultSet rs = st.executeQuery()) {
			while (rs.next()) out.add(category(rs));
		}
		return out;
	}

	private static CategoryDef category(ResultSet rs) throws SQLException {
		List<Question> questions = Json.GSON.fromJson(rs.getString("questions"), new TypeToken<List<Question>>() { }.getType());
		return new CategoryDef(rs.getInt("id"), rs.getString("name"), rs.getString("emoji"), rs.getString("description"), rs.getString("discord_category_id"),
				strings(rs.getArray("staff_role_ids")), rs.getString("channel_name"), rs.getString("opening_message"), questions == null ? List.of() : questions,
				rs.getInt("sort"), rs.getBoolean("enabled"));
	}

	private CategoryDef category(int id) throws SQLException {
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("SELECT * FROM support_categories WHERE id = ?")) {
			st.setInt(1, id);
			try (ResultSet rs = st.executeQuery()) {
				return rs.next() ? category(rs) : null;
			}
		}
	}

	/** Replaces the category list: rows with an id are updated, without one added, missing ones removed (their tickets keep the name). */
	String saveCategories(List<CategoryDef> next) throws SQLException {
		if (!ready()) return "The database isn't reachable.";
		if (next.size() > 25) return "At most 25 categories (Discord shows at most 25 in a menu).";
		Set<String> names = new HashSet<>();
		for (CategoryDef cat : next) {
			if (cat.name() == null || cat.name().isBlank()) return "Every category needs a name.";
			if (cat.name().length() > 80) return "Category names: at most 80 characters.";
			if (!names.add(cat.name().strip().toLowerCase(Locale.ROOT))) return "Two categories are called " + cat.name().strip() + ".";
			if (cat.questions() != null && cat.questions().size() > 5) return cat.name() + ": at most 5 questions (Discord's limit for a form).";
			if (cat.questions() != null) for (Question q : cat.questions()) {
				if (q.label() == null || q.label().isBlank() || q.label().length() > 45) return cat.name() + ": every question needs a label of at most 45 characters.";
			}
		}
		try (Connection c = db.connection()) {
			c.setAutoCommit(false);
			Set<Integer> keep = new HashSet<>();
			int sort = 0;
			for (CategoryDef cat : next) {
				String questions = Json.GSON.toJson(cat.questions() == null ? List.of() : cat.questions());
				Array roles = c.createArrayOf("text", cleanIds(cat.staffRoleIds()).toArray());
				String channelName = cat.channelName() == null || cat.channelName().isBlank() ? "{category}-{number}" : cat.channelName().strip();
				if (cat.id() > 0) {
					try (PreparedStatement st = c.prepareStatement("UPDATE support_categories SET name=?, emoji=?, description=?, discord_category_id=?, staff_role_ids=?, channel_name=?, opening_message=?, questions=?::jsonb, sort=?, enabled=? WHERE id=?")) {
						fillCategory(st, cat, roles, channelName, questions, sort);
						st.setInt(11, cat.id());
						if (st.executeUpdate() > 0) keep.add(cat.id());
					}
				} else {
					try (PreparedStatement st = c.prepareStatement("INSERT INTO support_categories (name, emoji, description, discord_category_id, staff_role_ids, channel_name, opening_message, questions, sort, enabled) VALUES (?,?,?,?,?,?,?,?::jsonb,?,?) RETURNING id")) {
						fillCategory(st, cat, roles, channelName, questions, sort);
						try (ResultSet rs = st.executeQuery()) {
							if (rs.next()) keep.add(rs.getInt(1));
						}
					}
				}
				sort++;
			}
			try (PreparedStatement st = c.prepareStatement("DELETE FROM support_categories WHERE NOT (id = ANY (?))")) {
				st.setArray(1, c.createArrayOf("integer", keep.toArray()));
				st.executeUpdate();
			}
			c.commit();
		}
		discord.refreshCommands();
		return null;
	}

	private static void fillCategory(PreparedStatement st, CategoryDef cat, Array roles, String channelName, String questions, int sort) throws SQLException {
		st.setString(1, cat.name().strip());
		st.setString(2, cat.emoji() == null ? "" : cat.emoji().strip());
		st.setString(3, cat.description() == null ? "" : cat.description().strip());
		st.setString(4, cat.discordCategoryId() == null ? "" : cat.discordCategoryId().strip());
		st.setArray(5, roles);
		st.setString(6, channelName);
		st.setString(7, cat.openingMessage() == null ? "" : cat.openingMessage());
		st.setString(8, questions);
		st.setInt(9, sort);
		st.setBoolean(10, cat.enabled());
	}

	List<Tag> tags() throws SQLException {
		List<Tag> out = new ArrayList<>();
		if (!ready()) return out;
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("SELECT * FROM support_tags ORDER BY name"); ResultSet rs = st.executeQuery()) {
			while (rs.next()) out.add(new Tag(rs.getInt("id"), rs.getString("name"), rs.getString("content"), rs.getString("regex"), rs.getBoolean("auto"),
					strings(rs.getArray("channel_ids")), rs.getInt("cooldown_s"), rs.getInt("uses")));
		}
		return out;
	}

	String saveTags(List<Tag> next) throws SQLException {
		if (!ready()) return "The database isn't reachable.";
		Set<String> names = new HashSet<>();
		for (Tag t : next) {
			String name = t.name() == null ? "" : t.name().strip().toLowerCase(Locale.ROOT);
			if (!name.matches("[a-z0-9_-]{1,32}")) return "Tag names: 1–32 letters, digits, - or _ (" + t.name() + ").";
			if (!names.add(name)) return "Two tags are called " + name + ".";
			if (t.content() == null || t.content().isBlank()) return "The tag " + name + " has no text.";
			if (t.content().length() > 2000) return "The tag " + name + " is longer than Discord's 2000 characters.";
			String bad = SafeRegex.problem(t.regex());
			if (bad != null) return "The pattern of " + name + " doesn't work: " + bad;
			if (t.auto() && (t.regex() == null || t.regex().isBlank())) return "The tag " + name + " answers on its own but has no pattern.";
		}
		try (Connection c = db.connection()) {
			c.setAutoCommit(false);
			Set<Integer> keep = new HashSet<>();
			for (Tag t : next) {
				Array channels = c.createArrayOf("text", cleanIds(t.channelIds()).toArray());
				String regex = t.regex() == null || t.regex().isBlank() ? null : t.regex();
				int cooldown = Math.max(0, Math.min(86400, t.cooldownS()));
				if (t.id() > 0) {
					try (PreparedStatement st = c.prepareStatement("UPDATE support_tags SET name=?, content=?, regex=?, auto=?, channel_ids=?, cooldown_s=?, updated_at=now() WHERE id=?")) {
						st.setString(1, t.name().strip().toLowerCase(Locale.ROOT));
						st.setString(2, t.content());
						st.setString(3, regex);
						st.setBoolean(4, t.auto());
						st.setArray(5, channels);
						st.setInt(6, cooldown);
						st.setInt(7, t.id());
						if (st.executeUpdate() > 0) keep.add(t.id());
					}
				} else {
					try (PreparedStatement st = c.prepareStatement("INSERT INTO support_tags (name, content, regex, auto, channel_ids, cooldown_s) VALUES (?,?,?,?,?,?) "
							+ "ON CONFLICT (name) DO UPDATE SET content = EXCLUDED.content RETURNING id")) {
						st.setString(1, t.name().strip().toLowerCase(Locale.ROOT));
						st.setString(2, t.content());
						st.setString(3, regex);
						st.setBoolean(4, t.auto());
						st.setArray(5, channels);
						st.setInt(6, cooldown);
						try (ResultSet rs = st.executeQuery()) {
							if (rs.next()) keep.add(rs.getInt(1));
						}
					}
				}
			}
			try (PreparedStatement st = c.prepareStatement("DELETE FROM support_tags WHERE NOT (id = ANY (?))")) {
				st.setArray(1, c.createArrayOf("integer", keep.toArray()));
				st.executeUpdate();
			}
			c.commit();
		}
		loadCaches();
		discord.refreshCommands();
		return null;
	}

	private void loadCaches() {
		if (!ready()) return;
		try {
			tagCache = tags();
			Map<String, Open> open = new ConcurrentHashMap<>();
			try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("SELECT id, number, opener_id, category_id, channel_id FROM support_tickets WHERE status = 'open' AND channel_id IS NOT NULL");
					ResultSet rs = st.executeQuery()) {
				while (rs.next()) open.put(rs.getString("channel_id"), new Open(rs.getInt("id"), rs.getInt("number"), rs.getString("opener_id"), (Integer) rs.getObject("category_id")));
			}
			openChannels.clear();
			openChannels.putAll(open);
		} catch (SQLException e) {
			System.err.println("[panel] Support: couldn't load tickets and tags: " + e.getMessage());
		}
	}

	// ── What the panel shows ───────────────────────────────────────────────

	/** Why tickets can't work right now (bot, database, permissions), for the Setup page. */
	List<String> problems() {
		List<String> out = new ArrayList<>();
		if (db == null) return List.of("Tickets need the database (DB_URL).");
		if (!db.ready()) out.add("The database isn't reachable right now.");
		Guild guild = discord.guild();
		if (guild == null) {
			out.add("The Discord bot isn't connected to your server: set it up on the Discord page (bridge on, token, server ID).");
			return out;
		}
		Member self = guild.getSelfMember();
		for (Permission p : List.of(Permission.MANAGE_CHANNEL, Permission.MANAGE_ROLES, Permission.MANAGE_WEBHOOKS, Permission.MESSAGE_SEND,
				Permission.MESSAGE_HISTORY, Permission.MESSAGE_ATTACH_FILES, Permission.MESSAGE_EMBED_LINKS)) {
			if (!self.hasPermission(p)) out.add("The bot is missing the server permission " + p.getName() + ".");
		}
		Settings s = settings;
		if (!s.panelChannelId.isBlank() && guild.getTextChannelById(s.panelChannelId) == null) out.add("The ticket message channel isn't a text channel the bot can see.");
		if (!s.logChannelId.isBlank() && guild.getTextChannelById(s.logChannelId) == null) out.add("The ticket log channel isn't a text channel the bot can see.");
		if (!s.ticketCategoryId.isBlank() && guild.getCategoryById(s.ticketCategoryId) == null) out.add("The Discord category for ticket channels doesn't exist (tickets then open outside any category).");
		try {
			for (CategoryDef cat : categories()) {
				if (!cat.discordCategoryId().isBlank() && guild.getCategoryById(cat.discordCategoryId()) == null)
					out.add(cat.name() + ": the Discord category " + cat.discordCategoryId() + " doesn't exist (tickets then open outside any category).");
			}
		} catch (SQLException e) {
			// Shown above.
		}
		if (problem != null) out.add(problem);
		return out;
	}

	record TicketRow(int id, int number, String source, String categoryName, String openerName, String openerId, String claimedByName, String topic,
			String status, long openedAt, Long closedAt, String closedBy, String closeReason, long lastActivity, int messages, String snippet) {
	}

	/** Tickets for the list: status open|closed|all, optional category, claimed name and a search over everything said. */
	List<TicketRow> tickets(String status, Integer categoryId, String claimedBy, String q, Long from, Long to, int limit, int offset) throws SQLException {
		List<TicketRow> out = new ArrayList<>();
		if (!ready()) return out;
		StringBuilder sql = new StringBuilder("SELECT t.*, (SELECT count(*) FROM support_messages m WHERE m.ticket_id = t.id) AS msgs");
		List<Object> args = new ArrayList<>();
		boolean search = q != null && !q.isBlank();
		String like = search ? "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%" : null;
		if (search) {
			sql.append(", (SELECT ts_headline('simple', m.content, plainto_tsquery('simple', ?), 'StartSel=[[[,StopSel=]]],MaxWords=24,MinWords=10,MaxFragments=1')"
					+ " FROM support_messages m WHERE m.ticket_id = t.id AND (m.tsv @@ plainto_tsquery('simple', ?) OR m.content ILIKE ?) ORDER BY m.created_at LIMIT 1) AS snippet");
			args.add(q.strip());
			args.add(q.strip());
			args.add(like);
		}
		sql.append(" FROM support_tickets t WHERE TRUE");
		if ("open".equals(status) || "closed".equals(status)) {
			sql.append(" AND t.status = ?");
			args.add(status);
		}
		if (categoryId != null) {
			sql.append(" AND t.category_id = ?");
			args.add(categoryId);
		}
		if (claimedBy != null && !claimedBy.isBlank()) {
			sql.append(" AND t.claimed_by_name ILIKE ?");
			args.add("%" + claimedBy.strip() + "%");
		}
		if (from != null) {
			sql.append(" AND t.opened_at >= ?");
			args.add(new Timestamp(from));
		}
		if (to != null) {
			sql.append(" AND t.opened_at < ?");
			args.add(new Timestamp(to));
		}
		if (search) {
			sql.append(" AND (t.opener_name ILIKE ? OR t.topic ILIKE ? OR t.answers::text ILIKE ? OR t.close_reason ILIKE ? OR CAST(t.number AS TEXT) = ?"
					+ " OR EXISTS (SELECT 1 FROM support_messages m WHERE m.ticket_id = t.id AND (m.tsv @@ plainto_tsquery('simple', ?) OR m.content ILIKE ?)))");
			args.add(like);
			args.add(like);
			args.add(like);
			args.add(like);
			args.add(q.strip().replaceFirst("^#", ""));
			args.add(q.strip());
			args.add(like);
		}
		sql.append(" ORDER BY (t.status = 'open') DESC, t.last_activity DESC LIMIT ? OFFSET ?");
		args.add(Math.max(1, Math.min(200, limit)));
		args.add(Math.max(0, offset));
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement(sql.toString())) {
			for (int i = 0; i < args.size(); i++) st.setObject(i + 1, args.get(i));
			try (ResultSet rs = st.executeQuery()) {
				while (rs.next()) out.add(row(rs, search ? rs.getString("snippet") : null));
			}
		}
		return out;
	}

	private static TicketRow row(ResultSet rs, String snippet) throws SQLException {
		Timestamp closed = rs.getTimestamp("closed_at");
		return new TicketRow(rs.getInt("id"), rs.getInt("number"), rs.getString("source"), rs.getString("category_name"), rs.getString("opener_name"),
				rs.getString("opener_id"), rs.getString("claimed_by_name"), rs.getString("topic"), rs.getString("status"), rs.getTimestamp("opened_at").getTime(),
				closed == null ? null : closed.getTime(), rs.getString("closed_by"), rs.getString("close_reason"), rs.getTimestamp("last_activity").getTime(),
				rs.getInt("msgs"), snippet);
	}

	/** One ticket with its answers and every message, oldest first; null when there's no such ticket. */
	Map<String, Object> ticket(int id) throws SQLException {
		if (!ready()) return null;
		try (Connection c = db.connection()) {
			Map<String, Object> out = new LinkedHashMap<>();
			try (PreparedStatement st = c.prepareStatement("SELECT t.*, (SELECT count(*) FROM support_messages m WHERE m.ticket_id = t.id) AS msgs FROM support_tickets t WHERE t.id = ?")) {
				st.setInt(1, id);
				try (ResultSet rs = st.executeQuery()) {
					if (!rs.next()) return null;
					out.put("ticket", row(rs, null));
					out.put("answers", JsonParser.parseString(rs.getString("answers")));
					out.put("channelId", rs.getString("channel_id"));
					out.put("categoryId", rs.getObject("category_id"));
				}
			}
			List<Map<String, Object>> messages = new ArrayList<>();
			try (PreparedStatement st = c.prepareStatement("SELECT * FROM support_messages WHERE ticket_id = ? ORDER BY created_at, id")) {
				st.setInt(1, id);
				try (ResultSet rs = st.executeQuery()) {
					while (rs.next()) {
						Map<String, Object> m = new LinkedHashMap<>();
						m.put("id", rs.getLong("id"));
						m.put("author", rs.getString("author_name"));
						m.put("authorId", rs.getString("author_id"));
						m.put("avatar", rs.getString("author_avatar"));
						m.put("staff", rs.getBoolean("staff"));
						m.put("bot", rs.getBoolean("bot"));
						m.put("panelUser", rs.getString("panel_user"));
						m.put("content", rs.getString("content"));
						m.put("embeds", JsonParser.parseString(rs.getString("embeds")));
						m.put("attachments", JsonParser.parseString(rs.getString("attachments")));
						m.put("at", rs.getTimestamp("created_at").getTime());
						Timestamp edited = rs.getTimestamp("edited_at");
						if (edited != null) m.put("edited", edited.getTime());
						m.put("deleted", rs.getBoolean("deleted"));
						messages.add(m);
					}
				}
			}
			out.put("messages", messages);
			return out;
		}
	}

	/** A stored attachment of a ticket, or null. */
	Path attachment(int ticketId, String stored) {
		if (stored == null || !stored.matches("[A-Za-z0-9._-]{1,200}")) return null;
		Path file = attachmentDir.resolve(String.valueOf(ticketId)).resolve(stored).normalize();
		return file.startsWith(attachmentDir) && Files.isRegularFile(file) ? file : null;
	}

	/** The whole conversation as one HTML page (download from the panel, DM to the opener). */
	String transcript(int id) throws SQLException {
		Map<String, Object> t = ticket(id);
		return t == null ? null : SupportTranscript.html(t, discord.guild() == null ? "Discord" : discord.guild().getName());
	}

	// ── Panel actions ──────────────────────────────────────────────────────

	/** Sends a message into an open ticket as the panel user. Returns an error or null. */
	String send(int ticketId, String panelUser, String text) throws SQLException {
		if (text == null || text.isBlank()) return "Nothing to send.";
		if (text.length() > 2000) return "Discord allows at most 2000 characters per message.";
		TextChannel channel = openChannel(ticketId);
		if (channel == null) return "This ticket isn't open in Discord (closed, or the channel is gone).";
		Message sent;
		try {
			Webhook hook = channel.retrieveWebhooks().complete().stream().filter(w -> "Nice Control Center Support".equals(w.getName())).findFirst()
					.orElseGet(() -> channel.createWebhook("Nice Control Center Support").complete());
			sent = hook.sendMessage(text).setUsername(webhookName(panelUser)).setAllowedMentions(List.of()).complete();
		} catch (RuntimeException e) {
			// No Manage Webhooks: as the bot, with the name in front.
			try {
				sent = channel.sendMessage("**" + panelUser + " (staff):** " + text).setAllowedMentions(List.of()).complete();
			} catch (RuntimeException e2) {
				return "Discord refused the message: " + e2.getMessage();
			}
		}
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("INSERT INTO support_messages (ticket_id, discord_message_id, author_id, author_name, staff, bot, panel_user, content, created_at) "
				+ "VALUES (?,?,?,?,TRUE,FALSE,?,?,now()) ON CONFLICT (discord_message_id) WHERE discord_message_id IS NOT NULL DO UPDATE SET panel_user = EXCLUDED.panel_user, staff = TRUE, author_name = EXCLUDED.author_name")) {
			st.setInt(1, ticketId);
			st.setString(2, sent.getId());
			st.setString(3, sent.getAuthor().getId());
			st.setString(4, panelUser);
			st.setString(5, panelUser);
			st.setString(6, text);
			st.executeUpdate();
		}
		touch(ticketId);
		return null;
	}

	private static String webhookName(String panelUser) {
		String name = (panelUser + " · Staff").replaceAll("(?i)discord|clyde", "D1scord");
		return name.length() > 80 ? name.substring(0, 80) : name;
	}

	String claim(int ticketId, String by, String byId) throws SQLException {
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_tickets SET claimed_by_name = ?, claimed_by_id = ? WHERE id = ? AND status = 'open'")) {
			st.setString(1, by);
			st.setString(2, byId);
			st.setInt(3, ticketId);
			if (st.executeUpdate() == 0) return "Only open tickets can be claimed.";
		}
		TextChannel channel = openChannel(ticketId);
		if (channel != null) channel.sendMessage("🙋 **" + by + "** takes care of this ticket.").setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
		return null;
	}

	String release(int ticketId, String by) throws SQLException {
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_tickets SET claimed_by_name = NULL, claimed_by_id = NULL WHERE id = ? AND status = 'open'")) {
			st.setInt(1, ticketId);
			if (st.executeUpdate() == 0) return "Only open tickets can be released.";
		}
		TextChannel channel = openChannel(ticketId);
		if (channel != null) channel.sendMessage("↩️ **" + by + "** handed this ticket back to the team.").setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
		return null;
	}

	/** Closes a ticket: noted, logged, transcript to the opener, channel removed after a few seconds. Returns an error or null. */
	String close(int ticketId, String by, String reason) throws SQLException {
		if (!ready()) return "The database isn't reachable.";
		String channelId;
		int number;
		String openerId;
		String categoryName;
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_tickets SET status = 'closed', closed_at = now(), closed_by = ?, close_reason = ? "
				+ "WHERE id = ? AND status = 'open' RETURNING channel_id, number, opener_id, category_name")) {
			st.setString(1, by);
			st.setString(2, reason == null || reason.isBlank() ? null : reason.strip());
			st.setInt(3, ticketId);
			try (ResultSet rs = st.executeQuery()) {
				if (!rs.next()) return "The ticket is already closed.";
				channelId = rs.getString(1);
				number = rs.getInt(2);
				openerId = rs.getString(3);
				categoryName = rs.getString(4);
			}
		}
		if (channelId != null) openChannels.remove(channelId);
		String why = reason == null || reason.isBlank() ? "" : ": " + reason.strip();
		Guild guild = discord.guild();
		TextChannel channel = guild == null || channelId == null ? null : guild.getTextChannelById(channelId);
		if (channel != null) {
			channel.sendMessage("🔒 Closed by **" + by + "**" + why + ". This channel goes away in a few seconds.").setAllowedMentions(List.of())
					.queue(ok -> channel.delete().reason("Ticket #" + number + " closed").queueAfter(5, TimeUnit.SECONDS, done -> { }, err -> { }),
							err -> channel.delete().queue(done -> { }, gone -> { }));
		}
		log("🔒 Ticket **#" + number + "** (" + categoryName + ") closed by **" + by + "**" + why);
		Settings s = settings;
		if (s.transcriptDm && guild != null) {
			String html = transcript(ticketId);
			String text = s.closedDm.replace("{number}", String.valueOf(number)).replace("{category}", categoryName)
					.replace("{server}", guild.getName()).replace("{reason}", why);
			guild.getJDA().retrieveUserById(openerId).flatMap(User::openPrivateChannel)
					.flatMap(dm -> dm.sendMessage(text).addFiles(FileUpload.fromData(html.getBytes(StandardCharsets.UTF_8), "ticket-" + number + ".html")))
					.queue(ok -> { }, err -> { });
		}
		return null;
	}

	/** Opens a closed ticket again in a new channel, with the earlier conversation attached. */
	String reopen(int ticketId, String by) throws SQLException {
		Guild guild = discord.guild();
		if (guild == null) return "The Discord bot isn't connected.";
		Map<String, Object> t = ticket(ticketId);
		if (t == null) return "No such ticket.";
		TicketRow row = (TicketRow) t.get("ticket");
		if ("open".equals(row.status())) return "The ticket is open already.";
		Integer catId = (Integer) t.get("categoryId");
		CategoryDef cat = catId == null ? null : category(catId);
		TextChannel channel;
		try {
			channel = createChannel(guild, cat, row.number(), row.openerId(), row.openerName(), List.of());
		} catch (RuntimeException e) {
			return "Discord refused to make the channel: " + e.getMessage();
		}
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_tickets SET status = 'open', channel_id = ?, closed_at = NULL, closed_by = NULL, "
				+ "close_reason = NULL, last_activity = now(), warned_at = NULL WHERE id = ?")) {
			st.setString(1, channel.getId());
			st.setInt(2, ticketId);
			st.executeUpdate();
		}
		openChannels.put(channel.getId(), new Open(ticketId, row.number(), row.openerId(), catId));
		String html = SupportTranscript.html(t, guild.getName());
		channel.sendMessage("<@" + row.openerId() + "> ticket **#" + row.number() + "** was opened again by **" + by + "**. The earlier conversation is attached.")
				.addFiles(FileUpload.fromData(html.getBytes(StandardCharsets.UTF_8), "ticket-" + row.number() + "-before.html"))
				.addComponents(ActionRow.of(Button.secondary(ID + "claim", "Claim").withEmoji(Emoji.fromUnicode("🙋")),
						Button.danger(ID + "close", "Close").withEmoji(Emoji.fromUnicode("🔒"))))
				.queue(ok -> { }, err -> { });
		log("🔓 Ticket **#" + row.number() + "** opened again by **" + by + "**: " + channel.getAsMention());
		return null;
	}

	/** Posts the ticket message (or updates the one posted before). Returns an error or null. */
	String postPanel() throws SQLException, IOException {
		Guild guild = discord.guild();
		if (guild == null) return "The Discord bot isn't connected.";
		Settings s = settings;
		TextChannel channel = s.panelChannelId.isBlank() ? null : guild.getTextChannelById(s.panelChannelId);
		if (channel == null) return "Set the channel for the ticket message first (and save).";
		List<CategoryDef> cats = categories().stream().filter(CategoryDef::enabled).toList();
		if (cats.isEmpty()) return "Add at least one category first.";
		MessageCreateBuilder msg = new MessageCreateBuilder();
		msg.setEmbeds(new EmbedBuilder().setTitle(s.panelTitle).setDescription(s.panelText).setColor(Integer.parseInt(s.panelColor.substring(1), 16)).build());
		if (cats.size() == 1) {
			Button b = Button.primary(ID + "open:" + cats.get(0).id(), s.panelButton);
			Emoji e = emoji(cats.get(0).emoji());
			msg.addComponents(ActionRow.of(e == null ? b : b.withEmoji(e)));
		} else {
			StringSelectMenu.Builder menu = StringSelectMenu.create(ID + "pick").setPlaceholder(s.panelButton);
			for (CategoryDef cat : cats) {
				String desc = cat.description().isBlank() ? null : cut(cat.description(), 100);
				menu.addOption(cut(cat.name(), 100), String.valueOf(cat.id()), desc, emoji(cat.emoji()));
			}
			msg.addComponents(ActionRow.of(menu.build()));
		}
		Message posted = null;
		if (!s.panelMessageId.isBlank()) {
			try {
				posted = channel.editMessageById(s.panelMessageId, net.dv8tion.jda.api.utils.messages.MessageEditData.fromCreateData(msg.build())).complete();
			} catch (RuntimeException e) {
				posted = null;
			}
		}
		if (posted == null) {
			try {
				posted = channel.sendMessage(msg.build()).complete();
			} catch (RuntimeException e) {
				return "Discord refused the message: " + e.getMessage();
			}
		}
		s.panelMessageId = posted.getId();
		AtomicFiles.writeString(settingsFile, Json.GSON.toJson(s));
		return null;
	}

	// ── Opening ────────────────────────────────────────────────────────────

	private TextChannel openChannel(int ticketId) {
		Guild guild = discord.guild();
		if (guild == null) return null;
		for (Map.Entry<String, Open> e : openChannels.entrySet()) {
			if (e.getValue().ticketId() == ticketId) return guild.getTextChannelById(e.getKey());
		}
		return null;
	}

	/** Opens a ticket for the member. Returns the new channel, or throws with a message for the member. */
	private TextChannel open(Guild guild, Member member, CategoryDef cat, List<Map<String, String>> answers) throws SQLException {
		if (!settings.enabled) throw new IllegalStateException("Tickets are switched off right now.");
		if (!ready()) throw new IllegalStateException("Tickets can't be opened right now (database), please try again later.");
		int limit = settings.maxOpenPerUser;
		if (limit > 0) {
			try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("SELECT channel_id FROM support_tickets WHERE opener_id = ? AND status = 'open'")) {
				st.setString(1, member.getId());
				try (ResultSet rs = st.executeQuery()) {
					List<String> mine = new ArrayList<>();
					while (rs.next()) mine.add(rs.getString(1));
					if (mine.size() >= limit) {
						throw new IllegalStateException("You have an open ticket already" + (mine.get(0) == null ? "" : ": <#" + mine.get(0) + ">") + ".");
					}
				}
			}
		}
		int number;
		int ticketId;
		try (Connection c = db.connection()) {
			c.setAutoCommit(false);
			try (PreparedStatement lock = c.prepareStatement("LOCK TABLE support_tickets IN SHARE ROW EXCLUSIVE MODE")) {
				lock.execute();
			}
			try (PreparedStatement st = c.prepareStatement("SELECT coalesce(max(number), 0) + 1 FROM support_tickets"); ResultSet rs = st.executeQuery()) {
				rs.next();
				number = rs.getInt(1);
			}
			try (PreparedStatement st = c.prepareStatement("INSERT INTO support_tickets (number, category_id, category_name, opener_id, opener_name, opener_avatar, answers) VALUES (?,?,?,?,?,?,?::jsonb) RETURNING id")) {
				st.setInt(1, number);
				st.setInt(2, cat.id());
				st.setString(3, cat.name());
				st.setString(4, member.getId());
				st.setString(5, member.getEffectiveName());
				st.setString(6, member.getEffectiveAvatarUrl());
				st.setString(7, Json.GSON.toJson(answers));
				try (ResultSet rs = st.executeQuery()) {
					rs.next();
					ticketId = rs.getInt(1);
				}
			}
			c.commit();
		}
		TextChannel channel;
		try {
			channel = createChannel(guild, cat, number, member.getId(), member.getEffectiveName(), answers);
		} catch (RuntimeException e) {
			try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("DELETE FROM support_tickets WHERE id = ?")) {
				st.setInt(1, ticketId);
				st.executeUpdate();
			}
			problem = "Opening a ticket failed: " + e.getMessage();
			throw new IllegalStateException("The ticket channel couldn't be made; the team has been told.");
		}
		problem = null;
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_tickets SET channel_id = ? WHERE id = ?")) {
			st.setString(1, channel.getId());
			st.setInt(2, ticketId);
			st.executeUpdate();
		}
		openChannels.put(channel.getId(), new Open(ticketId, number, member.getId(), cat.id()));
		// The opening message: the member's answers and the buttons.
		Settings s = settings;
		String opening = (cat.openingMessage().isBlank() ? "Thanks for reaching out, {user}! Describe your problem and the team answers here soon." : cat.openingMessage())
				.replace("{user}", member.getAsMention()).replace("{name}", member.getEffectiveName()).replace("{category}", cat.name())
				.replace("{number}", String.valueOf(number));
		EmbedBuilder embed = new EmbedBuilder().setTitle((cat.emoji().isBlank() ? "" : cat.emoji() + " ") + cat.name() + " · Ticket #" + number)
				.setDescription(opening).setColor(Integer.parseInt(s.panelColor.substring(1), 16));
		for (Map<String, String> a : answers) {
			String v = a.getOrDefault("answer", "");
			embed.addField(cut(a.getOrDefault("question", "?"), 256), v.isBlank() ? "—" : cut(v, 1024), false);
		}
		StringBuilder ping = new StringBuilder(member.getAsMention());
		List<String> staff = staffRoles(cat);
		if (s.pingStaff) for (String r : staff) ping.append(" <@&").append(r).append('>');
		channel.sendMessage(ping.toString()).setEmbeds(embed.build())
				.addComponents(ActionRow.of(Button.secondary(ID + "claim", "Claim").withEmoji(Emoji.fromUnicode("🙋")),
						Button.danger(ID + "close", "Close").withEmoji(Emoji.fromUnicode("🔒"))))
				.setAllowedMentions(EnumSet.of(Message.MentionType.USER, Message.MentionType.ROLE)).queue(ok -> { }, err -> { });
		log("📨 Ticket **#" + number + "** (" + cat.name() + ") opened by **" + member.getEffectiveName() + "**: " + channel.getAsMention());
		return channel;
	}

	private TextChannel createChannel(Guild guild, CategoryDef cat, int number, String openerId, String openerName, List<Map<String, String>> answers) {
		String pattern = cat == null ? "ticket-{number}" : cat.channelName();
		String name = pattern.replace("{category}", cat == null ? "ticket" : cat.name()).replace("{number}", String.valueOf(number))
				.replace("{name}", openerName == null ? "" : openerName).replace("{username}", openerName == null ? "" : openerName);
		name = name.toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}_-]+", "-").replaceAll("-{2,}", "-").replaceAll("^-|-$", "");
		if (name.isEmpty()) name = "ticket-" + number;
		if (name.length() > 100) name = name.substring(0, 100);
		Category parent = parentOf(guild, cat);
		var action = guild.createTextChannel(name, parent)
				.setTopic("Ticket #" + number + " · " + openerName + (cat == null ? "" : " · " + cat.name()))
				.addRolePermissionOverride(guild.getPublicRole().getIdLong(), null, EnumSet.of(Permission.VIEW_CHANNEL))
				.addMemberPermissionOverride(Long.parseLong(openerId), MEMBER_ALLOW, null)
				.addMemberPermissionOverride(guild.getSelfMember().getIdLong(), EnumSet.of(Permission.VIEW_CHANNEL, Permission.MESSAGE_SEND,
						Permission.MESSAGE_HISTORY, Permission.MESSAGE_EMBED_LINKS, Permission.MESSAGE_ATTACH_FILES, Permission.MANAGE_CHANNEL,
						Permission.MANAGE_WEBHOOKS, Permission.MANAGE_PERMISSIONS), null);
		for (String roleId : staffRoles(cat)) {
			Role role = guild.getRoleById(roleId);
			if (role != null) action = action.addRolePermissionOverride(role.getIdLong(), EnumSet.of(Permission.VIEW_CHANNEL, Permission.MESSAGE_SEND,
					Permission.MESSAGE_HISTORY, Permission.MESSAGE_ATTACH_FILES, Permission.MESSAGE_EMBED_LINKS, Permission.MESSAGE_MANAGE), null);
		}
		return action.reason("Ticket #" + number + " for " + openerName).complete();
	}

	private List<String> staffRoles(CategoryDef cat) {
		List<String> out = new ArrayList<>(settings.staffRoleIds);
		if (cat != null) for (String r : cat.staffRoleIds()) if (!out.contains(r)) out.add(r);
		return out;
	}

	private boolean staff(Member member, Integer categoryId) {
		if (member == null) return false;
		if (member.hasPermission(Permission.ADMINISTRATOR) || member.hasPermission(Permission.MANAGE_SERVER)) return true;
		CategoryDef cat = null;
		try {
			if (categoryId != null && ready()) cat = category(categoryId);
		} catch (SQLException e) {
			// The global staff roles still count.
		}
		List<String> roles = staffRoles(cat);
		if (categoryId == null) {
			// Outside a ticket (tags): any category's staff counts.
			try {
				for (CategoryDef c : categories()) for (String r : c.staffRoleIds()) if (!roles.contains(r)) roles.add(r);
			} catch (SQLException e) {
				// Global roles only.
			}
		}
		for (Role r : member.getRoles()) if (roles.contains(r.getId())) return true;
		return false;
	}

	private void log(String text) {
		Guild guild = discord.guild();
		String id = settings.logChannelId;
		if (guild == null || id.isBlank()) return;
		TextChannel channel = guild.getTextChannelById(id);
		if (channel != null) channel.sendMessage(cut(text, 1900)).setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
	}

	private void touch(int ticketId) {
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_tickets SET last_activity = now(), warned_at = NULL WHERE id = ?")) {
			st.setInt(1, ticketId);
			st.executeUpdate();
		} catch (SQLException e) {
			// Next message.
		}
	}

	// ── Auto-close ─────────────────────────────────────────────────────────

	private void autoClose() {
		Settings s = settings;
		if (!s.enabled || s.autoCloseDays <= 0 || !ready() || discord.guild() == null) return;
		try (Connection c = db.connection()) {
			List<int[]> warn = new ArrayList<>();
			List<Integer> close = new ArrayList<>();
			try (PreparedStatement st = c.prepareStatement("SELECT id, warned_at FROM support_tickets WHERE status = 'open' AND last_activity < now() - make_interval(days => ?)")) {
				st.setInt(1, s.autoCloseDays);
				try (ResultSet rs = st.executeQuery()) {
					while (rs.next()) {
						Timestamp warned = rs.getTimestamp(2);
						if (warned == null) warn.add(new int[] { rs.getInt(1) });
						else if (warned.getTime() < System.currentTimeMillis() - s.autoCloseWarnHours * 3600_000L) close.add(rs.getInt(1));
					}
				}
			}
			for (int[] w : warn) {
				TextChannel channel = openChannel(w[0]);
				if (channel != null) channel.sendMessage("⏰ " + s.autoCloseWarning.replace("{hours}", String.valueOf(s.autoCloseWarnHours))).queue(ok -> { }, err -> { });
				try (PreparedStatement st = c.prepareStatement("UPDATE support_tickets SET warned_at = now() WHERE id = ?")) {
					st.setInt(1, w[0]);
					st.executeUpdate();
				}
			}
			for (int id : close) close(id, "Auto-close", "no activity for " + s.autoCloseDays + " day" + (s.autoCloseDays == 1 ? "" : "s"));
		} catch (SQLException | RuntimeException e) {
			System.err.println("[panel] Support: auto-close: " + e.getMessage());
		}
	}

	// ── Slash commands ─────────────────────────────────────────────────────

	private List<CommandData> commands() {
		if (!settings.enabled) return List.of();
		List<CommandData> out = new ArrayList<>();
		out.add(Commands.slash("new", "Open a support ticket").addOption(OptionType.STRING, "category", "What it's about", false, true));
		out.add(Commands.slash("close", "Close this ticket").addOption(OptionType.STRING, "reason", "Why (the member sees it)", false));
		out.add(Commands.slash("claim", "Take care of this ticket"));
		out.add(Commands.slash("release", "Hand this ticket back to the team"));
		out.add(Commands.slash("add", "Let someone into this ticket").addOption(OptionType.USER, "member", "Who", true));
		out.add(Commands.slash("remove", "Take someone out of this ticket").addOption(OptionType.USER, "member", "Who", true));
		out.add(Commands.slash("move", "Move this ticket to another category").addOption(OptionType.STRING, "category", "Where to", true, true));
		out.add(Commands.slash("topic", "Set what this ticket is about").addOption(OptionType.STRING, "topic", "The topic", true));
		out.add(Commands.slash("tag", "Post a saved answer").addOption(OptionType.STRING, "name", "Which tag", true, true)
				.addOption(OptionType.USER, "member", "Mention someone with it", false));
		return out;
	}

	private void slash(SlashCommandInteractionEvent e) {
		String name = e.getName();
		if (!List.of("new", "close", "claim", "release", "add", "remove", "move", "topic", "tag").contains(name)) return;
		if (e.getGuild() == null) {
			e.reply("This works on the Discord server only.").setEphemeral(true).queue();
			return;
		}
		if (name.equals("tag")) {
			tagCommand(e);
			return;
		}
		if (name.equals("new")) {
			OptionMapping opt = e.getOption("category");
			try {
				List<CategoryDef> cats = categories().stream().filter(CategoryDef::enabled).toList();
				CategoryDef cat = opt == null ? (cats.size() == 1 ? cats.get(0) : null)
						: cats.stream().filter(c -> String.valueOf(c.id()).equals(opt.getAsString()) || c.name().equalsIgnoreCase(opt.getAsString())).findFirst().orElse(null);
				if (cat == null) {
					e.reply(cats.isEmpty() ? "There are no ticket categories yet." : "Pick a category (start typing).").setEphemeral(true).queue();
					return;
				}
				startOpen(cat, e.getMember(), e::replyModal, () -> e.deferReply(true).complete());
			} catch (SQLException ex) {
				e.reply("Tickets can't be opened right now, please try again later.").setEphemeral(true).queue();
			}
			return;
		}
		Open open = openChannels.get(e.getChannel().getId());
		if (open == null) {
			e.reply("This only works inside an open ticket.").setEphemeral(true).queue();
			return;
		}
		Member member = e.getMember();
		boolean staff = staff(member, open.categoryId());
		boolean opener = member != null && member.getId().equals(open.openerId());
		if (!staff && !(opener && (name.equals("close") || name.equals("topic")))) {
			e.reply("Only the team can do that.").setEphemeral(true).queue();
			return;
		}
		String who = member == null ? e.getUser().getName() : member.getEffectiveName();
		e.deferReply().queue();
		InteractionHook hook = e.getHook();
		Thread.ofVirtual().start(() -> {
			try {
				String error = switch (name) {
					case "close" -> close(open.ticketId(), who, e.getOption("reason") == null ? null : e.getOption("reason").getAsString());
					case "claim" -> claimQuiet(open.ticketId(), who, member == null ? null : member.getId());
					case "release" -> releaseQuiet(open.ticketId());
					case "add", "remove" -> addRemove(e, open, name.equals("add"));
					case "move" -> move(e, open);
					case "topic" -> topic(e, open);
					default -> null;
				};
				String done = switch (name) {
					case "close" -> "🔒 Closing…";
					case "claim" -> "🙋 **" + who + "** takes care of this ticket.";
					case "release" -> "↩️ **" + who + "** handed this ticket back to the team.";
					case "add" -> "➕ " + e.getOption("member").getAsUser().getAsMention() + " can see this ticket now.";
					case "remove" -> "➖ " + e.getOption("member").getAsUser().getAsMention() + " was taken out of this ticket.";
					case "move" -> "📂 Moved.";
					case "topic" -> "📝 Topic set.";
					default -> "Done.";
				};
				hook.editOriginal(error == null ? done : "⚠️ " + error).setAllowedMentions(List.of()).queue(ok -> { }, err -> { });
			} catch (SQLException | RuntimeException ex) {
				hook.editOriginal("⚠️ " + ex.getMessage()).queue(ok -> { }, err -> { });
			}
		});
	}

	private String claimQuiet(int ticketId, String by, String byId) throws SQLException {
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_tickets SET claimed_by_name = ?, claimed_by_id = ? WHERE id = ?")) {
			st.setString(1, by);
			st.setString(2, byId);
			st.setInt(3, ticketId);
			st.executeUpdate();
		}
		return null;
	}

	private String releaseQuiet(int ticketId) throws SQLException {
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_tickets SET claimed_by_name = NULL, claimed_by_id = NULL WHERE id = ?")) {
			st.setInt(1, ticketId);
			st.executeUpdate();
		}
		return null;
	}

	private String addRemove(SlashCommandInteractionEvent e, Open open, boolean add) throws SQLException {
		User user = e.getOption("member").getAsUser();
		TextChannel channel = e.getChannel().asTextChannel();
		if (add) channel.getManager().putMemberPermissionOverride(user.getIdLong(), MEMBER_ALLOW, null).complete();
		else {
			if (user.getId().equals(open.openerId())) return "The member who opened the ticket stays in it.";
			channel.getManager().removePermissionOverride(user.getIdLong()).complete();
		}
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement(add
				? "UPDATE support_tickets SET added_user_ids = array_append(array_remove(added_user_ids, ?), ?) WHERE id = ?"
				: "UPDATE support_tickets SET added_user_ids = array_remove(added_user_ids, ?) WHERE id = ?")) {
			st.setString(1, user.getId());
			if (add) {
				st.setString(2, user.getId());
				st.setInt(3, open.ticketId());
			} else st.setInt(2, open.ticketId());
			st.executeUpdate();
		}
		return null;
	}

	/** The category's own Discord category, else the default from the settings; null = none. */
	private Category parentOf(Guild guild, CategoryDef cat) {
		String id = cat == null || cat.discordCategoryId() == null || cat.discordCategoryId().isBlank() ? settings.ticketCategoryId : cat.discordCategoryId();
		return id == null || id.isBlank() ? null : guild.getCategoryById(id);
	}

	private String move(SlashCommandInteractionEvent e, Open open) throws SQLException {
		String wanted = e.getOption("category").getAsString();
		CategoryDef cat = categories().stream().filter(c -> String.valueOf(c.id()).equals(wanted) || c.name().equalsIgnoreCase(wanted)).findFirst().orElse(null);
		if (cat == null) return "There's no category called " + wanted + ".";
		TextChannel channel = e.getChannel().asTextChannel();
		Guild guild = channel.getGuild();
		var manager = channel.getManager();
		manager = manager.setParent(parentOf(guild, cat));
		for (String roleId : staffRoles(cat)) {
			if (guild.getRoleById(roleId) != null) manager = manager.putRolePermissionOverride(Long.parseLong(roleId), EnumSet.of(Permission.VIEW_CHANNEL,
					Permission.MESSAGE_SEND, Permission.MESSAGE_HISTORY, Permission.MESSAGE_ATTACH_FILES, Permission.MESSAGE_EMBED_LINKS, Permission.MESSAGE_MANAGE), null);
		}
		manager.complete();
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_tickets SET category_id = ?, category_name = ? WHERE id = ?")) {
			st.setInt(1, cat.id());
			st.setString(2, cat.name());
			st.setInt(3, open.ticketId());
			st.executeUpdate();
		}
		openChannels.put(channel.getId(), new Open(open.ticketId(), open.number(), open.openerId(), cat.id()));
		return null;
	}

	private String topic(SlashCommandInteractionEvent e, Open open) throws SQLException {
		String topic = cut(e.getOption("topic").getAsString(), 500);
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_tickets SET topic = ? WHERE id = ?")) {
			st.setString(1, topic);
			st.setInt(2, open.ticketId());
			st.executeUpdate();
		}
		e.getChannel().asTextChannel().getManager().setTopic(cut("Ticket #" + open.number() + " · " + topic, 1024)).queue(ok -> { }, err -> { });
		return null;
	}

	private void tagCommand(SlashCommandInteractionEvent e) {
		String name = e.getOption("name").getAsString().strip().toLowerCase(Locale.ROOT);
		Tag tag = tagCache.stream().filter(t -> t.name().equals(name)).findFirst().orElse(null);
		if (tag == null) {
			e.reply("There's no tag called " + name + ".").setEphemeral(true).queue();
			return;
		}
		OptionMapping who = e.getOption("member");
		// Members who aren't staff see the answer just for themselves.
		boolean staff = staff(e.getMember(), openChannels.containsKey(e.getChannel().getId()) ? openChannels.get(e.getChannel().getId()).categoryId() : null);
		String text = (who == null ? "" : who.getAsUser().getAsMention() + " ") + tag.content();
		e.reply(cut(text, 2000)).setEphemeral(!staff).setAllowedMentions(who == null ? List.of() : EnumSet.of(Message.MentionType.USER)).queue();
		countUse(tag.id());
	}

	private void autocomplete(CommandAutoCompleteInteractionEvent e) {
		String typed = e.getFocusedOption().getValue().toLowerCase(Locale.ROOT);
		if (e.getName().equals("tag")) {
			e.replyChoices(tagCache.stream().filter(t -> t.name().contains(typed)).limit(25).map(t -> new Command.Choice(t.name(), t.name())).toList()).queue();
		} else if (e.getName().equals("new") || e.getName().equals("move")) {
			Thread.ofVirtual().start(() -> {
				try {
					e.replyChoices(categories().stream().filter(CategoryDef::enabled).filter(c -> c.name().toLowerCase(Locale.ROOT).contains(typed)).limit(25)
							.map(c -> new Command.Choice(cut(c.name(), 100), String.valueOf(c.id()))).toList()).queue();
				} catch (SQLException ex) {
					e.replyChoices(List.of()).queue();
				}
			});
		}
	}

	private void countUse(int tagId) {
		Thread.ofVirtual().start(() -> {
			try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_tags SET uses = uses + 1 WHERE id = ?")) {
				st.setInt(1, tagId);
				st.executeUpdate();
			} catch (SQLException e) {
				// Only a counter.
			}
		});
	}

	// ── Opening from buttons, menus and forms ──────────────────────────────

	private interface ModalReply {
		net.dv8tion.jda.api.requests.restaction.interactions.ModalCallbackAction reply(Modal modal);
	}

	/** Shows the category's questions, or (without questions) opens the ticket right away. */
	private void startOpen(CategoryDef cat, Member member, ModalReply modal, java.util.function.Supplier<InteractionHook> defer) {
		if (!cat.questions().isEmpty()) {
			Modal.Builder form = Modal.create(ID + "q:" + cat.id(), cut(cat.name(), 45));
			int i = 0;
			for (Question q : cat.questions()) {
				TextInput.Builder input = TextInput.create("a" + i++, "long".equals(q.style()) ? TextInputStyle.PARAGRAPH : TextInputStyle.SHORT)
						.setRequired(q.required()).setMaxLength("long".equals(q.style()) ? 1024 : 200);
				if (q.placeholder() != null && !q.placeholder().isBlank()) input.setPlaceholder(cut(q.placeholder(), 100));
				form.addComponents(Label.of(cut(q.label(), 45), input.build()));
			}
			modal.reply(form.build()).queue();
			return;
		}
		InteractionHook hook = defer.get();
		finishOpen(hook, member, cat, List.of());
	}

	private void finishOpen(InteractionHook hook, Member member, CategoryDef cat, List<Map<String, String>> answers) {
		Thread.ofVirtual().start(() -> {
			try {
				TextChannel channel = open(member.getGuild(), member, cat, answers);
				hook.editOriginal("✅ Your ticket is open: " + channel.getAsMention()).queue(ok -> { }, err -> { });
			} catch (IllegalStateException e) {
				hook.editOriginal("⚠️ " + e.getMessage()).queue(ok -> { }, err -> { });
			} catch (SQLException | RuntimeException e) {
				hook.editOriginal("⚠️ The ticket couldn't be opened, please try again later.").queue(ok -> { }, err -> { });
				System.err.println("[panel] Support: opening a ticket failed: " + e);
			}
		});
	}

	private void button(ButtonInteractionEvent e) {
		String id = e.getComponentId();
		if (!id.startsWith(ID)) return;
		String action = id.substring(ID.length());
		if (action.startsWith("open:")) {
			try {
				CategoryDef cat = category(Integer.parseInt(action.substring(5)));
				if (cat == null || !cat.enabled()) {
					e.reply("This kind of ticket isn't offered any more.").setEphemeral(true).queue();
					return;
				}
				startOpen(cat, e.getMember(), e::replyModal, () -> e.deferReply(true).complete());
			} catch (SQLException | NumberFormatException ex) {
				e.reply("Tickets can't be opened right now, please try again later.").setEphemeral(true).queue();
			}
			return;
		}
		Open open = openChannels.get(e.getChannel().getId());
		if (open == null) {
			e.reply("This ticket is closed.").setEphemeral(true).queue();
			return;
		}
		Member member = e.getMember();
		String who = member == null ? e.getUser().getName() : member.getEffectiveName();
		if (action.equals("claim")) {
			if (!staff(member, open.categoryId())) {
				e.reply("Only the team can claim tickets.").setEphemeral(true).queue();
				return;
			}
			e.reply("🙋 **" + who + "** takes care of this ticket.").setAllowedMentions(List.of()).queue();
			Thread.ofVirtual().start(() -> {
				try {
					claimQuiet(open.ticketId(), who, member == null ? null : member.getId());
				} catch (SQLException ex) {
					// Shown as claimed in Discord anyway.
				}
			});
		} else if (action.equals("close")) {
			boolean allowed = staff(member, open.categoryId()) || member != null && member.getId().equals(open.openerId());
			if (!allowed) {
				e.reply("Only the team or the member who opened it can close this ticket.").setEphemeral(true).queue();
				return;
			}
			e.replyModal(Modal.create(ID + "closing", "Close ticket #" + open.number())
					.addComponents(Label.of("Reason (optional)", TextInput.create("reason", TextInputStyle.SHORT).setRequired(false).setMaxLength(300).build()))
					.build()).queue();
		}
	}

	private void select(StringSelectInteractionEvent e) {
		if (!e.getComponentId().equals(ID + "pick")) return;
		try {
			CategoryDef cat = category(Integer.parseInt(e.getValues().get(0)));
			if (cat == null || !cat.enabled()) {
				e.reply("This kind of ticket isn't offered any more.").setEphemeral(true).queue();
				return;
			}
			startOpen(cat, e.getMember(), e::replyModal, () -> e.deferReply(true).complete());
		} catch (SQLException | RuntimeException ex) {
			e.reply("Tickets can't be opened right now, please try again later.").setEphemeral(true).queue();
		}
	}

	private void modal(ModalInteractionEvent e) {
		String id = e.getModalId();
		if (!id.startsWith(ID)) return;
		String action = id.substring(ID.length());
		if (action.startsWith("q:")) {
			try {
				CategoryDef cat = category(Integer.parseInt(action.substring(2)));
				if (cat == null) {
					e.reply("This kind of ticket isn't offered any more.").setEphemeral(true).queue();
					return;
				}
				List<Map<String, String>> answers = new ArrayList<>();
				for (int i = 0; i < cat.questions().size(); i++) {
					var value = e.getValue("a" + i);
					answers.add(Map.of("question", cat.questions().get(i).label(), "answer", value == null ? "" : value.getAsString()));
				}
				e.deferReply(true).queue(hook -> finishOpen(hook, e.getMember(), cat, answers));
			} catch (SQLException | RuntimeException ex) {
				e.reply("Tickets can't be opened right now, please try again later.").setEphemeral(true).queue();
			}
		} else if (action.equals("closing")) {
			Open open = openChannels.get(e.getChannel().getId());
			if (open == null) {
				e.reply("This ticket is closed already.").setEphemeral(true).queue();
				return;
			}
			var reason = e.getValue("reason");
			String who = e.getMember() == null ? e.getUser().getName() : e.getMember().getEffectiveName();
			e.deferReply().queue(hook -> Thread.ofVirtual().start(() -> {
				try {
					String error = close(open.ticketId(), who, reason == null ? null : reason.getAsString());
					hook.editOriginal(error == null ? "🔒 Closing…" : "⚠️ " + error).queue(ok -> { }, err -> { });
				} catch (SQLException ex) {
					hook.editOriginal("⚠️ " + ex.getMessage()).queue(ok -> { }, err -> { });
				}
			}));
		}
	}

	// ── Archiving and auto tags ────────────────────────────────────────────

	private void received(MessageReceivedEvent e) {
		if (!e.isFromGuild()) return;
		Open open = openChannels.get(e.getChannel().getId());
		Message m = e.getMessage();
		if (open != null) {
			Thread.ofVirtual().start(() -> archive(open, m, e.getMember()));
			return;
		}
		if (e.getAuthor().isBot() || e.isWebhookMessage() || !settings.enabled) return;
		autoTag(m);
	}

	private void archive(Open open, Message m, Member member) {
		if (!ready()) return;
		boolean bot = m.getAuthor().isBot() || m.isWebhookMessage();
		boolean staff = !bot && staff(member, open.categoryId());
		JsonArray attachments = new JsonArray();
		for (Message.Attachment a : m.getAttachments()) {
			JsonObject o = new JsonObject();
			o.addProperty("name", a.getFileName());
			o.addProperty("url", a.getUrl());
			o.addProperty("size", a.getSize());
			o.addProperty("contentType", a.getContentType());
			if (a.getSize() <= MAX_ATTACHMENT) {
				String stored = m.getId() + "-" + a.getFileName().replaceAll("[^A-Za-z0-9._-]", "_");
				if (stored.length() > 200) stored = stored.substring(stored.length() - 200);
				try {
					Path dir = attachmentDir.resolve(String.valueOf(open.ticketId()));
					Files.createDirectories(dir);
					a.getProxy().downloadToPath(dir.resolve(stored)).get(2, TimeUnit.MINUTES);
					o.addProperty("stored", stored);
				} catch (Exception ex) {
					// Only the (expiring) link then.
				}
			}
			attachments.add(o);
		}
		JsonArray embeds = new JsonArray();
		m.getEmbeds().forEach(em -> {
			JsonObject o = new JsonObject();
			if (em.getTitle() != null) o.addProperty("title", em.getTitle());
			if (em.getDescription() != null) o.addProperty("description", em.getDescription());
			JsonArray fields = new JsonArray();
			em.getFields().forEach(f -> {
				JsonObject fo = new JsonObject();
				fo.addProperty("name", f.getName());
				fo.addProperty("value", f.getValue());
				fields.add(fo);
			});
			o.add("fields", fields);
			embeds.add(o);
		});
		String name = member != null ? member.getEffectiveName() : m.getAuthor().getEffectiveName();
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("INSERT INTO support_messages (ticket_id, discord_message_id, author_id, author_name, author_avatar, staff, bot, content, embeds, attachments, created_at) "
				+ "VALUES (?,?,?,?,?,?,?,?,?::jsonb,?::jsonb,?) ON CONFLICT (discord_message_id) WHERE discord_message_id IS NOT NULL DO NOTHING")) {
			st.setInt(1, open.ticketId());
			st.setString(2, m.getId());
			st.setString(3, m.getAuthor().getId());
			st.setString(4, name);
			st.setString(5, m.getAuthor().getEffectiveAvatarUrl());
			st.setBoolean(6, staff || m.isWebhookMessage());
			st.setBoolean(7, m.getAuthor().isBot() && !m.isWebhookMessage());
			st.setString(8, m.getContentRaw());
			st.setString(9, embeds.toString());
			st.setString(10, attachments.toString());
			st.setTimestamp(11, Timestamp.from(m.getTimeCreated().toInstant()));
			st.executeUpdate();
		} catch (SQLException e) {
			System.err.println("[panel] Support: couldn't archive a message of ticket #" + open.number() + ": " + e.getMessage());
		}
		if (!bot) touch(open.ticketId());
	}

	private void updated(MessageUpdateEvent e) {
		if (!e.isFromGuild() || !openChannels.containsKey(e.getChannel().getId()) || !ready()) return;
		String id = e.getMessageId();
		String content = e.getMessage().getContentRaw();
		Thread.ofVirtual().start(() -> {
			try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_messages SET content = ?, edited_at = now() WHERE discord_message_id = ?")) {
				st.setString(1, content);
				st.setString(2, id);
				st.executeUpdate();
			} catch (SQLException ex) {
				// The first version stays.
			}
		});
	}

	private void deleted(MessageDeleteEvent e) {
		if (!e.isFromGuild() || !openChannels.containsKey(e.getChannel().getId()) || !ready()) return;
		String id = e.getMessageId();
		Thread.ofVirtual().start(() -> {
			try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("UPDATE support_messages SET deleted = TRUE WHERE discord_message_id = ?")) {
				st.setString(1, id);
				st.executeUpdate();
			} catch (SQLException ex) {
				// Stays shown as not deleted.
			}
		});
	}

	private void autoTag(Message m) {
		String text = m.getContentRaw();
		if (text.isBlank()) return;
		String channelId = m.getChannel().getId();
		for (Tag t : tagCache) {
			if (!t.auto() || t.regex() == null) continue;
			if (t.channelIds().isEmpty() ? channelId.equals(discord.chatChannelId()) : !t.channelIds().contains(channelId)) continue;
			String key = t.id() + ":" + channelId;
			Long last = tagCooldown.get(key);
			if (last != null && System.currentTimeMillis() - last < t.cooldownS() * 1000L) continue;
			if (!SafeRegex.find(t.regex(), text)) continue;
			tagCooldown.put(key, System.currentTimeMillis());
			m.reply(cut(t.content(), 2000)).setAllowedMentions(List.of()).mentionRepliedUser(false).queue(ok -> { }, err -> { });
			countUse(t.id());
			return;
		}
	}

	private final class Listener extends ListenerAdapter {
		@Override
		public void onMessageReceived(MessageReceivedEvent event) {
			received(event);
		}

		@Override
		public void onMessageUpdate(MessageUpdateEvent event) {
			updated(event);
		}

		@Override
		public void onMessageDelete(MessageDeleteEvent event) {
			deleted(event);
		}

		@Override
		public void onSlashCommandInteraction(SlashCommandInteractionEvent event) {
			slash(event);
		}

		@Override
		public void onCommandAutoCompleteInteraction(CommandAutoCompleteInteractionEvent event) {
			autocomplete(event);
		}

		@Override
		public void onButtonInteraction(ButtonInteractionEvent event) {
			button(event);
		}

		@Override
		public void onStringSelectInteraction(StringSelectInteractionEvent event) {
			select(event);
		}

		@Override
		public void onModalInteraction(ModalInteractionEvent event) {
			modal(event);
		}
	}

	// ── Small helpers ──────────────────────────────────────────────────────

	static List<String> strings(Array array) throws SQLException {
		if (array == null) return List.of();
		Object[] values = (Object[]) array.getArray();
		List<String> out = new ArrayList<>();
		for (Object v : values) if (v != null) out.add(v.toString());
		return out;
	}

	static List<String> cleanIds(List<String> ids) {
		if (ids == null) return List.of();
		return ids.stream().filter(x -> x != null).map(String::strip).filter(x -> x.matches("\\d{5,25}")).distinct().toList();
	}

	static String cut(String s, int max) {
		if (s == null) return "";
		return s.length() <= max ? s : s.substring(0, Math.max(0, max - 1)) + "…";
	}

	private static Emoji emoji(String s) {
		if (s == null || s.isBlank()) return null;
		try {
			return Emoji.fromFormatted(s.strip());
		} catch (RuntimeException e) {
			return null;
		}
	}
}
