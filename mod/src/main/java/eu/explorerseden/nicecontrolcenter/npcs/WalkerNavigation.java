package eu.explorerseden.nicecontrolcenter.npcs;

import java.util.HashMap;
import java.util.Map;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.ai.navigation.GroundPathNavigation;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.DoorBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.pathfinder.Node;
import net.minecraft.world.level.pathfinder.PathFinder;
import net.minecraft.world.level.pathfinder.PathType;
import net.minecraft.world.level.pathfinder.PathfindingContext;
import net.minecraft.world.level.pathfinder.WalkNodeEvaluator;
import net.minecraft.world.phys.shapes.VoxelShape;

/**
 * How a walking NPC finds its way: like a zombie, but around places it got stuck at (vanilla takes the same way again
 * each time, e.g. over something it can't jump on, or through a boat or a shulker it doesn't see). Doors count by where
 * their panel is, not by whether they're open: one placed sideways looks open while Minecraft calls it closed.
 */
final class WalkerNavigation extends GroundPathNavigation {
	/** How long a place is avoided: a few rounds, in case it was only blocked for a while. */
	private static final long AVOID_MS = 600_000;
	/** Block position → until when it's avoided. Null while the super constructor runs. */
	private Map<Long, Avoided> avoid = new HashMap<>();

	/** Only while the block there stays the same: a door someone opens or a block taken away is a way again at once. */
	private record Avoided(long until, BlockState state) {
	}

	WalkerNavigation(Mob mob, Level level) {
		super(mob, level);
	}

	@Override
	protected PathFinder createPathFinder(int maxNodes) {
		this.nodeEvaluator = new WalkNodeEvaluator() {
			@Override
			public PathType getPathType(PathfindingContext context, int x, int y, int z) {
				if (avoided(context, x, y, z)) return PathType.BLOCKED;
				PathType type = super.getPathType(context, x, y, z);
				// Into the block of a door always; whether it can be crossed is up to the panel (below).
				return type == PathType.DOOR_WOOD_CLOSED || type == PathType.DOOR_IRON_CLOSED ? PathType.DOOR_OPEN : type;
			}

			@Override
			protected boolean isNeighborValid(Node to, Node from) {
				return super.isNeighborValid(to, from) && !panelBetween(from, to);
			}

			// Straight through doors, never across a corner of one.
			@Override
			protected boolean isDiagonalValid(Node from, Node a, Node b) {
				return from.type != PathType.DOOR_OPEN && (a == null || a.type != PathType.DOOR_OPEN) && (b == null || b.type != PathType.DOOR_OPEN)
						&& super.isDiagonalValid(from, a, b);
			}

			@Override
			protected boolean isDiagonalValid(Node to) {
				return super.isDiagonalValid(to) && to.type != PathType.DOOR_OPEN;
			}

			/** A door's panel on the edge between two blocks next to each other, at feet or head height. */
			private boolean panelBetween(Node from, Node to) {
				Direction way = Direction.getApproximateNearest(to.x - from.x, 0, to.z - from.z);
				int y = Math.max(from.y, to.y);
				for (int dy = 0; dy < 2; dy++) {
					if (panelAt(new BlockPos(from.x, y + dy, from.z), way) || panelAt(new BlockPos(to.x, y + dy, to.z), way.getOpposite())) return true;
				}
				return false;
			}

			private boolean panelAt(BlockPos pos, Direction side) {
				BlockState state = this.currentContext.getBlockState(pos);
				if (!(state.getBlock() instanceof DoorBlock)) return false;
				VoxelShape shape = state.getCollisionShape(this.currentContext.level(), pos);
				if (shape.isEmpty()) return false;
				double min = shape.min(side.getAxis()), max = shape.max(side.getAxis());
				// Seen from its end the panel goes through the whole block: that's walking along it.
				if (max - min > 0.5) return false;
				return side.getAxisDirection() == Direction.AxisDirection.POSITIVE ? max > 0.5 : min < 0.5;
			}
		};
		return new PathFinder(this.nodeEvaluator, maxNodes);
	}

	private boolean avoided(PathfindingContext context, int x, int y, int z) {
		if (avoid == null || avoid.isEmpty()) return false;
		Avoided a = avoid.get(BlockPos.asLong(x, y, z));
		return a != null && a.until > System.currentTimeMillis() && a.state == context.getBlockState(new BlockPos(x, y, z));
	}

	/** No way over this place from now on (a block below to two above, so not by jumping on it either). */
	void avoid(BlockPos at) {
		long now = System.currentTimeMillis();
		avoid.values().removeIf(a -> a.until <= now);
		for (int dy = -1; dy <= 2; dy++) {
			BlockPos pos = at.above(dy);
			avoid.put(pos.asLong(), new Avoided(now + AVOID_MS, this.level.getBlockState(pos)));
		}
	}

	void forget() {
		avoid.clear();
	}
}
