package eu.explorerseden.nicecontrolcenter.core;

import net.minecraft.resources.Identifier;
import net.minecraft.sounds.SoundEvent;

/** Vanilla sounds by id: Minecraft's own constants for them move, change type or go away between versions. */
public final class Snd {
	private Snd() {
	}

	/** "block.glass.break" */
	public static SoundEvent of(String id) {
		return SoundEvent.createVariableRangeEvent(Identifier.withDefaultNamespace(id));
	}
}
