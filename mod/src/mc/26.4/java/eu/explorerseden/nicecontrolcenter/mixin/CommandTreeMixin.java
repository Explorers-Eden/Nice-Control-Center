package eu.explorerseden.nicecontrolcenter.mixin;

import java.util.function.Consumer;

import com.llamalad7.mixinextras.sugar.Local;
import com.mojang.brigadier.CommandDispatcher;

import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Mutable;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import net.minecraft.commands.ParseBox;
import net.minecraft.commands.SuggestionBox;

import eu.explorerseden.nicecontrolcenter.compat.CommandTree;

/** Keeps the full command tree (Minecraft drops it after copying), for the Commands page and the server's own link commands, which come and go while it runs. */
@Mixin(Commands.class)
public abstract class CommandTreeMixin implements CommandTree.Holder {
	@Shadow
	@Final
	@Mutable
	private SuggestionBox suggestionBox;
	@Shadow
	@Final
	@Mutable
	private ParseBox parseBox;
	@Unique
	private CommandDispatcher<CommandSourceStack> nicecontrolcenter$full;

	@Inject(method = "<init>", at = @At("TAIL"))
	private void nicecontrolcenter$keep(Consumer<CommandDispatcher<CommandSourceStack>> registration, CallbackInfo ci, @Local CommandDispatcher<CommandSourceStack> dispatcher) {
		nicecontrolcenter$full = dispatcher;
	}

	@Override
	public CommandDispatcher<CommandSourceStack> nicecontrolcenter$dispatcher() {
		return nicecontrolcenter$full;
	}

	@Override
	public void nicecontrolcenter$rebuild() {
		suggestionBox = SuggestionBox.fromFullTree(nicecontrolcenter$full);
		parseBox = ParseBox.fromFullTree(nicecontrolcenter$full);
	}
}
