package eu.explorerseden.nicecontrolcenter.core;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.serialization.JsonOps;

import net.minecraft.SharedConstants;
import net.minecraft.core.HolderLookup;
import net.minecraft.world.item.ItemStack;

/**
 * Items kept as JSON in our own files (market, kits, pet bags, stashes…). Minecraft upgrades the items in its worlds
 * when its format changes, but not these, so it's done here while reading.
 */
public final class StoredItems {
	/** From this data version on (26.4) equippable and consumable without a sound are silent; before, they had a default one. */
	private static final int SILENT_WITHOUT_SOUND = 5125;
	/** The data version an item was written with; only there from 26.4 on. */
	private static final String VERSION = "v";

	private StoredItems() {
	}

	/** The item as JSON; throws when it can't be written. */
	public static JsonObject write(HolderLookup.Provider registries, ItemStack stack) {
		JsonObject o = ItemStack.CODEC.encodeStart(registries.createSerializationContext(JsonOps.INSTANCE), stack).getOrThrow().getAsJsonObject();
		if (now() >= SILENT_WITHOUT_SOUND) o.addProperty(VERSION, now());
		return o;
	}

	public static ItemStack read(HolderLookup.Provider registries, String json) {
		return read(registries, JsonParser.parseString(json));
	}

	/** The item written by {@link #write} (also by older versions); throws when it can't be read. */
	public static ItemStack read(HolderLookup.Provider registries, JsonElement json) {
		JsonElement item = json.deepCopy();
		if (item instanceof JsonObject o) {
			JsonElement version = o.remove(VERSION);
			if (version == null && now() >= SILENT_WITHOUT_SOUND) addSounds(o);
		}
		return ItemStack.CODEC.parse(registries.createSerializationContext(JsonOps.INSTANCE), item).getOrThrow();
	}

	private static int now() {
		return SharedConstants.getCurrentVersion().dataVersion().version();
	}

	/** Writes out the sounds that used to be the default, also for items inside (shulker boxes, bundles). */
	private static void addSounds(JsonElement in) {
		if (in.isJsonArray()) {
			for (JsonElement e : in.getAsJsonArray()) addSounds(e);
		} else if (in instanceof JsonObject o) {
			if (o.get("minecraft:equippable") instanceof JsonObject equippable) {
				if (!equippable.has("equip_sound")) equippable.addProperty("equip_sound", "minecraft:item.armor.equip_generic");
				if (!equippable.has("shearing_sound")) equippable.addProperty("shearing_sound", "minecraft:item.shears.snip");
			}
			if (o.get("minecraft:consumable") instanceof JsonObject consumable && !consumable.has("sound")) consumable.addProperty("sound", "minecraft:entity.generic.eat");
			for (var e : o.entrySet()) addSounds(e.getValue());
		}
	}
}
