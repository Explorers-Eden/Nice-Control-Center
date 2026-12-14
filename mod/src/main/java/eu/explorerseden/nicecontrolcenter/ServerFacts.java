package eu.explorerseden.nicecontrolcenter;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * The server's own rules in plain words for players: the switched-on performance tweaks, the world
 * borders (permanent area and edge) and how land claims work. The panel's public info page shows them,
 * and Merl (the in-game helper mod) answers questions with them, calling {@link #all(Path)} by reflection.
 * Minecraft-free. Each entry: {id, title, icon, description, rows: [{label, value, description}]}.
 */
public final class ServerFacts {
	private ServerFacts() {
	}

	/** Everything from the config folder (performance, borders, claims), for Merl. */
	public static List<Map<String, Object>> all(Path configDir) {
		List<Map<String, Object>> out = new ArrayList<>(performance(Performance.read(configDir.resolve(Performance.FILE))));
		out.addAll(borders(Borders.read(configDir.resolve(Borders.FILE))));
		Market.Settings market = Market.read(configDir.resolve(Market.FILE));
		out.addAll(claims(Claims.read(configDir.resolve(Claims.FILE)), market));
		out.addAll(tweaks(Tweaks.read(configDir.resolve(Tweaks.FILE))));
		out.addAll(market(market));
		out.addAll(pets(Pets.read(configDir.resolve(Pets.FILE)), market.currency));
		return out;
	}

	/** Pets and the pet shop (nothing while pets are off). */
	public static List<Map<String, Object>> pets(Pets.Settings p, String currencyId) {
		List<Map<String, Object>> out = new ArrayList<>();
		if (!p.enabled) return out;
		String currency = humanize(currencyId.replaceFirst("^minecraft:", "")).toLowerCase(Locale.ROOT);
		List<Map<String, String>> rows = new ArrayList<>();
		for (Pets.Pet pet : p.pets) {
			if (!pet.onSale()) continue;
			String price = pet.price == 0 ? "free" : String.format(Locale.ROOT, "%,d %s", pet.price, pet.price == 1 ? currency : currency + "s");
			String limits = (pet.saleEnds != 0 ? "On sale until " + Pets.date(pet.saleEnds) + ". " : "") + (pet.stock > 0 ? "Only " + pet.stock + " in all." : "");
			rows.add(line(pet.name, price, limits.strip()));
		}
		out.add(tweak("pets", "Pets", "bi-emoji-smile",
				"Type /pets for a pet: a floating head that follows you around, only for looks, and everyone sees it. Pets are yours for good. "
						+ "Pick how it moves (float, orbit, halo, spiral, wander and more) and, if allowed, a particle trail. Get pets in the pet shop (/pets) or the Server shop in /market.",
				rows));
		return out;
	}

	/** How the player market works (nothing while it's closed). */
	public static List<Map<String, Object>> market(Market.Settings m) {
		List<Map<String, Object>> out = new ArrayList<>();
		if (!m.enabled) return out;
		String currency = humanize(m.currency.replaceFirst("^minecraft:", ""));
		out.add(tweak("market", "Market", "bi-shop",
				"Type /market to sell items for " + currency.toLowerCase(Locale.ROOT) + "s (any amount, more than a stack is fine) or buy what others sell. "
						+ "Market → Bank keeps your " + currency.toLowerCase(Locale.ROOT) + "s: purchases take from it first, sales are paid into it, and you can see it and buy on the website. Unsold items wait in your inbox (/inbox).",
				List.of(line("Paid with", currency, ""), line("Listings last", m.listingDays + " days", "Then unsold items come back to your inbox (/inbox)."),
						line("Listings per player", String.valueOf(m.maxListings), ""))));
		// What the server itself sells (Server shop in /market); claim blocks are listed with the claims.
		List<Map<String, String>> rows = new ArrayList<>();
		for (Market.CommandOffer o : m.commandOffers) {
			if (!o.onSale()) continue;
			String limits = (o.saleEnds != 0 ? "On sale until " + Pets.date(o.saleEnds) + ". " : "") + (o.perPlayer > 0 ? "Up to " + o.perPlayer + " per player." : "");
			rows.add(line(o.name, o.price + " " + currency.toLowerCase(Locale.ROOT) + (o.price == 1 ? "" : "s"), (o.description + " " + limits).strip()));
		}
		if (!rows.isEmpty()) out.add(tweak("server_shop", "Server shop", "bi-bag-heart",
				"Type /market and pick Server shop to buy these from the server.", rows));
		return out;
	}

	private static String sneak(Tweaks.Sneak s, String whole, String one) {
		return switch (s) {
			case DISABLES -> "sneak to break just " + one;
			case ENABLES -> "sneak to break " + whole + "; without sneaking just " + one;
			case IGNORED -> "always " + whole;
		};
	}

	private static String wear(double m, String what) {
		if (m <= 0) return "none";
		if (m == 1) return "one use per " + what;
		return String.format(Locale.ROOT, "%s uses per %s", java.math.BigDecimal.valueOf(m).stripTrailingZeros().toPlainString(), what);
	}

	/** The switched-on gameplay tweaks, for players. */
	public static List<Map<String, Object>> tweaks(Tweaks.Settings t) {
		List<Map<String, Object>> out = new ArrayList<>();
		if (t.anvil.noTooExpensive || t.anvil.cheapRename) {
			List<Map<String, String>> rows = new ArrayList<>();
			if (t.anvil.noTooExpensive) rows.add(line("Too Expensive", "never", "Repairs and enchantments of 40 levels or more work too, at their full price. The anvil shows 39; the real price appears above your hotbar."));
			if (t.anvil.cheapRename) rows.add(line("Renaming costs", t.anvil.renameCost + (t.anvil.renameCost == 1 ? " level" : " levels"), "Renaming alone, however often the item went through an anvil."));
			out.add(tweak("anvil", "Anvil", "bi-hammer", "The anvil is kinder than in vanilla.", rows));
		}
		if (t.portals.anyShape) {
			out.add(tweak("portals", "Nether portals in any shape", "bi-circle", "Any closed portal frame (obsidian, plus what the server adds as frame blocks) lights as a nether portal: circles, arches, hearts... not just rectangles.",
					List.of(line("Biggest portal", t.portals.maxBlocks + " portal blocks", "Bigger frames don't light."))));
		}
		if (t.felling.enabled) {
			List<Map<String, String>> rows = new ArrayList<>();
			rows.add(line("Sneaking", sneak(t.felling.sneak, "the whole tree", "the one log"), ""));
			rows.add(line("Biggest tree", t.felling.maxLogs + " logs", "cutUpTo".equals(t.felling.tooBig) ? "Bigger trees: the first " + t.felling.maxLogs + " logs fall." : "Bigger trees only lose the one log."));
			rows.add(line("Axe wear", wear(t.felling.durability, "log"), t.felling.preserveTool ? "It stops before your axe would break." : ""));
			if (t.felling.fastLeafDecay) rows.add(line("Leaves", "fall within a few seconds", ""));
			out.add(tweak("felling", "Tree felling", "bi-tree",
					"Chop one log with an axe and the whole tree comes down" + ("shiftDown".equals(t.felling.breakMode) ? " one log at a time from the top" : "")
							+ ". Logs you placed yourself (without leaves around) stay single blocks.", rows));
		}
		if (t.veins.enabled) {
			out.add(tweak("veins", "Vein mining", "bi-gem", "Mine one ore with a pickaxe and the whole vein (up to " + t.veins.maxBlocks + " blocks) comes out.",
					List.of(line("Sneaking", sneak(t.veins.sneak, "the whole vein", "the one ore"), ""),
							line("Pickaxe wear", wear(t.veins.durability, "block"), t.veins.preserveTool ? "It stops before your pickaxe would break." : ""))));
		}
		if (t.grindstone.booksEnabled) {
			String per = t.grindstone.levelsPerEnchantLevel == 1 ? "one level per enchantment level"
					: java.math.BigDecimal.valueOf(t.grindstone.levelsPerEnchantLevel).stripTrailingZeros().toPlainString() + " levels per enchantment level";
			out.add(tweak("grindstone", "Grindstone to books", "bi-book", "Put an enchanted item and a book into a grindstone: the enchantments move onto an enchanted book and the item keeps only its curses.",
					List.of(line("Costs", per, "At least " + t.grindstone.minLevels + ", at most " + t.grindstone.maxLevels + " levels. The price appears above your hotbar."))));
		}
		if (t.spawners.silkTouch) {
			List<Map<String, String>> rows = new ArrayList<>();
			double m = t.spawners.durability;
			rows.add(line("Pickaxe wear", m <= 0 ? "none" : m == 1 ? "like mining any block" : java.math.BigDecimal.valueOf(m).stripTrailingZeros().toPlainString() + " × the normal wear", ""));
			if (!t.spawners.deniedMobs.isEmpty()) {
				List<String> mobs = new ArrayList<>();
				for (String mob : t.spawners.deniedMobs) mobs.add(humanize(mob.replaceFirst("^minecraft:", "")));
				rows.add(line("Can't be picked up", String.join(", ", mobs), ""));
			}
			List<String> tools = new ArrayList<>();
			for (String tl : t.spawners.tools) tools.add(humanize(tl.replaceFirst("^#?minecraft:", "")));
			rows.add(0, line("With", String.join(", ", tools) + (t.spawners.requireSilkTouch ? " with Silk Touch" : ""), ""));
			out.add(tweak("spawners", "Silk touch spawners", "bi-box-seam", "Mine a spawner with the right tool to take it with you; it keeps its mob when you place it again.", rows));
		}
		if (t.saplings.replant) {
			out.add(tweak("saplings", "Saplings plant themselves", "bi-flower1", (t.saplings.chance >= 100 ? "Saplings" : t.saplings.chance + "% of saplings")
					+ " lying on the ground plant themselves after " + t.saplings.delaySeconds + " seconds, if they can grow there"
					+ (t.saplings.inClaims ? "" : " and it isn't claimed land") + ".", List.of()));
		}
		{
			Tweaks.BoneMeal b = t.boneMeal;
			List<String> grows = new ArrayList<>();
			if (b.sugarCane) grows.add("sugar cane");
			if (b.cactus) grows.add("cactus");
			if (b.netherWart) grows.add("nether wart");
			if (b.lilyPads) grows.add("lily pads");
			if (b.vines) grows.add("vines");
			if (b.flowers) grows.add("small flowers");
			if (!grows.isEmpty()) {
				out.add(tweak("bonemeal", "More bone meal", "bi-stars", "Bone meal also works on " + String.join(", ", grows) + ".",
						b.sugarCane || b.cactus ? List.of(line("Sugar cane and cactus", "up to " + b.maxHeight + " blocks tall", "")) : List.of()));
			}
		}
		if (t.tridents.voidReturn) {
			out.add(tweak("tridents", "Tridents come back from the void", "bi-arrow-return-left", "A Loyalty trident thrown into the void comes back to you instead of being lost.", List.of()));
		}
		if (t.dispensers.placeBlocks) {
			out.add(tweak("dispensers", "Dispensers place blocks", "bi-box-arrow-right", "A dispenser places blocks in front of it instead of dropping them (droppers still drop).", List.of()));
		}
		if (t.dispensers.goatHorns) {
			out.add(tweak("horns", "Dispensers play goat horns", "bi-megaphone", "Power a dispenser with a goat horn in it and it blows the horn (and keeps it), as loud as a player would. Then it rests as long as a player has to.", List.of()));
		}
		if (t.crafting.suspiciousBlocks) {
			out.add(tweak("suspicious", "Suspicious sand and gravel", "bi-hourglass-split", "Craft sand or gravel with any item to get suspicious sand or gravel that holds it, enchantments, name and all. Brush it to get the item back.", List.of()));
		}
		if (t.books.readable) {
			out.add(tweak("books", "Readable enchanted books", "bi-book", "Right-click an enchanted book to read what each of its enchantments does, with a bit of lore.", List.of()));
		}
		if (t.crops.rainGrowth) {
			out.add(tweak("rain", "Crops love rain", "bi-cloud-rain", "Crops grow " + t.crops.rainBoost + " % faster while rain falls on them.", List.of()));
		}
		if (t.mending.anvilRepair) {
			out.add(tweak("mending", "Better Mending", "bi-hammer", "Sneak and right-click an anvil to repair the Mending item in your hand with your experience (2 durability per point, like Mending)."
					+ (t.mending.anvilWear > 0 ? " Each repair has a " + t.mending.anvilWear + " % chance to wear the anvil." : ""), List.of()));
		}
		if (t.sleep.ignoreAfk) {
			out.add(tweak("sleep", "AFK players don't block the night", "bi-moon-stars", "Players who have been AFK for " + t.afk.minutes + " minutes don't count when the server checks whether enough players sleep.", List.of()));
		}
		if (t.sleep.shared && t.sleep.worlds.size() > 1) {
			out.add(tweak("sleep", "One night across worlds", "bi-moon", "Players in " + String.join(", ", t.sleep.worlds.stream().map(w -> w.replace("minecraft:", "")).toList())
					+ " count together for sleeping, and a bed in any of them helps skip the night.", List.of()));
		}
		if (t.villagers.panicGolems) {
			out.add(tweak("golems", "Iron golems when villagers panic", "bi-shield-shaded", "A frightened villager calls an iron golem if none is around; villagers no longer need to sleep or gossip for one.", List.of()));
		}
		if (t.chat.mentions) {
			out.add(tweak("mentions", "@Mentions", "bi-at", "Write @Name in chat and that player hears a little plop and sees who mentioned them"
					+ (t.chat.discordPing ? "; players who aren't online get pinged on Discord if they linked their account." : "."), List.of()));
		}
		if (t.afk.enabled) {
			out.add(tweak("afk", "AFK", "bi-moon", "Players who haven't moved for " + t.afk.minutes + " minutes get \"" + t.afk.tag + "\" next to their name in the tab list.", List.of()));
		}
		return out;
	}

	/** The permanent area and the edge of the world per dimension. */
	public static List<Map<String, Object>> borders(Map<String, Borders.Border> borders) {
		List<Map<String, Object>> out = new ArrayList<>();
		borders.forEach((dim, b) -> {
			if (b.soft <= 0 && b.hard <= 0) return;
			String name = humanize(dim.replaceFirst("^minecraft:", "").replaceFirst("^the_", ""));
			List<Map<String, String>> rows = new ArrayList<>();
			if (b.soft > 0) rows.add(line("Permanent area", size(b, b.soft),
					"Builds inside are kept. Land outside it (the Outer Wilds) is reset to fresh terrain from time to time."));
			rows.add(line("Edge of the world", b.hard > 0 ? size(b, b.hard) : "none", b.hard > 0 ? "You can't go further than this." : ""));
			out.add(tweak("border-" + dim, name + " borders", "bi-bounding-box-circles", "The world borders of " + name + ", around " + b.x + ", " + b.z + ".", rows));
		});
		return out;
	}

	private static String size(Borders.Border b, int r) {
		return b.circle() ? String.format(Locale.ROOT, "a circle %,d blocks across", r * 2)
				: String.format(Locale.ROOT, "from -%,d to %,d (X and Z)", r, r);
	}

	/** How claiming works here (nothing while claims are off). */
	public static List<Map<String, Object>> claims(Claims.Settings s, Market.Settings market) {
		List<Map<String, Object>> out = new ArrayList<>();
		if (!s.enabled) return out;
		List<Map<String, String>> rows = new ArrayList<>();
		rows.add(line("Claim blocks for new players", String.valueOf(s.startingBlocks), "Each claimed block costs one claim block; subclaims are free."));
		rows.add(line("Claim blocks per hour of play", String.valueOf(s.blocksPerHour), s.afkMinutes > 0 ? "Not while AFK for more than " + s.afkMinutes + " minutes." : ""));
		rows.add(line("Most claim blocks from playing", String.valueOf(s.maxAccruedBlocks), ""));
		List<String> dims = new ArrayList<>();
		for (String d : s.dimensions) dims.add(humanize(d.replaceFirst("^minecraft:", "").replaceFirst("^the_", "")));
		rows.add(line("Where you can claim", dims.isEmpty() ? "nowhere" : String.join(", ", dims),
				s.onlyPermanentArea ? "Only inside the permanent area." : ""));
		rows.add(line("Smallest claim", s.minWidth + " blocks wide, " + s.minArea + " blocks in all", ""));
		if (s.maxClaims > 0) rows.add(line("Claims per player", String.valueOf(s.maxClaims), ""));
		if (s.inactiveDays > 0) rows.add(line("Inactive players", "claims go after " + s.inactiveDays + " days away",
				"A claim with a co-owner who still plays goes to the first of them instead, and the old owner is no longer part of it."));
		if (market.enabled) {
			List<String> offers = new ArrayList<>();
			for (Market.ClaimOffer o : market.claimBlocks) {
				if (o.onSale()) offers.add(o.blocks + " for " + o.price + (o.saleEnds != 0 ? " (until " + Pets.date(o.saleEnds) + ")" : ""));
			}
			if (!offers.isEmpty()) rows.add(line("Buy claim blocks", String.join(", ", offers) + " " + humanize(market.currency.replaceFirst("^[^:]+:", "")) + "s",
					"In the /market (or the /claim menu)" + (market.claimBlocksMax > 0 ? ", up to " + market.claimBlocksMax + " in total." : ".")));
		}
		out.add(tweak("claims", "Land claims", "bi-shield-check",
				"Type /claim mode to get the claim tool and right-click two opposite corners of your land: everything in between, from bedrock to the sky, is protected. "
						+ "Right-click a corner to move it; sneak + right-click or /claim opens the claim menu, where you add members, choose what everyone else may do, "
						+ "name and colour the claim and make subclaims.", rows));
		List<Map<String, String>> roles = new ArrayList<>();
		for (Claims.Role r : Claims.Role.values()) if (r != Claims.Role.OWNER) roles.add(line(r.label, "", r.description));
		out.add(tweak("claim-roles", "Claim member roles", "bi-people", "What members of a claim may do; each role includes the ones before it.", roles));
		return out;
	}

	/** "fire_charge" → "Fire charge". */
	static String humanize(String key) {
		String t = key.replaceAll("[-_.]+", " ").replaceAll("([a-z])([A-Z])", "$1 $2").trim().toLowerCase(Locale.ROOT);
		return t.isEmpty() ? key : Character.toUpperCase(t.charAt(0)) + t.substring(1);
	}

	static Map<String, Object> tweak(String id, String title, String icon, String desc, List<Map<String, String>> rows) {
		Map<String, Object> m = new LinkedHashMap<>();
		m.put("id", id);
		m.put("title", title);
		m.put("icon", icon);
		m.put("description", desc);
		m.put("rows", rows);
		return m;
	}

	static Map<String, String> line(String label, String value, String desc) {
		return Map.of("label", label, "value", value, "description", desc);
	}

	/** "within 50 % of the simulation distance" for ranges that follow it. */
	private static String share(int percent) {
		return percent >= 100 ? "the whole simulation distance" : percent + " % of the simulation distance";
	}

	private static String blocks(double v) {
		return (v == Math.rint(v) ? String.valueOf((long) v) : String.valueOf(v)) + (v == 1 ? " block" : " blocks");
	}

	/** The switched-on performance tweaks, explained for players (what changes for them, compared to vanilla). */
	public static List<Map<String, Object>> performance(Performance.Settings p) {
		List<Map<String, Object>> out = new ArrayList<>();
		Performance.Dynamic d = p.dynamic;
		if (d.enabled) {
			List<Map<String, String>> rows = new ArrayList<>();
			rows.add(line("Starts lowering at", d.targetMspt + " ms per tick", "A tick should take at most 50 ms; above this the server starts saving work."));
			rows.add(line("Back to normal below", d.recoverMspt + " ms per tick", "After a minute below this, everything goes back up step by step."));
			rows.add(line("Lowest simulation distance", d.simulationMin + " chunks", "How far around players crops grow, mobs move and redstone runs."));
			rows.add(line("Lowest mob cap", d.mobCapMin + " %", "Fewer mobs spawn naturally while it's lowered (100 % = vanilla)."));
			if (p.activation.enabled || p.ai.enabled) rows.add(line("First", "far mobs", "Mobs far from players move and think less often, down to the ranges below."));
			if (d.extraSteps) rows.add(line("Then, before the view distance", "true", "Mobs show up from a bit less far away."));
			rows.add(line("View distance lowered too", d.view ? "true" : "false", d.view ? "As a last step, down to " + d.viewMin + " chunks." : "How far you can see always stays the same."));
			out.add(tweak("dynamic", "Lag protection", "bi-activity",
					"When the server can't keep up, it lowers a few distances one step at a time instead of lagging, and raises them again once it's fine.", rows));
		}
		Performance.Activation a = p.activation;
		if (a.enabled) {
			String tick = "Farther away they move and think every " + a.every + " ticks instead of every tick.";
			List<Map<String, String>> rows = new ArrayList<>();
			rows.add(line("Monsters", share(a.monstersPercent), "Zombies, skeletons, creepers…"));
			rows.add(line("Animals", share(a.animalsPercent), "Cows, sheep, chickens…"));
			rows.add(line("Villagers", share(a.villagersPercent), ""));
			rows.add(line("Everything else", share(a.otherPercent), ""));
			out.add(tweak("activation", "Mobs far from players", "bi-broadcast",
					(p.dynamic.enabled ? "While the server lags, mobs far from every player are updated less often; the more it lags, the closer \"far\" gets, down to these ranges. "
							: "Mobs that are far from every player are updated less often. ") + tick
							+ " Items, projectiles, vehicles, bosses, mobs on a lead and mobs that were just hurt always update normally.", rows));
		}
		Performance.Breeding b = p.breeding;
		if (b.enabled) {
			out.add(tweak("breeding", "Breeding limits", "bi-heart",
					"Animals and villagers can't breed while too many of their kind live close together. Spread big farms out to keep breeding.",
					List.of(line("Animals", "up to " + b.animals + " per kind", "Within " + blocks(b.radius) + "; feeding them does nothing above this."),
							line("Villagers", "up to " + b.villagers + " villagers", "Within " + blocks(b.radius) + "."))));
		}
		Performance.Merge m = p.merge;
		if (m.enabled) {
			out.add(tweak("merge", "Item and XP merging", "bi-intersect",
					"Dropped items of the same kind and experience orbs merge from farther away, so fewer of them lie around.",
					List.of(line("Dropped items", "within " + blocks(m.items), "Vanilla: 0.5 blocks."),
							line("Experience orbs", "within " + blocks(m.xp), "The XP isn't lost, it's added together."))));
		}
		Performance.Ai ai = p.ai;
		if (ai.enabled) {
			out.add(tweak("ai", "Lighter mob AI", "bi-cpu",
					(p.dynamic.enabled ? "While the server lags, mobs far from every player decide what to do next less often (the more it lags, the closer \"far\" gets)" : "Mobs far from every player decide what to do next less often") + "; what they're doing keeps running. While the server lags, only so many mobs can look for a new path at once, the others try again a moment later.",
					List.of(line("Far from players means", "more than " + share(ai.farPercent), ""),
							line("Far mobs decide every", ai.farGoalEvery + " ticks", "Vanilla: every tick or two."))));
		}
		if (p.collisions.enabled) {
			out.add(tweak("collisions", "Mob pushing", "bi-arrows-collapse",
					"In crowded pens a mob only pushes a few others per tick. You still push and get pushed as usual, and too many mobs in one spot still take cramming damage.",
					List.of(line("Pushes per mob and tick", "up to " + p.collisions.max, "Paper servers use 8."))));
		}
		Performance.Despawn dsp = p.despawn;
		if (dsp.enabled) {
			List<String> names = new ArrayList<>();
			for (String id : dsp.items) names.add(humanize(id.replaceFirst("^minecraft:", "")));
			out.add(tweak("despawn", "Junk despawns sooner", "bi-hourglass-split",
					"These dropped items disappear sooner than the usual 5 minutes. Everything else stays the full 5 minutes. Pick up what you need quickly!",
					List.of(line("Junk items go after", dsp.itemSeconds + " seconds", String.join(", ", names)),
							line("Arrows shot by mobs go after", dsp.arrowSeconds + " seconds", "Your own arrows stay the usual minute."))));
		}
		if (p.saveLimits.enabled && !p.saveLimits.limits.isEmpty()) {
			List<Map<String, String>> rows = new ArrayList<>();
			p.saveLimits.limits.forEach((id, n) -> rows.add(line(id.equals("minecraft:item") ? "Dropped item stacks"
					: id.equals("minecraft:experience_orb") ? "XP orbs" : humanize(id.replaceFirst("^minecraft:", "")), "up to " + n, "")));
			out.add(tweak("savelimits", "Save limits per chunk", "bi-floppy",
					"When an area is saved, only this many of each kind are kept; the rest is gone when you come back. Keep valuables in chests, not on the floor.", rows));
		}
		if (!p.rules.isEmpty() && p.autoCaps.enabled) {
			List<Map<String, String>> rows = new ArrayList<>();
			for (Performance.MobRule r : p.rules) rows.add(line(mobName(r.type), "up to " + r.perChunk + " per chunk", ""));
			if (p.autoCaps.items) rows.add(line("Dropped items", "up to " + p.autoCaps.itemsPerChunk + " per chunk", "The oldest go first; anything dropped in the last 10 seconds stays."));
			out.add(tweak("caps", "Mob limits per chunk", "bi-funnel",
					"Extra mobs over these limits are removed every " + (p.autoCaps.intervalSeconds == 60 ? "minute" : p.autoCaps.intervalSeconds % 60 == 0
							? p.autoCaps.intervalSeconds / 60 + " minutes" : p.autoCaps.intervalSeconds + " seconds") + ". Named, tamed, leashed and persistent mobs are never removed: put a name tag on the ones you want to keep for sure.", rows));
		}
		if (p.hoppers.enabled) {
			out.add(tweak("hoppers", "Hoppers", "bi-inboxes",
					"A hopper that has nothing to move waits a moment before looking again. Hoppers that are moving items work at full speed, and redstone timing stays the same.",
					List.of(line("Idle hoppers wait", p.hoppers.idleCooldown + " ticks", "Vanilla: they look every tick."))));
		}
		if (p.decor.armorStands) {
			out.add(tweak("armorstands", "Armor stands", "bi-person-standing",
					"Armor stands that stand still update only once a second. Hitting, pushing or moving one makes it react as usual.", List.of()));
		}
		if (p.villagers.lobotomize) {
			out.add(tweak("villagers", "Villagers in trading halls", "bi-shop",
					"Villagers that can't move (in 1×1 trading cells) think less often. Trading and restocking still work.",
					List.of(line("They think every", p.villagers.every + " ticks", "Vanilla: every tick (20 times a second)."))));
		}
		return out;
	}

	/** "minecraft:cow" → "Cow"; "#animals" → "All animals"; "*" → "Any other mob". */
	private static String mobName(String type) {
		return switch (type) {
			case "*" -> "Any other mob";
			case "#animals" -> "All animals";
			case "#monsters" -> "All monsters";
			case "#villagers" -> "All villagers";
			case "#water" -> "All water mobs";
			case "#ambient" -> "Bats and other ambient mobs";
			default -> humanize(type.replaceFirst("^minecraft:", ""));
		};
	}
}
