package eu.explorerseden.nicecontrolcenter.compat;

import net.minecraft.server.level.ServerLevel;
import net.minecraft.sounds.SoundEvent;
import net.minecraft.world.level.block.state.BlockState;

/** A block's own sounds; null when it has none. */
public final class BlockSounds {
	private BlockSounds() {
	}

	public static SoundEvent breaking(ServerLevel level, BlockState state) {
		return state.getSoundType().getBreakSound();
	}

	public static SoundEvent placing(ServerLevel level, BlockState state) {
		return state.getSoundType().getPlaceSound();
	}

	public static SoundEvent falling(ServerLevel level, BlockState state) {
		return state.getSoundType().getFallSound();
	}
}
