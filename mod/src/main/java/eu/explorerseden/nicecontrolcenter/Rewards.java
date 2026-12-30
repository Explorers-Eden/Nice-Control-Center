package eu.explorerseden.nicecontrolcenter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Event rewards: commands (and a message) that run when something happens, like a player's first join, a login,
 * entering a dimension, an in-game time or reaching a level. Kept in config/nicecontrolcenter-rewards.json, written by
 * the panel and read by the mod when the file changes; Minecraft-free so both compile it.
 */
public final class Rewards {
	public static final String FILE = "nicecontrolcenter-rewards.json";

	/** What sets a rule off: id → label, what "value" means ("" = not used), what "number" means. */
	public record Trigger(String id, String label, String value, String number, boolean world) {
	}

	public static final List<Trigger> TRIGGERS = List.of(
			new Trigger("manual", "Given with /reward give", "", "", false),
			new Trigger("firstJoin", "First join", "", "", false),
			new Trigger("join", "Joins", "", "", false),
			new Trigger("leave", "Leaves", "", "", false),
			new Trigger("dimension", "Enters a dimension", "Dimension (empty: any)", "", false),
			new Trigger("enterClaim", "Enters one of their claims", "", "", false),
			new Trigger("gameFinished", "Finishes a game", "Arena (empty: any)", "At least … jumps or waves / within … seconds (0: any)", false),
			new Trigger("gameRecord", "Sets a personal best in a game", "Arena (empty: any)", "", false),
			new Trigger("gameWon", "Wins a round (2 or more players)", "Arena (empty: any)", "", false),
			new Trigger("waveCleared", "Clears a wave in a wave arena", "Arena (empty: any)", "From wave … (0: every wave)", false),
			new Trigger("parkourJumps", "Makes jumps in parkour", "Arena (empty: any)", "Every … jumps (0: each jump)", false),
			new Trigger("headsFound", "Finds hidden heads (head hunt)", "Head hunt (empty: any)", "Every … heads (0: each one)", false),
			new Trigger("dungeonCleared", "Clears a dungeon", "Dungeon (empty: any)", "Within … seconds (0: any)", false),
			new Trigger("dungeonFailed", "Fails a dungeon", "Dungeon (empty: any)", "", false),
			new Trigger("dungeonCheckpoint", "Reaches a checkpoint in a dungeon", "Dungeon (empty: any)", "From checkpoint … of the run (0: every one)", false),
			new Trigger("dungeonBoss", "Defeats a boss in a dungeon", "Dungeon (empty: any)", "From boss … of the run (0: every one)", false),
			new Trigger("dungeonBosses", "Defeats every boss in a dungeon", "Dungeon (empty: any)", "Within … seconds (0: any)", false),
			new Trigger("rogueRoom", "Clears a room in a rogue run", "Rogue run (empty: any)", "From room … of the run (0: every room)", false),
			new Trigger("rogueBoss", "Defeats a boss in a rogue run", "Rogue run (empty: any)", "From boss … of the run (0: every one)", false),
			new Trigger("rogueEnd", "Ends a rogue run", "Rogue run (empty: any)", "At least … rooms cleared (0: any)", false),
			new Trigger("weeklyPlace", "Places in a weekly leaderboard", "Game, dungeon or rogue run (empty: any)", "Top … (1: first only; 0: top 10)", false),
			new Trigger("leaveClaim", "Leaves their claims", "", "", false),
			new Trigger("advancement", "Earns an advancement", "Advancement (empty: any)", "", false),
			new Trigger("death", "Dies", "", "", false),
			new Trigger("kill", "Kills a mob or player", "Mob (empty: any)", "", false),
			new Trigger("level", "Reaches an XP level", "", "Level", false),
			new Trigger("playtime", "Has played for a while", "", "Hours played", false),
			new Trigger("dayTime", "In-game time of day", "Time of day (HH:MM)", "", true),
			new Trigger("date", "In-game date or weekday", "Date or weekday", "", true),
			new Trigger("gameDay", "In-game day number reached", "", "Day", true),
			new Trigger("interval", "Every few minutes", "", "Every … minutes", true));

	/** dayTime: the minute of the day (0-1439) from "HH:MM", or from the old tick number; -1 when unreadable. */
	public static double minuteOf(Rule r) {
		java.util.regex.Matcher m = java.util.regex.Pattern.compile("\\s*(\\d{1,2}):(\\d{2})\\s*").matcher(r.value == null ? "" : r.value);
		if (m.matches()) {
			int h = Integer.parseInt(m.group(1));
			int min = Integer.parseInt(m.group(2));
			return h < 24 && min < 60 ? h * 60 + min : -1;
		}
		// Rules from before HH:MM: ticks, 0 = 06:00.
		return r.value == null || r.value.isBlank() ? ((r.number % 24_000) * 1440.0 / 24_000 + 360) % 1440 : -1;
	}

	public static Trigger trigger(String id) {
		for (Trigger t : TRIGGERS) if (t.id().equals(id)) return t;
		return null;
	}

	public static final class Rule {
		public String id = "";
		public String name = "";
		public boolean enabled = true;
		public String trigger = "firstJoin";
		public String value = "";
		public int number = 0;
		/** "everyone" or "player" (then only the player named in player). */
		public String who = "everyone";
		public String player = "";
		/** "always", "oncePerPlayer" or "once" (one time for the whole server). */
		public String repeat = "always";
		/** Per player; 0 = none. */
		public int cooldownMinutes = 0;
		/** Run as the server, at the player (so ~ ~ ~ and @s mean them); without the leading slash. */
		public List<String> commands = new ArrayList<>();
		/** Sent to the player (or everyone) after the commands; § colour codes, same variables. */
		public String message = "";
		public boolean messageEveryone = false;
		/** Only while the player is inside a claim they own or are at least a Builder in. */
		public boolean claimsOnly = false;
		/** Non-item rewards it also gives (flight, claim blocks, a pet, perks, coupons…). */
		public List<Action> actions = new ArrayList<>();
	}

	/** What one reward action gives; which fields count depends on the type (see ACTIONS). */
	public static final class Action {
		public String type = "fly";
		/** Claim blocks, listing slots, pet slots, coupon count, free slot spins. */
		public int amount = 0;
		/** Multiplier for xp/blockboost/bondboost/pointsboost (2 = ×2), haste level, what a coupon is worth (currency items off), points per score. */
		public double level = 0;
		/** How long, in seconds (0 = for good where that's allowed). */
		public long seconds = 0;
		/** Pet name or id (pet), boss (trophy), effect id (joineffect). */
		public String target = "";
	}

	/** Action types: id, label, and which fields they use: a = amount, l = level, s = seconds, t = target. */
	public record ActionType(String id, String label, String fields) {
	}

	public static final List<ActionType> ACTIONS = List.of(
			new ActionType("fly", "Flight time (claims only)", "s"),
			new ActionType("points", "Points", "al"),
			new ActionType("claimblocks", "Claim blocks", "a"),
			new ActionType("pet", "A pet", "t"),
			new ActionType("petslots", "Extra pet out at once", "a"),
			new ActionType("listings", "Extra market listing slots", "a"),
			new ActionType("coupons", "Shop coupons", "al"),
			new ActionType("spotlight", "Market spotlight", "s"),
			new ActionType("xp", "XP boost", "ls"),
			new ActionType("haste", "Haste in their claims", "ls"),
			new ActionType("blockboost", "Claim-block boost", "ls"),
			new ActionType("bondboost", "Pet bond boost", "ls"),
			new ActionType("toolcare", "Tool care (half wear)", "s"),
			new ActionType("trophy", "Boss trophy", "t"),
			new ActionType("joineffect", "Join and leave effect", "ts"),
			new ActionType("pointsboost", "Points boost (games only)", "ls"),
			new ActionType("freespins", "Free slot spins", "a"));

	/** A burst of particles where a player appears or leaves (joineffect's target is the id). */
	public record Effect(String id, String label) {
	}

	public static final List<Effect> EFFECTS = List.of(
			// Minecraft.
			new Effect("fireworks", "Fireworks"),
			new Effect("hearts", "Hearts"),
			new Effect("notes", "Music Notes"),
			new Effect("petals", "Cherry Grove"),
			new Effect("totem", "Second Chance"),
			new Effect("sculk", "Deep Dark"),
			// Fabled Roots' races.
			new Effect("frostborne", "Frostborne"),
			new Effect("netherian", "Netherian"),
			new Effect("endling", "Endling"),
			new Effect("dunesworn", "Dunesworn"),
			new Effect("moonshroud", "Moonshroud"),
			new Effect("orebringer", "Orebringer"),
			new Effect("turtlekin", "Turtlekin"),
			new Effect("aetherian", "Aetherian"),
			new Effect("oakhearted", "Oakhearted"),
			new Effect("palehearted", "Palehearted"),
			// Katter's Structures, Warping Wonders, Enchantments Encore, Nice Mob Variants, Nice Fishing.
			new Effect("deepblue", "Deep Blue"),
			new Effect("waypoint", "Waypoint"),
			new Effect("enchanter", "Enchanter"),
			new Effect("gooey", "Gooey Treat"),
			new Effect("bigcatch", "Big Catch"));

	public static Effect effect(String id) {
		for (Effect e : EFFECTS) if (e.id().equals(id)) return e;
		return null;
	}

	public static ActionType actionType(String id) {
		for (ActionType a : ACTIONS) if (a.id().equals(id)) return a;
		return null;
	}

	public static final class Settings {
		public boolean enabled = true;
		public List<Rule> rules = new ArrayList<>();
		/** Boss trophies' looks: boss ("ncc:frost_warden", "minecraft:ravager") → head skin (link, hash or base64). */
		public Map<String, String> trophySkins = new LinkedHashMap<>();

		public Settings fill() {
			if (trophySkins == null) trophySkins = new LinkedHashMap<>();
			trophySkins.entrySet().removeIf(e -> e.getKey() == null || e.getKey().isBlank() || e.getValue() == null || e.getValue().isBlank());
			if (rules == null) rules = new ArrayList<>();
			rules.removeIf(r -> r == null);
			Set<String> ids = new HashSet<>();
			for (Rule r : rules) {
				if (r.id == null || r.id.isBlank() || !ids.add(r.id)) {
					r.id = UUID.randomUUID().toString().substring(0, 8);
					ids.add(r.id);
				}
				if (r.name == null) r.name = "";
				if (r.value == null) r.value = "";
				if (r.who == null) r.who = "everyone";
				if (r.player == null) r.player = "";
				if (r.repeat == null) r.repeat = "always";
				if (r.message == null) r.message = "";
				if (r.commands == null) r.commands = new ArrayList<>();
				List<String> cmds = new ArrayList<>();
				for (String c : r.commands) {
					if (c == null || c.isBlank()) continue;
					String t = c.strip();
					cmds.add(t.startsWith("/") ? t.substring(1) : t);
				}
				r.commands = cmds;
				if (r.actions == null) r.actions = new ArrayList<>();
				// The own join message reward is gone (1.54.0).
				boolean hadJoin = r.actions.removeIf(a -> a != null && "joinmessage".equals(a.type));
				r.actions.removeIf(a -> a == null || a.type == null);
				for (Action a : r.actions) if (a.target == null) a.target = "";
				if (hadJoin && r.actions.isEmpty() && r.commands.isEmpty() && r.message.isBlank()) r.id = null;
			}
			// A rule that only gave a join message has nothing left to give.
			rules.removeIf(r -> r.id == null);
			return this;
		}
	}

	/** Per rule: who it already ran for, and when, for "once" rules and cooldowns. Kept by the mod. */
	public static final class State {
		public Map<String, Map<String, Long>> ran = new LinkedHashMap<>();
		/** Rules given with /reward give that wait for the player (to come online, or into their claims): uuid → rule ids. */
		public Map<String, List<String>> waiting = new LinkedHashMap<>();
	}

	private Rewards() {
	}

	public static String validate(Settings s) {
		if (s == null) return "No settings.";
		s.fill();
		if (s.rules.size() > 200) return "At most 200 rules.";
		Set<String> manual = new HashSet<>();
		for (Rule r : s.rules) {
			String n = r.name.isBlank() ? "A rule" : "\"" + r.name + "\"";
			if (r.trigger.equals("manual")) {
				if (r.name.isBlank()) return "A rule given with /reward give needs a name (that's what you type).";
				if (!manual.add(r.name.strip().toLowerCase(java.util.Locale.ROOT))) return "Two rules given with /reward give are called " + n + ".";
			}
			if (trigger(r.trigger) == null) return n + " has an unknown trigger.";
			if (!List.of("always", "oncePerPlayer", "once").contains(r.repeat)) return n + ": unknown repeat setting.";
			if (!r.who.equals("everyone") && !r.who.equals("player")) return n + ": who is everyone or one player.";
			if (r.who.equals("player") && !r.player.matches("[A-Za-z0-9_]{1,16}")) return n + ": name the player it's for.";
			if (r.commands.isEmpty() && r.message.isBlank() && r.actions.isEmpty()) return n + " needs something to give: a reward, a command or a message.";
			if (r.actions.size() > 20) return n + ": at most 20 rewards.";
			for (Action a : r.actions) {
				String problem = validate(a, s);
				if (problem != null) return n + ": " + problem;
			}
			if (r.commands.size() > 30) return n + ": at most 30 commands.";
			for (String c : r.commands) if (c.length() > 1000) return n + ": a command is longer than 1000 characters.";
			if (r.message.length() > 1000) return n + ": the message is longer than 1000 characters.";
			if (r.cooldownMinutes < 0 || r.cooldownMinutes > 525_600) return n + ": the cooldown is 0 to 525,600 minutes.";
			if (r.trigger.equals("dayTime") && minuteOf(r) < 0) return n + ": write the time of day like 18:30.";
			if (r.trigger.equals("date") && r.value.isBlank()) return n + ": write a date like December 24, or a weekday.";
			if (r.trigger.equals("interval") && (r.number < 1 || r.number > 10_080)) return n + ": every 1 to 10080 minutes.";
			if ((r.trigger.equals("level") || r.trigger.equals("playtime") || r.trigger.equals("gameDay")) && (r.number < 1 || r.number > 1_000_000)) return n + " needs a number of at least 1.";
		}
		return null;
	}

	/** A reward action's values, or why they don't work (also used by /reward). */
	public static String validate(Action a, Settings s) {
		ActionType t = actionType(a.type);
		if (t == null) return "unknown reward \"" + a.type + "\".";
		String f = t.fields();
		switch (a.type) {
			case "claimblocks" -> {
				if (a.amount == 0 || Math.abs(a.amount) > 1_000_000) return "claim blocks are -1,000,000 to 1,000,000 (not 0).";
			}
			case "points" -> {
				if (Math.abs(a.amount) > 1_000_000) return "points are -1,000,000 to 1,000,000.";
				if (a.level < 0 || a.level > 10_000) return "points per score are 0 to 10,000.";
				if (a.amount == 0 && a.level == 0) return "how many points?";
			}
			case "petslots" -> {
				if (a.amount < 1 || a.amount > 2) return "1 or 2 extra pets (3 out at most).";
			}
			case "listings" -> {
				if (a.amount < 1 || a.amount > 100) return "1 to 100 extra listing slots.";
			}
			case "coupons" -> {
				if (a.amount < 1 || a.amount > 100) return "1 to 100 coupons.";
				if (a.level < 1 || a.level > 10_000 || a.level != Math.floor(a.level)) return "a coupon is worth 1 to 10,000 whole currency items.";
			}
			case "xp", "blockboost", "bondboost", "pointsboost" -> {
				if (a.level < 1.1 || a.level > 5) return "the multiplier is ×1.1 to ×5.";
			}
			case "haste" -> {
				if (a.level < 1 || a.level > 3) return "Haste is level 1 to 3.";
			}
			case "freespins" -> {
				if (a.amount < 1 || a.amount > 1000) return "1 to 1,000 free spins.";
			}
			case "joineffect" -> {
				if (effect(a.target) == null) return "pick a join and leave effect.";
				// Real time, or for good.
				if (a.seconds < 0 || a.seconds > 365L * 86_400) return "a time up to 365 days, or 0 for good.";
				return null;
			}
			case "pet" -> {
				if (a.target.isBlank()) return "pick a pet.";
			}
			default -> {
			}
		}
		if (f.contains("s")) {
			if (a.seconds < 1 || a.seconds > 365L * 86_400) return "a time from 1 second to 365 days.";
		}
		return null;
	}

	public static Settings read(Path file) {
		try {
			if (!Files.exists(file)) return new Settings().fill();
			Settings s = Json.GSON.fromJson(Files.readString(file), Settings.class);
			if (s == null || validate(s) != null) return new Settings().fill();
			return s;
		} catch (IOException | RuntimeException e) {
			return new Settings().fill();
		}
	}

	public static void write(Path file, Settings settings) throws IOException {
		Files.createDirectories(file.getParent());
		Path tmp = file.resolveSibling(file.getFileName() + ".tmp");
		Files.writeString(tmp, Json.GSON.newBuilder().setPrettyPrinting().create().toJson(settings), StandardCharsets.UTF_8);
		Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
	}
}
