package eu.explorerseden.nicecontrolcenter.core;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.google.gson.reflect.TypeToken;

import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.minecraft.core.Holder;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.Identifier;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.ai.attributes.Attribute;
import net.minecraft.world.entity.ai.attributes.AttributeInstance;
import net.minecraft.world.entity.ai.attributes.AttributeModifier;
import net.minecraft.world.level.storage.LevelResource;

import eu.explorerseden.nicecontrolcenter.Json;
import eu.explorerseden.nicecontrolcenter.NiceControlCenter;

/**
 * Fabled Roots (Explorer's Eden's race and class data pack) is paused in Flying Fair, the dungeons and Rogue Runs, so
 * everyone plays the games on equal terms: players there get the tag {@code fabled_roots.paused} (the data pack skips
 * their race and class effects and abilities), and the base attributes their race set (armour, jump, gravity…; their
 * size stays)
 * plus its fabled_roots modifiers are put back to a player's vanilla values, saved, and restored when they leave; the
 * race's and class's running effects end on entering. The data pack needs its paused guards for the rest (it skips
 * paused players' effects, abilities and class advancements). The saved values are
 * kept in a file, so a restart in between loses nothing.
 */
public final class FabledPause {
	public static final String TAG = "fabled_roots.paused";
	private static final Set<String> DIMENSIONS = Set.of("eden:flying_fair", eu.explorerseden.nicecontrolcenter.Dungeons.DIMENSION, eu.explorerseden.nicecontrolcenter.Dungeons.ROGUE_DIMENSION);
	/** What its races and classes set as base values (waypoint ranges and the player's size left alone). */
	private static final List<String> ATTRIBUTES = List.of("armor", "armor_toughness", "attack_damage", "attack_knockback", "attack_speed", "block_break_speed",
			"block_interaction_range", "burning_time", "fall_damage_multiplier", "gravity", "jump_strength", "knockback_resistance", "movement_speed", "oxygen_bonus",
			"safe_fall_distance", "sneaking_speed", "submerged_mining_speed");

	/**
	 * The effects races and classes give their own players (a few seconds, renewed every second, particles hidden):
	 * gone on entering, so nothing carries over; the data pack then skips paused players.
	 */
	private static final Set<String> EFFECTS = Set.of("regeneration", "strength", "luck", "night_vision", "conduit_power", "haste", "fire_resistance",
			"invisibility", "speed", "levitation", "glowing", "resistance", "jump_boost", "slow_falling", "water_breathing", "dolphins_grace");

	/** Per player: attribute → [base, then its fabled_roots modifiers as id, amount, operation …]. */
	private static Map<String, Map<String, List<String>>> saved = new HashMap<>();
	private static Path file;

	private FabledPause() {
	}

	public static void register() {
		ServerLifecycleEvents.SERVER_STARTED.register(server -> {
			file = server.getWorldPath(LevelResource.ROOT).resolve("nicecontrolcenter-fabled-paused.json");
			try {
				if (Files.exists(file)) {
					Map<String, Map<String, List<String>>> read = Json.GSON.fromJson(Files.readString(file), new TypeToken<Map<String, Map<String, List<String>>>>() {
					}.getType());
					if (read != null) saved = read;
				}
			} catch (IOException | RuntimeException e) {
				NiceControlCenter.LOGGER.warn("Fabled Roots: paused players' attributes couldn't be read: {}", e.toString());
			}
		});
		ServerTickEvents.END_SERVER_TICK.register(server -> {
			if (server.getTickCount() % 20 == 7) tick(server);
		});
		// Before the data pack's tick: no reset, race or class choice while paused (the pack runs those triggers for everyone).
		ServerTickEvents.START_SERVER_TICK.register(FabledPause::triggers);
	}

	/** The data pack's triggers a paused player may not use: reset (race and class gone), choosing a race or a class. */
	private static final List<String> BLOCKED = List.of("fabled_roots.dialog_trigger.reset", "fabled_roots.dialog_trigger.race", "fabled_roots.dialog_trigger.class");

	private static void triggers(MinecraftServer server) {
		var board = server.getScoreboard();
		for (String name : BLOCKED) {
			var obj = board.getObjective(name);
			if (obj == null) continue;
			for (ServerPlayer p : server.getPlayerList().getPlayers()) {
				if (!p.entityTags().contains(TAG)) continue;
				var info = board.getPlayerScoreInfo(p, obj);
				if (info == null || info.value() == 0) continue;
				board.getOrCreatePlayerScore(p, obj).set(0);
				p.sendOverlayMessage(net.minecraft.network.chat.Component.literal("Races and classes can't be changed or reset in the game worlds").withStyle(net.minecraft.ChatFormatting.RED));
			}
		}
	}

	private static void tick(MinecraftServer server) {
		for (ServerPlayer p : server.getPlayerList().getPlayers()) {
			boolean there = DIMENSIONS.contains(p.level().dimension().identifier().toString());
			boolean paused = p.entityTags().contains(TAG);
			if (there && !paused) pause(p);
			else if (!there && paused) resume(p);
			// Kept at a player's vanilla values while there (also mends ones paused before 1.112.1, which got the
			// attribute's general default: 0.7 movement speed, 2 attack damage).
			else if (there) vanilla(p);
		}
	}

	private static Holder<Attribute> attribute(String name) {
		return BuiltInRegistries.ATTRIBUTE.get(Identifier.withDefaultNamespace(name)).map(h -> (Holder<Attribute>) h).orElse(null);
	}

	/**
	 * A player's own vanilla base value: players are made with other values than the attribute's general default
	 * (movement speed 0.1, not 0.7; attack damage 1, not 2).
	 */
	private static double playerDefault(Holder<Attribute> a) {
		if (playerAttributes == null) playerAttributes = net.minecraft.world.entity.player.Player.createAttributes().build();
		return playerAttributes.hasAttribute(a) ? playerAttributes.getBaseValue(a) : a.value().getDefaultValue();
	}

	private static net.minecraft.world.entity.ai.attributes.AttributeSupplier playerAttributes;

	/** Paused players' base values back to vanilla if anything changed them (and fabled_roots modifiers off). */
	private static void vanilla(ServerPlayer p) {
		for (String name : ATTRIBUTES) {
			Holder<Attribute> a = attribute(name);
			AttributeInstance inst = a == null ? null : p.getAttribute(a);
			if (inst == null) continue;
			double want = playerDefault(a);
			if (Math.abs(inst.getBaseValue() - want) > 1e-6) inst.setBaseValue(want);
			for (AttributeModifier m : List.copyOf(inst.getModifiers())) if (m.id().getNamespace().equals("fabled_roots")) inst.removeModifier(m.id());
		}
	}

	/** Into a game dimension: the race's values saved, vanilla ones set, the data pack told to skip them. */
	private static void pause(ServerPlayer p) {
		Map<String, List<String>> mine = new HashMap<>();
		for (String name : ATTRIBUTES) {
			Holder<Attribute> a = attribute(name);
			AttributeInstance inst = a == null ? null : p.getAttribute(a);
			if (inst == null) continue;
			List<String> keep = new ArrayList<>();
			keep.add(String.valueOf(inst.getBaseValue()));
			for (AttributeModifier m : List.copyOf(inst.getModifiers())) {
				if (!m.id().getNamespace().equals("fabled_roots")) continue;
				keep.add(m.id().toString());
				keep.add(String.valueOf(m.amount()));
				keep.add(m.operation().name());
				inst.removeModifier(m.id());
			}
			inst.setBaseValue(playerDefault(a));
			mine.put(name, keep);
		}
		// (Nothing to keep from an earlier pause that wasn't restored: that one wins.)
		saved.putIfAbsent(p.getStringUUID(), mine);
		// The race's and class's running effects (short, renewed by the data pack, particles hidden) end now.
		for (var e : List.copyOf(p.getActiveEffects())) {
			String id = e.getEffect().unwrapKey().map(k -> k.identifier().getPath()).orElse("");
			if (EFFECTS.contains(id) && !e.isInfiniteDuration() && e.getDuration() <= 20 * 20 && !e.isVisible()) p.removeEffect(e.getEffect());
		}
		p.addTag(TAG);
		save();
	}

	/** Out again: the race's values back. */
	private static void resume(ServerPlayer p) {
		p.removeTag(TAG);
		Map<String, List<String>> mine = saved.remove(p.getStringUUID());
		if (mine == null) return;
		// Race taken away meanwhile (an admin reset): nothing of the old one comes back; the race menu opens again.
		if (!p.entityTags().contains("fabled_roots.has_race")) {
			NiceControlCenter.LOGGER.info("Fabled Roots: {} lost their race while paused; their old race's values aren't put back", p.getGameProfile().name());
			save();
			return;
		}
		for (Map.Entry<String, List<String>> e : mine.entrySet()) {
			Holder<Attribute> a = attribute(e.getKey());
			AttributeInstance inst = a == null ? null : p.getAttribute(a);
			List<String> keep = e.getValue();
			if (inst == null || keep.isEmpty()) continue;
			try {
				inst.setBaseValue(Double.parseDouble(keep.get(0)));
				for (int i = 1; i + 2 < keep.size(); i += 3) {
					Identifier id = Identifier.parse(keep.get(i));
					if (inst.getModifier(id) != null) continue;
					inst.addPermanentModifier(new AttributeModifier(id, Double.parseDouble(keep.get(i + 1)), AttributeModifier.Operation.valueOf(keep.get(i + 2))));
				}
			} catch (RuntimeException ex) {
				NiceControlCenter.LOGGER.warn("Fabled Roots: {}'s {} couldn't be restored: {}", p.getGameProfile().name(), e.getKey(), ex.toString());
			}
		}
		save();
	}

	private static void save() {
		if (file == null) return;
		try {
			AsyncFiles.writeNow(file, Json.GSON.toJson(saved));
		} catch (IOException e) {
			NiceControlCenter.LOGGER.warn("Fabled Roots: paused players' attributes couldn't be saved: {}", e.toString());
		}
	}
}
