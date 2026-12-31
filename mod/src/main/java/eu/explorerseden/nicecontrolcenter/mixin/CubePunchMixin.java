package eu.explorerseden.nicecontrolcenter.mixin;

import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.player.Player;

import eu.explorerseden.nicecontrolcenter.games.Cubes;

/** Sulfur Billiards: after a punch, the cube's flight is scaled to the arena's punch strength. */
@Mixin(Player.class)
public abstract class CubePunchMixin {
	@Inject(method = "attack", at = @At("RETURN"))
	private void nicecontrolcenter$cubePunched(Entity entity, CallbackInfo ci) {
		if ((Object) this instanceof ServerPlayer) Cubes.hitDone(entity);
	}
}
