package eu.explorerseden.nicecontrolcenter.panel;

import com.google.gson.JsonObject;
import eu.explorerseden.nicecontrolcenter.Json;
import io.javalin.http.Context;
import io.javalin.http.HttpStatus;
import io.javalin.router.JavalinDefaultRoutingApi;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import net.dv8tion.jda.api.entities.Guild;
import net.dv8tion.jda.api.entities.channel.middleman.GuildMessageChannel;

import static eu.explorerseden.nicecontrolcenter.panel.Web.*;

/** Admin → Moderation: cases, member lookup and actions, server logs, auto-mod, honeypots, setup. */
final class ModerationRoutes {
	private final Moderation mod;
	private final Discord discord;
	private final Audit audit;

	ModerationRoutes(Moderation mod, Discord discord, Audit audit) {
		this.mod = mod;
		this.discord = discord;
		this.audit = audit;
	}

	private static Long time(String s) {
		if (s == null || s.isBlank()) return null;
		try {
			return Long.parseLong(s.strip());
		} catch (NumberFormatException e) {
			return null;
		}
	}

	private static int offset(Context ctx) {
		try {
			return Math.max(0, Integer.parseInt(String.valueOf(ctx.queryParam("offset"))));
		} catch (NumberFormatException e) {
			return 0;
		}
	}

	private boolean noDb(Context ctx) {
		if (mod.ready()) return false;
		error(ctx, HttpStatus.SERVICE_UNAVAILABLE, "Moderation needs the database, and it isn't reachable.");
		return true;
	}

	private static final Set<String> PANEL_ACTIONS = Set.of("warn", "timeout", "untimeout", "kick", "ban", "softban", "unban");

	void register(JavalinDefaultRoutingApi routes) {
		routes.get("/api/mod/cases", guard(Permissions.MOD_VIEW, (ctx, me) -> {
			if (noDb(ctx)) return;
			json(ctx, Map.of("cases", mod.cases(ctx.queryParam("q"), ctx.queryParam("type"), ctx.queryParam("source"), ctx.queryParam("user"), time(ctx.queryParam("from")),
					time(ctx.queryParam("to")), 100, offset(ctx))));
		}));

		routes.post("/api/mod/cases/{id}", guard(Permissions.MOD_ACT, (ctx, me) -> {
			if (noDb(ctx)) return;
			int id;
			try {
				id = Integer.parseInt(ctx.pathParam("id"));
			} catch (NumberFormatException e) {
				error(ctx, HttpStatus.BAD_REQUEST, "No such case.");
				return;
			}
			String reason = str(body(ctx), "reason");
			String problem = mod.editReason(id, reason);
			if (problem == null) audit.log(me.name(), "mod.case", "case " + id + ": " + Support.cut(reason, 120), clientIp(ctx));
			result(ctx, problem);
		}));

		routes.get("/api/mod/members", guard(Permissions.MOD_VIEW, (ctx, me) -> json(ctx, Map.of("members", mod.findMembers(ctx.queryParam("q"))))));

		routes.get("/api/mod/members/{id}", guard(Permissions.MOD_VIEW, (ctx, me) -> {
			String id = ctx.pathParam("id");
			if (!id.matches("\\d{5,25}")) {
				error(ctx, HttpStatus.BAD_REQUEST, "That's not a Discord user ID.");
				return;
			}
			json(ctx, mod.member(id));
		}));

		routes.post("/api/mod/action", guard(Permissions.MOD_ACT, (ctx, me) -> {
			JsonObject b = body(ctx);
			String type = str(b, "type");
			String userId = str(b, "userId").replaceAll("[^0-9]", "");
			if (!PANEL_ACTIONS.contains(type)) {
				error(ctx, HttpStatus.BAD_REQUEST, "Unknown action.");
				return;
			}
			long seconds = 0;
			String duration = str(b, "duration");
			if (!duration.isBlank()) {
				seconds = Moderation.parseDuration(duration);
				if (seconds <= 0) {
					error(ctx, HttpStatus.BAD_REQUEST, "Durations look like 10m, 2h, 1d or 1w.");
					return;
				}
			}
			if ("timeout".equals(type) && seconds == 0) {
				error(ctx, HttpStatus.BAD_REQUEST, "How long should the timeout last?");
				return;
			}
			int days = 0;
			try {
				days = Integer.parseInt(str(b, "deleteDays").isBlank() ? "0" : str(b, "deleteDays"));
			} catch (NumberFormatException e) {
				// None.
			}
			String reason = str(b, "reason");
			int caseId;
			try {
				caseId = mod.act(new Moderation.Act(type, userId, reason, seconds, days, null, null, me.name(), "panel", null, null));
			} catch (IllegalArgumentException | IllegalStateException e) {
				error(ctx, HttpStatus.CONFLICT, e.getMessage());
				return;
			} catch (Exception e) {
				error(ctx, HttpStatus.BAD_GATEWAY, "Discord refused: " + e.getMessage());
				return;
			}
			Map<String, Object> out = new LinkedHashMap<>();
			out.put("ok", true);
			out.put("case", caseId);
			if ("ban".equals(type) && Boolean.TRUE.equals(bool(b, "alsoGame"))) out.put("game", mod.banInGame(userId, reason));
			audit.log(me.name(), "mod." + type, userId + (seconds > 0 ? " for " + Moderation.human(seconds) : "") + (reason.isBlank() ? "" : ": " + Support.cut(reason, 120))
					+ (out.containsKey("game") ? " · " + out.get("game") : ""), clientIp(ctx));
			json(ctx, out);
		}));

		routes.post("/api/mod/purge", guard(Permissions.MOD_ACT, (ctx, me) -> {
			JsonObject b = body(ctx);
			Guild g = discord.guild();
			GuildMessageChannel ch = g == null ? null : g.getChannelById(GuildMessageChannel.class, str(b, "channelId"));
			if (ch == null) {
				error(ctx, HttpStatus.BAD_REQUEST, "Pick a channel the bot can see.");
				return;
			}
			int count;
			try {
				count = Integer.parseInt(str(b, "count"));
			} catch (NumberFormatException e) {
				count = 0;
			}
			if (count < 1 || count > 100) {
				error(ctx, HttpStatus.BAD_REQUEST, "Delete 1 to 100 messages at a time.");
				return;
			}
			String user = str(b, "userId").replaceAll("[^0-9]", "");
			int n = mod.purge(ch, count, user.isEmpty() ? null : user, str(b, "contains"), me.name() + " (panel)");
			audit.log(me.name(), "mod.purge", n + " in #" + ch.getName(), clientIp(ctx));
			json(ctx, Map.of("ok", true, "deleted", n));
		}));

		routes.get("/api/mod/logs", guard(Permissions.MOD_VIEW, (ctx, me) -> {
			if (noDb(ctx)) return;
			json(ctx, Map.of("logs", mod.logs(ctx.queryParam("q"), ctx.queryParam("type"), ctx.queryParam("user"), ctx.queryParam("channel"), time(ctx.queryParam("from")),
					time(ctx.queryParam("to")), 100, offset(ctx)), "guild", SupportRoutes.guildLists(discord)));
		}));

		routes.get("/api/mod/setup", guard(Permissions.MOD_VIEW, (ctx, me) -> {
			Map<String, Object> out = new LinkedHashMap<>();
			out.put("settings", mod.settings());
			out.put("problems", mod.problems());
			out.put("guild", SupportRoutes.guildLists(discord));
			out.put("inviteUrl", discord.inviteUrl());
			json(ctx, out);
		}));

		routes.post("/api/mod/setup", guard(Permissions.MOD_MANAGE, (ctx, me) -> {
			Moderation.Settings next;
			try {
				next = Json.GSON.fromJson(ctx.body(), Moderation.Settings.class);
			} catch (RuntimeException e) {
				next = null;
			}
			if (next == null) {
				error(ctx, HttpStatus.BAD_REQUEST, "Unreadable settings");
				return;
			}
			String problem = mod.save(next);
			if (problem != null) {
				error(ctx, HttpStatus.BAD_REQUEST, problem);
				return;
			}
			audit.log(me.name(), "mod.setup", (next.enabled ? "on" : "off") + ", " + next.honeypots.size() + " honeypot" + (next.honeypots.size() == 1 ? "" : "s"), clientIp(ctx));
			json(ctx, Map.of("ok", true));
		}));

		routes.post("/api/mod/honeypots/create", guard(Permissions.MOD_MANAGE, (ctx, me) -> {
			String name = str(body(ctx), "name");
			String problem = mod.createHoneypot(name);
			if (problem == null) audit.log(me.name(), "mod.honeypot", "created #" + (name.isBlank() ? "do-not-post" : name), clientIp(ctx));
			result(ctx, problem);
		}));

		routes.post("/api/mod/honeypots/warning", guard(Permissions.MOD_MANAGE, (ctx, me) -> {
			String channel = str(body(ctx), "channelId");
			String problem = mod.postWarning(channel);
			if (problem == null) audit.log(me.name(), "mod.honeypot", "warning posted in " + channel, clientIp(ctx));
			result(ctx, problem);
		}));
	}
}
