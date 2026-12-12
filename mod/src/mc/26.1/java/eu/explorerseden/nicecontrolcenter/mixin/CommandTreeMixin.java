package eu.explorerseden.nicecontrolcenter.mixin;

import org.spongepowered.asm.mixin.Mixin;

import net.minecraft.commands.Commands;

/** From 26.4 on this keeps the full command tree; before that Minecraft keeps it itself. */
@Mixin(Commands.class)
public abstract class CommandTreeMixin {
}
