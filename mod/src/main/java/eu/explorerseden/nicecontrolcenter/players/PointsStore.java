package eu.explorerseden.nicecontrolcenter.players;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import com.mojang.brigadier.exceptions.SimpleCommandExceptionType;

import me.lucko.fabric.api.permissions.v0.Permissions;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.ChatFormatting;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.arguments.GameProfileArgument;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.permissions.PermissionLevel;
import net.minecraft.server.players.NameAndId;
import net.minecraft.world.level.storage.LevelResource;

import eu.explorerseden.nicecontrolcenter.Json;
import eu.explorerseden.nicecontrolcenter.NiceControlCenter;
import eu.explorerseden.nicecontrolcenter.Points;
import eu.explorerseden.nicecontrolcenter.command.Everyone;
import eu.explorerseden.nicecontrolcenter.command.Cmd;
import eu.explorerseden.nicecontrolcenter.compat.CommandTree;

/**
 * The points balances (see {@link Points}): given by Rewards rules and /points, taken by the reward shops and /points.
 * /points (balance and recent changes) and /points top for everyone; give, take and check for admins and command
 * blocks (take fails when they don't have enough, check succeeds when they have at least that many), so games built
 * by hand can pay out and charge points. Server thread.
 */
public final class PointsStore {
	public static final String PERMISSION = "nicecontrolcenter.points.admin";

	private static volatile Points.Settings settings = new Points.Settings().fill();
	private static long modified = -1;
	private static Points.Data data = new Points.Data();
	private static Path dataFile;
	private static boolean dirty;

	private PointsStore() {
	}

	public static Path file() {
		return FabricLoader.getInstance().getConfigDir().resolve(Points.FILE);
	}

	public static Points.Settings settings() {
		return settings;
	}

	public static void register() {
		// Only with the panel (PanelFeatures): the plain mod has no such command.
		if (eu.explorerseden.nicecontrolcenter.core.PanelFeatures.on()) CommandTree.onRegister(d -> commands(d));
		ServerLifecycleEvents.SERVER_STARTED.register(server -> {
			modified = -1;
			reload();
			dataFile = server.getWorldPath(LevelResource.ROOT).resolve(Points.DATA);
			data = Points.readData(dataFile);
		});
		ServerLifecycleEvents.SERVER_STOPPING.register(server -> save());
		ServerTickEvents.END_SERVER_TICK.register(server -> {
			if (server.getTickCount() % 100 == 0) reload();
			if (dirty && server.getTickCount() % 600 == 0) save();
		});
	}

	/** Reads the file again right now (not up to 5 s late): commands change what the panel saved last, not an older copy. */
	public static void reloadNow() {
		eu.explorerseden.nicecontrolcenter.core.FileWatch.now(file());
		reload();
	}

	public static void reload() {
		long now;
		try {
			now = eu.explorerseden.nicecontrolcenter.core.FileWatch.modified(file());
		} catch (IOException e) {
			return;
		}
		if (now == modified) return;
		modified = now;
		settings = Points.read(file());
	}

	/** Saves the settings (in-game changes: NPC spots, items from the hand). */
	public static void saveSettings() {
		try {
			Points.write(file(), settings);
			modified = eu.explorerseden.nicecontrolcenter.core.FileWatch.modified(file());
		} catch (IOException e) {
			NiceControlCenter.LOGGER.warn("Points: could not save the reward shops: {}", e.getMessage());
		}
	}

	// ---------------------------------------------------------------- balances

	public static long balance(String uuid) {
		Points.Account a = data.accounts.get(uuid);
		return a == null ? 0 : a.balance;
	}

	/** Adds (or with a negative amount takes, never below 0) points; returns the new balance. */
	public static long add(String uuid, String name, long amount, String why) {
		Points.Account a = data.accounts.computeIfAbsent(uuid, k -> new Points.Account());
		if (name != null) a.name = name;
		long before = a.balance;
		a.balance = Math.max(0, Math.min(1_000_000_000_000L, a.balance + amount));
		long changed = a.balance - before;
		if (changed == 0) return a.balance;
		if (changed > 0) a.earned += changed;
		a.history.add(new Points.Change(System.currentTimeMillis(), changed, why == null || why.isBlank() ? "" : why.strip()));
		while (a.history.size() > Points.HISTORY) a.history.remove(0);
		dirty = true;
		NiceControlCenter.LOGGER.info("Points: {} {} {} ({}), now {}", a.name == null ? uuid : a.name, changed > 0 ? "got" : "lost",
				Points.amount(settings, Math.abs(changed)), why == null || why.isBlank() ? "no reason given" : why.strip(), a.balance);
		return a.balance;
	}

	/** Takes points when they have enough (false and nothing taken when they don't). */
	public static boolean take(String uuid, String name, long amount, String why) {
		if (amount < 0 || balance(uuid) < amount) return false;
		if (amount > 0) add(uuid, name, -amount, why);
		return true;
	}

	/** Times a player bought a shop entry, and everyone together. */
	public static int bought(String uuid, String entryId) {
		Points.Account a = data.accounts.get(uuid);
		return a == null ? 0 : a.bought.getOrDefault(entryId, 0);
	}

	public static int sold(String entryId) {
		return data.sold.getOrDefault(entryId, 0);
	}

	static void countPurchase(String uuid, String name, String entryId) {
		Points.Account a = data.accounts.computeIfAbsent(uuid, k -> new Points.Account());
		if (name != null) a.name = name;
		a.bought.merge(entryId, 1, Integer::sum);
		data.sold.merge(entryId, 1, Integer::sum);
		dirty = true;
	}

	// ---------------------------------------------------------------- for the panel and the website

	/** One player's balance and recent changes (newest first). */
	public static Map<String, Object> view(String uuid) {
		Map<String, Object> m = new LinkedHashMap<>();
		Points.Account a = data.accounts.get(uuid);
		m.put("name", settings.name);
		m.put("singular", Points.one(settings));
		m.put("abbreviation", settings.abbreviation);
		m.put("balance", a == null ? 0 : a.balance);
		m.put("earned", a == null ? 0 : a.earned);
		List<Points.Change> h = a == null ? List.of() : new ArrayList<>(a.history);
		java.util.Collections.reverse(h);
		m.put("history", h);
		return m;
	}

	/** Everyone's balances (highest first) and what the shops sold. */
	public static Map<String, Object> all() {
		Map<String, Object> m = new LinkedHashMap<>();
		List<Map<String, Object>> rows = new ArrayList<>();
		for (Map.Entry<String, Points.Account> e : data.accounts.entrySet()) {
			Map<String, Object> r = new LinkedHashMap<>();
			r.put("uuid", e.getKey());
			r.put("name", e.getValue().name);
			r.put("balance", e.getValue().balance);
			r.put("earned", e.getValue().earned);
			List<Points.Change> h = new ArrayList<>(e.getValue().history);
			java.util.Collections.reverse(h);
			r.put("history", h.size() > 10 ? h.subList(0, 10) : h);
			rows.add(r);
		}
		rows.sort((x, y) -> Long.compare((long) y.get("balance"), (long) x.get("balance")));
		m.put("accounts", rows);
		m.put("sold", data.sold);
		return m;
	}

	/** From the panel: give or take points (amount negative takes); by uuid, or a name we know. */
	public static Map<String, Object> adjust(MinecraftServer server, String who, long amount, String why) {
		String uuid = null;
		String name = null;
		ServerPlayer online = server.getPlayerList().getPlayerByName(who);
		if (online != null) {
			uuid = online.getStringUUID();
			name = online.getGameProfile().name();
		} else {
			for (Map.Entry<String, Points.Account> e : data.accounts.entrySet()) {
				if (e.getKey().equalsIgnoreCase(who) || who.equalsIgnoreCase(e.getValue().name)) {
					uuid = e.getKey();
					name = e.getValue().name;
				}
			}
			if (uuid == null) {
				var cached = server.services().nameToIdCache().get(who);
				if (cached.isPresent()) {
					uuid = cached.get().id().toString();
					name = cached.get().name();
				}
			}
		}
		if (uuid == null) return Map.of("error", "No player called " + who + " has been here.");
		if (amount == 0) return Map.of("error", "How many?");
		long now = add(uuid, name, amount, why);
		if (online != null) online.sendSystemMessage(Component.literal((amount > 0 ? "+" : "") + Points.amount(settings, amount) + (why == null || why.isBlank() ? "" : " · " + why.strip())).withStyle(amount > 0 ? ChatFormatting.GOLD : ChatFormatting.YELLOW));
		return Map.of("ok", true, "balance", now, "name", name == null ? who : name);
	}

	// ---------------------------------------------------------------- commands

	private static void commands(CommandDispatcher<CommandSourceStack> d) {
		var admin = Permissions.require(PERMISSION, PermissionLevel.GAMEMASTERS);
		d.register(Cmd.literal("points").requires(Everyone.unless("nicecontrolcenter.points.use"))
				.executes(ctx -> {
					ServerPlayer p = ctx.getSource().getPlayerOrException();
					Points.Account a = data.accounts.get(p.getStringUUID());
					StringBuilder b = new StringBuilder("You have " + Points.amount(settings, a == null ? 0 : a.balance) + ".");
					if (a != null && !a.history.isEmpty()) {
						b.append(" Lately:");
						List<Points.Change> h = a.history.subList(Math.max(0, a.history.size() - 5), a.history.size());
						for (int i = h.size() - 1; i >= 0; i--) b.append("\n• ").append(h.get(i).amount > 0 ? "+" : "").append(h.get(i).amount).append(h.get(i).why.isEmpty() ? "" : " " + h.get(i).why);
					}
					String id = p.getStringUUID();
					int spins = Perks.freeSpins(id);
					if (spins > 0) b.append("\nFree slot spins: ").append(String.format(Locale.ROOT, "%,d", spins)).append(", used before your ").append(settings.name).append(".");
					Perks.Holder h = Perks.holder(id);
					Perks.Perk boost = h == null || !Perks.has(id, Perks.Kind.POINTSBOOST) ? null : h.perks.get(Perks.Kind.POINTSBOOST.name());
					if (boost != null) b.append("\nBoost: games pay you ").append(Perks.levelText(Perks.Kind.POINTSBOOST, boost.level)).append(", ").append(Perks.human(boost.left)).append(boost.left == -1 ? "." : " left (only runs while you play).");
					if (!settings.shops.isEmpty()) b.append("\nSpend them at the reward shops.");
					ctx.getSource().sendSuccess(() -> Component.literal(b.toString()).withStyle(ChatFormatting.GOLD), false);
					return (int) Math.min(Integer.MAX_VALUE, a == null ? 0 : a.balance);
				})
				.then(Cmd.literal("top").executes(ctx -> {
					List<Points.Account> list = new ArrayList<>(data.accounts.values());
					list.sort((x, y) -> Long.compare(y.balance, x.balance));
					StringBuilder b = new StringBuilder(settings.name + ":");
					int i = 1;
					for (Points.Account a : list.subList(0, Math.min(10, list.size()))) b.append("\n").append(i++).append(". ").append(a.name).append(" · ").append(String.format(Locale.ROOT, "%,d", a.balance));
					if (list.isEmpty()) b.append(" nobody has any yet.");
					ctx.getSource().sendSuccess(() -> Component.literal(b.toString()).withStyle(ChatFormatting.GOLD), false);
					return 1;
				}))
				.then(Cmd.literal("give").requires(admin).then(Cmd.argument("players", GameProfileArgument.gameProfile())
						.then(Cmd.argument("amount", IntegerArgumentType.integer(1, 1_000_000_000)).executes(ctx -> give(ctx, ""))
								.then(Cmd.argument("reason", StringArgumentType.greedyString()).executes(ctx -> give(ctx, StringArgumentType.getString(ctx, "reason")))))))
				.then(Cmd.literal("take").requires(admin).then(Cmd.argument("players", GameProfileArgument.gameProfile())
						.then(Cmd.argument("amount", IntegerArgumentType.integer(1, 1_000_000_000)).executes(ctx -> take(ctx, ""))
								.then(Cmd.argument("reason", StringArgumentType.greedyString()).executes(ctx -> take(ctx, StringArgumentType.getString(ctx, "reason")))))))
				.then(Cmd.literal("check").requires(admin).then(checkOps(Cmd.argument("players", GameProfileArgument.gameProfile()).executes(PointsStore::show)
						.then(Cmd.argument("amount", IntegerArgumentType.integer(0, 1_000_000_000)).executes(ctx -> check(ctx, ">=")))))));
	}

	private static String why(CommandContext<CommandSourceStack> ctx, String reason) {
		return reason.isBlank() ? "from " + ctx.getSource().getTextName() : reason;
	}

	/** In a game (area, round or run): points given there go without a line of their own. */
	public static boolean playing(ServerPlayer p) {
		return eu.explorerseden.nicecontrolcenter.claims.GameClaims.inGame(p) || eu.explorerseden.nicecontrolcenter.games.GameRuntime.inRun(p);
	}

	/** What a game pays with the player's points boost (the same without one, and for amounts taken away). */
	public static long boosted(String uuid, long amount) {
		return amount <= 0 ? amount : Math.round(amount * Perks.factor(uuid, Perks.Kind.POINTSBOOST));
	}

	/** " · ×2 boost" for the history and messages, or "" when nothing was added. */
	public static String boostText(String uuid, long amount) {
		if (boosted(uuid, amount) == amount) return "";
		return " · " + Perks.levelText(Perks.Kind.POINTSBOOST, (int) Math.round(Perks.factor(uuid, Perks.Kind.POINTSBOOST) * 10)) + " boost";
	}

	private static int give(CommandContext<CommandSourceStack> ctx, String reason) throws CommandSyntaxException {
		int base = IntegerArgumentType.getInteger(ctx, "amount");
		boolean game = eu.explorerseden.nicecontrolcenter.log.ConsoleRunner.fromGame(ctx.getSource());
		int done = 0;
		for (NameAndId w : profiles(ctx)) {
			String id = w.id().toString();
			long amount = game ? boosted(id, base) : base;
			long now = add(id, w.name(), amount, why(ctx, reason) + (game ? boostText(id, base) : ""));
			ServerPlayer online = ctx.getSource().getServer().getPlayerList().getPlayer(w.id());
			// Only outside games: in one, its own score line would hide it anyway (game commands like "points give {player} {score}").
			if (online != null && !playing(online)) online.sendOverlayMessage(Component.literal("+" + Points.shortAmount(settings, amount) + (reason.isBlank() ? "" : " · " + reason) + " (" + String.format(Locale.ROOT, "%,d", now) + ")").withStyle(ChatFormatting.GOLD));
			done++;
			ctx.getSource().sendSuccess(() -> Component.literal(w.name() + ": +" + Points.amount(settings, amount) + ", now " + String.format(Locale.ROOT, "%,d", now) + "."), false);
		}
		return done;
	}

	/** Each player pays if they can; the command fails (for conditional command blocks) when nobody could. */
	private static int take(CommandContext<CommandSourceStack> ctx, String reason) throws CommandSyntaxException {
		int amount = IntegerArgumentType.getInteger(ctx, "amount");
		int done = 0;
		for (NameAndId w : profiles(ctx)) {
			String id = w.id().toString();
			if (!take(id, w.name(), amount, why(ctx, reason))) {
				long have = balance(id);
				ctx.getSource().sendFailure(Component.literal(w.name() + " has only " + Points.amount(settings, have) + "."));
				continue;
			}
			done++;
			ServerPlayer online = ctx.getSource().getServer().getPlayerList().getPlayer(w.id());
			if (online != null) online.sendOverlayMessage(Component.literal("-" + Points.shortAmount(settings, amount) + (reason.isBlank() ? "" : " · " + reason) + " (" + String.format(Locale.ROOT, "%,d", balance(id)) + " left)").withStyle(ChatFormatting.YELLOW));
			ctx.getSource().sendSuccess(() -> Component.literal(w.name() + ": -" + Points.amount(settings, amount) + ", " + String.format(Locale.ROOT, "%,d", balance(id)) + " left."), false);
		}
		// A real failure (not just 0), so execute store success and conditional command blocks see it.
		if (done == 0) throw new SimpleCommandExceptionType(Component.literal("Nobody had " + Points.amount(settings, amount) + " to pay.")).create();
		return done;
	}

	/** The comparisons /points check takes before the amount (without one: at least). */
	private static final List<String> CHECK_OPS = List.of(">", ">=", "=", "==", "!=", "<", "<=");

	private static com.mojang.brigadier.builder.RequiredArgumentBuilder<CommandSourceStack, ?> checkOps(com.mojang.brigadier.builder.RequiredArgumentBuilder<CommandSourceStack, ?> players) {
		for (String op : CHECK_OPS) {
			players.then(Cmd.literal(op).then(Cmd.argument("amount", IntegerArgumentType.integer(0, 1_000_000_000)).executes(ctx -> check(ctx, op))));
		}
		return players;
	}

	static boolean compare(long have, String op, long amount) {
		return switch (op) {
			case ">" -> have > amount;
			case "=", "==" -> have == amount;
			case "!=" -> have != amount;
			case "<" -> have < amount;
			case "<=" -> have <= amount;
			default -> have >= amount;
		};
	}

	private static String opWords(String op) {
		return switch (op) {
			case ">" -> "more than";
			case "=", "==" -> "exactly";
			case "!=" -> "other than";
			case "<" -> "fewer than";
			case "<=" -> "at most";
			default -> "at least";
		};
	}

	/** Succeeds (for execute if / execute store success / conditional command blocks) when every player named has the amount compared so (>, >=, =, !=, <, <=; at least without one). */
	private static int check(CommandContext<CommandSourceStack> ctx, String op) throws CommandSyntaxException {
		int amount = IntegerArgumentType.getInteger(ctx, "amount");
		Collection<NameAndId> who = profiles(ctx);
		for (NameAndId w : who) {
			long have = balance(w.id().toString());
			if (!compare(have, op, amount)) {
				throw new SimpleCommandExceptionType(Component.literal("No: " + w.name() + " has " + Points.amount(settings, have) + ", not " + opWords(op) + " " + amount + ".")).create();
			}
		}
		ctx.getSource().sendSuccess(() -> Component.literal("Yes: " + opWords(op) + " " + Points.amount(settings, amount) + "."), false);
		return who.size();
	}

	/** /points check <players> without an amount: each one's balance (returns the last one's, for execute store result). */
	private static int show(CommandContext<CommandSourceStack> ctx) throws CommandSyntaxException {
		long last = 0;
		for (NameAndId w : profiles(ctx)) {
			long have = balance(w.id().toString());
			last = have;
			ctx.getSource().sendSuccess(() -> Component.literal(w.name() + " has " + Points.amount(settings, have) + ".").withStyle(ChatFormatting.GOLD), false);
		}
		return (int) Math.min(Integer.MAX_VALUE, last);
	}

	private static Collection<NameAndId> profiles(CommandContext<CommandSourceStack> ctx) throws CommandSyntaxException {
		return GameProfileArgument.getGameProfiles(ctx, "players");
	}

	// ---------------------------------------------------------------- storage

	private static void save() {
		dirty = false;
		if (dataFile == null) return;
		try {
			Path tmp = dataFile.resolveSibling(dataFile.getFileName() + ".tmp");
			Files.writeString(tmp, Json.GSON.toJson(data), StandardCharsets.UTF_8);
			Files.move(tmp, dataFile, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
		} catch (IOException e) {
			NiceControlCenter.LOGGER.warn("Points: could not save the balances: {}", e.getMessage());
		}
	}

	/** Forces a save soon after a purchase (so a crash doesn't hand the points back). */
	static void saveSoon() {
		save();
	}

	static UUID uuid(String s) {
		try {
			return UUID.fromString(s);
		} catch (IllegalArgumentException e) {
			return null;
		}
	}
}
