package eu.explorerseden.nicecontrolcenter.mixin;

import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.ai.goal.GoalSelector;
import net.minecraft.world.entity.ai.navigation.PathNavigation;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

/** For games: peaceful and neutral mobs in wave arenas and dungeons get goals to attack players (Aggro); walking NPCs get their own way finding. */
@Mixin(Mob.class)
public interface MobGoalsAccessor {
	@Accessor("goalSelector")
	GoalSelector nicecontrolcenter$goals();

	@Accessor("targetSelector")
	GoalSelector nicecontrolcenter$targets();

	@Accessor("navigation")
	void nicecontrolcenter$navigation(PathNavigation navigation);
}
