package eu.explorerseden.nicecontrolcenter.rewards;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Locale;
import java.util.UUID;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.DoubleArgumentType;
import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.exceptions.CommandSyntaxException;

import me.lucko.fabric.api.permissions.v0.Permissions;
import net.minecraft.ChatFormatting;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.arguments.GameProfileArgument;
import net.minecraft.commands.arguments.TimeArgument;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.permissions.PermissionLevel;
import net.minecraft.server.players.NameAndId;

import eu.explorerseden.nicecontrolcenter.NiceControlCenter;
import eu.explorerseden.nicecontrolcenter.Pets;
import eu.explorerseden.nicecontrolcenter.Rewards;
import eu.explorerseden.nicecontrolcenter.claims.ClaimStore;
import eu.explorerseden.nicecontrolcenter.command.Everyone;
import eu.explorerseden.nicecontrolcenter.market.MarketStore;
import eu.explorerseden.nicecontrolcenter.pets.PetStore;
import eu.explorerseden.nicecontrolcenter.players.Perks;
import eu.explorerseden.nicecontrolcenter.players.TempFly;
import eu.explorerseden.nicecontrolcenter.command.Cmd;
import eu.explorerseden.nicecontrolcenter.compat.CommandTree;

/**
 * Hands out non-item rewards, for /reward (admins) and rules in Rewards. Every give returns a short
 * line for the player ("+30 min flight"), or throws Refused with why it didn't work.
 */
public final class RewardActions {
	public static final String PERMISSION = "nicecontrolcenter.reward";

	public static final class Refused extends RuntimeException {
		Refused(String why) {
			super(why, null, false, false);
		}
	}

	private RewardActions() {
	}

	// ---------------------------------------------------------------- giving

	/** Gives one action to a player (online may be null: then what needs them waits or works offline). */
	public static String give(MinecraftServer server, UUID uuid, String name, ServerPlayer online, Rewards.Action a, String by) {
		return give(server, uuid, name, online, a, by, RewardsControl.fromGame());
	}

	/** game: a game pays this, so the player's points boost counts. */
	private static String give(MinecraftServer server, UUID uuid, String name, ServerPlayer online, Rewards.Action a, String by, boolean game) {
		String problem = Rewards.validate(a, RewardsControl.settings());
		if (problem != null) throw new Refused(problem);
		String id = uuid.toString();
		long ms = a.seconds * 1000L;
		switch (a.type) {
			case "fly" -> {
				TempFly.add(uuid, online, ms);
				return "+" + Perks.human(ms) + " flight in your claims";
			}
			case "points" -> {
				// A fixed amount, plus per score for game triggers ("2 + 1 per jump").
				long n = a.amount + Math.round(a.level * RewardsControl.currentScore());
				if (n == 0) throw new Refused("no " + eu.explorerseden.nicecontrolcenter.players.PointsStore.settings().name + " this time.");
				String boost = game ? eu.explorerseden.nicecontrolcenter.players.PointsStore.boostText(id, n) : "";
				if (game) n = eu.explorerseden.nicecontrolcenter.players.PointsStore.boosted(id, n);
				long now = eu.explorerseden.nicecontrolcenter.players.PointsStore.add(id, name, n, by + boost);
				var s = eu.explorerseden.nicecontrolcenter.players.PointsStore.settings();
				return (n > 0 ? "+" : "") + eu.explorerseden.nicecontrolcenter.Points.amount(s, n) + boost + " (" + String.format(Locale.ROOT, "%,d", now) + ")";
			}
			case "claimblocks" -> {
				var data = ClaimStore.data();
				var pb = data.player(id);
				data.setBonus(id, name, (pb == null ? 0 : pb.bonus) + a.amount);
				ClaimStore.touched();
				return (a.amount > 0 ? "+" : "") + String.format(Locale.ROOT, "%,d", a.amount) + " claim blocks";
			}
			case "pet" -> {
				Pets.Pet pet = pet(a.target);
				if (pet == null) throw new Refused("there's no pet called \"" + a.target + "\".");
				String err = PetStore.adminAction(server, id, name, "give", pet.id, null, by);
				if (err != null) throw new Refused(name + " has " + pet.name + " already.");
				return "the pet " + pet.name;
			}
			case "petslots" -> {
				Pets.Owner o = PetStore.data().owners.computeIfAbsent(id, k -> new Pets.Owner());
				if (o.name == null) o.name = name;
				if (o.slots >= 2) throw new Refused(name + " can already have 3 pets out.");
				int before = o.slots;
				o.slots = Math.min(2, o.slots + a.amount);
				PetStore.changed();
				return "+" + (o.slots - before) + " pet out at once (" + (o.slots + 1) + " in all)";
			}
			case "listings" -> {
				MarketStore.data().addExtraListings(id, a.amount);
				MarketStore.saveNow();
				return "+" + a.amount + " market listing slot" + (a.amount == 1 ? "" : "s");
			}
			case "trophy" -> {
				String boss = a.target == null || a.target.isBlank() ? RewardsControl.currentBoss() : a.target.strip();
				if (boss == null || boss.isBlank()) throw new Refused("no boss was just beaten (a trophy for \"the boss just beaten\" needs a boss trigger).");
				if (online == null) throw new Refused(name + " has to be online for a trophy.");
				net.minecraft.world.item.ItemStack st = Trophies.make(server, boss, RewardsControl.settings());
				eu.explorerseden.nicecontrolcenter.claims.GameClaims.inbox(online, List.of(st), "Your trophy is in your inbox: /inbox");
				return Trophies.title(boss) + " trophy (in your inbox)";
			}
			case "freespins" -> {
				int now = Perks.addFreeSpins(id, name, a.amount);
				return a.amount + " free slot spin" + (a.amount == 1 ? "" : "s") + (now > a.amount ? " (" + String.format(Locale.ROOT, "%,d", now) + " in all)" : "");
			}
			case "joineffect" -> {
				Rewards.Effect e = Rewards.effect(a.target);
				Perks.Holder h = Perks.holder(id);
				if (h != null && Long.valueOf(-1).equals(h.effects.get(e.id()))) throw new Refused(name + " has the " + e.label() + " effect for good already.");
				long want = a.seconds == 0 ? -1 : ms;
				long left = Perks.addEffect(id, name, e.id(), want);
				return "the join and leave effect " + e.label() + (want == -1 ? " for good" : " for " + Perks.human(want) + (left > want + 1000 ? " (" + Perks.human(left) + " in all)" : "")) + ", change it with /joineffect";
			}
			case "coupons" -> {
				int value = (int) Math.round(a.level);
				Perks.addCoupons(id, name, value, a.amount);
				return a.amount + " × " + Perks.couponName(value) + (a.amount == 1 ? "" : "s") + " for the server shop";
			}
			default -> {
				Perks.Kind k = Perks.Kind.of(a.type);
				if (k == null) throw new Refused("unknown reward \"" + a.type + "\".");
				int level = k == Perks.Kind.HASTE ? (int) Math.round(a.level) : k == Perks.Kind.SPOTLIGHT || k == Perks.Kind.TOOLCARE ? 0 : (int) Math.round(a.level * 10);
				long left = Perks.add(id, name, k, level, ms);
				if (k == Perks.Kind.SPOTLIGHT) Perks.syncSpotlight();
				String lv = Perks.levelText(k, level);
				return k.shown() + (lv.isEmpty() ? "" : " " + lv) + " for " + Perks.human(ms) + (left > ms ? " (" + Perks.human(left) + " in all)" : "");
			}
		}
	}

	/** Takes a reward kind away; false when they had none. */
	public static boolean take(UUID uuid, ServerPlayer online, String type) {
		String id = uuid.toString();
		return switch (type) {
			case "fly" -> TempFly.take(uuid, online);
			case "coupons" -> Perks.takeCoupons(id);
			case "freespins" -> Perks.takeFreeSpins(id);
			case "joineffect" -> Perks.takeEffects(id);
			case "listings" -> {
				boolean had = MarketStore.data().extraListings(id) > 0;
				MarketStore.data().addExtraListings(id, -MarketStore.data().extraListings(id));
				MarketStore.saveNow();
				yield had;
			}
			case "petslots" -> {
				Pets.Owner o = PetStore.data().owners.get(id);
				if (o == null || o.slots == 0) yield false;
				o.slots = 0;
				o.alsoOut.clear();
				PetStore.changed();
				yield true;
			}
			default -> {
				Perks.Kind k = Perks.Kind.of(type);
				yield k != null && Perks.take(id, k);
			}
		};
	}

	/** What an action gives, as a shop shows it before buying. */
	public static String describe(Rewards.Action a) {
		var points = eu.explorerseden.nicecontrolcenter.players.PointsStore.settings();
		String time = a.seconds > 0 ? " (" + Perks.human(a.seconds * 1000) + ")" : "";
		switch (a.type) {
			case "joineffect" -> {
				Rewards.Effect e = Rewards.effect(a.target);
				return "Join and leave effect " + (e == null ? a.target : e.label()) + (a.seconds > 0 ? time : " (for good)");
			}
			case "pointsboost" -> {
				return points.name + " boost " + Perks.levelText(Perks.Kind.POINTSBOOST, (int) Math.round(a.level * 10)) + " in games" + time;
			}
			case "freespins" -> {
				return a.amount + " free slot spin" + (a.amount == 1 ? "" : "s");
			}
			default -> {
				Rewards.ActionType t = Rewards.actionType(a.type);
				return t == null ? a.type : t.label() + (a.amount != 0 ? " " + a.amount : "") + time + (a.target.isBlank() ? "" : " " + a.target);
			}
		}
	}

	private static Pets.Pet pet(String nameOrId) {
		Pets.Settings s = PetStore.settings();
		return s.pets.stream().filter(p -> p.name.equalsIgnoreCase(nameOrId)).findFirst().orElse(s.pet(nameOrId));
	}

	// ---------------------------------------------------------------- commands

	public static void register() {
		// Only with the panel (PanelFeatures): the plain mod has no such command.
		if (eu.explorerseden.nicecontrolcenter.core.PanelFeatures.on()) CommandTree.onRegister(dispatcher -> register(dispatcher));
	}

	private static void register(CommandDispatcher<CommandSourceStack> d) {
		LiteralArgumentBuilder<CommandSourceStack> root = Cmd.literal("reward").requires(Permissions.require(PERMISSION, PermissionLevel.GAMEMASTERS));
		var players = (java.util.function.Supplier<com.mojang.brigadier.builder.RequiredArgumentBuilder<CommandSourceStack, ?>>) () -> Cmd.argument("players", GameProfileArgument.gameProfile());
		// Timed with a level/multiplier.
		for (String type : List.of("xp", "blockboost", "bondboost", "pointsboost")) {
			root.then(Cmd.literal(type).then(players.get()
					.then(Cmd.literal("off").executes(ctx -> off(ctx, type)))
					.then(Cmd.argument("multiplier", DoubleArgumentType.doubleArg(1.1, 5)).then(Cmd.argument("time", TimeArgument.time(1))
							.executes(ctx -> run(ctx, type, a -> {
								a.level = DoubleArgumentType.getDouble(ctx, "multiplier");
								a.seconds = ctx.getArgument("time", Integer.class) / 20L;
							}))))));
		}
		root.then(Cmd.literal("haste").then(players.get()
				.then(Cmd.literal("off").executes(ctx -> off(ctx, "haste")))
				.then(Cmd.argument("level", IntegerArgumentType.integer(1, 3)).then(Cmd.argument("time", TimeArgument.time(1))
						.executes(ctx -> run(ctx, "haste", a -> {
							a.level = IntegerArgumentType.getInteger(ctx, "level");
							a.seconds = ctx.getArgument("time", Integer.class) / 20L;
						}))))));
		// Timed without a level.
		for (String type : List.of("fly", "spotlight", "toolcare")) {
			root.then(Cmd.literal(type).then(players.get()
					.then(Cmd.literal("off").executes(ctx -> off(ctx, type)))
					.then(Cmd.argument("time", TimeArgument.time(1)).executes(ctx -> run(ctx, type, a -> a.seconds = ctx.getArgument("time", Integer.class) / 20L)))));
		}
		// Amounts.
		root.then(Cmd.literal("points").then(players.get()
				.then(Cmd.argument("amount", IntegerArgumentType.integer(-1_000_000, 1_000_000))
						.executes(ctx -> run(ctx, "points", a -> a.amount = IntegerArgumentType.getInteger(ctx, "amount"))))));
		root.then(Cmd.literal("claimblocks").then(players.get()
				.then(Cmd.argument("amount", IntegerArgumentType.integer(-1_000_000, 1_000_000))
						.executes(ctx -> run(ctx, "claimblocks", a -> a.amount = IntegerArgumentType.getInteger(ctx, "amount"))))));
		root.then(Cmd.literal("listings").then(players.get()
				.then(Cmd.literal("off").executes(ctx -> off(ctx, "listings")))
				.then(Cmd.argument("amount", IntegerArgumentType.integer(1, 100))
						.executes(ctx -> run(ctx, "listings", a -> a.amount = IntegerArgumentType.getInteger(ctx, "amount"))))));
		root.then(Cmd.literal("petslots").then(players.get()
				.then(Cmd.literal("off").executes(ctx -> off(ctx, "petslots")))
				.then(Cmd.argument("amount", IntegerArgumentType.integer(1, 2))
						.executes(ctx -> run(ctx, "petslots", a -> a.amount = IntegerArgumentType.getInteger(ctx, "amount"))))));
		root.then(Cmd.literal("coupons").then(players.get()
				.then(Cmd.literal("off").executes(ctx -> off(ctx, "coupons")))
				.then(Cmd.argument("worth", IntegerArgumentType.integer(1, 10_000)).then(Cmd.argument("count", IntegerArgumentType.integer(1, 100))
						.executes(ctx -> run(ctx, "coupons", a -> {
							a.level = IntegerArgumentType.getInteger(ctx, "worth");
							a.amount = IntegerArgumentType.getInteger(ctx, "count");
						}))))));
		root.then(Cmd.literal("freespins").then(players.get()
				.then(Cmd.literal("off").executes(ctx -> off(ctx, "freespins")))
				.then(Cmd.argument("amount", IntegerArgumentType.integer(1, 1000))
						.executes(ctx -> run(ctx, "freespins", a -> a.amount = IntegerArgumentType.getInteger(ctx, "amount"))))));
		// For good, or for real days (Minecraft's own time argument counts game days: 20 minutes).
		var effects = players.get().then(Cmd.literal("off").executes(ctx -> off(ctx, "joineffect")));
		for (Rewards.Effect e : Rewards.EFFECTS) {
			effects.then(Cmd.literal(e.id()).executes(ctx -> run(ctx, "joineffect", a -> a.target = e.id()))
					.then(Cmd.argument("days", IntegerArgumentType.integer(1, 365)).executes(ctx -> run(ctx, "joineffect", a -> {
						a.target = e.id();
						a.seconds = IntegerArgumentType.getInteger(ctx, "days") * 86_400L;
					}))));
		}
		root.then(Cmd.literal("joineffect").then(effects));
		root.then(Cmd.literal("pet").then(players.get()
				.then(Cmd.argument("pet", StringArgumentType.string())
						.suggests((ctx, b) -> Cmd.suggest(PetStore.settings().pets.stream().map(p -> p.name.contains(" ") ? "\"" + p.name + "\"" : p.name), b))
						.executes(ctx -> run(ctx, "pet", a -> a.target = StringArgumentType.getString(ctx, "pet")))
						.then(Cmd.literal("remove").executes(RewardActions::takePet)))));
		// Rules with the trigger "Given with /reward give", by name.
		root.then(Cmd.literal("give").then(players.get()
				.then(Cmd.argument("rule", StringArgumentType.greedyString())
						.suggests((ctx, b) -> Cmd.suggest(RewardsControl.manualRules().stream().map(r -> r.name), b))
						.executes(ctx -> {
							String rule = StringArgumentType.getString(ctx, "rule");
							MinecraftServer server = ctx.getSource().getServer();
							int done = 0;
							for (NameAndId w : GameProfileArgument.getGameProfiles(ctx, "players")) {
								try {
									String what = RewardsControl.giveManual(server, w.id(), server.getPlayerList().getPlayer(w.id()), rule);
									done++;
									ctx.getSource().sendSuccess(() -> Component.literal(w.name() + ": " + what + "."), true);
								} catch (Refused r) {
									ctx.getSource().sendFailure(Component.literal(r.getMessage()));
									return 0;
								}
							}
							return done;
						}))));
		root.then(Cmd.literal("info").then(Cmd.argument("player", GameProfileArgument.gameProfile()).executes(ctx -> {
			for (NameAndId who : GameProfileArgument.getGameProfiles(ctx, "player")) {
				List<String> lines = summary(who.id());
				ctx.getSource().sendSuccess(() -> Component.literal(who.name() + ": " + (lines.isEmpty() ? "no rewards." : String.join(" · ", lines))), false);
			}
			return 1;
		})));
		d.register(root);

		// The market's mailbox, also where game claims and others leave items.
		d.register(Cmd.literal("inbox").requires(Everyone.unless("nicecontrolcenter.inbox.use")).executes(ctx -> {
			eu.explorerseden.nicecontrolcenter.market.MarketDialogs.openInbox(ctx.getSource().getPlayerOrException());
			return 1;
		}));
		d.register(Cmd.literal("perks").requires(Everyone.unless("nicecontrolcenter.perks.use")).executes(ctx -> {
			ServerPlayer p = ctx.getSource().getPlayerOrException();
			List<String> lines = summary(p.getUUID());
			p.sendSystemMessage(Component.literal(lines.isEmpty() ? "You have no perks right now. They come as rewards." : "Your perks:\n• " + String.join("\n• ", lines))
					.withStyle(lines.isEmpty() ? ChatFormatting.GRAY : ChatFormatting.GOLD));
			return 1;
		}));
	}

	private interface Fill {
		void apply(Rewards.Action a) throws CommandSyntaxException;
	}

	private static int run(CommandContext<CommandSourceStack> ctx, String type, Fill fill) throws CommandSyntaxException {
		Rewards.Action a = new Rewards.Action();
		a.type = type;
		fill.apply(a);
		Collection<NameAndId> who = GameProfileArgument.getGameProfiles(ctx, "players");
		MinecraftServer server = ctx.getSource().getServer();
		int done = 0;
		for (NameAndId w : who) {
			ServerPlayer online = server.getPlayerList().getPlayer(w.id());
			try {
				String line = give(server, w.id(), w.name(), online, a, ctx.getSource().getTextName(), RewardsControl.fromGame() || eu.explorerseden.nicecontrolcenter.log.ConsoleRunner.fromGame(ctx.getSource()));
				done++;
				if (online != null && !type.equals("fly") && !type.equals("pet") && !(type.equals("points") && eu.explorerseden.nicecontrolcenter.players.PointsStore.playing(online))) online.sendSystemMessage(Component.literal("Reward: " + line).withStyle(ChatFormatting.GOLD));
				ctx.getSource().sendSuccess(() -> Component.literal(w.name() + ": " + line), true);
			} catch (Refused r) {
				ctx.getSource().sendFailure(Component.literal(w.name() + ": " + r.getMessage()));
			}
		}
		return done;
	}

	private static int off(CommandContext<CommandSourceStack> ctx, String type) throws CommandSyntaxException {
		MinecraftServer server = ctx.getSource().getServer();
		int done = 0;
		for (NameAndId w : GameProfileArgument.getGameProfiles(ctx, "players")) {
			boolean had = take(w.id(), server.getPlayerList().getPlayer(w.id()), type);
			if (had) done++;
			ctx.getSource().sendSuccess(() -> Component.literal(w.name() + (had ? ": taken away." : ": had none.")), true);
		}
		return done;
	}

	private static int takePet(CommandContext<CommandSourceStack> ctx) throws CommandSyntaxException {
		Pets.Pet pet = pet(StringArgumentType.getString(ctx, "pet"));
		if (pet == null) {
			ctx.getSource().sendFailure(Component.literal("There's no such pet."));
			return 0;
		}
		int done = 0;
		for (NameAndId w : GameProfileArgument.getGameProfiles(ctx, "players")) {
			String err = PetStore.adminAction(ctx.getSource().getServer(), w.id().toString(), w.name(), "take", pet.id, null, ctx.getSource().getTextName());
			if (err == null) done++;
			ctx.getSource().sendSuccess(() -> Component.literal(w.name() + (err == null ? ": " + pet.name + " taken away." : ": doesn't have " + pet.name + ".")), true);
		}
		return done;
	}

	// ---------------------------------------------------------------- the panel's player card

	/**
	 * One reward a player holds. target: which one of its type (a coupon's worth, an effect). left: ms, -1 = for good
	 * (null for amounts); count: how many (null for timed ones); more: it can be extended.
	 */
	private static Map<String, Object> held(String type, String target, String label, String note, Long left, Integer count, boolean more) {
		Map<String, Object> m = new LinkedHashMap<>();
		m.put("type", type);
		m.put("target", target);
		m.put("label", label);
		m.put("note", note);
		m.put("left", left);
		m.put("count", count);
		m.put("more", more);
		return m;
	}

	/** What a player has, one by one (same things as {@link #summary}). */
	public static List<Map<String, Object>> held(UUID uuid) {
		String id = uuid.toString();
		List<Map<String, Object>> out = new ArrayList<>();
		long fly = TempFly.secondsLeft(uuid);
		if (fly > 0) out.add(held("fly", "", "Flight in their claims", "runs while it's on (/fly)", fly * 1000, null, true));
		Perks.Holder h = Perks.holder(id);
		if (h != null) {
			h.perks.forEach((k, p) -> {
				Perks.Kind kind = Perks.Kind.of(k);
				if (kind == null || (p.left <= 0 && p.left != -1)) return;
				String lv = Perks.levelText(kind, p.level);
				out.add(held(kind.name().toLowerCase(Locale.ROOT), "", kind.shown().replace("your", "their") + (lv.isEmpty() ? "" : " " + lv), p.left == -1 ? "" : kind.runs(), p.left, null, p.left != -1));
			});
			for (Rewards.Effect e : Rewards.EFFECTS) {
				if (!Perks.hasEffect(id, e.id())) continue;
				long until = h.effects.get(e.id());
				out.add(held("joineffect", e.id(), "Join and leave effect " + e.label(), until == -1 ? "" : "real time", until == -1 ? -1 : until - System.currentTimeMillis(), null, until != -1));
			}
			h.coupons.forEach((value, n) -> out.add(held("coupons", String.valueOf(value), Perks.couponName(value) + (n == 1 ? "" : "s"), "for the server shop", null, n, true)));
			if (h.freeSpins > 0) out.add(held("freespins", "", "Free slot spins", "", null, h.freeSpins, true));
		}
		int extra = MarketStore.data().extraListings(id);
		if (extra > 0) out.add(held("listings", "", "Extra market listing slots", "", null, extra, true));
		Pets.Owner o = PetStore.data().owners.get(id);
		if (o != null && o.slots > 0) out.add(held("petslots", "", "Extra pets out at once", "2 at most", null, o.slots, o.slots < 2));
		return out;
	}

	/** Extends or revokes one reward a player holds (from the panel's player card). Returns why it didn't work, or null. */
	public static String admin(MinecraftServer server, String player, String name, String action, String type, String target, long seconds, int amount, String by) {
		UUID uuid;
		try {
			uuid = UUID.fromString(player);
		} catch (IllegalArgumentException e) {
			return "Unknown player.";
		}
		String id = uuid.toString();
		Map<String, Object> has = held(uuid).stream().filter(x -> x.get("type").equals(type) && x.get("target").equals(target)).findFirst().orElse(null);
		if (has == null) return "They don't have that any more.";
		ServerPlayer online = server.getPlayerList().getPlayer(uuid);
		String who = online != null ? online.getGameProfile().name() : name == null || name.isBlank() ? id : name;
		String admin = by == null || by.isBlank() ? "an admin" : by;
		if (action.equals("revoke")) {
			boolean done = switch (type) {
				case "coupons" -> Perks.takeCoupons(id, Integer.parseInt(target));
				case "joineffect" -> Perks.takeEffect(id, target);
				default -> take(uuid, online, type);
			};
			if (!done) return "They don't have that any more.";
			NiceControlCenter.LOGGER.info("Rewards: {} revoked {} from {}", admin, has.get("label"), who);
			return null;
		}
		if (!action.equals("extend")) return "Unknown action.";
		if (!Boolean.TRUE.equals(has.get("more"))) return "That can't be extended.";
		Rewards.Action a = new Rewards.Action();
		a.type = type;
		a.target = type.equals("joineffect") ? target : "";
		if (has.get("left") != null) {
			// 0 would make an effect last for good.
			if (seconds < 1) return "Type for how long.";
			a.seconds = seconds;
		} else a.amount = amount;
		if (type.equals("coupons")) a.level = Integer.parseInt(target);
		else {
			// The level stays as it is.
			Perks.Kind k = Perks.Kind.of(type);
			if (k != null) a.level = k == Perks.Kind.HASTE ? Perks.holder(id).perks.get(k.name()).level : Perks.factor(id, k);
		}
		String line;
		try {
			line = give(server, uuid, online == null && (name == null || name.isBlank()) ? null : who, online, a, admin, false);
		} catch (Refused r) {
			String why = r.getMessage();
			return Character.toUpperCase(why.charAt(0)) + why.substring(1);
		}
		// Flight tells them itself.
		if (online != null && !type.equals("fly")) online.sendSystemMessage(Component.literal("Reward: " + line).withStyle(ChatFormatting.GOLD));
		NiceControlCenter.LOGGER.info("Rewards: {} extended {} of {}: {}", admin, has.get("label"), who, line);
		return null;
	}

	/** What a player has, for /perks, /reward info and the panel. */
	public static List<String> summary(UUID uuid) {
		String id = uuid.toString();
		List<String> out = new ArrayList<>();
		long fly = TempFly.secondsLeft(uuid);
		if (fly > 0) out.add("Flight in your claims: " + Perks.human(fly * 1000) + " (/fly)");
		Perks.Holder h = Perks.holder(id);
		if (h != null) {
			h.perks.forEach((k, p) -> {
				Perks.Kind kind = Perks.Kind.of(k);
				if (kind == null || (p.left <= 0 && p.left != -1)) return;
				String lv = Perks.levelText(kind, p.level);
				out.add(kind.shown() + (lv.isEmpty() ? "" : " " + lv) + ": " + Perks.human(p.left));
			});
			h.coupons.forEach((value, n) -> out.add(n + " × " + Perks.couponName(value) + (n == 1 ? "" : "s")));
			if (h.freeSpins > 0) out.add("Free slot spins: " + String.format(Locale.ROOT, "%,d", h.freeSpins));
			for (Rewards.Effect e : Rewards.EFFECTS) {
				if (!Perks.hasEffect(id, e.id())) continue;
				long until = h.effects.get(e.id());
				out.add("Join and leave effect " + e.label() + ": " + Perks.human(until == -1 ? -1 : until - System.currentTimeMillis()) + " (/joineffect)");
			}
		}
		int extra = MarketStore.data().extraListings(id);
		if (extra > 0) out.add("+" + extra + " market listing slots");
		Pets.Owner o = PetStore.data().owners.get(id);
		if (o != null && o.slots > 0) out.add((o.slots + 1) + " pets out at once");
		return out;
	}
}
