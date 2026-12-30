package eu.explorerseden.nicecontrolcenter.npcs;

import java.util.HashMap;
import java.util.Map;

import net.minecraft.core.BlockPos;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.ai.navigation.GroundPathNavigation;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.pathfinder.PathFinder;
import net.minecraft.world.level.pathfinder.PathType;
import net.minecraft.world.level.pathfinder.PathfindingContext;
import net.minecraft.world.level.pathfinder.WalkNodeEvaluator;

/**
 * How a walking NPC finds its way: like a zombie, but around places it got stuck at (vanilla takes the same way again
 * each time, e.g. over something it can't jump on, or through a boat or a shulker it doesn't see).
 */
final class WalkerNavigation extends GroundPathNavigation {
	/** How long a place is avoided: a few rounds, in case it was only blocked for a while. */
	private static final long AVOID_MS = 600_000;
	/** Block position → until when it's avoided. Null while the super constructor runs. */
	private Map<Long, Long> avoid = new HashMap<>();

	WalkerNavigation(Mob mob, Level level) {
		super(mob, level);
	}

	@Override
	protected PathFinder createPathFinder(int maxNodes) {
		this.nodeEvaluator = new WalkNodeEvaluator() {
			@Override
			public PathType getPathType(PathfindingContext context, int x, int y, int z) {
				return avoided(x, y, z) ? PathType.BLOCKED : super.getPathType(context, x, y, z);
			}
		};
		return new PathFinder(this.nodeEvaluator, maxNodes);
	}

	private boolean avoided(int x, int y, int z) {
		if (avoid == null || avoid.isEmpty()) return false;
		Long until = avoid.get(BlockPos.asLong(x, y, z));
		return until != null && until > System.currentTimeMillis();
	}

	/** No way over this place from now on (a block below to two above, so not by jumping on it either). */
	void avoid(BlockPos at) {
		long now = System.currentTimeMillis();
		avoid.values().removeIf(t -> t <= now);
		for (int dy = -1; dy <= 2; dy++) avoid.put(BlockPos.asLong(at.getX(), at.getY() + dy, at.getZ()), now + AVOID_MS);
	}

	void forget() {
		avoid.clear();
	}
}
