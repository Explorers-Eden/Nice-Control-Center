package eu.explorerseden.nicecontrolcenter.panel;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import eu.explorerseden.nicecontrolcenter.Json;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Imports the archive of the discord-tickets bot (categories with questions, tags, tickets with answers and
 * every archived message). discord-tickets encrypts names and texts with Cryptr (ENCRYPTION_KEY); plain
 * values (DISABLE_ENCRYPTION) are kept as they are. Safe to run again: what's imported already is skipped.
 */
final class SupportImport {
	static final String SOURCE = "discord-tickets";

	/** Cryptr 6: hex(salt 64 | iv 16 | tag 16 | ciphertext), AES-256-GCM, key = PBKDF2-HMAC-SHA512(secret, salt, 100000, 32). */
	static final class Cryptr {
		private final char[] secret;

		Cryptr(String secret) {
			this.secret = secret == null ? new char[0] : secret.toCharArray();
		}

		static boolean looksEncrypted(String value) {
			return value != null && value.length() >= 2 * 97 && value.length() % 2 == 0 && value.chars().allMatch(c -> c >= '0' && c <= '9' || c >= 'a' && c <= 'f');
		}

		/** The plain text, or the value itself when it isn't encrypted. Throws AEADBadTagException for a wrong key. */
		String decrypt(String value) throws Exception {
			if (!looksEncrypted(value)) return value;
			if (secret.length == 0) throw new AEADBadTagException("no key");
			byte[] all = HexFormat.of().parseHex(value);
			byte[] salt = java.util.Arrays.copyOfRange(all, 0, 64);
			byte[] iv = java.util.Arrays.copyOfRange(all, 64, 80);
			byte[] tag = java.util.Arrays.copyOfRange(all, 80, 96);
			byte[] data = java.util.Arrays.copyOfRange(all, 96, all.length);
			byte[] key = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA512").generateSecret(new PBEKeySpec(secret, salt, 100_000, 256)).getEncoded();
			Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
			cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, iv));
			cipher.update(data);
			return new String(cipher.doFinal(tag), StandardCharsets.UTF_8);
		}
	}

	private enum Dialect { MYSQL, POSTGRES, SQLITE }

	private final Db db;
	private final Cryptr cryptr;
	private final ExecutorService pool;
	private Dialect dialect;
	private int tickets;
	private int skipped;
	private int messages;
	private int categories;
	private int tags;

	private SupportImport(Db db, String key) {
		this.db = db;
		this.cryptr = new Cryptr(key == null ? "" : key.strip());
		this.pool = Executors.newFixedThreadPool(Math.max(2, Runtime.getRuntime().availableProcessors() - 1));
	}

	/**
	 * Runs the import (inside a panel job). url: a JDBC URL or discord-tickets' own DB_CONNECTION_URL
	 * (mysql://user:pass@host:port/db, postgresql://…), or null with sqlite set to an uploaded file.
	 */
	static Map<String, Object> run(Db db, String url, String user, String password, Path sqlite, String key) throws Exception {
		SupportImport imp = new SupportImport(db, key);
		try (Connection src = imp.connect(url, user, password, sqlite)) {
			return imp.importAll(src);
		} finally {
			imp.pool.shutdownNow();
		}
	}

	private Connection connect(String url, String user, String password, Path sqlite) throws SQLException {
		if (sqlite != null) {
			if (!Files.isRegularFile(sqlite)) throw new SQLException("The uploaded SQLite file is gone, upload it again.");
			dialect = Dialect.SQLITE;
			Properties p = new Properties();
			p.setProperty("open_mode", "1"); // read only
			return DriverManager.getConnection("jdbc:sqlite:" + sqlite.toAbsolutePath(), p);
		}
		if (url == null || url.isBlank()) throw new SQLException("Give the discord-tickets database address, or upload its SQLite file.");
		url = url.strip();
		Properties p = new Properties();
		if (user != null && !user.isBlank()) p.setProperty("user", user.strip());
		if (password != null && !password.isEmpty()) p.setProperty("password", password);
		if (!url.startsWith("jdbc:")) {
			// Prisma style: mysql://user:pass@host:3306/tickets
			URI uri = URI.create(url);
			String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
			if (uri.getRawUserInfo() != null) {
				String[] parts = uri.getRawUserInfo().split(":", 2);
				p.setProperty("user", URLDecoder.decode(parts[0], StandardCharsets.UTF_8));
				if (parts.length > 1) p.setProperty("password", URLDecoder.decode(parts[1], StandardCharsets.UTF_8));
			}
			String hostPort = uri.getHost() + (uri.getPort() > 0 ? ":" + uri.getPort() : "");
			String path = uri.getRawPath() == null ? "" : uri.getRawPath();
			url = switch (scheme) {
				case "mysql", "mariadb" -> "jdbc:mariadb://" + hostPort + path;
				case "postgres", "postgresql" -> "jdbc:postgresql://" + hostPort + path;
				case "file" -> "jdbc:sqlite:" + path;
				default -> throw new SQLException("Unknown database address " + scheme + "://… (mysql://, postgresql:// or a jdbc: URL).");
			};
		}
		if (url.startsWith("jdbc:mysql:")) url = "jdbc:mariadb:" + url.substring("jdbc:mysql:".length());
		dialect = url.startsWith("jdbc:postgresql:") ? Dialect.POSTGRES : url.startsWith("jdbc:sqlite:") ? Dialect.SQLITE : Dialect.MYSQL;
		Connection c = DriverManager.getConnection(url, p);
		c.setReadOnly(true);
		return c;
	}

	private String q(String name) {
		return dialect == Dialect.MYSQL ? "`" + name + "`" : "\"" + name + "\"";
	}

	private Map<String, Object> importAll(Connection src) throws Exception {
		Jobs.progress("Checking the key…");
		checkKey(src);
		Map<Integer, Integer> categoryIds = importCategories(src);
		importTags(src);
		importTickets(src, categoryIds);
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("categories", categories);
		out.put("tags", tags);
		out.put("tickets", tickets);
		out.put("skipped", skipped);
		out.put("messages", messages);
		return out;
	}

	/** Decrypts one encrypted value first, so a wrong key fails right away and clearly. */
	private void checkKey(Connection src) throws Exception {
		String sample = null;
		try (PreparedStatement st = src.prepareStatement("SELECT " + q("content") + " FROM " + q("archivedMessages") + " LIMIT 20"); ResultSet rs = st.executeQuery()) {
			while (rs.next() && sample == null) if (Cryptr.looksEncrypted(rs.getString(1))) sample = rs.getString(1);
		} catch (SQLException e) {
			throw new SQLException("This doesn't look like a discord-tickets database (no archivedMessages table): " + e.getMessage());
		}
		if (sample == null) return;
		try {
			cryptr.decrypt(sample);
		} catch (AEADBadTagException e) {
			throw new IllegalArgumentException("The ENCRYPTION_KEY doesn't fit: the archive can't be read with it. Copy it exactly from discord-tickets' .env.");
		}
	}

	private Map<Integer, Integer> importCategories(Connection src) throws Exception {
		Jobs.progress("Categories…");
		Map<Integer, List<Support.Question>> questions = new HashMap<>();
		try (PreparedStatement st = src.prepareStatement("SELECT * FROM " + q("questions") + " ORDER BY " + q("categoryId") + ", " + q("order")); ResultSet rs = st.executeQuery()) {
			while (rs.next()) {
				String type = rs.getString("type");
				if (type != null && !type.equalsIgnoreCase("TEXT")) continue; // menus have no form field here
				questions.computeIfAbsent(rs.getInt("categoryId"), k -> new ArrayList<>()).add(new Support.Question(Support.cut(rs.getString("label"), 45),
						rs.getInt("style") == 1 ? "short" : "long", rs.getBoolean("required"), rs.getString("placeholder")));
			}
		}
		Map<Integer, Integer> ids = new HashMap<>();
		try (Connection c = db.connection(); PreparedStatement st = src.prepareStatement("SELECT * FROM " + q("categories") + " ORDER BY " + q("id")); ResultSet rs = st.executeQuery()) {
			while (rs.next()) {
				int oldId = rs.getInt("id");
				String name = rs.getString("name");
				Integer existing = null;
				try (PreparedStatement find = c.prepareStatement("SELECT id FROM support_categories WHERE (source = ? AND source_id = ?) OR lower(name) = lower(?) ORDER BY (source = ?) DESC LIMIT 1")) {
					find.setString(1, SOURCE);
					find.setString(2, String.valueOf(oldId));
					find.setString(3, name);
					find.setString(4, SOURCE);
					try (ResultSet f = find.executeQuery()) {
						if (f.next()) existing = f.getInt(1);
					}
				}
				if (existing != null) {
					ids.put(oldId, existing);
					continue;
				}
				List<String> roles = new ArrayList<>();
				try {
					JsonElement staff = JsonParser.parseString(String.valueOf(rs.getString("staffRoles")));
					if (staff.isJsonArray()) staff.getAsJsonArray().forEach(e -> roles.add(e.getAsString()));
				} catch (RuntimeException e) {
					// No staff roles then.
				}
				String channelName = String.valueOf(rs.getString("channelName")).replace("{num}", "{number}").replace("{username}", "{name}").replace("{nickname}", "{name}");
				List<Support.Question> qs = questions.getOrDefault(oldId, List.of());
				if (qs.size() > 5) qs = qs.subList(0, 5);
				try (PreparedStatement ins = c.prepareStatement("INSERT INTO support_categories (name, emoji, description, discord_category_id, staff_role_ids, channel_name, opening_message, questions, sort, enabled, source, source_id) "
						+ "VALUES (?,?,?,?,?,?,?,?::jsonb,(SELECT coalesce(max(sort),0)+1 FROM support_categories),TRUE,?,?) RETURNING id")) {
					ins.setString(1, Support.cut(name, 80));
					ins.setString(2, nz(rs.getString("emoji")));
					ins.setString(3, nz(rs.getString("description")));
					ins.setString(4, nz(rs.getString("discordCategory")));
					ins.setArray(5, c.createArrayOf("text", Support.cleanIds(roles).toArray()));
					ins.setString(6, channelName.isBlank() || "null".equals(channelName) ? "{category}-{number}" : channelName);
					ins.setString(7, nz(rs.getString("openingMessage")));
					ins.setString(8, Json.GSON.toJson(qs));
					ins.setString(9, SOURCE);
					ins.setString(10, String.valueOf(oldId));
					try (ResultSet r = ins.executeQuery()) {
						r.next();
						ids.put(oldId, r.getInt(1));
						categories++;
					}
				}
			}
		}
		return ids;
	}

	private void importTags(Connection src) throws SQLException {
		Jobs.progress("Tags…");
		// discord-tickets answers with tags on its own in the guild's autoTag channels.
		List<String> autoChannels = new ArrayList<>();
		try (PreparedStatement st = src.prepareStatement("SELECT " + q("autoTag") + " FROM " + q("guilds")); ResultSet rs = st.executeQuery()) {
			while (rs.next()) {
				try {
					JsonElement e = JsonParser.parseString(String.valueOf(rs.getString(1)));
					if (e.isJsonArray()) e.getAsJsonArray().forEach(x -> autoChannels.add(x.getAsString()));
				} catch (RuntimeException ex) {
					// None.
				}
			}
		} catch (SQLException e) {
			// Older schema without autoTag.
		}
		try (Connection c = db.connection(); PreparedStatement st = src.prepareStatement("SELECT * FROM " + q("tags")); ResultSet rs = st.executeQuery()) {
			while (rs.next()) {
				String name = String.valueOf(rs.getString("name")).strip().toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9_-]+", "-");
				if (name.length() > 32) name = name.substring(0, 32);
				if (name.isBlank()) continue;
				String regex = rs.getString("regex");
				if (regex != null && (regex.isBlank() || SafeRegex.problem(regex) != null)) regex = null;
				try (PreparedStatement ins = c.prepareStatement("INSERT INTO support_tags (name, content, regex, auto, channel_ids) VALUES (?,?,?,?,?) ON CONFLICT (name) DO NOTHING")) {
					ins.setString(1, name);
					ins.setString(2, Support.cut(nz(rs.getString("content")), 2000));
					ins.setString(3, regex);
					ins.setBoolean(4, regex != null);
					ins.setArray(5, c.createArrayOf("text", regex == null ? new Object[0] : Support.cleanIds(autoChannels).toArray()));
					tags += ins.executeUpdate();
				}
			}
		}
	}

	private record Author(String name, String avatar, boolean bot) {
	}

	private void importTickets(Connection src, Map<Integer, Integer> categoryIds) throws Exception {
		Map<Integer, String> categoryNames = new HashMap<>();
		try (PreparedStatement st = src.prepareStatement("SELECT " + q("id") + ", " + q("name") + " FROM " + q("categories")); ResultSet rs = st.executeQuery()) {
			while (rs.next()) categoryNames.put(rs.getInt(1), rs.getString(2));
		}
		Map<String, String> questionLabels = new HashMap<>();
		try (PreparedStatement st = src.prepareStatement("SELECT " + q("id") + ", " + q("label") + " FROM " + q("questions")); ResultSet rs = st.executeQuery()) {
			while (rs.next()) questionLabels.put(rs.getString(1), rs.getString(2));
		}
		List<String> ids = new ArrayList<>();
		try (PreparedStatement st = src.prepareStatement("SELECT " + q("id") + " FROM " + q("tickets") + " ORDER BY " + q("number")); ResultSet rs = st.executeQuery()) {
			while (rs.next()) ids.add(rs.getString(1));
		}
		java.util.Set<String> done = new java.util.HashSet<>();
		try (Connection c = db.connection(); PreparedStatement st = c.prepareStatement("SELECT source_id FROM support_tickets WHERE source = ?")) {
			st.setString(1, SOURCE);
			try (ResultSet rs = st.executeQuery()) {
				while (rs.next()) done.add(rs.getString(1));
			}
		}
		int i = 0;
		for (String id : ids) {
			i++;
			if (done.contains(id)) {
				skipped++;
				continue;
			}
			Jobs.progress("Ticket " + i + " of " + ids.size() + " (" + messages + " messages so far)…");
			importTicket(src, id, categoryIds, categoryNames, questionLabels);
		}
	}

	private void importTicket(Connection src, String id, Map<Integer, Integer> categoryIds, Map<Integer, String> categoryNames, Map<String, String> questionLabels) throws Exception {
		// Names and avatars as they were in this ticket.
		Map<String, Future<Author>> authors = new HashMap<>();
		try (PreparedStatement st = src.prepareStatement("SELECT * FROM " + q("archivedUsers") + " WHERE " + q("ticketId") + " = ?")) {
			st.setString(1, id);
			try (ResultSet rs = st.executeQuery()) {
				while (rs.next()) {
					String display = rs.getString("displayName");
					String username = rs.getString("username");
					String avatar = rs.getString("avatar");
					String userId = rs.getString("userId");
					boolean bot = rs.getBoolean("bot");
					authors.put(userId, pool.submit(() -> {
						String name = display == null ? null : cryptr.decrypt(display);
						if (name == null || name.isBlank()) name = username == null ? null : cryptr.decrypt(username);
						return new Author(name == null || name.isBlank() ? userId : name, avatarUrl(userId, avatar), bot);
					}));
				}
			}
		}
		Integer oldCategory;
		String createdBy;
		String claimedBy;
		String closedBy;
		Future<String> topic;
		Future<String> reason;
		Timestamp created;
		Timestamp closedAt;
		Timestamp lastMessage;
		boolean wasOpen;
		int number;
		try (PreparedStatement st = src.prepareStatement("SELECT * FROM " + q("tickets") + " WHERE " + q("id") + " = ?")) {
			st.setString(1, id);
			try (ResultSet rs = st.executeQuery()) {
				if (!rs.next()) return;
				oldCategory = (Integer) intOrNull(rs.getObject("categoryId"));
				createdBy = rs.getString("createdById");
				claimedBy = rs.getString("claimedById");
				closedBy = rs.getString("closedById");
				String t = rs.getString("topic");
				String r = rs.getString("closedReason");
				topic = pool.submit(() -> t == null ? null : cryptr.decrypt(t));
				reason = pool.submit(() -> r == null ? null : cryptr.decrypt(r));
				created = time(rs.getObject("createdAt"));
				closedAt = time(rs.getObject("closedAt"));
				lastMessage = time(rs.getObject("lastMessageAt"));
				wasOpen = rs.getBoolean("open");
				number = rs.getInt("number");
			}
		}
		List<Future<Map<String, String>>> answers = new ArrayList<>();
		try (PreparedStatement st = src.prepareStatement("SELECT * FROM " + q("questionAnswers") + " WHERE " + q("ticketId") + " = ? ORDER BY " + q("id"))) {
			st.setString(1, id);
			try (ResultSet rs = st.executeQuery()) {
				while (rs.next()) {
					String label = questionLabels.getOrDefault(rs.getString("questionId"), "Question");
					String value = rs.getString("value");
					answers.add(pool.submit(() -> Map.of("question", label, "answer", value == null ? "" : nz(cryptr.decrypt(value)))));
				}
			}
		}
		record Msg(String id, String authorId, Future<String> content, Timestamp at, boolean deleted, boolean edited) {
		}
		List<Msg> msgs = new ArrayList<>();
		try (PreparedStatement st = src.prepareStatement("SELECT * FROM " + q("archivedMessages") + " WHERE " + q("ticketId") + " = ? ORDER BY " + q("createdAt"))) {
			st.setString(1, id);
			try (ResultSet rs = st.executeQuery()) {
				while (rs.next()) {
					String content = rs.getString("content");
					msgs.add(new Msg(rs.getString("id"), rs.getString("authorId"), pool.submit(() -> content == null ? "" : cryptr.decrypt(content)), time(rs.getObject("createdAt")),
							rs.getBoolean("deleted"), rs.getBoolean("edited")));
				}
			}
		}
		Map<String, Author> who = new HashMap<>();
		for (Map.Entry<String, Future<Author>> e : authors.entrySet()) who.put(e.getKey(), e.getValue().get());
		Author opener = who.getOrDefault(createdBy, new Author(createdBy, null, false));
		if (created == null) created = msgs.isEmpty() || msgs.get(0).at() == null ? new Timestamp(0) : msgs.get(0).at();
		Timestamp last = lastMessage != null ? lastMessage : closedAt != null ? closedAt : created;
		String closeReason = reason.get();
		if (wasOpen) closeReason = closeReason == null ? "still open when imported" : closeReason + " (still open when imported)";
		List<Map<String, String>> answerList = new ArrayList<>();
		for (Future<Map<String, String>> a : answers) answerList.add(a.get());
		try (Connection c = db.connection()) {
			c.setAutoCommit(false);
			int ticketId;
			try (PreparedStatement ins = c.prepareStatement("INSERT INTO support_tickets (number, category_id, category_name, opener_id, opener_name, opener_avatar, claimed_by_id, claimed_by_name, topic, answers, "
					+ "status, opened_at, closed_at, closed_by, close_reason, last_activity, source, source_id) VALUES (?,?,?,?,?,?,?,?,?,?::jsonb,'closed',?,?,?,?,?,?,?) "
					+ "ON CONFLICT DO NOTHING RETURNING id")) {
				ins.setInt(1, number);
				Integer catId = oldCategory == null ? null : categoryIds.get(oldCategory);
				if (catId == null) ins.setNull(2, java.sql.Types.INTEGER);
				else ins.setInt(2, catId);
				ins.setString(3, oldCategory == null ? "" : nz(categoryNames.get(oldCategory)));
				ins.setString(4, createdBy);
				ins.setString(5, opener.name());
				ins.setString(6, opener.avatar());
				ins.setString(7, claimedBy);
				ins.setString(8, claimedBy == null ? null : who.getOrDefault(claimedBy, new Author(claimedBy, null, false)).name());
				ins.setString(9, topic.get());
				ins.setString(10, Json.GSON.toJson(answerList));
				ins.setTimestamp(11, created);
				ins.setTimestamp(12, closedAt != null ? closedAt : last);
				ins.setString(13, closedBy == null ? null : who.getOrDefault(closedBy, new Author(closedBy, null, false)).name());
				ins.setString(14, closeReason);
				ins.setTimestamp(15, last);
				ins.setString(16, SOURCE);
				ins.setString(17, id);
				try (ResultSet rs = ins.executeQuery()) {
					if (!rs.next()) {
						skipped++;
						c.rollback();
						return;
					}
					ticketId = rs.getInt(1);
				}
			}
			try (PreparedStatement ins = c.prepareStatement("INSERT INTO support_messages (ticket_id, discord_message_id, author_id, author_name, author_avatar, staff, bot, content, embeds, attachments, created_at, edited_at, deleted) "
					+ "VALUES (?,?,?,?,?,?,?,?,?::jsonb,?::jsonb,?,?,?) ON CONFLICT (discord_message_id) WHERE discord_message_id IS NOT NULL DO NOTHING")) {
				for (Msg m : msgs) {
					Author a = who.getOrDefault(m.authorId(), new Author(m.authorId(), null, false));
					String[] parts = message(m.content().get());
					Timestamp at = m.at() == null ? created : m.at();
					ins.setInt(1, ticketId);
					ins.setString(2, m.id());
					ins.setString(3, nz(m.authorId()));
					ins.setString(4, nz(a.name()));
					ins.setString(5, a.avatar());
					ins.setBoolean(6, !a.bot() && m.authorId() != null && !m.authorId().equals(createdBy));
					ins.setBoolean(7, a.bot());
					ins.setString(8, parts[0]);
					ins.setString(9, parts[1]);
					ins.setString(10, parts[2]);
					ins.setTimestamp(11, at);
					ins.setTimestamp(12, m.edited() ? at : null);
					ins.setBoolean(13, m.deleted());
					ins.addBatch();
					messages++;
				}
				ins.executeBatch();
			}
			c.commit();
			tickets++;
		}
	}

	/** discord-tickets keeps a message as JSON {content, embeds, attachments, …}: text, embeds JSON, attachments JSON. */
	static String[] message(String raw) {
		JsonArray embeds = new JsonArray();
		JsonArray attachments = new JsonArray();
		String text = raw == null ? "" : raw;
		try {
			JsonElement parsed = JsonParser.parseString(text);
			if (parsed.isJsonObject()) {
				JsonObject o = parsed.getAsJsonObject();
				text = o.has("content") && o.get("content").isJsonPrimitive() ? o.get("content").getAsString() : "";
				if (o.get("embeds") instanceof JsonArray arr) for (JsonElement e : arr) {
					if (!e.isJsonObject()) continue;
					JsonObject src = e.getAsJsonObject();
					JsonObject out = new JsonObject();
					if (src.has("title") && src.get("title").isJsonPrimitive()) out.addProperty("title", src.get("title").getAsString());
					if (src.has("description") && src.get("description").isJsonPrimitive()) out.addProperty("description", src.get("description").getAsString());
					JsonArray fields = new JsonArray();
					if (src.get("fields") instanceof JsonArray fs) for (JsonElement f : fs) {
						if (!f.isJsonObject()) continue;
						JsonObject fo = new JsonObject();
						fo.addProperty("name", str(f.getAsJsonObject(), "name"));
						fo.addProperty("value", str(f.getAsJsonObject(), "value"));
						fields.add(fo);
					}
					out.add("fields", fields);
					embeds.add(out);
				}
				if (o.get("attachments") instanceof JsonArray arr) for (JsonElement e : arr) {
					if (!e.isJsonObject()) continue;
					JsonObject src = e.getAsJsonObject();
					JsonObject out = new JsonObject();
					String url = str(src, "url");
					String name = str(src, "name");
					if (name.isEmpty() && !url.isEmpty()) name = url.replaceAll("[?#].*$", "").replaceAll("^.*/", "");
					out.addProperty("name", name);
					out.addProperty("url", url);
					if (src.has("size") && src.get("size").isJsonPrimitive()) out.addProperty("size", src.get("size").getAsLong());
					String type = str(src, "contentType");
					if (type.isEmpty() && name.matches("(?i).*\\.(png|jpe?g|gif|webp)$")) type = "image/" + name.replaceAll("^.*\\.", "").toLowerCase(Locale.ROOT).replace("jpg", "jpeg");
					out.addProperty("contentType", type);
					attachments.add(out);
				}
			}
		} catch (RuntimeException e) {
			// Plain text.
		}
		return new String[] { text, embeds.toString(), attachments.toString() };
	}

	private static String str(JsonObject o, String key) {
		JsonElement e = o.get(key);
		return e == null || !e.isJsonPrimitive() ? "" : e.getAsString();
	}

	private static String avatarUrl(String userId, String avatar) {
		if (avatar == null || avatar.isBlank()) return null;
		if (avatar.startsWith("https://")) return avatar;
		return "https://cdn.discordapp.com/avatars/" + userId + "/" + avatar + ".png";
	}

	private static Object intOrNull(Object o) {
		return o instanceof Number n ? Integer.valueOf(n.intValue()) : null;
	}

	/** Dates as the databases give them: timestamps, milliseconds (Prisma on SQLite) or ISO text. */
	static Timestamp time(Object o) {
		if (o == null) return null;
		if (o instanceof Timestamp t) return t;
		if (o instanceof java.util.Date d) return new Timestamp(d.getTime());
		if (o instanceof java.time.LocalDateTime l) return Timestamp.valueOf(l);
		if (o instanceof OffsetDateTime odt) return Timestamp.from(odt.toInstant());
		if (o instanceof Number n) {
			long v = n.longValue();
			return new Timestamp(v < 100_000_000_000L ? v * 1000 : v);
		}
		String s = o.toString().strip();
		if (s.matches("\\d+")) return time(Long.parseLong(s));
		try {
			return Timestamp.from(Instant.parse(s));
		} catch (DateTimeParseException e) {
			try {
				return Timestamp.valueOf(s.replace('T', ' ').replace("Z", ""));
			} catch (IllegalArgumentException e2) {
				return null;
			}
		}
	}

	private static String nz(String s) {
		return s == null ? "" : s;
	}
}
