package eu.explorerseden.nicecontrolcenter.compat;

import java.util.Optional;

import net.minecraft.core.Holder;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.sounds.SoundEvent;
import net.minecraft.world.level.block.state.BlockState;

/** A block's own sounds (from 26.4 on data packs decide them, per world); null when it has none. */
public final class BlockSounds {
	private BlockSounds() {
	}

	public static SoundEvent breaking(ServerLevel level, BlockState state) {
		return sound(state.getSounds(level).breakSound());
	}

	public static SoundEvent placing(ServerLevel level, BlockState state) {
		return sound(state.getSounds(level).placeSound());
	}

	public static SoundEvent falling(ServerLevel level, BlockState state) {
		return sound(state.getSounds(level).fallSound());
	}

	private static SoundEvent sound(Optional<Holder<SoundEvent>> sound) {
		return sound.map(Holder::value).orElse(null);
	}
}
