package eu.explorerseden.nicecontrolcenter.compat;

import java.util.List;

import net.minecraft.core.BlockPos;
import net.minecraft.core.HolderGetter;
import net.minecraft.core.Vec3i;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.levelgen.structure.templatesystem.StructureTemplate;

/** Structure templates: copied from the world or read from NBT. */
public final class Templates {
	private Templates() {
	}

	/** Copies a box with its entities, without the ignored blocks. */
	public static StructureTemplate copy(ServerLevel level, BlockPos min, Vec3i size, List<Block> ignore) {
		StructureTemplate t = new StructureTemplate();
		t.fillFromWorld(level, min, size, true, ignore);
		return t;
	}

	public static StructureTemplate read(HolderGetter<Block> blocks, CompoundTag tag) {
		StructureTemplate t = new StructureTemplate();
		t.load(blocks, tag);
		return t;
	}
}
