package eu.explorerseden.nicecontrolcenter.panel;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.reflect.TypeToken;
import eu.explorerseden.nicecontrolcenter.Json;
import io.javalin.http.Context;
import io.javalin.http.HttpStatus;
import io.javalin.http.UploadedFile;
import io.javalin.router.JavalinDefaultRoutingApi;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import net.dv8tion.jda.api.entities.Guild;
import net.dv8tion.jda.api.entities.Role;

import static eu.explorerseden.nicecontrolcenter.panel.Web.*;

/** Admin → Support: tickets (read, search, answer), tags, setup and the discord-tickets import. */
final class SupportRoutes {
	private final Support support;
	private final Discord discord;
	private final Db db;
	private final Audit audit;
	private final Jobs jobs;
	private final Path importDir;

	SupportRoutes(Support support, Discord discord, Db db, Audit audit, Jobs jobs, Path dataDir) {
		this.support = support;
		this.discord = discord;
		this.db = db;
		this.audit = audit;
		this.jobs = jobs;
		this.importDir = dataDir.resolve("support");
	}

	private static Long time(String s) {
		if (s == null || s.isBlank()) return null;
		try {
			return Long.parseLong(s.strip());
		} catch (NumberFormatException e) {
			return null;
		}
	}

	private static int id(Context ctx) {
		try {
			return Integer.parseInt(ctx.pathParam("id"));
		} catch (NumberFormatException e) {
			return -1;
		}
	}

	private boolean noDb(Context ctx) {
		if (support.ready()) return false;
		error(ctx, HttpStatus.SERVICE_UNAVAILABLE, db == null ? "Support needs the database (DB_URL)." : "The database isn't reachable right now.");
		return true;
	}

	/** Text channels, categories and roles of the Discord server, for the pickers. */
	static Map<String, Object> guildLists(Discord discord) {
		Map<String, Object> out = new LinkedHashMap<>();
		Guild g = discord.guild();
		List<Map<String, String>> channels = new ArrayList<>();
		List<Map<String, String>> categories = new ArrayList<>();
		List<Map<String, String>> roles = new ArrayList<>();
		if (g != null) {
			g.getTextChannels().forEach(c -> channels.add(Map.of("id", c.getId(), "name", c.getName(), "parent", c.getParentCategory() == null ? "" : c.getParentCategory().getName())));
			g.getCategories().forEach(c -> categories.add(Map.of("id", c.getId(), "name", c.getName())));
			for (Role r : g.getRoles()) {
				if (r.isPublicRole() || r.isManaged()) continue;
				roles.add(Map.of("id", r.getId(), "name", r.getName(), "color", r.getColors().getPrimary() == null ? "" : String.format("#%06x", r.getColors().getPrimaryRaw() & 0xFFFFFF)));
			}
		}
		out.put("connected", g != null);
		out.put("server", g == null ? "" : g.getName());
		out.put("channels", channels);
		out.put("categories", categories);
		out.put("roles", roles);
		return out;
	}

	void register(JavalinDefaultRoutingApi routes) {
		routes.get("/api/support/tickets", guard(Permissions.SUPPORT_VIEW, (ctx, me) -> {
			if (noDb(ctx)) return;
			Integer category = null;
			try {
				String c = ctx.queryParam("category");
				if (c != null && !c.isBlank()) category = Integer.parseInt(c);
			} catch (NumberFormatException e) {
				// All categories.
			}
			int offset = 0;
			try {
				offset = Integer.parseInt(String.valueOf(ctx.queryParam("offset")));
			} catch (NumberFormatException e) {
				// First page.
			}
			Map<String, Object> out = new LinkedHashMap<>();
			out.put("tickets", support.tickets(ctx.queryParam("status"), category, ctx.queryParam("claimed"), ctx.queryParam("q"), time(ctx.queryParam("from")),
					time(ctx.queryParam("to")), 50, offset));
			out.put("categories", support.categories().stream().map(c -> Map.of("id", c.id(), "name", c.name(), "emoji", c.emoji())).toList());
			out.put("enabled", support.settings().enabled);
			json(ctx, out);
		}));

		routes.get("/api/support/tickets/{id}", guard(Permissions.SUPPORT_VIEW, (ctx, me) -> {
			if (noDb(ctx)) return;
			Map<String, Object> t = support.ticket(id(ctx));
			if (t == null) {
				error(ctx, HttpStatus.NOT_FOUND, "No such ticket.");
				return;
			}
			Object channelId = t.get("channelId");
			Guild g = discord.guild();
			t.put("channelUrl", channelId == null || g == null || !"open".equals(((Support.TicketRow) t.get("ticket")).status()) ? null
					: "https://discord.com/channels/" + g.getId() + "/" + channelId);
			t.put("tags", support.tags().stream().map(x -> Map.of("name", x.name(), "content", x.content())).toList());
			json(ctx, t);
		}));

		routes.get("/api/support/tickets/{id}/transcript", guard(Permissions.SUPPORT_VIEW, (ctx, me) -> {
			if (noDb(ctx)) return;
			String html = support.transcript(id(ctx));
			if (html == null) {
				error(ctx, HttpStatus.NOT_FOUND, "No such ticket.");
				return;
			}
			Map<String, Object> t = support.ticket(id(ctx));
			int number = ((Support.TicketRow) t.get("ticket")).number();
			ctx.header("Content-Disposition", "attachment; filename=\"ticket-" + number + ".html\"").header("X-Content-Type-Options", "nosniff")
					.contentType("text/html; charset=utf-8").result(html.getBytes(StandardCharsets.UTF_8));
		}));

		routes.get("/api/support/tickets/{id}/files/{name}", guard(Permissions.SUPPORT_VIEW, (ctx, me) -> {
			Path file = support.attachment(id(ctx), ctx.pathParam("name"));
			if (file == null) {
				error(ctx, HttpStatus.NOT_FOUND, "This file wasn't kept.");
				return;
			}
			String name = file.getFileName().toString();
			String lower = name.toLowerCase(Locale.ROOT);
			String type = lower.endsWith(".png") ? "image/png" : lower.matches(".*\\.jpe?g$") ? "image/jpeg" : lower.endsWith(".gif") ? "image/gif"
					: lower.endsWith(".webp") ? "image/webp" : null;
			ctx.header("X-Content-Type-Options", "nosniff").header("Content-Security-Policy", "default-src 'none'");
			if (type == null) {
				ctx.header("Content-Disposition", "attachment; filename=\"" + name.replace("\"", "") + "\"").contentType("application/octet-stream");
			} else ctx.contentType(type);
			ctx.result(Files.newInputStream(file));
		}));

		routes.post("/api/support/tickets/{id}/send", guard(Permissions.SUPPORT_REPLY, (ctx, me) -> {
			if (noDb(ctx)) return;
			String text = str(body(ctx), "text");
			String problem = support.send(id(ctx), me.name(), text);
			if (problem == null) audit.log(me.name(), "support.send", "ticket " + id(ctx) + ": " + Support.cut(text.replace('\n', ' '), 120), clientIp(ctx));
			result(ctx, problem);
		}));

		routes.post("/api/support/tickets/{id}/claim", guard(Permissions.SUPPORT_REPLY, (ctx, me) -> {
			if (noDb(ctx)) return;
			String problem = support.claim(id(ctx), me.name(), null);
			if (problem == null) audit.log(me.name(), "support.claim", "ticket " + id(ctx), clientIp(ctx));
			result(ctx, problem);
		}));

		routes.post("/api/support/tickets/{id}/release", guard(Permissions.SUPPORT_REPLY, (ctx, me) -> {
			if (noDb(ctx)) return;
			String problem = support.release(id(ctx), me.name());
			if (problem == null) audit.log(me.name(), "support.release", "ticket " + id(ctx), clientIp(ctx));
			result(ctx, problem);
		}));

		routes.post("/api/support/tickets/{id}/close", guard(Permissions.SUPPORT_REPLY, (ctx, me) -> {
			if (noDb(ctx)) return;
			String reason = str(body(ctx), "reason");
			String problem = support.close(id(ctx), me.name(), reason);
			if (problem == null) audit.log(me.name(), "support.close", "ticket " + id(ctx) + (reason.isBlank() ? "" : ": " + reason), clientIp(ctx));
			result(ctx, problem);
		}));

		routes.post("/api/support/tickets/{id}/reopen", guard(Permissions.SUPPORT_REPLY, (ctx, me) -> {
			if (noDb(ctx)) return;
			String problem = support.reopen(id(ctx), me.name());
			if (problem == null) audit.log(me.name(), "support.reopen", "ticket " + id(ctx), clientIp(ctx));
			result(ctx, problem);
		}));

		routes.get("/api/support/tags", guard(Permissions.SUPPORT_VIEW, (ctx, me) -> {
			if (noDb(ctx)) return;
			Map<String, Object> out = new LinkedHashMap<>();
			out.put("tags", support.tags());
			out.put("guild", guildLists(discord));
			out.put("chatChannelId", discord.chatChannelId());
			json(ctx, out);
		}));

		routes.post("/api/support/tags", guard(Permissions.SUPPORT_MANAGE, (ctx, me) -> {
			if (noDb(ctx)) return;
			List<Support.Tag> tags;
			try {
				JsonElement raw = body(ctx).get("tags");
				tags = Json.GSON.fromJson(raw, new TypeToken<List<Support.Tag>>() { }.getType());
			} catch (RuntimeException e) {
				tags = null;
			}
			if (tags == null) {
				error(ctx, HttpStatus.BAD_REQUEST, "Unreadable tags");
				return;
			}
			String problem = support.saveTags(tags);
			if (problem != null) {
				error(ctx, HttpStatus.BAD_REQUEST, problem);
				return;
			}
			audit.log(me.name(), "support.tags", tags.size() + " tag" + (tags.size() == 1 ? "" : "s"), clientIp(ctx));
			json(ctx, Map.of("ok", true));
		}));

		routes.post("/api/support/regex-test", guard(Permissions.SUPPORT_VIEW, (ctx, me) -> {
			JsonObject b = body(ctx);
			String regex = str(b, "regex");
			String problem = SafeRegex.problem(regex);
			Map<String, Object> out = new LinkedHashMap<>();
			if (problem != null) out.put("error", problem);
			else out.put("match", !regex.isBlank() && SafeRegex.find(regex, str(b, "text")));
			json(ctx, out);
		}));

		routes.get("/api/support/setup", guard(Permissions.SUPPORT_MANAGE, (ctx, me) -> {
			Map<String, Object> out = new LinkedHashMap<>();
			out.put("settings", support.settings());
			out.put("categories", support.ready() ? support.categories() : List.of());
			out.put("problems", support.problems());
			out.put("guild", guildLists(discord));
			out.put("membersIntent", discord.membersIntent());
			out.put("inviteUrl", discord.inviteUrl());
			json(ctx, out);
		}));

		routes.post("/api/support/setup", guard(Permissions.SUPPORT_MANAGE, (ctx, me) -> {
			if (noDb(ctx)) return;
			JsonObject b = body(ctx);
			Support.Settings next;
			List<Support.CategoryDef> cats;
			try {
				next = Json.GSON.fromJson(b.get("settings"), Support.Settings.class);
				cats = Json.GSON.fromJson(b.get("categories"), new TypeToken<List<Support.CategoryDef>>() { }.getType());
			} catch (RuntimeException e) {
				next = null;
				cats = null;
			}
			if (next == null || cats == null) {
				error(ctx, HttpStatus.BAD_REQUEST, "Unreadable settings");
				return;
			}
			// Gson leaves missing lists null.
			List<Support.CategoryDef> clean = new ArrayList<>();
			for (Support.CategoryDef c : cats) {
				clean.add(new Support.CategoryDef(c.id(), c.name(), c.emoji() == null ? "" : c.emoji(), c.description() == null ? "" : c.description(),
						c.discordCategoryId() == null ? "" : c.discordCategoryId(), c.staffRoleIds() == null ? List.of() : c.staffRoleIds(), c.channelName(),
						c.openingMessage() == null ? "" : c.openingMessage(), c.questions() == null ? List.of() : c.questions(), c.sort(), c.enabled()));
			}
			String problem = support.check(next);
			if (problem == null) problem = support.saveCategories(clean);
			if (problem == null) problem = support.save(next);
			if (problem != null) {
				error(ctx, HttpStatus.BAD_REQUEST, problem);
				return;
			}
			audit.log(me.name(), "support.setup", (next.enabled ? "on" : "off") + ", " + clean.size() + " categor" + (clean.size() == 1 ? "y" : "ies"), clientIp(ctx));
			json(ctx, Map.of("ok", true));
		}));

		routes.post("/api/support/post", guard(Permissions.SUPPORT_MANAGE, (ctx, me) -> {
			if (noDb(ctx)) return;
			String problem = support.postPanel();
			if (problem == null) audit.log(me.name(), "support.post", "ticket message", clientIp(ctx));
			result(ctx, problem);
		}));

		routes.post("/api/support/import", guard(Permissions.SUPPORT_MANAGE, (ctx, me) -> {
			if (noDb(ctx)) return;
			String url = ctx.formParam("url");
			String user = ctx.formParam("user");
			String password = ctx.formParam("password");
			String key = ctx.formParam("key");
			UploadedFile upload = ctx.uploadedFile("file");
			Path sqlite = null;
			if (upload != null && upload.size() > 0) {
				Files.createDirectories(importDir);
				sqlite = importDir.resolve("import-" + System.currentTimeMillis() + ".sqlite");
				try (InputStream in = upload.content()) {
					Files.copy(in, sqlite, StandardCopyOption.REPLACE_EXISTING);
				}
			}
			if (sqlite == null && (url == null || url.isBlank())) {
				error(ctx, HttpStatus.BAD_REQUEST, "Give the discord-tickets database address, or upload its SQLite file.");
				return;
			}
			Path file = sqlite;
			audit.log(me.name(), "support.import", file != null ? "SQLite file " + upload.filename() : "from " + url.replaceAll("//[^@/]*@", "//…@"), clientIp(ctx));
			Jobs.Job job = jobs.submit("support-import", "Importing discord-tickets", me.name(), () -> {
				try {
					Map<String, Object> result = SupportImport.run(db, url, user, password, file, key);
					System.out.println("[panel] Support: discord-tickets import by " + me.name() + ": " + result);
					return result;
				} finally {
					if (file != null) Files.deleteIfExists(file);
				}
			});
			json(ctx, Map.of("job", job.id));
		}));
	}
}
