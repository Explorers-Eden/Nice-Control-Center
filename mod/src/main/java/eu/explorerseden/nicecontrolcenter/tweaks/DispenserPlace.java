package eu.explorerseden.nicecontrolcenter.tweaks;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.dispenser.BlockSource;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.context.DirectionalPlaceContext;
import net.minecraft.world.level.block.DispenserBlock;
import net.minecraft.world.phys.AABB;

import eu.explorerseden.nicecontrolcenter.claims.ClaimProtection;
import eu.explorerseden.nicecontrolcenter.games.DungeonRuntime;

/**
 * Dispensers place blocks (Gameplay tweak): a block item the dispenser would otherwise just drop is placed in
 * front of it, the way vanilla places shulker boxes. When it can't be placed (the spot is taken, the block can't
 * stand there, or it's someone else's claim) nothing happens and the dispenser clicks. Vanilla's own use comes
 * first: in 26.3+ a block shot at a sulfur cube still feeds it.
 */
public final class DispenserPlace {
	private DispenserPlace() {
	}

	/** Whether the block is placed; otherwise vanilla goes on (a sulfur cube in front is fed, dungeons stay as they are). */
	public static boolean applies(BlockSource source, ItemStack stack) {
		return stack.getItem() instanceof BlockItem && !DungeonRuntime.dungeonWorld(source.level())
				&& !sulfurCubeAt(source.level(), source.pos().relative(source.state().getValue(DispenserBlock.FACING)));
	}

	/** Places it, with the dispenser's sound and smoke; what's left of the stack comes back. */
	public static ItemStack place(BlockSource source, ItemStack stack) {
		ServerLevel level = source.level();
		Direction facing = source.state().getValue(DispenserBlock.FACING);
		BlockPos target = source.pos().relative(facing);
		boolean placed = false;
		// Like pistons: not into someone else's land claim.
		if (stack.getItem() instanceof BlockItem block && !ClaimProtection.crossingBlocked(level, source.pos(), target)) {
			Direction against = level.isEmptyBlock(target.below()) ? facing : Direction.UP;
			placed = block.place(new DirectionalPlaceContext(level, target, facing, stack, against)).consumesAction();
		}
		// The dispenser's click (or failed click) and smoke, as for any dispensed item.
		level.levelEvent(placed ? 1000 : 1001, source.pos(), 0);
		level.levelEvent(2000, source.pos(), facing.get3DDataValue());
		return stack;
	}

	private static boolean sulfurCubeAt(ServerLevel level, BlockPos pos) {
		return !level.getEntities((Entity) null, new AABB(pos), e -> BuiltInRegistries.ENTITY_TYPE.getKey(e.getType()).getPath().equals("sulfur_cube")).isEmpty();
	}
}
