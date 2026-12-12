package eu.explorerseden.nicecontrolcenter.mixin;

import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import com.llamalad7.mixinextras.injector.wrapoperation.WrapOperation;

import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;

import net.minecraft.core.dispenser.BlockSource;
import net.minecraft.core.dispenser.DispenseBehavior;
import net.minecraft.core.dispenser.DropItemDispenseBehavior;
import net.minecraft.core.dispenser.EquipSulfurCubeDispenseBehavior;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.DispenserBlock;
import net.minecraft.world.level.block.DropperBlock;

import eu.explorerseden.nicecontrolcenter.tweaks.DispenserHorn;
import eu.explorerseden.nicecontrolcenter.tweaks.DispenserPlace;
import eu.explorerseden.nicecontrolcenter.tweaks.TweaksControl;

/**
 * Dispensers place blocks: where a dispenser would just drop a block item (its behavior, which data packs can change
 * from 26.4 on, does nothing else but feed sulfur cubes), it places it instead. Droppers keep dropping.
 * Also dispensers play goat horns (DispenserHorn).
 */
@Mixin(DispenserBlock.class)
public abstract class DispenserPlaceMixin {
	@WrapOperation(method = "dispenseFrom", at = @At(value = "INVOKE",
			target = "Lnet/minecraft/core/dispenser/DispenseBehavior;dispense(Ljava/lang/Iterable;Lnet/minecraft/core/dispenser/BlockSource;Lnet/minecraft/world/item/ItemStack;)Lnet/minecraft/world/item/ItemStack;"))
	private ItemStack nicecontrolcenter$placeBlocks(Iterable<DispenseBehavior> behaviors, BlockSource source, ItemStack stack, Operation<ItemStack> original) {
		if ((Object) this instanceof DropperBlock || !nicecontrolcenter$drops(behaviors)) return original.call(behaviors, source, stack);
		// Goat horns are blown, not thrown out.
		if (DispenserHorn.plays(stack) && TweaksControl.settings().dispensers.goatHorns) return DispenserHorn.play(source, stack);
		if (stack.getItem() instanceof BlockItem && TweaksControl.settings().dispensers.placeBlocks && stack.isItemEnabled(source.level().enabledFeatures())
				&& DispenserPlace.applies(source, stack)) return DispenserPlace.place(source, stack);
		return original.call(behaviors, source, stack);
	}

	private static boolean nicecontrolcenter$drops(Iterable<DispenseBehavior> behaviors) {
		boolean drops = false;
		for (DispenseBehavior b : behaviors) {
			if (b instanceof DropItemDispenseBehavior) drops = true;
			else if (!(b instanceof EquipSulfurCubeDispenseBehavior)) return false;
		}
		return drops;
	}
}
