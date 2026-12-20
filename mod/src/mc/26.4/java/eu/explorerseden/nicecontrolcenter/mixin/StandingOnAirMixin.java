package eu.explorerseden.nicecontrolcenter.mixin;

import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import com.llamalad7.mixinextras.injector.wrapoperation.WrapOperation;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.ServerGamePacketListenerImpl;
import net.minecraft.util.Mth;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.AABB;
import org.slf4j.Logger;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * MC-311727 (26.3 and still in 26.4/26.4.1): vanilla decides "standing on air" from whether the player
 * stood on something BEFORE this move, so every landing after a jump or fall counts and logs
 * "Player X standing on air - force-sending blocks below". The check here runs after the whole move
 * and only resends the blocks when there's really nothing to stand on; the line itself goes to debug.
 * Same idea as syrupderg's standing-on-air mod (GPL-3, for 26.3), written for NCC.
 */
@Mixin(ServerGamePacketListenerImpl.class)
public abstract class StandingOnAirMixin {
	@Shadow
	public ServerPlayer player;

	@Shadow
	private void forceSendPlayerSupportBlocks() {
		throw new AssertionError();
	}

	@Unique
	private boolean ncc$supportCheck;

	@Inject(method = "handlePlayerPositionChange", at = @At("HEAD"))
	private void ncc$resetSupportCheck(CallbackInfo ci) {
		ncc$supportCheck = false;
	}

	@WrapOperation(method = "handlePlayerPositionChange", at = @At(value = "INVOKE",
			target = "Lnet/minecraft/server/network/ServerGamePacketListenerImpl;forceSendPlayerSupportBlocks()V"))
	private void ncc$deferSupportCheck(ServerGamePacketListenerImpl self, Operation<Void> original) {
		ncc$supportCheck = true;
	}

	@Inject(method = "handlePlayerPositionChange", at = @At("RETURN"))
	private void ncc$supportCheckAfterMove(CallbackInfo ci) {
		if (!ncc$supportCheck) return;
		ncc$supportCheck = false;
		if (ncc$reallyOnAir()) forceSendPlayerSupportBlocks();
	}

	@WrapOperation(method = "forceSendPlayerSupportBlocks", at = @At(value = "INVOKE", target = "Lorg/slf4j/Logger;info(Ljava/lang/String;Ljava/lang/Object;)V"))
	private void ncc$quietOnAirLine(Logger logger, String message, Object arg, Operation<Void> original) {
		if (message != null && message.contains("standing on air")) logger.debug(message, arg);
		else original.call(logger, message, arg);
	}

	/** Nothing solid in a thin slab under the feet (pistons moving and scaffolding count as support). */
	@Unique
	private boolean ncc$reallyOnAir() {
		ServerPlayer p = player;
		if (p.isRemoved() || !p.isAlive() || p.isSpectator() || p.noPhysics) return false;
		if (p.getAbilities().flying || p.isFallFlying() || p.isPassenger() || p.onClimbable() || p.isInWater() || p.isInLava()) return false;
		AABB box = p.getBoundingBox();
		double inset = 1.0E-4;
		AABB below = new AABB(box.minX + inset, box.minY - 0.1, box.minZ + inset, box.maxX - inset, box.minY + inset, box.maxZ - inset);
		if (!p.level().noCollision(p, below)) return false;
		BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
		for (int x = Mth.floor(below.minX); x <= Mth.floor(below.maxX); x++) {
			for (int z = Mth.floor(below.minZ); z <= Mth.floor(below.maxZ); z++) {
				for (int y = Mth.floor(below.minY); y <= Mth.floor(box.minY + 0.05); y++) {
					BlockState state = p.level().getBlockState(pos.set(x, y, z));
					if (state.is(Blocks.MOVING_PISTON) || state.is(Blocks.PISTON_HEAD) || state.is(Blocks.SCAFFOLDING) || state.is(Blocks.POWDER_SNOW)) return false;
				}
			}
		}
		return true;
	}
}
